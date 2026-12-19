import fs from 'fs';
import path from 'path';
import { CommandResult, PatchFile, prepareWorkspace, runCommand } from './workspace';

export type TestStatus = 'passed' | 'failed' | 'error' | 'skipped';

export interface TestCaseResult {
  id: string;
  classname: string;
  name: string;
  status: TestStatus;
  timeSec: number;
  message?: string;
}

export interface TestPhaseResult {
  build?: CommandResult;
  test?: CommandResult;
  reportsFound: string[];
  tests: TestCaseResult[];
  counts: Record<TestStatus, number>;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__']);

function findJUnitReports(root: string, explicit: string[] = []): string[] {
  const found = explicit.map((p) => path.join(root, p)).filter((p) => fs.existsSync(p));
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full, depth + 1);
      } else if (/^TEST-.*\.xml$/.test(entry.name) || /junit.*\.xml$/i.test(entry.name)) {
        found.push(full);
      }
    }
  };
  walk(root, 0);
  return Array.from(new Set(found));
}

const attr = (s: string, key: string) => s.match(new RegExp(`\\b${key}="([^"]*)"`))?.[1] ?? '';

export function parseJUnitXml(xml: string): TestCaseResult[] {
  const out: TestCaseResult[] = [];
  const re = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const body = m[2] || '';
    const classname = attr(attrs, 'classname');
    const name = attr(attrs, 'name');
    let status: TestStatus = 'passed';
    let message: string | undefined;
    const failure = body.match(/<(failure|error)\b([^>]*)/);
    if (failure) {
      status = failure[1] === 'error' ? 'error' : 'failed';
      message = attr(failure[2], 'message') || undefined;
    } else if (/<skipped\b/.test(body)) {
      status = 'skipped';
    }
    out.push({ id: `${classname}#${name}`, classname, name, status, timeSec: Number(attr(attrs, 'time')) || 0, message });
  }
  return out;
}

async function runPhase(
  dir: string,
  buildCommand: string | undefined,
  testCommand: string,
  reportPaths: string[],
  timeoutMs: number
): Promise<TestPhaseResult> {
  const build = buildCommand ? await runCommand(buildCommand, { cwd: dir, timeoutMs }) : undefined;
  const test = build && build.exitCode !== 0 ? undefined : await runCommand(testCommand, { cwd: dir, timeoutMs });
  const reportsFound = findJUnitReports(dir, reportPaths);
  const byId = new Map<string, TestCaseResult>();
  reportsFound.forEach((f) => parseJUnitXml(fs.readFileSync(f, 'utf8')).forEach((t) => byId.set(t.id, t)));
  const tests = Array.from(byId.values());
  const counts = { passed: 0, failed: 0, error: 0, skipped: 0 } as Record<TestStatus, number>;
  tests.forEach((t) => counts[t.status]++);
  return { build, test, reportsFound: reportsFound.map((r) => path.relative(dir, r)), tests, counts };
}

export interface RepoTestVerification {
  executedAt: string;
  buildCommand?: string;
  testCommand: string;
  before: TestPhaseResult;
  after: TestPhaseResult;
  compiledAfter: boolean | null;
  regressions: { id: string; before: TestStatus; after: TestStatus | 'missing'; message?: string }[];
  fixedTests: string[];
  newTests: string[];
  verdict: 'NO_REGRESSIONS' | 'REGRESSIONS_DETECTED' | 'BUILD_FAILED_AFTER' | 'NO_TEST_REPORTS';
}

/** Runs the repository's own build/test commands on the original and on the patched checkout. */
export async function verifyRepoWithTests(params: {
  repoUrl: string;
  branch?: string;
  githubToken?: string;
  files: PatchFile[];
  buildCommand?: string;
  testCommand: string;
  junitReportPaths?: string[];
  timeoutMs?: number;
}): Promise<RepoTestVerification> {
  const timeoutMs = params.timeoutMs ?? 20 * 60_000;
  const before = await prepareWorkspace({ ...params, files: [], label: 'before' });
  const after = await prepareWorkspace({ ...params, label: 'after' });
  try {
    const [b, a] = [
      await runPhase(before.dir, params.buildCommand, params.testCommand, params.junitReportPaths || [], timeoutMs),
      await runPhase(after.dir, params.buildCommand, params.testCommand, params.junitReportPaths || [], timeoutMs),
    ];
    const afterById = new Map(a.tests.map((t) => [t.id, t]));
    const beforeById = new Map(b.tests.map((t) => [t.id, t]));
    const regressions = b.tests
      .filter((t) => t.status === 'passed')
      .map((t) => ({ t, after: afterById.get(t.id) }))
      .filter(({ after }) => !after || after.status === 'failed' || after.status === 'error')
      .map(({ t, after }) => ({ id: t.id, before: t.status, after: after?.status ?? ('missing' as const), message: after?.message }));
    const fixedTests = b.tests
      .filter((t) => (t.status === 'failed' || t.status === 'error') && afterById.get(t.id)?.status === 'passed')
      .map((t) => t.id);
    const newTests = a.tests.filter((t) => !beforeById.has(t.id)).map((t) => t.id);
    const compiledAfter = a.build ? a.build.exitCode === 0 : null;
    const verdict: RepoTestVerification['verdict'] =
      a.build && a.build.exitCode !== 0
        ? 'BUILD_FAILED_AFTER'
        : b.tests.length === 0
        ? 'NO_TEST_REPORTS'
        : regressions.length
        ? 'REGRESSIONS_DETECTED'
        : 'NO_REGRESSIONS';
    return {
      executedAt: new Date().toISOString(),
      buildCommand: params.buildCommand,
      testCommand: params.testCommand,
      before: b,
      after: a,
      compiledAfter,
      regressions,
      fixedTests,
      newTests,
      verdict,
    };
  } finally {
    before.cleanup();
    after.cleanup();
  }
}
