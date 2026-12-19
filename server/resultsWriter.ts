/**
 * Writes one finished Import-GitHub pipeline run to ./results/<date>_<time>_<owner-repo>_<run type>_vNNN/.
 * Folders are never overwritten: the version is 1 + the highest existing version for the same repo + run type.
 * Only measured values are reported; anything missing is written as "not measured" (markdown) or an empty cell (CSV).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { RepoPipelineResult, OptimizerBenchmarkEntry, SmellOutcome } from '../src/types';
import { unifiedDiff } from '../src/lib/lineDiff';
import { barChart, boxPlot, groupedBarChart, xyChart } from './svgCharts';

export const RESULTS_DIR = process.env.RESULTS_DIR || path.join(process.cwd(), 'results');
const RESULTS_SCHEMA = 1;
const RUN_MODES = ['smoke', 'quick', 'full'];

export interface SaveRunRequest {
  result: RepoPipelineResult;
  runMode?: string;
  preset?: Record<string, unknown>;
  /** Short folder name instead of <date>_<repo>_<type>_vNNN (experiment cells: keeps paths under Windows' 260-char limit). */
  runFolder?: string;
}

const NM = 'not measured';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nm = (v: unknown, digits?: number, suffix = '') =>
  v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))
    ? NM
    : typeof v === 'number' && digits !== undefined
      ? `${v.toFixed(digits)}${suffix}`
      : `${v}${suffix}`;
const pv = (p: number | null | undefined) => (isNum(p) ? (p < 0.001 ? '< 0.001' : p.toFixed(4)) : 'n/a');
const slug = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'repo';
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const stampOf = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
const mdCell = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const mdTable = (head: string[], rows: unknown[][]) =>
  rows.length
    ? `| ${head.map(mdCell).join(' | ')} |\n| ${head.map(() => ':--').join(' | ')} |\n${rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`).join('\n')}\n`
    : '_No data in this run._\n';
const csvCell = (v: unknown) => {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';

function packageVersion(): string {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
}

function nextVersion(root: string, repo: string, mode: string): number {
  const re = new RegExp(`^\\d{4}-\\d{2}-\\d{2}_\\d{2}-\\d{2}-\\d{2}_${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_${mode}_v(\\d+)$`);
  const versions = fs.existsSync(root) ? fs.readdirSync(root).map((d) => re.exec(d)?.[1]).filter(Boolean).map(Number) : [];
  return versions.length ? Math.max(...versions) + 1 : 1;
}

/** Facts extracted from the measured results of this run (no estimates). */
function findings(r: RepoPipelineResult, mode: string): string[] {
  const out: string[] = [];
  const comp = r.multiOptimizerComparison;
  const runs = comp?.experiment?.runs;
  if (mode === 'smoke') out.push('**Smoke run**: a functional check of every stage with a small budget. Optimizer rankings and p-values are not meaningful at this size.');
  else if (isNum(runs) && runs < 30) out.push(`**${mode} run with ${runs} runs per optimizer**: statistics are indicative only (thesis conclusions need ≥ 30 independent runs).`);

  const src = r.smellSources;
  out.push(
    `Smells fed to the optimizers: **${r.initialTotalSmells}**${src ? ` (${src.heuristic} heuristic AST + ${src.sonarqube} SonarQube)` : ''} in ${r.totalFilesProcessed} files, ` +
      `${r.initialTotalDebtMinutes} min estimated remediation effort. Source: ${r.sourceOrigin ?? 'GitHub'}.`
  );
  const byRule = new Map<string, number>();
  r.refactoredFiles.forEach((f) => f.smells.forEach((s) => byRule.set(s.name, (byRule.get(s.name) || 0) + 1)));
  const top = [...byRule.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (top.length) out.push(`Most frequent smells: ${top.map(([n, c]) => `${n} (${c})`).join(', ')}.`);

  if (r.selection && r.selection.strategy !== 'optimizer') {
    out.push(`**Baseline condition "${r.selection.strategy}"**: LLM fixes = ${r.selection.note}. The optimizer is not used to choose the fixes in this run.`);
  } else {
    out.push(
      `LLM fixes were chosen by **${r.optimizerUsed?.algorithm ?? 'unknown'}** (${r.optimizerSelection === 'benchmark-best' ? 'benchmark winner' : 'selected optimizer'}); ` +
        `its run(s) evaluated ${r.optunaTotalTrials} plans; round 1 returned ${r.paretoFrontierCount} Pareto-optimal plans.`
    );
  }
  const cl = r.closedLoop;
  if (cl) {
    const last = cl.rounds[cl.rounds.length - 1];
    out.push(
      `**Closed loop**: ${cl.roundsRun} of at most ${cl.maxRounds} rounds (stopped: ${cl.stopReason}); ${cl.rounds.filter((x) => x.accepted).length} round(s) kept their change. ` +
        `Original smells removed: ${cl.rounds.map((x) => x.originalSmellsRemoved).join(' → ')}; smells remaining: ${cl.rounds.map((x) => x.smellsRemaining).join(' → ')}` +
        `${last ? `; ${last.filesChangedTotal} files changed in the kept state` : ''}.`
    );
  }

  if (comp) {
    const best = comp.entries.find((e) => e.algorithm === comp.bestAlgorithm);
    const fastest = comp.entries.find((e) => e.algorithm === comp.fastestAlgorithm);
    const sig = comp.entries.filter((e) => isNum(e.wilcoxonPValue) && e.wilcoxonPValue < 0.05 && isNum(e.a12EffectSize) && e.a12EffectSize > 0.5);
    out.push(
      `Benchmark (${comp.entries.length} optimizers × ${runs ?? '?'} runs × ${comp.experiment?.budget ?? '?'} evaluations): highest median hypervolume ` +
        `**${best?.algorithmName ?? comp.bestAlgorithm}** (HV ${nm(best?.hypervolume, 4)}); fastest ${fastest?.algorithmName ?? comp.fastestAlgorithm} ` +
        `(${nm(fastest?.executionTimeMs, 0, ' ms')} median). Kruskal-Wallis p = ${pv(comp.experiment?.kruskalWallisP)}.`
    );
    out.push(comp.academicTradeoffRecommendation?.statisticalVerdict || `${sig.length} of ${comp.entries.length} optimizers beat the greedy baseline on HV with Holm-adjusted p < 0.05.`);
  } else out.push('Multi-optimizer benchmark: not run in this pipeline.');

  const ab = r.ablationStudy;
  if (ab?.models?.length) {
    out.push(`Ablation (M0–M5): best variant ${ab.fullModelWinner}.`);
    ab.keyFindings.slice(0, 3).forEach((k) => out.push(`Ablation: ${k}`));
  }

  const attempted = r.refactoredFiles.filter((f) => f.status === 'REFACTORED' || (f.status === 'SKIPPED' && f.refactorError));
  const limited = r.refactoredFiles.filter((f) => f.status === 'SKIPPED' && !f.refactorError).length;
  if (!attempted.length && !limited && r.initialTotalSmells) {
    out.push(
      `**The knee plan of ${r.optimizerUsed?.algorithm ?? 'the optimizer'} approved 0 fixes**, so no file was sent to the LLM and the behavioural ` +
        'verification and SonarQube after-scan had nothing to check. Re-run with more evaluations, another optimizer, or "LLM fixes: benchmark winner".'
    );
  }
  out.push(
    `LLM (${r.llmProviderUsed ?? '?'}${r.ollamaModelUsed || r.llmModelUsed ? ` ${r.ollamaModelUsed || r.llmModelUsed}` : ''}): ${r.filesRefactoredCount} of ${attempted.length} files sent to the model were changed` +
      `${limited ? `; ${limited} files with approved fixes were not sent (run-type limit)` : ''}.`
  );
  out.push(
    `Re-analysis of the refactored code: ${r.remediatedSmellsCount} heuristic smells no longer detected, ${r.remediatedDebtMinutes} min remediation removed, ` +
      `branch complexity (sum over refactored files) changed by ${r.overallComplexityReductionPct}%.`
  );

  const sq = r.sonarComparison;
  if (sq) {
    const m = (k: string) => `${nm(sq.before.measures[k], 0)} → ${nm(sq.after.measures[k], 0)}`;
    out.push(`SonarQube before/after: code smells ${m('code_smells')}, technical debt (sqale_index, min) ${m('sqale_index')}, bugs ${m('bugs')}, vulnerabilities ${m('vulnerabilities')}.`);
    const improved = sq.rulesBreakdown.filter((x) => x.after < x.before).sort((a, b) => b.before - b.after - (a.before - a.after)).slice(0, 3);
    if (improved.length) out.push(`SonarQube rules reduced most: ${improved.map((x) => `${x.rule} (${x.before} → ${x.after})`).join(', ')}.`);
  }
  const d4j = r.defects4jVerification;
  if (d4j) {
    out.push(
      `Defects4J ${d4j.project}-${d4j.bugId}${d4j.version}: **${d4j.verdict}**; compiled ${d4j.compiledBefore}/${d4j.compiledAfter} (before/after), ` +
        `failing tests ${d4j.failingBefore.length} → ${d4j.failingAfter.length}, regressions ${d4j.regressions.length}` +
        (d4j.coverageAfter ? `, line coverage ${nm(d4j.coverageBefore?.lineCoveragePct, 1, '%')} → ${nm(d4j.coverageAfter.lineCoveragePct, 1, '%')}` : '') +
        (d4j.mutationAfter ? `, mutation score ${nm(d4j.mutationBefore?.mutationScorePct, 1, '%')} → ${nm(d4j.mutationAfter.mutationScorePct, 1, '%')}` : '') +
        '.'
    );
  }
  const tv = r.testVerification;
  if (tv) out.push(`Repository tests: **${tv.verdict}**, ${tv.regressions.length} regressions, ${tv.fixedTests.length} tests fixed.`);
  const cmp = r.conditionComparison;
  if (cmp) {
    const ok = cmp.runs.filter((x) => x.metrics);
    const byCond = [...new Set(ok.map((x) => x.strategy))].map((c) => {
      const vals = ok.filter((x) => x.strategy === c).map((x) => x.metrics!.smellsRemoved);
      return `${c === 'optimizer' ? 'method' : c} ${vals.join('/')}`;
    });
    const sig = (cmp.stats || []).filter((s) => s.metric === 'smellsRemoved' && !s.isReference && isNum(s.pHolm) && s.pHolm < 0.05);
    out.push(
      `**Method vs baselines** (${cmp.seeds.length} seed(s) per condition, same code and LLM): original smells removed ${byCond.join('; ')}. ` +
        (cmp.stats
          ? cmp.seeds.length < 6
            ? `${cmp.seeds.length} seed pairs cannot reach p < 0.05 with a Wilcoxon test (minimum p ${(2 / 2 ** cmp.seeds.length).toFixed(3)}): descriptive comparison only.`
            : sig.length
              ? `Significant differences vs the method (Holm p < 0.05): ${sig.map((s) => `${s.condition} (A12 ${nm(s.a12VsReference, 2)})`).join(', ')}.`
              : 'No baseline differs significantly from the method on smells removed (Holm-adjusted).'
          : 'One run per condition: no significance test.') +
        (cmp.runs.some((x) => x.error) ? ` ${cmp.runs.filter((x) => x.error).length} comparison run(s) failed (see the table).` : '')
    );
  }
  const cc = r.changedCodeCoverage;
  if (cc?.length) {
    const exe = cc.reduce((a, c) => a + c.changedExecutable, 0);
    const cov = cc.reduce((a, c) => a + c.changedCovered, 0);
    out.push(
      `Test coverage of the changed code (Defects4J, patched classes instrumented): ${cov} of ${exe} executable changed lines covered` +
        `${exe ? ` (${((100 * cov) / exe).toFixed(1)}%)` : ''} across ${cc.length} file(s); uncovered changed lines are not protected by the "no regressions" verdict.`
    );
  }
  const so = r.smellOutcomes || [];
  if (so.length) {
    const broke = so.filter((o) => o.broke);
    const mean = (xs: SmellOutcome[]) => (xs.length ? (xs.reduce((a, o) => a + o.predictedRisk, 0) / xs.length).toFixed(3) : NM);
    out.push(
      `Measured smell outcomes: ${so.length} attempted fixes, ${so.filter((o) => o.removed).length} removed, ${broke.length} broke the build/tests; ` +
        `mean predicted risk ${mean(broke)} (broke) vs ${mean(so.filter((o) => !o.broke))} (did not break). Pool outcomes over runs with scripts/calibrate_risk.ts.`
    );
  }
  if (r.compileRepair) {
    out.push(
      `Compile repair (javac errors sent back to the model, real full rebuild each time): ${repairText(r.compileRepair)}.` +
        (r.compileRepair.filesReverted.length ? ` Reverted: ${r.compileRepair.filesReverted.map((x) => `${x.path.split('/').pop()} (${x.reason})`).join('; ')}.` : '')
    );
  }
  const mc = r.modelComparison;
  if (mc) {
    out.push(
      mc.bestModel
        ? `**Best LLM model: ${mc.bestModel}** of ${mc.entries.length} compared on the same fixes (` +
            mc.entries.map((e) => `${e.rank}. ${e.model}: ${e.verdict ?? (e.filesChanged ? 'not verified' : 'no change')}, ${e.smellsRemediated} smells`).join('; ') +
            '). The results above are the best model\'s.'
        : `**No best LLM model**: none of the ${mc.entries.length} compared models produced a change that passed verification (` +
            mc.entries.map((e) => `${e.model}: ${e.verdict ?? (e.filesChanged ? 'not verified' : 'no change')}`).join('; ') + ').'
    );
  }
  const usages = mc ? mc.entries.map((e) => e.tokenUsage).filter(Boolean) : r.tokenUsage ? [r.tokenUsage] : [];
  const truncations = usages.reduce((a, u) => a + (u!.contextSkips.length || 0), 0);
  if (usages.length) {
    out.push(
      `Token budget: every prompt was sized to its model's usable context (${usages.map((u) => `${u!.model} ≤ ${u!.maxNumCtx}/${u!.maxUsableContext}`).join(', ')}); ` +
        `${truncations ? `${truncations} prompt(s) did not fit and were skipped (listed in tables/llm_token_usage.csv)` : 'no prompt was skipped or truncated'}.`
    );
  }
  out.push(`Pipeline duration: ${(r.durationMs / 60000).toFixed(1)} min. Not measured in this run: ${r.notMeasured.length} item(s) (listed below).`);
  return out;
}

