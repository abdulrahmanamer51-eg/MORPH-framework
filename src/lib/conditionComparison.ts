/**
 * Method vs baselines inside one Quick / Full pipeline run. The method (optimizer knee) is the main run; every baseline
 * (all smells / random-k / greedy-k) then runs the same closed loop on the same source, optimizer and LLM seeds, so only
 * the choice of fixes differs. With several seeds per condition the runs are compared with the same statistics as the
 * experiment runner (Python experiment-stats: Wilcoxon signed-rank on seed-paired runs, Holm, A12).
 */
import type { ConditionComparison, ConditionRunSummary, RepoPipelineResult, RunMetrics, SelectionStrategy } from '../types';
import { RepoPipelineRunOptions, runWholeRepoPipeline } from './repoPipelineEngine';

export const RUN_METRICS: { key: keyof RunMetrics; label: string; higherIsBetter: boolean }[] = [
  { key: 'smellsRemoved', label: 'Original smells removed', higherIsBetter: true },
  { key: 'debtRemovedMin', label: 'Heuristic remediation minutes removed (AST analyzer)', higherIsBetter: true },
  { key: 'filesChanged', label: 'Files changed (kept)', higherIsBetter: true },
  { key: 'removalRate', label: 'Removal rate of attempted fixes', higherIsBetter: true },
  { key: 'breakRate', label: 'Break rate of attempted fixes', higherIsBetter: false },
  { key: 'verifiedNoRegression', label: 'Final state verified without regressions (0/1)', higherIsBetter: true },
  { key: 'changedLineCoveragePct', label: 'Coverage of changed lines (%)', higherIsBetter: true },
  { key: 'sonarSmellsDelta', label: 'SonarQube code_smells after − before', higherIsBetter: false },
  { key: 'sonarDebtDeltaMin', label: 'SonarQube technical debt (sqale_index, min) after − before', higherIsBetter: false },
  { key: 'durationMin', label: 'Wall-clock minutes', higherIsBetter: false },
];

export const BASELINES: SelectionStrategy[] = ['all', 'random', 'greedy'];

export function runMetrics(r: RepoPipelineResult): RunMetrics {
  const so = r.smellOutcomes || [];
  const cc = r.changedCodeCoverage || [];
  const exe = cc.reduce((a, c) => a + c.changedExecutable, 0);
  const verdict = r.defects4jVerification?.verdict ?? r.testVerification?.verdict ?? null;
  // A change that broke the build or the tests is not kept (single pass reports it as executed; the closed loop rolls
  // it back): no smells / debt / files are credited for it, and its SonarQube after-scan does not count.
  const rejected = verdict === 'REGRESSIONS_DETECTED' || verdict === 'COMPILATION_FAILED' || verdict === 'BUILD_FAILED_AFTER';
  const m = (k: string) => {
    if (rejected) return null;
    const b = r.sonarComparison?.before.measures[k];
    const a = r.sonarComparison?.after.measures[k];
    return typeof b === 'number' && typeof a === 'number' ? a - b : null;
  };
  return {
    smellsRemoved: rejected ? 0 : r.remediatedSmellsCount,
    debtRemovedMin: rejected ? 0 : r.remediatedDebtMinutes,
    filesChanged: rejected ? 0 : r.filesRefactoredCount,
    attempted: so.length,
    removalRate: so.length ? so.filter((o) => o.removed).length / so.length : null,
    breakRate: so.length ? so.filter((o) => o.broke).length / so.length : null,
    verifiedNoRegression: r.filesRefactoredCount ? (verdict === 'NO_REGRESSIONS' ? 1 : verdict ? 0 : null) : null,
    finalVerdict: verdict,
    changedLineCoveragePct: exe ? (100 * cc.reduce((a, c) => a + c.changedCovered, 0)) / exe : null,
    sonarSmellsDelta: m('code_smells'),
    sonarDebtDeltaMin: m('sqale_index'),
    roundsRun: r.closedLoop?.roundsRun ?? 1,
    removedPerRound: r.closedLoop?.rounds.map((x) => x.originalSmellsRemoved) ?? [rejected ? 0 : r.remediatedSmellsCount],
    durationMin: r.durationMs / 60000,
  };
}

/**
 * Why a finished run cannot be used as a comparison data point (null = valid): the API server was lost mid-run, or it
 * analysed different source than the reference run (e.g. Defects4J checkout failed -> GitHub HEAD fallback). Such a run
 * "completes" with zeros, which would be a false measurement, so it is reported as failed instead.
 */
export function invalidRunReason(r: RepoPipelineResult, reference?: RepoPipelineResult): string | null {
  if (r.logs.some((l) => /Lost connection to the API server/.test(l.message))) return 'API server connection lost during the run';
  if (reference && r.sourceOrigin !== reference.sourceOrigin) return `analysed different source (${r.sourceOrigin}) than the method (${reference.sourceOrigin})`;
  if (r.notMeasured.some((n) => /^Defects4J verification \(checkout\/source error\)/.test(n))) return 'Defects4J checkout failed (fell back to GitHub HEAD)';
  return null;
}

const summaryOf = (r: RepoPipelineResult, strategy: SelectionStrategy, seed: number, isMain: boolean): ConditionRunSummary => ({
  strategy,
  seed,
  isMain,
  error: null,
  selectionNote: r.selection?.note ?? '',
  metrics: runMetrics(r),
  closedLoop: r.closedLoop,
  smellOutcomes: r.smellOutcomes || [],
  refactoredFiles: r.refactoredFiles.filter((f) => f.status === 'REFACTORED'),
});

