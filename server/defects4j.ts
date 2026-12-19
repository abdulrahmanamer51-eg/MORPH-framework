import { PatchFile, runCommand } from './workspace';

/**
 * Real Defects4J execution. Defects4J only runs on Linux/macOS (Perl, Java 11, Git, SVN), so on
 * Windows commands are routed through DEFECTS4J_SHELL (default: "wsl bash -s"). Examples:
 *   DEFECTS4J_SHELL="bash -s"                              (native Linux/macOS)
 *   DEFECTS4J_SHELL="docker exec -i defects4j bash -s"     (container with defects4j on PATH)
 */
export const DEFECTS4J_PROJECTS = [
  'Chart', 'Cli', 'Closure', 'Codec', 'Collections', 'Compress', 'Csv', 'Gson', 'JacksonCore',
  'JacksonDatabind', 'JacksonXml', 'Jsoup', 'JxPath', 'Lang', 'Math', 'Mockito', 'Time',
];

function shellCommand(): string {
  return process.env.DEFECTS4J_SHELL || (process.platform === 'win32' ? 'wsl bash -s' : 'bash -s');
}

const q = (s: string) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function validate(project: string, bugId: number, version: string) {
  if (!DEFECTS4J_PROJECTS.includes(project)) throw new Error(`Unknown Defects4J project ${project}`);
  if (!Number.isInteger(bugId) || bugId < 1) throw new Error('bugId must be a positive integer');
  if (version !== 'b' && version !== 'f') throw new Error("version must be 'b' (buggy) or 'f' (fixed)");
}

function header(project: string, bugId: number, version: string): string {
  return `set -u
command -v defects4j >/dev/null 2>&1 || { echo "@@FATAL defects4j not found on PATH"; exit 0; }
ROOT="\${D4J_WORK_ROOT:-/tmp/metarefactor-d4j}"
W="$ROOT/${project}_${bugId}${version}_$$_$(date +%s)"
mkdir -p "$ROOT"
defects4j checkout -p ${project} -v ${bugId}${version} -w "$W" > "$W.checkout.log" 2>&1
echo "@@STEP checkout $?"
cd "$W" || { echo "@@FATAL checkout directory missing"; cat "$W.checkout.log"; exit 0; }
echo "@@BEGIN modified"; defects4j export -p classes.modified 2>/dev/null; echo; echo "@@END"
echo "@@BEGIN srcdir"; defects4j export -p dir.src.classes 2>/dev/null; echo; echo "@@END"
echo "@@BEGIN trigger"; defects4j export -p tests.trigger 2>/dev/null; echo; echo "@@END"
`;
}

/**
 * Writes "$W.instr" = fully-qualified class names of the patched files (Defects4J instruments their inner classes too).
 * Without -i, `defects4j coverage` only instruments the classes modified by the bug fix, not the refactored ones.
 */
const instrumentScript = (paths: string[]) =>
  `SRC=$(defects4j export -p dir.src.classes 2>/dev/null)
: > "$W.instr"
for p in ${paths.map(q).join(' ')}; do case "$p" in "$SRC"/*.java) c="\${p#$SRC/}"; c="\${c%.java}"; echo "\${c//\\//.}" >> "$W.instr";; esac; done
echo "@@BEGIN instrumented"; cat "$W.instr"; echo "@@END"
`;

function testBlock(label: string, coverage: boolean, mutation: boolean): string {
  // coverage.xml (Cobertura) -> "<class ... filename=...>" and "<line number=N hits=H" tokens, in document order.
  const cov = `if [ -s "$W.instr" ]; then defects4j coverage -i "$W.instr" > "$W.coverage_${label}.log" 2>&1; else defects4j coverage > "$W.coverage_${label}.log" 2>&1; fi
echo "@@BEGIN coverage_${label}"; tail -n 10 "$W.coverage_${label}.log"; echo "@@END"
echo "@@BEGIN coveragexml_${label}"; [ -f coverage.xml ] && grep -o '<class [^>]*filename="[^"]*"\\|<line number="[0-9]*" hits="[0-9]*"' coverage.xml; echo "@@END"
rm -f coverage.xml`;
  return `defects4j compile > "$W.compile_${label}.log" 2>&1
echo "@@STEP compile_${label} $?"
echo "@@BEGIN compilelog_${label}"; grep -E "error:|\\[javac\\].*(error|cannot find|does not)" "$W.compile_${label}.log" | head -n 25; echo "@@END"
rm -f failing_tests
defects4j test > "$W.test_${label}.log" 2>&1
echo "@@STEP test_${label} $?"
echo "@@BEGIN testlog_${label}"; tail -n 5 "$W.test_${label}.log"; echo "@@END"
echo "@@BEGIN failing_${label}"; [ -f failing_tests ] && grep '^--- ' failing_tests | sed 's/^--- //'; echo "@@END"
${coverage ? cov : ''}
${mutation ? `echo "@@BEGIN mutation_${label}"; defects4j mutation 2>&1 | tail -n 10; echo "@@END"` : ''}
`;
}

