/**
 * Defects4J client. Every result comes from a real `defects4j checkout / compile / test` run executed
 * by server.ts (see server/defects4j.ts). There are no pre-written test outcomes in this file.
 */
import {
  Defects4JInfo,
  Defects4JVerification,
  JavacError,
  QualityAttributesBenchmark,
  RepoTestVerification,
} from '../types';

async function post<T>(url: string, body: unknown): Promise<T> {
  const resp = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
  if (!resp.ok || data?.error) throw new Error(data?.error || `HTTP ${resp.status}`);
  return data as T;
}

export async function listDefects4JProjects(): Promise<string[]> {
  const resp = await fetch('/api/defects4j/projects');
  return (await resp.json()).projects;
}

/** GitHub repository (owner/name, lower case) -> Defects4J project id. */
const DEFECTS4J_REPOS: Record<string, string> = {
  'apache/commons-lang': 'Lang',
  'apache/commons-math': 'Math',
  'apache/commons-cli': 'Cli',
  'apache/commons-codec': 'Codec',
  'apache/commons-collections': 'Collections',
  'apache/commons-compress': 'Compress',
  'apache/commons-csv': 'Csv',
  'apache/commons-jxpath': 'JxPath',
  'google/gson': 'Gson',
  'google/closure-compiler': 'Closure',
  'fasterxml/jackson-core': 'JacksonCore',
  'fasterxml/jackson-databind': 'JacksonDatabind',
  'fasterxml/jackson-dataformat-xml': 'JacksonXml',
  'jhy/jsoup': 'Jsoup',
  'mockito/mockito': 'Mockito',
  'jodaorg/joda-time': 'Time',
  'jfree/jfreechart': 'Chart',
};

export const defects4jProjectForRepo = (owner: string, name: string): string | null =>
  DEFECTS4J_REPOS[`${owner}/${name}`.toLowerCase()] ?? null;

export interface Defects4JSource {
  project: string;
  bugId: number;
  version: 'b' | 'f';
  sourceDir: string | null;
  modifiedClasses: string[];
  triggerTests: string[];
  javaFilesInCheckout: number;
  files: { path: string; content: string }[];
  missing: string[];
  /** Files returned only because of `allSources` (in the checkout, not in the requested paths). */
  checkoutOnly: string[];
}

export function fetchDefects4JSource(project: string, bugId: number, version: 'b' | 'f', paths: string[], allSources = false): Promise<Defects4JSource> {
  return post('/api/defects4j/source', { project, bugId, version, paths, allSources });
}

export function fetchDefects4JInfo(project: string, bugId: number, version: 'b' | 'f' = 'f'): Promise<Defects4JInfo> {
  return post('/api/defects4j/info', { project, bugId, version });
}

export function runDefects4JVerification(params: {
  project: string;
  bugId: number;
  version: 'b' | 'f';
  files: { path: string; content: string }[];
  runCoverage?: boolean;
  runMutation?: boolean;
}): Promise<Defects4JVerification> {
  return post('/api/defects4j/verify', params);
}

/** Compile-only check (fresh checkout, patched files, full rebuild, no tests) with parsed javac errors. */
export function compileDefects4J(params: {
  project: string;
  bugId: number;
  version: 'b' | 'f';
  files: { path: string; content: string }[];
}): Promise<{ compiled: boolean; errors: JavacError[]; durationMs: number }> {
  return post('/api/defects4j/compile', params);
}

export function runRepoTestVerification(params: {
  repoUrl: string;
  branch?: string;
  githubToken?: string;
  files: { path: string; content: string }[];
  buildCommand?: string;
  testCommand: string;
  junitReportPaths?: string[];
}): Promise<RepoTestVerification> {
  return post('/api/verify/repo-tests', params);
}

const ratio = (a: number, b: number) => (b > 0 ? Number((a / b).toFixed(4)) : null);

/**
 * Confusion matrix over real test outcomes (before vs after the refactoring):
 * TP = failing -> passing, TN = passing -> passing, FP = passing -> failing (regression), FN = failing -> failing.
 * Pass `allTests` = every test id that was executed before the change.
 */