/**
 * Runs the method for every seed and each baseline for every seed; returns the main (method, first seed) result with
 * `conditionComparison` attached and the other runs' logs appended (prefixed). A failing comparison run is recorded with
 * its error and does not discard the others.
 */
export async function runWithBaselines(
  opts: RepoPipelineRunOptions,
  settings: { baselines: SelectionStrategy[]; seeds: number }
): Promise<RepoPipelineResult> {
  const seed0 = opts.optimizerConfig?.seed ?? 1;
  const seeds = Array.from({ length: Math.max(1, settings.seeds) }, (_, i) => seed0 + i);
  const main = await runWholeRepoPipeline({ ...opts, selectionStrategy: 'optimizer' });
  const mainInvalid = invalidRunReason(main);
  if (mainInvalid) throw new Error(`Method run is not usable (${mainInvalid}); baselines were not started. Restart the services and run again.`);
  const algorithm = main.optimizerUsed?.algorithm ?? opts.optimizerConfig?.algorithm ?? '';
  const runs: ConditionRunSummary[] = [summaryOf(main, 'optimizer', seed0, true)];
  const plan: { strategy: SelectionStrategy; seed: number }[] = [
    ...seeds.slice(1).map((seed) => ({ strategy: 'optimizer' as SelectionStrategy, seed })),
    ...seeds.flatMap((seed) => settings.baselines.map((strategy) => ({ strategy, seed }))),
  ];
  for (const [i, p] of plan.entries()) {
    const tag = `[${p.strategy === 'optimizer' ? 'method' : `baseline ${p.strategy}`} seed ${p.seed}, ${i + 1}/${plan.length}] `;
    try {
      const r = await runWholeRepoPipeline({
        ...opts,
        selectionStrategy: p.strategy,
        // Same optimizer as the method (also when the method's came from the benchmark); no benchmark / ablation re-run.
        optimizerConfig: { ...(opts.optimizerConfig as any), algorithm, seed: p.seed },
        optimizerSelection: 'selected',
        runAllOptimizersBenchmarkMode: false,
        llmSeed: p.seed,
        ollamaConfig: opts.ollamaConfig ? { ...opts.ollamaConfig, seed: p.seed } : opts.ollamaConfig,
        // ALL models: the comparison uses the method run's (best) model only.
        ollamaModels: main.ollamaModelUsed ? [main.ollamaModelUsed] : opts.ollamaModels,
        excludedModels: [],
        verification: { ...opts.verification, includeAblation: false },
        onProgress: (stage, pct, msg, log) => opts.onProgress?.(stage, pct, tag + msg, log && { ...log, message: tag + log.message }),
      });
      main.logs.push(...r.logs.map((l) => ({ ...l, message: tag + l.message })));
      const invalid = invalidRunReason(r, main);
      if (invalid) throw new Error(invalid);
      runs.push(summaryOf(r, p.strategy, p.seed, false));
    } catch (err: any) {
      const message = String(err?.message || err);
      main.logs.push({ timestamp: new Date().toLocaleTimeString(), stage: 'failed', type: 'error', message: `${tag}comparison run failed: ${message}` });
      main.notMeasured.push(`${p.strategy} seed ${p.seed} (comparison run failed: ${message.slice(0, 120)})`);
      runs.push({ strategy: p.strategy, seed: p.seed, isMain: false, error: message, selectionNote: '', metrics: null, smellOutcomes: [], refactoredFiles: [] });
    }
  }

  let stats: ConditionComparison['stats'] = null;
  if (seeds.length > 1) {
    try {
      const resp = await fetch('/api/optimizer/experiment-stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cells: runs.filter((r) => r.metrics).map((r) => ({ condition: r.strategy, subject: 'run', seed: r.seed, values: r.metrics })),
          metrics: RUN_METRICS.map((m) => m.key),
          reference: 'optimizer',
        }),
      });
      const data = await resp.json();
      if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
      stats = data.rows;
    } catch (err: any) {
      main.notMeasured.push(`Method-vs-baseline statistics (${err.message})`);
    }
  }
  main.conditionComparison = {
    reference: 'optimizer',
    algorithm,
    seeds,
    runs,
    stats,
    note:
      `Method = knee of ${algorithm}; baselines ${settings.baselines.join(', ')} with k = the optimizer's approved count in the same round; ` +
      `same source, closed-loop settings, LLM and seeds (${seeds.join(', ')}) for every condition. ` +
      (seeds.length > 1
        ? 'Tests: Wilcoxon signed-rank on seed-paired runs (Mann-Whitney U if pairs are missing), Holm-adjusted, A12 = P(baseline > method).' +
          (seeds.length < 6
            ? ` With ${seeds.length} pairs the smallest attainable two-sided Wilcoxon p is ${(2 / 2 ** seeds.length).toFixed(3)}, so p < 0.05 is impossible: ` +
              'read this as a descriptive comparison (A12 and medians); significance needs ≥ 6 seeds (scripts/run_experiments.ts).'
            : '')
        : 'One run per condition: descriptive comparison only, no significance test (use scripts/run_experiments.ts or Full for repeated seeds).'),
  };
  return main;
}