/** Per-file executable / covered lines from the grep'd coverage.xml tokens; paths matched to the patched files by suffix. */
export function parseCoverageLines(tokens: string | undefined, patchedPaths: string[]) {
  if (!tokens) return [];
  const byFile = new Map<string, Map<number, number>>();
  let file: string | null = null;
  for (const t of tokens.split(/\r?\n/)) {
    const c = t.match(/filename="([^"]+)"/);
    if (c) {
      file = c[1];
      if (!byFile.has(file)) byFile.set(file, new Map());
      continue;
    }
    const l = t.match(/number="(\d+)" hits="(\d+)"/);
    if (l && file) {
      const m = byFile.get(file)!;
      m.set(Number(l[1]), Math.max(m.get(Number(l[1])) ?? 0, Number(l[2])));
    }
  }
  return [...byFile.entries()].map(([name, lineMap]) => {
    const path = patchedPaths.find((p) => p === name || p.endsWith(`/${name}`)) ?? name;
    const executable = [...lineMap.keys()].sort((a, b) => a - b);
    return { path, executable, covered: executable.filter((n) => (lineMap.get(n) ?? 0) > 0) };
  });
}

function parseMarkers(out: string) {
  const steps: Record<string, number> = {};
  const blocks: Record<string, string> = {};
  for (const m of out.matchAll(/^@@STEP (\S+) (\d+)$/gm)) steps[m[1]] = Number(m[2]);
  for (const m of out.matchAll(/^@@BEGIN (\S+)\r?\n([\s\S]*?)^@@END$/gm)) blocks[m[1]] = m[2].trim();
  const fatal = out.match(/^@@FATAL (.*)$/m)?.[1];
  return { steps, blocks, fatal };
}