/** e.g. "2/2 attempts, javac errors 5 → 1 → 0, repaired 1, reverted 0, compiles" */
export const repairText = (c: RepoPipelineResult['compileRepair'] | null | undefined) =>
  c
    ? `${c.attemptsUsed}/${c.maxAttempts} attempts, javac errors ${c.errorsPerCompile.join(' → ') || '—'}, repaired ${c.filesRepaired.length}, ` +
      `reverted ${c.filesReverted.length}, ${c.compiledInTheEnd === null ? 'no file kept' : c.compiledInTheEnd ? 'compiles' : 'still does not compile'}`
    : NM;

export const SMELL_OUTCOME_HEAD = [
  'repository', 'subject', 'condition', 'run_seed', 'round', 'model', 'smell_id', 'file', 'rule', 'name', 'category', 'severity',
  'analyzer_risk', 'fan_in_norm', 'complexity_norm', 'severity_ordinal', 'is_sonar', 'is_class_level', 'debt_minutes_log',
  'predicted_risk', 'risk_used', 'outcome', 'broke', 'removed', 'shared_blame',
];

/** Same metrics as src/lib/conditionComparison.ts RUN_METRICS (server bundle stays free of client pipeline code). */
const COND_METRICS: { key: string; label: string; higherIsBetter: boolean }[] = [
  { key: 'smellsRemoved', label: 'Original smells removed', higherIsBetter: true },
  { key: 'debtRemovedMin', label: 'Heuristic remediation min removed', higherIsBetter: true },
  { key: 'filesChanged', label: 'Files changed (kept)', higherIsBetter: true },
  { key: 'removalRate', label: 'Removal rate of attempted fixes', higherIsBetter: true },
  { key: 'breakRate', label: 'Break rate of attempted fixes', higherIsBetter: false },
  { key: 'verifiedNoRegression', label: 'Verified without regressions (0/1)', higherIsBetter: true },
  { key: 'changedLineCoveragePct', label: 'Coverage of changed lines (%)', higherIsBetter: true },
  { key: 'sonarSmellsDelta', label: 'SonarQube code_smells Δ', higherIsBetter: false },
  { key: 'sonarDebtDeltaMin', label: 'SonarQube debt Δ (min)', higherIsBetter: false },
  { key: 'durationMin', label: 'Wall-clock minutes', higherIsBetter: false },
];