export function benchmarkFromTestOutcomes(input: {
  allTestsBefore: string[];
  failingBefore: string[];
  failingAfter: string[];
  missingAfter?: string[];
  mutationScorePct?: number | null;
  coveragePct?: number | null;
  cyclomaticReductionPct?: number | null;
  technicalDebtMinutesSaved?: number | null;
  provenance: string[];
}): QualityAttributesBenchmark {
  const failB = new Set(input.failingBefore);
  const failA = new Set([...input.failingAfter, ...(input.missingAfter || [])]);
  let tp = 0, tn = 0, fp = 0, fn = 0;
  input.allTestsBefore.forEach((t) => {
    const before = failB.has(t);
    const after = failA.has(t);
    if (before && !after) tp++;
    else if (!before && !after) tn++;
    else if (!before && after) fp++;
    else fn++;
  });
  const total = tp + tn + fp + fn;
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  return {
    provenance: input.provenance,
    totalTestCases: total || null,
    truePositives: total ? tp : null,
    trueNegatives: total ? tn : null,
    falsePositives: total ? fp : null,
    falseNegatives: total ? fn : null,
    accuracy: ratio(tp + tn, total),
    precision,
    recall,
    specificity: ratio(tn, tn + fp),
    f1Score: precision !== null && recall !== null && precision + recall > 0 ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4)) : null,
    mutationScorePct: input.mutationScorePct ?? null,
    coveragePct: input.coveragePct ?? null,
    behavioralEquivalenceScore: tn + fp > 0 ? Number(((tn / (tn + fp)) * 100).toFixed(2)) : null,
    preFixDefectsCount: total ? failB.size : null,
    postFixDefectsCount: total ? input.failingAfter.length : null,
    defectFixRatePct: failB.size > 0 ? Math.round((tp / failB.size) * 100) : null,
    cyclomaticReductionPct: input.cyclomaticReductionPct ?? null,
    technicalDebtMinutesSaved: input.technicalDebtMinutesSaved ?? null,
  };
}

export function emptyBenchmark(provenance: string[], extra: Partial<QualityAttributesBenchmark> = {}): QualityAttributesBenchmark {
  return {
    provenance,
    totalTestCases: null,
    truePositives: null,
    trueNegatives: null,
    falsePositives: null,
    falseNegatives: null,
    accuracy: null,
    precision: null,
    recall: null,
    specificity: null,
    f1Score: null,
    mutationScorePct: null,
    coveragePct: null,
    behavioralEquivalenceScore: null,
    preFixDefectsCount: null,
    postFixDefectsCount: null,
    defectFixRatePct: null,
    cyclomaticReductionPct: null,
    technicalDebtMinutesSaved: null,
    ...extra,
  };
}

/**
 * Defects4J only reports failing tests, so the full test list is not known; the confusion matrix is
 * restricted to the union of tests that failed before or after (TN cannot be counted).
 */
export function benchmarkFromDefects4J(v: Defects4JVerification, measured: { cyclomaticReductionPct?: number | null; technicalDebtMinutesSaved?: number | null } = {}): QualityAttributesBenchmark {
  const universe = Array.from(new Set([...v.failingBefore, ...v.failingAfter]));
  const b = benchmarkFromTestOutcomes({
    allTestsBefore: universe,
    failingBefore: v.failingBefore,
    failingAfter: v.failingAfter,
    mutationScorePct: v.mutationAfter?.mutationScorePct ?? null,
    coveragePct: v.coverageAfter?.lineCoveragePct ?? null,
    ...measured,
    provenance: [
      `Defects4J ${v.project}-${v.bugId}${v.version} executed ${v.executedAt}`,
      'TN not observable (Defects4J lists failing tests only); accuracy/specificity computed over failing-test union',
    ],
  });
  return b;
}

export function benchmarkFromRepoTests(v: RepoTestVerification, measured: { cyclomaticReductionPct?: number | null; technicalDebtMinutesSaved?: number | null } = {}): QualityAttributesBenchmark {
  const failing = (tests: { id: string; status: string }[]) => tests.filter((t) => t.status === 'failed' || t.status === 'error').map((t) => t.id);
  const afterIds = new Set(v.after.tests.map((t) => t.id));
  const executedBefore = v.before.tests.filter((t) => t.status !== 'skipped').map((t) => t.id);
  return benchmarkFromTestOutcomes({
    allTestsBefore: executedBefore,
    failingBefore: failing(v.before.tests),
    failingAfter: failing(v.after.tests),
    missingAfter: executedBefore.filter((id) => !afterIds.has(id)),
    ...measured,
    provenance: [`Repository test command "${v.testCommand}" executed ${v.executedAt} (JUnit reports: ${v.before.reportsFound.length} before / ${v.after.reportsFound.length} after)`],
  });
}