const lines = (s?: string) => (s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

function parseCoverage(s?: string) {
  if (!s) return null;
  const num = (re: RegExp) => {
    const v = s.match(re)?.[1];
    return v !== undefined ? Number(v) : null;
  };
  return {
    linesTotal: num(/Lines total:\s*(\d+)/),
    linesCovered: num(/Lines covered:\s*(\d+)/),
    lineCoveragePct: num(/Line coverage:\s*([\d.]+)%/),
    branchCoveragePct: num(/Branch coverage:\s*([\d.]+)%/),
  };
}

function parseMutation(s?: string) {
  if (!s) return null;
  const num = (re: RegExp) => {
    const v = s.match(re)?.[1];
    return v !== undefined ? Number(v) : null;
  };
  return {
    mutantsGenerated: num(/Mutants generated:\s*(\d+)/),
    mutantsCovered: num(/Mutants covered:\s*(\d+)/),
    mutantsKilled: num(/Mutants killed:\s*(\d+)/),
    mutationScorePct: num(/Mutation score:\s*([\d.]+)%/),
  };
}

/** Checks out a bug and returns the modified classes plus their source so they can be refactored. */
export async function defects4jInfo(project: string, bugId: number, version: 'b' | 'f') {
  validate(project, bugId, version);
  const script =
    header(project, bugId, version) +
    `SRC=$(defects4j export -p dir.src.classes 2>/dev/null)
for c in $(defects4j export -p classes.modified 2>/dev/null); do
  f="$SRC/$(echo "$c" | tr . /).java"
  echo "@@BEGIN file:$f"; cat "$f" 2>/dev/null; echo "@@END"
done
`;
  const res = await runCommand(shellCommand(), { stdin: script, timeoutMs: 15 * 60_000, maxOutput: 20_000_000 });
  const { steps, blocks, fatal } = parseMarkers(res.stdoutTail);
  if (fatal || steps.checkout !== 0) {
    throw new Error(fatal || `defects4j checkout failed: ${res.stderrTail || res.stdoutTail}`);
  }
  const files = Object.entries(blocks)
    .filter(([k]) => k.startsWith('file:'))
    .map(([k, content]) => ({ path: k.slice(5), content }));
  return {
    project,
    bugId,
    version,
    modifiedClasses: lines(blocks.modified),
    sourceDir: lines(blocks.srcdir)[0] || null,
    triggerTests: lines(blocks.trigger),
    files,
  };
}

/**
 * Checks out a bug and returns the requested files (paths relative to the checkout root) as they exist in that
 * Defects4J version, so the pipeline refactors exactly the code that `defects4j compile/test` will verify.
 * `allSources` also returns every other Java file of the checkout's source directory (whole-repository scope).
 */
export async function defects4jSource(project: string, bugId: number, version: 'b' | 'f', paths: string[], allSources = false) {
  validate(project, bugId, version);
  const wanted = paths.filter((p) => !p.includes('..'));
  const emit = (p: string) => `{ echo "@@BEGIN b64:${p}"; base64 -w0 ${q(p)}; echo; echo "@@END"; }`;
  const script =
    header(project, bugId, version) +
    `echo "@@BEGIN listing"; find "$(defects4j export -p dir.src.classes 2>/dev/null)" -name '*.java' 2>/dev/null | head -5000; echo "@@END"
` +
    (allSources
      ? `find "$(defects4j export -p dir.src.classes 2>/dev/null)" -name '*.java' 2>/dev/null | head -5000 | while IFS= read -r f; do echo "@@BEGIN b64:$f"; base64 -w0 "$f"; echo; echo "@@END"; done\n`
      : '') +
    wanted.map((p) => `[ -f ${q(p)} ] && ${emit(p)}`).join('\n') +
    '\n';
  const res = await runCommand(shellCommand(), { stdin: script, timeoutMs: 15 * 60_000, maxOutput: 60_000_000 });
  const { steps, blocks, fatal } = parseMarkers(res.stdoutTail);
  if (fatal || steps.checkout !== 0) {
    throw new Error(fatal || `defects4j checkout failed: ${res.stderrTail || res.stdoutTail}`);
  }
  const files = Object.entries(blocks)
    .filter(([k]) => k.startsWith('b64:'))
    .map(([k, b64]) => ({ path: k.slice(4), content: Buffer.from(b64, 'base64').toString('utf8') }));
  const found = new Set(files.map((f) => f.path));
  const requested = new Set(wanted);
  return {
    checkoutOnly: files.filter((f) => !requested.has(f.path)).map((f) => f.path),
    project,
    bugId,
    version,
    sourceDir: lines(blocks.srcdir)[0] || null,
    modifiedClasses: lines(blocks.modified),
    triggerTests: lines(blocks.trigger),
    javaFilesInCheckout: lines(blocks.listing).length,
    files,
    missing: wanted.filter((p) => !found.has(p)),
  };
}

export interface Defects4JVerification {
  project: string;
  bugId: number;
  version: 'b' | 'f';
  executedAt: string;
  durationMs: number;
  compiledBefore: boolean;
  compiledAfter: boolean;
  failingBefore: string[];
  failingAfter: string[];
  regressions: string[];
  fixedTests: string[];
  triggerTests: string[];
  coverageBefore: ReturnType<typeof parseCoverage>;
  coverageAfter: ReturnType<typeof parseCoverage>;
  mutationBefore: ReturnType<typeof parseMutation>;
  mutationAfter: ReturnType<typeof parseMutation>;
  verdict: 'NO_REGRESSIONS' | 'REGRESSIONS_DETECTED' | 'COMPILATION_FAILED' | 'BASELINE_BROKEN';
  logTail: string;
  /** javac error lines of the after-patch compile (empty when it compiled). */
  compileErrorsAfter: string[];
  coverageInstrumented?: string[];
  fileCoverageBefore?: ReturnType<typeof parseCoverageLines>;
  fileCoverageAfter?: ReturnType<typeof parseCoverageLines>;
}

export interface JavacError {
  /** Path relative to the checkout root (e.g. src/main/java/org/.../Foo.java). */
  path: string;
  line: number;
  message: string;
  /** Following javac lines (offending source line, caret, symbol/location). */
  detail: string[];
}

/** Parses `[javac] <abs path>.java:<line>: error: <msg>` blocks; paths are made relative to the checkout directory. */
export function parseJavacErrors(log: string): JavacError[] {
  const out: JavacError[] = [];
  let cur: JavacError | null = null;
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.replace(/^\s*\[javac\]\s?/, '');
    const m = line.match(/^(\/\S+?\.java):(\d+): error: (.*)$/);
    if (!m && /^\/\S+?\.java:\d+: /.test(line)) {
      cur = null; // a warning (or other diagnostic) for another location ends the current error's detail
      continue;
    }
    if (m) {
      const rel = m[1].match(/\/metarefactor-d4j\/[^/]+\/(.+)$/)?.[1] ?? m[1].replace(/^\/+/, '');
      cur = { path: rel, line: Number(m[2]), message: m[3].trim(), detail: [] };
      out.push(cur);
    } else if (cur && line.trim() && !/^\d+ errors?$|^Note: |^\d+ warnings?$/.test(line.trim()) && cur.detail.length < 6) {
      cur.detail.push(line.replace(/\s+$/, ''));
    } else if (/^\d+ errors?$/.test(line.trim())) {
      cur = null;
    }
  }
  return out;
}

const patchScript = (files: PatchFile[]) =>
  files
    .map((f) => {
      if (f.path.includes('..')) throw new Error(`Invalid path ${f.path}`);
      const b64 = Buffer.from(f.content, 'utf8').toString('base64');
      return `mkdir -p "$(dirname ${q(f.path)})"; echo ${q(b64)} | base64 -d > ${q(f.path)}`;
    })
    .join('\n');