/** One row per measured fix outcome (pooled across runs by scripts/calibrate_risk.ts). */
function smellOutcomesCsv(rows: { o: SmellOutcome; condition: string; seed?: number }[], r: RepoPipelineResult): string {
  const d4j = r.defects4jVerification;
  const subject = d4j ? `${d4j.project}-${d4j.bugId}${d4j.version}` : `${r.repoOwner}/${r.repoName}@${r.branch}`;
  return csv(SMELL_OUTCOME_HEAD, rows.map(({ o, condition, seed }) => [
    `${r.repoOwner}/${r.repoName}`, subject, condition, seed ?? '', o.round, o.model, o.smellId, o.file, o.rule, o.name, o.category, o.severity,
    o.features.analyzerRisk, o.features.fanInNorm, o.features.complexityNorm, o.features.severityOrdinal, o.features.isSonar, o.features.isClassLevel, o.features.debtMinutesLog,
    o.predictedRisk, o.riskUsed, o.outcome, o.broke ? 1 : 0, o.removed ? 1 : 0, o.sharedBlame ? 1 : 0,
  ]));
}

const representativeFront = (e: OptimizerBenchmarkEntry): [number, number][] =>
  (e.result?.paretoFront || []).map((p) => [p.debtScore, p.riskScore] as [number, number]);

