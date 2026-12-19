import fs from 'fs';
import path from 'path';
import { CommandResult, PatchFile, prepareWorkspace, runCommand } from './workspace';

export const SONAR_METRICS = [
  'code_smells',
  'bugs',
  'vulnerabilities',
  'sqale_index',
  'sqale_rating',
  'sqale_debt_ratio',
  'reliability_rating',
  'security_rating',
  'cognitive_complexity',
  'complexity',
  'ncloc',
  'duplicated_lines_density',
];

export interface SonarAnalysis {
  projectKey: string;
  analyzedAt: string;
  scanner: CommandResult;
  ceTaskId: string;
  measures: Record<string, number | null>;
  issues: {
    key: string;
    rule: string;
    severity: string;
    type: string;
    message: string;
    component: string;
    line: number;
    effort?: string;
    debt?: string;
  }[];
  issuesByRule: Record<string, number>;
}

function authHeaders(token?: string): Record<string, string> {
  return token ? { Authorization: `Basic ${Buffer.from(`${token}:`).toString('base64')}` } : {};
}

async function sqGet(base: string, token: string | undefined, apiPath: string): Promise<any> {
  const resp = await fetch(`${base}${apiPath}`, { headers: authHeaders(token) });
  if (!resp.ok) throw new Error(`SonarQube ${apiPath} -> HTTP ${resp.status}`);
  return resp.json();
}