// Full rebuild after patching: `defects4j compile` is incremental, so unchanged classes would otherwise link against
// stale .class files from the baseline build (a gutted interface still "compiled" and passed every test).
const CLEAN = `rm -rf "$(defects4j export -p dir.bin.classes 2>/dev/null)" "$(defects4j export -p dir.bin.tests 2>/dev/null)"\necho "@@STEP clean $?"\n`;

/** Compile-only check of patched files on a fresh checkout (full rebuild, no tests): fast feedback for LLM repair. */
export async function defects4jCompile(params: { project: string; bugId: number; version: 'b' | 'f'; files: PatchFile[] }) {
  const { project, bugId, version } = params;
  validate(project, bugId, version);
  if (!params.files?.length) throw new Error('At least one patched file is required');
  const script =
    header(project, bugId, version) +
    `${patchScript(params.files)}\necho "@@STEP patch $?"\n` +
    CLEAN +
    `defects4j compile > "$W.compile.log" 2>&1\necho "@@STEP compile $?"\n` +
    `echo "@@BEGIN javac"; grep '\\[javac\\]' "$W.compile.log" | head -n 400; echo "@@END"\n`;
  const res = await runCommand(shellCommand(), { stdin: script, timeoutMs: 20 * 60_000, maxOutput: 5_000_000 });
  const { steps, blocks, fatal } = parseMarkers(res.stdoutTail);
  if (fatal || steps.checkout !== 0) throw new Error(fatal || `defects4j checkout failed: ${res.stderrTail || res.stdoutTail}`);
  const errors = parseJavacErrors(blocks.javac || '');
  return { compiled: steps.compile === 0, errors, durationMs: res.durationMs };
}

/** Baseline compile+test, apply patched files (paths relative to the checkout root), compile+test again. */
export async function defects4jVerify(params: {
  project: string;
  bugId: number;
  version: 'b' | 'f';
  files: PatchFile[];
  runCoverage?: boolean;
  runMutation?: boolean;
}): Promise<Defects4JVerification> {
  const { project, bugId, version } = params;
  validate(project, bugId, version);
  if (!params.files?.length) throw new Error('At least one patched file is required');
  const paths = params.files.map((f) => f.path);
  const script =
    header(project, bugId, version) +
    (params.runCoverage ? instrumentScript(paths) : '') +
    testBlock('before', !!params.runCoverage, !!params.runMutation) +
    `${patchScript(params.files)}\necho "@@STEP patch $?"\n` +
    CLEAN +
    testBlock('after', !!params.runCoverage, !!params.runMutation);
  const res = await runCommand(shellCommand(), { stdin: script, timeoutMs: 90 * 60_000, maxOutput: 30_000_000 });
  const { steps, blocks, fatal } = parseMarkers(res.stdoutTail);
  if (fatal || steps.checkout !== 0) {
    throw new Error(fatal || `defects4j checkout failed: ${res.stderrTail || res.stdoutTail}`);
  }
  const failingBefore = lines(blocks.failing_before);
  const failingAfter = lines(blocks.failing_after);
  const regressions = failingAfter.filter((t) => !failingBefore.includes(t));
  const fixedTests = failingBefore.filter((t) => !failingAfter.includes(t));
  const compiledBefore = steps.compile_before === 0;
  const compiledAfter = steps.compile_after === 0;
  return {
    project,
    bugId,
    version,
    executedAt: new Date().toISOString(),
    durationMs: res.durationMs,
    compiledBefore,
    compiledAfter,
    failingBefore,
    failingAfter,
    regressions,
    fixedTests,
    triggerTests: lines(blocks.trigger),
    coverageBefore: parseCoverage(blocks.coverage_before),
    coverageAfter: parseCoverage(blocks.coverage_after),
    mutationBefore: parseMutation(blocks.mutation_before),
    mutationAfter: parseMutation(blocks.mutation_after),
    verdict: !compiledBefore
      ? 'BASELINE_BROKEN'
      : !compiledAfter
      ? 'COMPILATION_FAILED'
      : regressions.length
      ? 'REGRESSIONS_DETECTED'
      : 'NO_REGRESSIONS',
    logTail: [blocks.testlog_before, blocks.testlog_after].filter(Boolean).join('\n---\n'),
    compileErrorsAfter: lines(blocks.compilelog_after),
    ...(params.runCoverage
      ? {
          coverageInstrumented: lines(blocks.instrumented),
          fileCoverageBefore: parseCoverageLines(blocks.coveragexml_before, paths),
          fileCoverageAfter: parseCoverageLines(blocks.coveragexml_after, paths),
        }
      : {}),
  };
}