export function saveRunResults(req: SaveRunRequest, root = RESULTS_DIR): { dir: string; runId: string; version: number; files: string[] } {
  const r = req.result;
  if (!r || !Array.isArray(r.refactoredFiles)) throw new Error('result (RepoPipelineResult) is required');
  const mode = RUN_MODES.includes(String(req.runMode)) ? String(req.runMode) : 'custom';
  const repo = slug(`${r.repoOwner}-${r.repoName}`);
  const completed = new Date(r.completedAt || Date.now());
  const stamp = stampOf(Number.isNaN(completed.getTime()) ? new Date() : completed);

  fs.mkdirSync(root, { recursive: true });
  let version = nextVersion(root, repo, mode);
  let runId = '';
  let dir = '';
  const fixed = req.runFolder ? slug(req.runFolder) : '';
  for (let attempt = 1; ; attempt++) {
    runId = fixed ? (attempt === 1 ? fixed : `${fixed}_${attempt}`) : `${stamp}_${repo}_${mode}_v${pad(version, 3)}`;
    dir = path.join(root, runId);
    try {
      fs.mkdirSync(dir); // non-recursive: fails instead of overwriting an existing run
      break;
    } catch (err: any) {
      if (err.code !== 'EEXIST') throw err;
      version++;
    }
  }

  const files: string[] = [];
  const put = (rel: string, content: string) => {
    const target = path.resolve(dir, rel);
    if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error(`unsafe path ${rel}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
    files.push(path.relative(dir, target).replace(/\\/g, '/'));
  };
  const figures: { file: string; caption: string }[] = [];
  const fig = (name: string, caption: string, svgText: string | null) => {
    if (!svgText) return;
    put(`figures/${name}`, svgText);
    figures.push({ file: `figures/${name}`, caption });
  };
  const figMd = (name: string) => {
    const f = figures.find((x) => x.file === `figures/${name}`);
    return f ? `![${f.caption}](${f.file})\n\n_${f.caption}_\n\n` : '';
  };

  const comp = r.multiOptimizerComparison;
  const entries = [...(comp?.entries || [])].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  const ab = r.ablationStudy;
  const sq = r.sonarComparison;
  const d4j = r.defects4jVerification;

  // ---- tables (CSV) ----
  const benchHead = ['rank', 'algorithm', 'name', 'category', 'implementation', 'runs', 'hv_median', 'hv_q1', 'hv_q3', 'hv_min', 'hv_max', 'igd_plus_median', 'spacing_median', 'runtime_median_ms', 'evaluations', 'pareto_size', 'knee_approved_fixes', 'planned_tdr_pct', 'evals_to_95pct_hv', 'holm_p_vs_greedy', 'a12_vs_greedy', 'recommended'];
  const benchRows = entries.map((e) => [
    e.rank, e.algorithm, e.algorithmName, e.category, e.implementation, e.runs, e.hypervolume, e.hvStats?.q1, e.hvStats?.q3, e.hvStats?.min, e.hvStats?.max,
    e.igdPlus, e.spacingMetric, e.runtimeStats?.median ?? e.executionTimeMs, e.totalEvaluated, e.paretoSize, e.approvedFixes, e.tdrReductionPct, e.convergenceGen,
    e.wilcoxonPValue, e.a12EffectSize, e.isRecommended,
  ]);
  if (entries.length) {
    put('tables/optimizer_benchmark.csv', csv(benchHead, benchRows));
    const maxRuns = Math.max(0, ...entries.map((e) => e.perRunHv?.length || 0));
    put('tables/optimizer_hv_per_run.csv', csv(['algorithm', ...Array.from({ length: maxRuns }, (_, i) => `seed_${(comp?.experiment?.seeds?.[i] ?? i + 1)}`)], entries.map((e) => [e.algorithm, ...(e.perRunHv || [])])));
  }
  if (ab?.models?.length) {
    put('tables/ablation.csv', csv(
      ['model', 'name', 'quantum', 'circular', 'memetic', 'graph_blast_radius', 'multi_objective', 'runs', 'hv_median', 'hv_q1', 'hv_q3', 'delta_hv_pct', 'igd_plus', 'runtime_ms', 'holm_p_vs_full', 'a12_vs_full', 'verdict'],
      ab.models.map((m) => [m.modelId, m.name, m.hasQuantumExploration, m.hasCircularDecoupling, m.hasMemeticLocalSearch, m.hasGraphBlastRadius, m.hasMultiObjectiveWeights, m.runs, m.hypervolume, m.hvStats?.q1, m.hvStats?.q3, m.deltaHvPct, m.igdPlus, m.executionTimeMs, m.wilcoxonPValue, m.a12EffectSize, m.empiricalVerdict])
    ));
  }
  const fileRows = r.refactoredFiles.map((f) => [f.path, f.language, f.status, f.lines, f.smellsCount, f.smellsFixed.length, f.remainingSmells?.length, f.originalComplexity, f.refactoredComplexity, f.initialDebtMinutes, f.debtMinutesSaved, f.llmModel, f.optunaDecision, f.refactorError || f.diffSummary || '']);
  put('tables/files.csv', csv(['path', 'language', 'status', 'loc_after', 'smells_before', 'smells_fixed', 'smells_remaining', 'complexity_before', 'complexity_after', 'debt_before_min', 'debt_saved_min', 'llm_model', 'optimizer_decision', 'note'], fileRows));
  const smellRows = r.refactoredFiles.flatMap((f) => f.smells.map((s) => [f.path, s.name, s.category, s.metrics?.ruleId, s.affectedNode, s.lineStart, s.lineEnd, s.severity, s.metrics?.debtMinutes, f.smellsFixed.includes(s.name)]));
  put('tables/smells.csv', csv(['path', 'smell', 'category', 'rule', 'node', 'line_start', 'line_end', 'severity', 'debt_min', 'fixed_by_name'], smellRows));
  if (sq) {
    const keys = [...new Set([...Object.keys(sq.before.measures), ...Object.keys(sq.after.measures)])].sort();
    put('tables/sonarqube_measures.csv', csv(['metric', 'before', 'after', 'delta'], keys.map((k) => [k, sq.before.measures[k], sq.after.measures[k], sq.delta?.[k]])));
    put('tables/sonarqube_rules.csv', csv(['rule', 'before', 'after'], sq.rulesBreakdown.map((x) => [x.rule, x.before, x.after])));
  }
  if (d4j) {
    put('tables/defects4j.csv', csv(['metric', 'before', 'after'], [
      ['compiled', d4j.compiledBefore, d4j.compiledAfter],
      ['failing_tests', d4j.failingBefore.length, d4j.failingAfter.length],
      ['line_coverage_pct', d4j.coverageBefore?.lineCoveragePct, d4j.coverageAfter?.lineCoveragePct],
      ['branch_coverage_pct', d4j.coverageBefore?.branchCoveragePct, d4j.coverageAfter?.branchCoveragePct],
      ['mutation_score_pct', d4j.mutationBefore?.mutationScorePct, d4j.mutationAfter?.mutationScorePct],
      ['regressions', '', d4j.regressions.length],
    ]));
  }
  const mc = r.modelComparison;
  if (mc) {
    put('tables/llm_models.csv', csv(
      ['rank', 'model', 'best', 'verdict', 'verification', 'files_sent', 'files_changed', 'files_failed', 'smells_remediated', 'debt_removed_min', 'complexity_change_pct', 'failing_tests_after', 'regressions', 'sonar_code_smells_after', 'llm_ms', 'stage_ms', 'repair_attempts_used', 'javac_errors_per_compile', 'files_repaired', 'files_reverted', 'compiled_in_the_end'],
      mc.entries.map((e) => [e.rank, e.model, e.isBest, e.verdict, e.verification, e.filesSent, e.filesChanged, e.filesFailed, e.smellsRemediated, e.debtMinutesRemoved, e.complexityChangePct, e.failingTestsAfter, e.regressions, e.sonarCodeSmellsAfter, e.llmDurationMs, e.stageDurationMs,
        e.compileRepair?.attemptsUsed, e.compileRepair?.errorsPerCompile.join(' > '), e.compileRepair?.filesRepaired.length, e.compileRepair?.filesReverted.length, e.compileRepair?.compiledInTheEnd])
    ));
  }
  const usageRows = (mc ? mc.entries.map((e) => e.tokenUsage) : [r.tokenUsage]).filter(Boolean).map((u) => [
    u!.model, u!.trainedContext, u!.maxUsableContext, u!.calls, u!.retries, u!.promptTokens, u!.outputTokens, u!.maxPromptTokens, u!.maxNumCtx, u!.graphContextLinesDropped, u!.contextSkips.length, u!.contextSkips.join(' | '),
  ]);
  if (usageRows.length) {
    put('tables/llm_token_usage.csv', csv(['model', 'trained_context', 'max_usable_context', 'calls', 'retries', 'prompt_tokens', 'output_tokens', 'max_prompt_tokens', 'max_num_ctx', 'graph_context_lines_dropped', 'prompts_not_fitting', 'not_fitting_detail'], usageRows));
  }
  put('tables/logs.csv', csv(['time', 'stage', 'type', 'file', 'message'], r.logs.map((l) => [l.timestamp, l.stage, l.type, l.file, l.message])));
  const cl = r.closedLoop;
  if (cl) {
    put('tables/rounds.csv', csv(
      ['round', 'strategy', 'algorithm', 'candidates', 'exhausted', 'approved', 'files_sent', 'files_changed', 'kept', 'verdict', 'removed', 'not_removed', 'llm_failed', 'compile_reverted', 'regression', 'smells_remaining', 'sonar_remaining', 'original_smells_removed', 'debt_remaining_min', 'files_changed_total', 'duration_ms'],
      cl.rounds.map((x) => [x.round, x.strategy, x.algorithm, x.candidates, x.exhausted, x.approved, x.filesSent, x.filesChanged, x.accepted, x.verdict, x.outcomes.removed, x.outcomes.not_removed, x.outcomes.llm_failed, x.outcomes.compile_reverted, x.outcomes.regression, x.smellsRemaining, x.sonarRemaining, x.originalSmellsRemoved, x.debtRemainingMin, x.filesChangedTotal, x.durationMs])
    ));
  }
  const so = r.smellOutcomes || [];
  const cmp = r.conditionComparison;
  const otherRuns = (cmp?.runs || []).filter((x) => !x.isMain && x.smellOutcomes.length);
  if (so.length || otherRuns.length) {
    // Method + baseline outcomes: every measured fix is calibration data (condition / seed per row).
    put('tables/smell_outcomes.csv', smellOutcomesCsv([
      ...so.map((o) => ({ o, condition: r.selection?.strategy ?? 'optimizer', seed: r.optimizerUsed?.seed })),
      ...otherRuns.flatMap((x) => x.smellOutcomes.map((o) => ({ o, condition: x.strategy, seed: x.seed }))),
    ], r));
  }
  if (cmp) {
    put('tables/conditions.csv', csv(
      ['condition', 'seed', 'main_result', 'error', ...COND_METRICS.map((m) => m.key), 'final_verdict', 'rounds_run', 'attempted'],
      cmp.runs.map((x) => [x.strategy, x.seed, x.isMain, x.error, ...COND_METRICS.map((m) => (x.metrics as any)?.[m.key]), x.metrics?.finalVerdict, x.metrics?.roundsRun, x.metrics?.attempted])
    ));
    if (cmp.stats) {
      put('tables/conditions_stats.csv', csv(
        ['metric', 'condition', 'n', 'median', 'q1', 'q3', 'mean', 'p_vs_method', 'p_holm', 'a12_vs_method', 'test'],
        cmp.stats.map((s) => [s.metric, s.condition, s.stats.n, s.stats.median, s.stats.q1, s.stats.q3, s.stats.mean, s.pVsReference, s.pHolm, s.a12VsReference, s.test])
      ));
    }
  }
  const cc = r.changedCodeCoverage || [];
  if (cc.length) {
    put('tables/changed_code_coverage.csv', csv(
      ['path', 'lines_executable', 'lines_covered', 'line_coverage_pct', 'line_coverage_pct_before', 'changed_lines', 'changed_executable', 'changed_covered', 'changed_coverage_pct'],
      cc.map((c) => [c.path, c.linesExecutable, c.linesCovered, c.pct, c.pctBefore, c.changedLines, c.changedExecutable, c.changedCovered, c.changedPct])
    ));
  }

  // ---- figures (SVG) ----
  fig('optimizer_hv_boxplot.svg', `Hypervolume over ${comp?.experiment?.runs ?? '?'} independent runs per optimizer (higher is better; green = recommended)`,
    boxPlot('Hypervolume per optimizer', entries.map((e) => ({ label: e.algorithmName, stats: e.hvStats, highlight: e.isRecommended })), 'normalised hypervolume (ref. point 1.1)'));
  fig('optimizer_runtime.svg', 'Median wall-clock runtime per optimizer run (log scale)',
    barChart('Runtime per run', entries.map((e) => ({ label: e.algorithmName, value: (e.runtimeStats?.median ?? e.executionTimeMs) / 1000, highlight: e.isRecommended })), { unit: ' s', log: true, xLabel: 'seconds' }));
  fig('optimizer_igd_plus.svg', 'Median IGD+ against the union reference front (lower is better)',
    barChart('IGD+ per optimizer', entries.map((e) => ({ label: e.algorithmName, value: e.igdPlus, highlight: e.isRecommended })), { xLabel: 'IGD+' }));
  fig('pareto_fronts.svg', 'Pareto fronts of the representative (median-HV) run: residual debt vs. risk of approved changes (lower-left is better)',
    xyChart('Pareto fronts (representative run)', entries.map((e) => ({ name: e.algorithmName, points: representativeFront(e), highlight: e.isRecommended })), { xLabel: 'residual debt', yLabel: 'risk', mode: 'step-points' }));
  fig('convergence.svg', 'Median hypervolume vs. evaluations (convergence)',
    xyChart('Convergence', entries.map((e) => ({ name: e.algorithmName, points: (e.convergence || []).filter((c) => isNum(c.hvMedian)).map((c) => [c.evals, c.hvMedian as number] as [number, number]), highlight: e.isRecommended })), { xLabel: 'evaluations', yLabel: 'median hypervolume', mode: 'line' }));
  if (ab?.models?.length) {
    fig('ablation_hv.svg', 'Ablation M0–M5: hypervolume with one HQ-CCMO component removed at a time',
      boxPlot('Ablation study (HQ-CCMO components)', ab.models.map((m) => ({ label: `${m.modelId} ${m.name}`, stats: m.hvStats ?? { median: m.hypervolume, q1: m.hypervolume, q3: m.hypervolume } })), 'normalised hypervolume'));
  }
  const byRule = new Map<string, number>();
  r.refactoredFiles.forEach((f) => f.smells.forEach((s) => byRule.set(s.name, (byRule.get(s.name) || 0) + 1)));
  fig('smells_by_type.svg', 'Most frequent smells fed to the optimizers (heuristic + SonarQube)',
    barChart('Smells by type (top 15)', [...byRule.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([label, value]) => ({ label, value })), { xLabel: 'count' }));
  const changed = r.refactoredFiles.filter((f) => f.status === 'REFACTORED').slice(0, 20);
  fig('file_complexity_before_after.svg', 'Branch complexity before and after LLM refactoring (re-analysed, refactored files)',
    groupedBarChart('Complexity per refactored file', changed.map((f) => f.fileName), [
      { name: 'before', values: changed.map((f) => f.originalComplexity) },
      { name: 'after', values: changed.map((f) => f.refactoredComplexity) },
    ], 'sum of method branch complexity'));
  fig('file_smells_before_after.svg', 'Smells before vs. remaining after refactoring (refactored files)',
    groupedBarChart('Smells per refactored file', changed.map((f) => f.fileName), [
      { name: 'before', values: changed.map((f) => f.smellsCount) },
      { name: 'remaining', values: changed.map((f) => f.remainingSmells?.length ?? null) },
    ], 'smells'));
  if (sq) {
    const rules = [...sq.rulesBreakdown].sort((a, b) => b.before - a.before).slice(0, 15);
    fig('sonarqube_rules_before_after.svg', 'SonarQube issues per rule, before vs. after scan (top 15)',
      groupedBarChart('SonarQube issues per rule', rules.map((x) => x.rule), [{ name: 'before', values: rules.map((x) => x.before) }, { name: 'after', values: rules.map((x) => x.after) }], 'issues'));
  }
  if (d4j?.coverageAfter || d4j?.mutationAfter) {
    fig('defects4j_quality.svg', 'Defects4J coverage / mutation score before vs. after refactoring',
      groupedBarChart('Defects4J test adequacy', ['line coverage %', 'branch coverage %', 'mutation score %'], [
        { name: 'before', values: [d4j.coverageBefore?.lineCoveragePct, d4j.coverageBefore?.branchCoveragePct, d4j.mutationBefore?.mutationScorePct] },
        { name: 'after', values: [d4j.coverageAfter?.lineCoveragePct, d4j.coverageAfter?.branchCoveragePct, d4j.mutationAfter?.mutationScorePct] },
      ], '%'));
  }

  if (cl?.rounds.length) {
    fig('closed_loop_convergence.svg', 'Closed loop: smells remaining in the kept state and original smells removed, per round',
      xyChart('Closed-loop convergence', [
        { name: 'smells remaining', points: [[0, r.initialTotalSmells], ...cl.rounds.map((x) => [x.round, x.smellsRemaining] as [number, number])] },
        { name: 'original smells removed (cumulative)', points: [[0, 0], ...cl.rounds.map((x) => [x.round, x.originalSmellsRemoved] as [number, number])], highlight: true },
      ], { xLabel: 'round (0 = original code)', yLabel: 'smells', mode: 'step-points' }));
    fig('closed_loop_outcomes.svg', 'Measured outcome of the approved fixes sent to the LLM, per round',
      groupedBarChart('Fix outcomes per round', cl.rounds.map((x) => `round ${x.round}${x.accepted ? '' : ' (rolled back)'}`),
        (['removed', 'not_removed', 'llm_failed', 'compile_reverted', 'regression'] as const).map((k) => ({ name: k, values: cl.rounds.map((x) => x.outcomes[k]) })), 'approved smells'));
  }
  if (cmp) {
    const conds = [...new Set(cmp.runs.map((x) => x.strategy))];
    const median = (vals: number[]) => {
      const s = [...vals].sort((a, b) => a - b);
      return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
    };
    const med = (c: string, k: string) => median(cmp.runs.filter((x) => x.strategy === c && x.metrics).map((x) => (x.metrics as any)[k]).filter(isNum));
    fig('conditions_smells_removed.svg', `Method vs baselines: original smells removed (median over ${cmp.seeds.length} seed(s); green = method)`,
      barChart('Original smells removed per condition', conds.map((c) => ({ label: c === 'optimizer' ? `method (${cmp.algorithm})` : `baseline: ${c}`, value: med(c, 'smellsRemoved'), highlight: c === 'optimizer' })), { xLabel: 'smells removed' }));
    fig('conditions_rates.svg', 'Method vs baselines: removal and break rate of the attempted fixes (median over seeds)',
      groupedBarChart('Fix outcome rates per condition', conds.map((c) => (c === 'optimizer' ? 'method' : c)), [
        { name: 'removal rate', values: conds.map((c) => med(c, 'removalRate')) },
        { name: 'break rate', values: conds.map((c) => med(c, 'breakRate')) },
      ], 'share of attempted fixes'));
    if (cmp.stats) {
      fig('conditions_smells_boxplot.svg', `Original smells removed over ${cmp.seeds.length} seeds per condition`,
        boxPlot('Smells removed (per seed)', cmp.stats.filter((s) => s.metric === 'smellsRemoved' && s.stats.n).map((s) => ({ label: s.condition, stats: s.stats, highlight: s.isReference })), 'smells removed'));
    }
  }
  if (cc.length) {
    fig('changed_code_coverage.svg', 'Line coverage of each refactored file and of its changed lines (Defects4J developer tests)',
      groupedBarChart('Coverage of the changed code', cc.map((c) => c.path.split('/').pop() || c.path), [
        { name: 'file (before)', values: cc.map((c) => c.pctBefore) },
        { name: 'file (after)', values: cc.map((c) => c.pct) },
        { name: 'changed lines', values: cc.map((c) => c.changedPct) },
      ], '% of executable lines covered'));
  }
  if (mc) {
    fig('llm_models_smells.svg', 'Smells remediated per LLM model on the same approved fixes (green = best by the stated criterion)',
      barChart('Smells remediated per model', mc.entries.map((e) => ({ label: `${e.model} (${e.verdict ?? (e.filesChanged ? 'not verified' : 'no change')})`, value: e.smellsRemediated, highlight: e.isBest })), { xLabel: 'smells remediated' }));
    fig('llm_models_time.svg', 'LLM refactoring time per model',
      barChart('LLM time per model', mc.entries.map((e) => ({ label: e.model, value: e.llmDurationMs / 60000, highlight: e.isBest })), { unit: ' min', xLabel: 'minutes' }));
  }

  // ---- code + raw data ----
  const relOf = (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').filter((x) => x && x !== '..' && x !== '.').join('/');
  for (const f of r.refactoredFiles.filter((x) => x.status === 'REFACTORED')) {
    put(`code/original/${relOf(f.path)}`, f.originalCode);
    put(`code/refactored/${relOf(f.path)}`, f.refactoredCode);
  }
  for (const run of r.modelRuns || []) {
    for (const f of run.refactoredFiles.filter((x) => x.status === 'REFACTORED')) {
      if (!r.refactoredFiles.some((x) => x.path === f.path)) put(`code/original/${relOf(f.path)}`, f.originalCode);
      put(`code/models/${slug(run.model)}/${relOf(f.path)}`, f.refactoredCode);
    }
  }
  for (const x of (cmp?.runs || []).filter((y) => !y.isMain)) {
    for (const f of x.refactoredFiles) {
      if (!r.refactoredFiles.some((y) => y.path === f.path && y.status === 'REFACTORED')) put(`code/original/${relOf(f.path)}`, f.originalCode);
      put(`code/${x.strategy}_s${x.seed}/${relOf(f.path)}`, f.refactoredCode);
    }
  }

  // Readability review pack: each changed file as a blinded A/B pair (random order, key kept separately) + rating form.
  const reviewFiles = r.refactoredFiles.filter((x) => x.status === 'REFACTORED');
  if (reviewFiles.length) {
    const keyRows: unknown[][] = [];
    const formRows: unknown[][] = [];
    reviewFiles.forEach((f, i) => {
      const id = `P${pad(i + 1, 2)}`;
      const ext = path.extname(f.path) || '.txt';
      const swap = crypto.randomInt(2) === 1;
      put(`review/pairs/${id}_A${ext}`, swap ? f.refactoredCode : f.originalCode);
      put(`review/pairs/${id}_B${ext}`, swap ? f.originalCode : f.refactoredCode);
      put(`review/diffs/${id}.diff`, unifiedDiff(f.originalCode, f.refactoredCode, relOf(f.path)));
      keyRows.push([id, f.path, swap ? 'refactored' : 'original', swap ? 'original' : 'refactored', f.llmModel ?? '', f.round ?? '']);
      formRows.push([id, '', '', '', '', '', '']);
    });
    put('review/readability_ratings.csv', csv(['pair_id', 'rater', 'readability_A_1to5', 'readability_B_1to5', 'preferred_A_B_same', 'behaviour_preserved_yes_no_unsure', 'comment'], formRows));
    put('review/key.csv', csv(['pair_id', 'path', 'A', 'B', 'llm_model', 'round'], keyRows));
    put('review/README.md',
      '# Readability review (human rating)\n\n' +
        `${reviewFiles.length} changed file(s), each as a blinded pair \`pairs/<id>_A\` / \`pairs/<id>_B\` (original and refactored in random order).\n\n` +
        '1. Give raters only `pairs/` and a copy of `readability_ratings.csv` (one copy per rater). Do **not** share `key.csv` or `diffs/`.\n' +
        '2. Each rater scores A and B for readability (1 = very hard, 5 = very easy to understand), states a preference and whether the behaviour looks preserved.\n' +
        '3. Put the filled copies next to this file as `readability_ratings_<rater>.csv`; the experiment summary (`scripts/run_experiments.ts --summarize`) un-blinds them with `key.csv` ' +
        'and reports mean ratings, the refactored-vs-original difference and the number of raters. Nothing is rated automatically.\n');
  }

  const { knowledgeGraphBefore, knowledgeGraphAfter, modelRuns, ...rest } = r;
  const stripCode = (files: typeof r.refactoredFiles) => files.map(({ originalCode, refactoredCode, ...f }) => f);
  put('data/pipeline_result.json', JSON.stringify({
    ...rest,
    refactoredFiles: stripCode(r.refactoredFiles),
    modelRuns: modelRuns?.map((m) => ({ ...m, refactoredFiles: stripCode(m.refactoredFiles) })),
    conditionComparison: cmp ? { ...cmp, runs: cmp.runs.map((x) => ({ ...x, refactoredFiles: stripCode(x.refactoredFiles) })) } : undefined,
  }, null, 2));
  if (knowledgeGraphBefore) put('data/knowledge_graph_before.json', JSON.stringify(knowledgeGraphBefore));
  if (knowledgeGraphAfter) put('data/knowledge_graph_after.json', JSON.stringify(knowledgeGraphAfter));
  put('data/logs.txt', r.logs.map((l) => `${l.timestamp} [${l.stage}] ${l.type.toUpperCase()}${l.file ? ` (${l.file})` : ''}: ${l.message}`).join('\n') + '\n');

  const facts = findings(r, mode);
  const manifest = {
    runId,
    version,
    runMode: mode,
    preset: req.preset ?? null,
    repository: `${r.repoOwner}/${r.repoName}`,
    branch: r.branch,
    repoUrl: r.repoUrl,
    sourceOrigin: r.sourceOrigin ?? null,
    startedAt: r.startedAt,
    completedAt: r.completedAt,
    durationMs: r.durationMs,
    savedAt: new Date().toISOString(),
    optimizer: {
      algorithmUsedForLlm: r.optimizerUsed?.algorithm ?? null,
      selection: r.optimizerSelection ?? null,
      evaluationBudget: r.optimizerUsed?.nTrials ?? null,
      benchmarkRuns: comp?.experiment?.runs ?? null,
      seeding: r.optimizerUsed?.seeding ?? null,
      tuned: !!r.optimizerUsed?.tune,
      recommended: comp?.bestAlgorithm ?? null,
    },
    llm: {
      provider: r.llmProviderUsed ?? null,
      model: r.ollamaModelUsed ?? r.llmModelUsed ?? null,
      compared: mc ? mc.entries.map((e) => e.model) : null,
      bestModel: mc ? mc.bestModel : null,
      excluded: mc ? mc.excluded : null,
    },
    smells: { total: r.initialTotalSmells, ...(r.smellSources || {}) },
    filesAnalysed: r.totalFilesProcessed,
    filesChanged: r.filesRefactoredCount,
    defects4jVerdict: d4j?.verdict ?? null,
    testVerdict: r.testVerification?.verdict ?? null,
    sonarCodeSmells: sq ? { before: sq.before.measures.code_smells ?? null, after: sq.after.measures.code_smells ?? null } : null,
    selection: r.selection ?? null,
    baselineComparison: cmp
      ? {
          seeds: cmp.seeds,
          conditions: [...new Set(cmp.runs.map((x) => x.strategy))],
          failedRuns: cmp.runs.filter((x) => x.error).length,
          smellsRemoved: Object.fromEntries([...new Set(cmp.runs.map((x) => x.strategy))].map((c) => [c, cmp.runs.filter((x) => x.strategy === c).map((x) => x.metrics?.smellsRemoved ?? null)])),
        }
      : null,
    closedLoop: cl ? { maxRounds: cl.maxRounds, roundsRun: cl.roundsRun, stopReason: cl.stopReason, originalSmellsRemoved: cl.rounds[cl.rounds.length - 1]?.originalSmellsRemoved ?? 0 } : null,
    smellOutcomes: so.length ? { total: so.length, removed: so.filter((o) => o.removed).length, broke: so.filter((o) => o.broke).length } : null,
    changedCodeCoverage: cc.length ? { executable: cc.reduce((a, c) => a + c.changedExecutable, 0), covered: cc.reduce((a, c) => a + c.changedCovered, 0) } : null,
    provenance: r.provenance ?? null,
    notMeasured: r.notMeasured,
    software: { metarefactor: packageVersion(), resultsSchema: RESULTS_SCHEMA, node: process.version, optimizerLibraries: comp?.experiment?.libraries ?? null },
  };
  put('manifest.json', JSON.stringify(manifest, null, 2));

  // ---- README (report) ----
  const cfgRows = [
    ['Run ID', runId],
    ['Run type', `${mode}${req.preset?.summary ? ` — ${req.preset.summary}` : ''}`],
    ['Version (repo + run type)', `v${pad(version, 3)}`],
    ['Repository', `[${r.repoOwner}/${r.repoName}](${r.repoUrl}) @ ${r.branch}`],
    ['Source analysed', r.sourceOrigin ?? 'GitHub'],
    ['Started / completed', `${r.startedAt} / ${r.completedAt}`],
    ['Duration', `${(r.durationMs / 60000).toFixed(1)} min`],
    ['Optimizer for the LLM fixes', `${r.optimizerUsed?.algorithm ?? NM} (${r.optimizerSelection === 'benchmark-best' ? 'benchmark winner' : 'selected optimizer'})`],
    ['Evaluation budget per run', nm(r.optimizerUsed?.nTrials)],
    ['Benchmark runs per optimizer', nm(comp?.experiment?.runs)],
    ['Seeding / equal tuning', `${r.optimizerUsed?.seeding ?? NM} / ${r.optimizerUsed?.tune ? 'yes' : 'no'}`],
    ['LLM', `${r.llmProviderUsed ?? NM}${r.ollamaModelUsed || r.llmModelUsed ? ` (${r.ollamaModelUsed || r.llmModelUsed})` : ''}`],
    ['Graph RAG context in LLM prompts', r.llmGraphContext === false ? 'no (ablation)' : 'yes'],
    ['Target language level stated to the LLM', r.llmLanguageLevel || 'no'],
    ['Fix selection', r.selection ? `${r.selection.strategy}${r.selection.strategy === 'optimizer' ? '' : ' (baseline)'} — ${r.selection.note}` : NM],
    ['Closed loop', cl ? `up to ${cl.maxRounds} rounds, patience ${cl.patience}, ≤ ${cl.maxAttemptsPerSmell} attempts per smell; ran ${cl.roundsRun} (${cl.stopReason})` : 'single pass'],
    ['Risk model', r.provenance?.riskModel ?? NM],
    ['LLM seed / temperature', `${nm(r.provenance?.llmSeed)} / ${nm(r.provenance?.llmTemperature)}`],
    ['Ollama version', nm(r.provenance?.ollamaVersion)],
    ['Model digests', r.provenance?.models?.length ? r.provenance.models.map((m) => `${m.name} ${m.digest.slice(0, 12)}${m.quantization ? ` (${m.quantization})` : ''}`).join(', ') : NM],
    ['Code version (git)', r.provenance?.gitCommit ? `${r.provenance.gitCommit.slice(0, 12)}${r.provenance.gitDirty ? ' + uncommitted changes' : ''}` : NM],
    ['SonarQube server', nm(r.provenance?.sonarVersion)],
    ['Software', `MetaRefactor ${manifest.software.metarefactor}, results schema ${RESULTS_SCHEMA}, Node ${process.version}${comp?.experiment?.libraries ? `, ${Object.entries(comp.experiment.libraries).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}`],
  ];
  const outcomeRows = [
    ['Files analysed', r.totalFilesProcessed],
    ['Files changed by the LLM', r.filesRefactoredCount],
    ['Smells detected (optimizer input)', r.initialTotalSmells],
    ['Heuristic smells no longer detected', r.remediatedSmellsCount],
    ['Remediation effort before (min)', r.initialTotalDebtMinutes],
    ['Remediation effort removed (min, re-analysed)', r.remediatedDebtMinutes],
    ['Avg branch complexity before → after', `${r.avgInitialComplexity} → ${r.avgRefactoredComplexity}`],
    ['Branch complexity change', `${r.overallComplexityReductionPct}%`],
    ['Accuracy / Precision / Recall / F1', [r.benchmarkMetrics.accuracy, r.benchmarkMetrics.precision, r.benchmarkMetrics.recall, r.benchmarkMetrics.f1Score].map((v) => (isNum(v) ? `${(v * 100).toFixed(1)}%` : NM)).join(' / ')],
    ['Coverage', nm(r.benchmarkMetrics.coveragePct, 1, '%')],
    ['Mutation score', nm(r.benchmarkMetrics.mutationScorePct, 1, '%')],
  ];
  const md: string[] = [];
  md.push(`# MetaRefactor run — ${r.repoOwner}/${r.repoName} — ${mode} run v${pad(version, 3)}\n`);
  md.push(`Saved ${manifest.savedAt}. All values come from this execution; "${NM}" marks values that were not produced (empty cells in the CSV files).\n`);
  md.push('## Run configuration\n', mdTable(['Field', 'Value'], cfgRows));
  md.push('## Key findings\n', facts.map((f) => `- ${f}`).join('\n') + '\n');
  md.push('## Pipeline outcome (measured)\n', mdTable(['Metric', 'Value'], outcomeRows));
  md.push('\n### Smells\n', figMd('smells_by_type.svg'));

  if (cl) {
    md.push(
      '## Closed loop (optimize → refactor → verify → feedback)\n',
      `${cl.feedbackModel}\n\nStopped after ${cl.roundsRun} round(s): ${cl.stopReason}.\n\n`,
      mdTable(['Round', 'Candidates (left out)', 'Approved', 'Files sent / changed', 'Kept', 'Verdict', 'Removed / not removed / LLM failed / reverted / regression', 'Smells remaining', 'Original smells removed', 'Debt left (min)', 'Duration (min)'],
        cl.rounds.map((x) => [x.round, `${x.candidates} (${x.exhausted})`, x.approved, `${x.filesSent} / ${x.filesChanged}`, x.accepted ? 'yes' : 'no', x.verdict ?? 'not verified',
          `${x.outcomes.removed} / ${x.outcomes.not_removed} / ${x.outcomes.llm_failed} / ${x.outcomes.compile_reverted} / ${x.outcomes.regression}`, x.smellsRemaining, x.originalSmellsRemoved, x.debtRemainingMin, (x.durationMs / 60000).toFixed(1)])),
      '\n', figMd('closed_loop_convergence.svg'), figMd('closed_loop_outcomes.svg')
    );
  }
  if (cmp) {
    const pct = (v: unknown) => (isNum(v) ? `${(v * 100).toFixed(0)}%` : NM);
    md.push(
      '## Method vs baselines\n',
      `${cmp.note}\n\n`,
      mdTable(['Condition', 'Seed', 'Smells removed', 'Files kept', 'Removal rate', 'Break rate', 'Verified (no regressions)', 'Changed-line coverage', 'SonarQube smells Δ', 'Minutes', 'Note'],
        cmp.runs.map((x) => {
          const m = x.metrics;
          return [x.strategy === 'optimizer' ? `**method** (${cmp.algorithm})` : `baseline: ${x.strategy}`, x.seed, nm(m?.smellsRemoved), nm(m?.filesChanged), pct(m?.removalRate), pct(m?.breakRate),
            m?.verifiedNoRegression === 1 ? 'yes' : m?.verifiedNoRegression === 0 ? 'no' : NM, nm(m?.changedLineCoveragePct, 1, '%'), nm(m?.sonarSmellsDelta), nm(m?.durationMin, 1),
            x.error ? `failed: ${x.error.slice(0, 80)}` : x.isMain ? 'main result (reported above)' : x.selectionNote.slice(0, 80)];
        })),
      '\n'
    );
    if (cmp.stats) {
      md.push(
        mdTable(['Metric', 'Condition', 'n', 'Median [Q1, Q3]', 'Holm p vs method', 'A12 vs method', 'Test'],
          COND_METRICS.flatMap((mt) => cmp.stats!.filter((s) => s.metric === mt.key && s.stats.n).map((s) => [
            `${mt.label} (${mt.higherIsBetter ? '↑' : '↓'})`, s.isReference ? `**${s.condition}**` : s.condition, s.stats.n,
            `${nm(s.stats.median, 3)} [${nm(s.stats.q1, 3)}, ${nm(s.stats.q3, 3)}]`, s.isReference ? '' : pv(s.pHolm), s.isReference ? '' : nm(s.a12VsReference, 3), s.test ?? '',
          ]))),
        '\n'
      );
    }
    md.push(figMd('conditions_smells_removed.svg'), figMd('conditions_rates.svg'), figMd('conditions_smells_boxplot.svg'),
      'Code of each comparison run: `code/<condition>_s<seed>/`; every condition\'s fix outcomes are in `tables/smell_outcomes.csv`.\n');
  }
  if (so.length) {
    const kinds = ['removed', 'not_removed', 'llm_failed', 'compile_reverted', 'regression'] as const;
    md.push(
      '## Measured fix outcomes (risk calibration data)\n',
      `Every approved smell whose file was sent to the LLM, with the risk the optimizer predicted and what actually happened (\`tables/smell_outcomes.csv\`). ` +
        'Too few outcomes in one run for a calibration; pool runs with `npx tsx scripts/calibrate_risk.ts`.\n\n',
      mdTable(['Outcome', 'Count', 'Mean predicted risk'], kinds.map((k) => {
        const xs = so.filter((o) => o.outcome === k);
        return [k, xs.length, xs.length ? (xs.reduce((a, o) => a + o.predictedRisk, 0) / xs.length).toFixed(3) : NM];
      }))
    );
  }

  md.push('## Optimizer benchmark\n');
  if (entries.length) {
    md.push(
      `${comp?.experiment?.runs} runs × ${comp?.experiment?.budget} evaluations per optimizer on ${comp?.experiment?.nSmells ?? r.initialTotalSmells} smells, seeds ${comp?.experiment?.seeds?.join(', ') ?? NM}. ` +
        `${comp?.experiment?.statisticalTests ?? ''}\n\n`,
      mdTable(['Rank', 'Optimizer', 'HV median [Q1, Q3]', 'IGD+', 'Spacing', 'Runtime median (ms)', 'Holm p vs greedy', 'A12 vs greedy'],
        entries.map((e) => [e.rank ?? '', `${e.algorithmName}${e.isRecommended ? ' **(recommended)**' : ''}`, `${nm(e.hypervolume, 4)} [${nm(e.hvStats?.q1, 4)}, ${nm(e.hvStats?.q3, 4)}]`, nm(e.igdPlus, 4), nm(e.spacingMetric, 4), nm(e.runtimeStats?.median ?? e.executionTimeMs, 0), pv(e.wilcoxonPValue), nm(e.a12EffectSize, 3)])),
      '\n',
      comp?.academicTradeoffRecommendation?.reasoning ? `${comp.academicTradeoffRecommendation.reasoning}\n\n` : '',
      figMd('optimizer_hv_boxplot.svg'), figMd('optimizer_runtime.svg'), figMd('optimizer_igd_plus.svg'), figMd('pareto_fronts.svg'), figMd('convergence.svg')
    );
  } else md.push('_Not run in this pipeline._\n');

  md.push('## Ablation study (HQ-CCMO, M0–M5)\n');
  if (ab?.models?.length) {
    md.push(
      mdTable(['Model', 'Variant', 'HV median', 'ΔHV vs full', 'Holm p vs full', 'A12 vs full', 'Verdict'],
        ab.models.map((m) => [m.modelId, m.name, nm(m.hypervolume, 4), nm(m.deltaHvPct, 1, '%'), pv(m.wilcoxonPValue), nm(m.a12EffectSize, 3), m.empiricalVerdict])),
      '\n', ab.theoreticalConclusion ? `${ab.theoreticalConclusion}\n\n` : '', figMd('ablation_hv.svg')
    );
  } else md.push('_Not run in this pipeline._\n');

  md.push('## SonarQube before / after\n');
  if (sq) {
    const keys = ['code_smells', 'sqale_index', 'bugs', 'vulnerabilities', 'cognitive_complexity', 'complexity', 'duplicated_lines_density', 'ncloc'].filter((k) => k in sq.before.measures || k in sq.after.measures);
    md.push(
      `Projects \`${sq.before.projectKey}\` → \`${sq.after.projectKey}\`.\n\n`,
      mdTable(['Metric', 'Before', 'After', 'Δ'], keys.map((k) => [k, nm(sq.before.measures[k]), nm(sq.after.measures[k]), nm(sq.delta?.[k])])),
      '\n', figMd('sonarqube_rules_before_after.svg')
    );
  } else md.push('_Not measured in this run._\n');

  md.push('## Behavioural verification\n');
  if (d4j) {
    md.push(
      mdTable(['Defects4J', 'Before', 'After'], [
        ['Subject', `${d4j.project}-${d4j.bugId}${d4j.version}`, ''],
        ['Compiled', d4j.compiledBefore, d4j.compiledAfter],
        ['Failing tests', d4j.failingBefore.length, d4j.failingAfter.length],
        ['Line coverage', nm(d4j.coverageBefore?.lineCoveragePct, 1, '%'), nm(d4j.coverageAfter?.lineCoveragePct, 1, '%')],
        ['Branch coverage', nm(d4j.coverageBefore?.branchCoveragePct, 1, '%'), nm(d4j.coverageAfter?.branchCoveragePct, 1, '%')],
        ['Mutation score', nm(d4j.mutationBefore?.mutationScorePct, 1, '%'), nm(d4j.mutationAfter?.mutationScorePct, 1, '%')],
        ['Regressions', '', d4j.regressions.length ? d4j.regressions.join(', ') : '0'],
        ['Verdict', '', `**${d4j.verdict}**`],
        ...(d4j.compileErrorsAfter?.length ? [['javac errors (after, full rebuild)', '', d4j.compileErrorsAfter.slice(0, 8).join('<br>')]] : []),
      ]),
      '\n', figMd('defects4j_quality.svg')
    );
  }
  if (d4j?.coverageInstrumented?.length) {
    md.push(`Coverage was measured on the patched classes (\`defects4j coverage -i\`: ${d4j.coverageInstrumented.join(', ')}), not on the bug's classes.\n\n`);
  }
  if (cc.length) {
    md.push(
      '\n### Coverage of the changed code\n',
      'Changed lines = lines added or modified by the refactoring (line diff against the original); only executable lines count. ' +
        'A "no regressions" verdict says nothing about uncovered changed lines.\n\n',
      mdTable(['File', 'File coverage before → after', 'Changed lines (executable)', 'Changed lines covered'],
        cc.map((c) => [`\`${c.path}\``, `${nm(c.pctBefore, 1, '%')} → ${nm(c.pct, 1, '%')}`, `${c.changedLines} (${c.changedExecutable})`, `${c.changedCovered} (${nm(c.changedPct, 1, '%')})`])),
      '\n', figMd('changed_code_coverage.svg')
    );
  }
  if (r.testVerification) {
    const tv = r.testVerification;
    md.push(mdTable(['Repository tests', 'Value'], [['Command', `\`${tv.testCommand}\``], ['Verdict', `**${tv.verdict}**`], ['Regressions', tv.regressions.length], ['Fixed tests', tv.fixedTests.length]]));
  }
  if (!d4j && !r.testVerification) md.push('_No tests were executed in this run._\n');
  if (r.compileRepair) {
    const c = r.compileRepair;
    md.push(
      '\n### Compile repair\n',
      'After refactoring, the patched Defects4J checkout is rebuilt from scratch; javac errors are sent back to the same model, which corrects its output, ' +
        'and the build is repeated. Files that still do not compile after the last attempt are reverted to the original so the remaining changes can be tested.\n\n',
      mdTable(['Field', 'Value'], [
        ['Attempts used / allowed', `${c.attemptsUsed} / ${c.maxAttempts}`],
        ['javac errors per compile', c.errorsPerCompile.join(' → ') || '—'],
        ['First errors', c.firstErrors.join('<br>') || '—'],
        ['Files repaired by the model', c.filesRepaired.map((p) => p.split('/').pop()).join(', ') || '—'],
        ['Files reverted', c.filesReverted.map((x) => `${x.path.split('/').pop()}: ${x.reason}`).join('<br>') || '—'],
        ['Kept changes compile', c.compiledInTheEnd === null ? 'no file kept' : String(c.compiledInTheEnd)],
      ])
    );
  }

  if (mc) {
    md.push(
      '\n## LLM model comparison\n',
      `${mc.entries.length} Ollama models refactored the same optimizer-approved fixes; ` +
        `${mc.bestModel ? `**${mc.bestModel}** ranked best and its output is the result reported above.` : 'none produced a change that passed verification, so no model is marked best.'}\n\n`,
      mdTable(['Rank', 'Model', 'Verdict', 'Files changed / sent', 'Smells remediated', 'Debt removed (min)', 'Complexity Δ', 'Failing tests after', 'SonarQube smells after', 'Compile repair', 'LLM time (min)'],
        mc.entries.map((e) => [e.isBest ? `**${e.rank} (best)**` : e.rank, e.isBest ? `**${e.model}**` : e.model, e.verdict ?? (e.filesChanged ? 'not verified' : 'no change'), `${e.filesChanged} / ${e.filesSent}`, e.smellsRemediated, e.debtMinutesRemoved, `${e.complexityChangePct}%`, nm(e.failingTestsAfter), nm(e.sonarCodeSmellsAfter), repairText(e.compileRepair), (e.llmDurationMs / 60000).toFixed(1)])),
      `\n_Ranking rule:_ ${mc.criterion}\n\n`,
      mc.excluded.length ? `_Not run:_ ${mc.excluded.map((x) => `${x.model} (${x.reason})`).join('; ')}\n\n` : '',
      figMd('llm_models_smells.svg'), figMd('llm_models_time.svg'),
      'Each model\'s refactored files are in `code/models/<model>/`.\n'
    );
  }
  const usageList = (mc ? mc.entries.map((e) => e.tokenUsage) : [r.tokenUsage]).filter(Boolean);
  if (usageList.length) {
    md.push(
      '\n## Token budget\n',
      'Each prompt was sized to the model\'s usable context (trained context ∩ OLLAMA_NUM_CTX cap ∩ RAM budget) with room reserved for the full answer; ' +
        'token counts are Ollama\'s own (prompt_eval_count / eval_count). Prompts that could not fit were skipped and reported, never truncated.\n\n',
      mdTable(['Model', 'Trained context', 'Usable context', 'Calls', 'Retries', 'Max prompt tokens', 'Max num_ctx', 'Output tokens', 'Prompts not fitting'],
        usageList.map((u) => [u!.model, nm(u!.trainedContext), u!.maxUsableContext, u!.calls, u!.retries, u!.maxPromptTokens, u!.maxNumCtx, u!.outputTokens, u!.contextSkips.length]))
    );
  }

  md.push('\n## Files\n', figMd('file_complexity_before_after.svg'), figMd('file_smells_before_after.svg'),
    mdTable(['File', 'Status', 'Smells before → fixed', 'Complexity before → after', 'Debt saved (min)', 'Note'],
      r.refactoredFiles.filter((f) => f.status !== 'CLEAN_PRESERVED' || f.smellsCount).map((f) => [`\`${f.path}\``, f.status, `${f.smellsCount} → ${f.smellsFixed.length}`, `${f.originalComplexity} → ${f.refactoredComplexity}`, f.debtMinutesSaved, (f.refactorError || f.diffSummary || f.optunaDecision || '').slice(0, 160)])));

  md.push('\n## Not measured in this run\n', (r.notMeasured.length ? r.notMeasured.map((n) => `- ${n}`).join('\n') : '- (nothing)') + '\n');
  md.push(
    '\n## Artifacts\n',
    '- `manifest.json` — run metadata, versions, verdicts\n',
    '- `tables/` — CSV tables (benchmark, per-run HV, ablation, files, smells, SonarQube, Defects4J, logs)\n',
    '- `figures/` — SVG figures embedded above\n',
    '- `code/original`, `code/refactored` — files changed by the LLM\n',
    ...(reviewFiles.length ? ['- `review/` — blinded readability rating pack (pairs, diffs, form, key) — see `review/README.md`\n'] : []),
    '- `data/` — full pipeline result JSON, knowledge graphs, execution log\n'
  );
  // Blank lines around headings so every markdown renderer separates tables, lists and sections.
  put('README.md', md.join('').replace(/^(#{1,3} [^\n]+)\n/gm, '\n$1\n\n').replace(/\n{3,}/g, '\n\n').trimStart());

  writeIndex(root);
  return { dir: path.relative(process.cwd(), dir).replace(/\\/g, '/'), runId, version, files };
}

/** results/index.md: one row per saved run (newest first), rebuilt from every run's manifest.json. */
export function writeIndex(root = RESULTS_DIR): void {
  const rows = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(root, d.name, 'manifest.json'), 'utf8'));
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => String(b.runId).localeCompare(String(a.runId)));
  const table = mdTable(
    ['Run', 'Repository', 'Type', 'Version', 'Duration (min)', 'Smells', 'Fix selection', 'Rounds', 'Files changed', 'Recommended optimizer', 'LLM (best of compared)', 'Defects4J / tests', 'SonarQube smells'],
    rows.map((m) => [
      `[${m.runId}](${m.runId}/README.md)`, m.repository, m.runMode, `v${String(m.version).padStart(3, '0')}`, isNum(m.durationMs) ? (m.durationMs / 60000).toFixed(1) : NM,
      m.smells?.total ?? '', m.selection?.strategy ?? (m.optimizer?.algorithmUsedForLlm ? 'optimizer' : NM), m.closedLoop ? `${m.closedLoop.roundsRun}/${m.closedLoop.maxRounds}` : '1',
      m.filesChanged ?? '', m.optimizer?.recommended ?? NM,
      m.llm?.compared?.length ? `${m.llm.bestModel ?? 'none'} (of ${m.llm.compared.length})` : m.llm?.model ?? NM,
      m.defects4jVerdict ?? m.testVerdict ?? NM,
      m.sonarCodeSmells ? `${m.sonarCodeSmells.before ?? NM} → ${m.sonarCodeSmells.after ?? NM}` : NM,
    ])
  );
  fs.writeFileSync(path.join(root, 'index.md'), `# MetaRefactor results\n\nOne folder per pipeline run (never overwritten). Newest first.\n\n${table}`, 'utf8');
}