async function waitForCeTask(base: string, token: string | undefined, taskId: string, timeoutMs = 10 * 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const data = await sqGet(base, token, `/api/ce/task?id=${encodeURIComponent(taskId)}`);
    const status = data?.task?.status;
    if (status === 'SUCCESS') return;
    if (status === 'FAILED' || status === 'CANCELED') throw new Error(`SonarQube background task ${status}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error('Timed out waiting for SonarQube background task');
}

export async function fetchProjectResults(base: string, token: string | undefined, projectKey: string) {
  const issues: SonarAnalysis['issues'] = [];
  for (let page = 1; page <= 20; page++) {
    const data = await sqGet(
      base,
      token,
      `/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&types=CODE_SMELL,BUG,VULNERABILITY&resolved=false&ps=500&p=${page}`
    );
    (data.issues || []).forEach((i: any) =>
      issues.push({
        key: i.key,
        rule: i.rule,
        severity: i.severity,
        type: i.type,
        message: i.message,
        component: String(i.component || '').replace(`${projectKey}:`, ''),
        line: i.line ?? i.textRange?.startLine ?? 0,
        effort: i.effort,
        debt: i.debt,
      })
    );
    if (page * 500 >= (data.paging?.total ?? data.total ?? 0)) break;
  }
  const m = await sqGet(
    base,
    token,
    `/api/measures/component?component=${encodeURIComponent(projectKey)}&metricKeys=${SONAR_METRICS.join(',')}`
  );
  const measures: Record<string, number | null> = Object.fromEntries(SONAR_METRICS.map((k) => [k, null]));
  (m.component?.measures || []).forEach((x: any) => (measures[x.metric] = x.value !== undefined ? Number(x.value) : null));
  const issuesByRule: Record<string, number> = {};
  issues.forEach((i) => (issuesByRule[i.rule] = (issuesByRule[i.rule] || 0) + 1));
  return { issues, measures, issuesByRule };
}

/** Clones the repo, applies optional patches, runs sonar-scanner and reads results back from the server. */
export async function runSonarAnalysis(params: {
  sqUrl: string;
  sqToken?: string;
  projectKey: string;
  repoUrl: string;
  branch?: string;
  githubToken?: string;
  files?: PatchFile[];
  /** Analyse exactly these files instead of a fresh clone (Defects4J mode). */
  baseFiles?: PatchFile[];
  label: string;
}): Promise<SonarAnalysis> {
  const base = params.sqUrl.replace(/\/$/, '');
  const ws = await prepareWorkspace({ ...params, label: `sonar-${params.label}` });
  try {
    const emptyBin = path.join(ws.dir, '.metarefactor-empty-bin');
    fs.mkdirSync(emptyBin, { recursive: true });
    const scannerBin = process.env.SONAR_SCANNER_BIN || 'sonar-scanner';
    const args = [
      `-Dsonar.projectKey=${params.projectKey}`,
      `-Dsonar.projectName=${params.projectKey}`,
      `-Dsonar.host.url=${base}`,
      `-Dsonar.sources=.`,
      `-Dsonar.java.binaries=.metarefactor-empty-bin`,
      `-Dsonar.exclusions=**/node_modules/**,**/.git/**,**/target/**,**/build/**,**/dist/**`,
      `-Dsonar.scm.disabled=true`,
    ];
    const scanner = await runCommand(`"${scannerBin}" ${args.map((a) => `"${a}"`).join(' ')}`, {
      cwd: ws.dir,
      env: { SONAR_TOKEN: params.sqToken },
      timeoutMs: 30 * 60_000,
      redact: [params.sqToken || ''],
    });
    if (scanner.exitCode !== 0) {
      throw new Error(`sonar-scanner failed (exit ${scanner.exitCode}): ${scanner.stdoutTail.slice(-1500)} ${scanner.stderrTail.slice(-800)}`);
    }
    const reportFile = path.join(ws.dir, '.scannerwork', 'report-task.txt');
    const report = fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8') : '';
    const ceTaskId = report.match(/^ceTaskId=(.+)$/m)?.[1]?.trim();
    if (!ceTaskId) throw new Error('sonar-scanner did not produce .scannerwork/report-task.txt');
    await waitForCeTask(base, params.sqToken, ceTaskId);
    const results = await fetchProjectResults(base, params.sqToken, params.projectKey);
    return { projectKey: params.projectKey, analyzedAt: new Date().toISOString(), scanner, ceTaskId, ...results };
  } finally {
    ws.cleanup();
  }
}

/** Reads the analysis made earlier in the same pipeline run (its date/task id come from that run's response;
 * /api/components/show would need Browse permission, which global analysis tokens do not have). */
async function readExistingAnalysis(base: string, token: string | undefined, projectKey: string, prev: { analyzedAt: string; ceTaskId?: string }): Promise<SonarAnalysis> {
  const results = await fetchProjectResults(base, token, projectKey);
  const scanner: CommandResult = { command: '(reused analysis from pipeline stage 2)', exitCode: 0, stdoutTail: '', stderrTail: '', durationMs: 0, timedOut: false };
  return { projectKey, analyzedAt: prev.analyzedAt, scanner, ceTaskId: prev.ceTaskId || '', ...results };
}

/**
 * Reads the latest analysis of an existing project without scanning (read-only): lets a new experiment start from
 * exactly the same SonarQube issues (same issue keys -> same smell ids -> same optimizer input) as an earlier one,
 * without touching that experiment's projects.
 */
export async function readSonarProject(sqUrl: string, token: string | undefined, projectKey: string): Promise<SonarAnalysis> {
  const base = sqUrl.replace(/\/$/, '');
  const last = await sqGet(base, token, `/api/project_analyses/search?project=${encodeURIComponent(projectKey)}&ps=1`).catch(() => null);
  const analyzedAt = last?.analyses?.[0]?.date;
  if (!analyzedAt) throw new Error(`SonarQube project ${projectKey} has no analysis to reuse`);
  const results = await fetchProjectResults(base, token, projectKey);
  const scanner: CommandResult = { command: `(read-only: existing analysis of ${projectKey} from ${analyzedAt})`, exitCode: 0, stdoutTail: '', stderrTail: '', durationMs: 0, timedOut: false };
  return { projectKey, analyzedAt, scanner, ceTaskId: '', ...results };
}

export async function compareSonarBeforeAfter(params: {
  sqUrl: string;
  sqToken?: string;
  projectKeyBase: string;
  /** After-scans go to <afterProjectKeyBase>-after[-suffix] (default: projectKeyBase), e.g. when the before-scan is read from another experiment. */
  afterProjectKeyBase?: string;
  repoUrl: string;
  branch?: string;
  githubToken?: string;
  files: PatchFile[];
  baseFiles?: PatchFile[];
  /** The unmodified source was already scanned into <base>-before (pipeline stage 2): read it instead of re-scanning. */
  reuseBefore?: { analyzedAt: string; ceTaskId?: string } | null;
  /** Separate after-project per compared LLM model: <base>-after-<suffix>. */
  afterKeySuffix?: string;
}) {
  const beforeKey = `${params.projectKeyBase}-before`;
  const before: SonarAnalysis = params.reuseBefore?.analyzedAt
    ? await readExistingAnalysis(params.sqUrl.replace(/\/$/, ''), params.sqToken, beforeKey, params.reuseBefore)
    : await runSonarAnalysis({ ...params, projectKey: beforeKey, files: [], label: 'before' });
  const suffix = params.afterKeySuffix?.replace(/[^A-Za-z0-9_.-]+/g, '_');
  const after = await runSonarAnalysis({ ...params, projectKey: `${params.afterProjectKeyBase || params.projectKeyBase}-after${suffix ? `-${suffix}` : ''}`, label: 'after' });
  const delta: Record<string, number | null> = {};
  for (const k of SONAR_METRICS) {
    const b = before.measures[k];
    const a = after.measures[k];
    delta[k] = b !== null && a !== null ? a - b : null;
  }
  const rules = new Set([...Object.keys(before.issuesByRule), ...Object.keys(after.issuesByRule)]);
  const rulesBreakdown = Array.from(rules).map((rule) => ({
    rule,
    before: before.issuesByRule[rule] || 0,
    after: after.issuesByRule[rule] || 0,
  }));
  return { before, after, delta, rulesBreakdown };
}
