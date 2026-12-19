/* Full verification: real repo -> UI pipeline code -> Python optimizers -> plot datasets, with consistency checks. */
import { runWholeRepoPipeline } from '../src/lib/repoPipelineEngine';
import { runSensitivityRemote } from '../src/lib/optunaEngine';
import { collectRepoSmells, extractOptimizerQualityAttributes } from '../src/lib/ablationStudyEngine';
import { generateThesisAllPlotsData, THESIS_PLOTS_METADATA } from '../src/lib/thesisResearchPlotsData';
import { buildRepoKnowledgeGraphFromFiles } from '../src/lib/graphEngine';
import { ALL_OPTIMIZER_ALGORITHMS, OptimizerConfig } from '../src/types';

const BASE = 'http://localhost:3000';
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: any, init?: any) =>
  realFetch(typeof input === 'string' && input.startsWith('/') ? BASE + input : input, init)) as typeof fetch;

const RUNS = Number(process.env.RUNS || 10);
const BUDGET = Number(process.env.BUDGET || 300);
let failures = 0;
const check = (ok: boolean, msg: string) => {
  if (!ok) failures++;
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${msg}`);
};
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

(async () => {
  const repo = process.argv[2] || 'https://github.com/pallets/click';
  const scanResp = await fetch(`/api/github/scan-repo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoUrl: repo, maxFiles: 12, languageFilter: 'python' }),
  });
  const summary = (await scanResp.json()).summary;
  summary.knowledgeGraphBefore = buildRepoKnowledgeGraphFromFiles(summary.files, false);
  console.log(`\nREPO ${repo}: ${summary.totalFilesScanned} files, ${summary.totalSmells} heuristic smells\n`);

  const cfg: OptimizerConfig = {
    algorithm: 'HYBRID_QUANTUM_CIRCULAR_MEMETIC', nTrials: BUDGET, nStartupTrials: 10, riskToleranceWeight: 1.5, debtPriorityWeight: 1.2,
    maxMethodLines: 30, maxParamsAllowed: 4, maxComplexityAllowed: 8, benchmarkRuns: RUNS, popSize: 20, seed: 1,
  };
  const t0 = Date.now();
  const pipeline = await runWholeRepoPipeline({ summary, optimizerConfig: cfg, provider: 'heuristic', verification: { includeAblation: true, benchmarkRuns: RUNS } });
  console.log(`pipeline + benchmark + ablation: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const comp = pipeline.multiOptimizerComparison!;
  const exp = comp.experiment!;

  // ------------------------------------------------------------------ optimizers
  console.log(`\n=== 12 OPTIMIZERS (${exp.runs} runs x ${exp.budget} evals, ${exp.nSmells} smells, ${exp.nCouplingEdges} edges) ===`);
  check(comp.entries.length === 12, `12 entries returned (got ${comp.entries.length})`);
  const expected = new Set(ALL_OPTIMIZER_ALGORITHMS.map((a) => a.value));
  check(comp.entries.every((e) => expected.has(e.algorithm)) && new Set(comp.entries.map((e) => e.algorithm)).size === 12, 'all 12 distinct algorithm ids present');
  console.log('\n  rank algorithm                          impl                               HVmed   IQR              IGD+   front evals  ms     p(Holm) A12');
  for (const e of comp.entries) {
    console.log(
      `  ${String(e.rank).padStart(2)}   ${e.algorithm.padEnd(34)} ${String(e.implementation).padEnd(34)} ${e.hypervolume.toFixed(4)} [${e.hvStats!.q1!.toFixed(3)},${e.hvStats!.q3!.toFixed(3)}] ${e.igdPlus.toFixed(4)} ${String(e.paretoSize).padStart(4)} ${String(e.totalEvaluated).padStart(5)} ${String(e.executionTimeMs).padStart(6)} ${e.wilcoxonPValue?.toFixed(4) ?? '  -   '} ${e.a12EffectSize?.toFixed(3) ?? '  -'}`
    );
    const conv = (e.convergence || []).map((c) => c.hvMedian ?? 0);
    const ok =
      e.perRunHv!.length === RUNS && e.hypervolume > 0 && e.paretoSize > 0 && e.totalEvaluated <= BUDGET &&
      e.result.approvedSmells.length + e.result.rejectedSmells.length === exp.nSmells &&
      conv.length > 0 && conv.every((v, i) => i === 0 || v >= conv[i - 1] - 1e-12);
    check(ok, `${e.algorithm}: ${RUNS} runs, HV>0, non-empty front, budget respected, plan covers all smells, convergence monotone`);
  }
  const sortedOk = comp.entries.every((e, i) => i === 0 || e.hypervolume <= comp.entries[i - 1].hypervolume);
  check(sortedOk, 'ranking ordered by median HV');
  check(comp.bestAlgorithm === comp.entries[0].algorithm, `recommended = top median HV (${comp.bestAlgorithm})`);
  check(comp.academicTradeoffRecommendation!.reasoning.includes(comp.entries[0].algorithmName), 'recommendation text names the measured winner');
  const hq = comp.entries.find((e) => e.algorithm === 'HYBRID_QUANTUM_CIRCULAR_MEMETIC')!;
  console.log("  HQ-CCMO median phase events:", JSON.stringify(hq.events));
  check((hq.events?.qbit_not_gate_mutations ?? 0) > 0 && ((hq.events?.ccd_moves_accepted ?? 0) + (hq.events?.ccd_coupled_moves_accepted ?? 0)) > 0, 'HQ-CCMO logged real phase events (NOT-gate mutations, accepted CCD single/coupled moves)');
  const qi = comp.entries.find((e) => e.algorithm === "QUANTUM_QIEA")!;
  check((qi.events?.qbit_not_gate_mutations ?? 0) > 0, "QIEA logged NOT-gate mutations");
  const g = comp.entries.find((e) => e.algorithm === "GREEDY_BASELINE")!;
  console.log("  greedy convergence checkpoints:", (g.convergence || []).map((c) => c.evals).join(","));

  // ------------------------------------------------------------------ ablation
  console.log('\n=== ABLATION M0-M5 ===');
  const abl = comp.ablation!;
  check(abl.models.length === 6, '6 ablation variants');
  abl.models.forEach((m) => console.log(`  ${m.modelId} ${m.name.padEnd(42)} HV ${m.hypervolume.toFixed(4)}  dHV ${m.deltaHvPct.toFixed(2)}%  p ${m.wilcoxonPValue?.toFixed(4) ?? '-'}  ${m.empiricalVerdict}`));

  // ------------------------------------------------------------------ sensitivity (Fig 27)
  const sens = await runSensitivityRemote(collectRepoSmells(summary), cfg, { popSize: [10, 20, 40] }, { runs: 3, graph: summary.knowledgeGraphBefore });

  // ------------------------------------------------------------------ plots
  const qa = extractOptimizerQualityAttributes(comp, summary);
  const plots = generateThesisAllPlotsData(summary, pipeline, comp, qa, abl, sens as any);
  const byAlg = new Map(comp.entries.map((e) => [e.algorithm, e]));
  const rows: Record<number, any[]> = {
    1: plots.plot1BeforeAfterQuality, 2: plots.plot2QualityImprovementPct, 3: plots.plot3OptimizerComparison, 4: plots.plot4SmellReduction,
    5: plots.plot5ComplexityReduction, 6: plots.plot6Defects4JPreservation, 7: plots.plot7RegressionRate, 8: plots.plot8QualityVsCorrectness,
    9: plots.plot9ParetoFront, 10: plots.plot10Hypervolume, 11: plots.plot11AblationStudy, 12: plots.plot12AblationLoss, 13: plots.plot13Convergence,
    14: plots.plot14SearchBudgetVsQuality, 15: plots.plot15RuntimeByOptimizer, 16: plots.plot16QualityVsRuntime, 17: plots.plot17ProjectSizeVsRuntime,
    18: plots.plot18ProjectSizeVsImprovement, 19: plots.plot19PerformanceByProject, 20: plots.plot20SmellTypeHeatmap, 21: plots.plot21ImprovementDistribution,
    22: plots.plot22RuntimeDistribution, 23: plots.plot23InitialQualityVsImprovement, 24: plots.plot24IssuesVsRuntime, 25: plots.plot25EffectSize,
    26: plots.plot26StatisticalSignificance, 27: plots.plot27ParameterSensitivity, 28: plots.plot28ParetoDiversity, 29: plots.plot29CandidateCount,
    30: plots.plot30StabilityAcrossRuns,
  };

  // data-to-source consistency checks per figure
  const consistency: Record<number, () => boolean> = {
    1: () => plots.plot1BeforeAfterQuality[0]?.before === pipeline.initialTotalSmells,
    2: () => plots.plot2QualityImprovementPct.every((r, i) => r.improvementPct === qa[i].tdrReductionPct),
    3: () => plots.plot3OptimizerComparison.every((r) => close(r.hv, byAlg.get(comp.entries.find((e) => e.algorithmName === r.algorithm)!.algorithm)!.hypervolume)),
    9: () => {
      const ref = plots.plot9ParetoFront.filter((p) => p.isNonDominated);
      const all = plots.plot9ParetoFront;
      return ref.length === comp.referenceFront!.length && ref.every((p) => !all.some((q) => q.riskScore < p.riskScore - 1e-9 && q.debtReductionPct > p.debtReductionPct + 1e-9));
    },
    10: () => plots.plot10Hypervolume.every((r, i) => close(r.hypervolume, comp.entries[i].hypervolume) && close(r.igdPlus, comp.entries[i].igdPlus)),
    11: () => plots.plot11AblationStudy.every((r, i) => close(r.hypervolume, abl.models[i].hypervolume)),
    12: () => plots.plot12AblationLoss.every((r) => close(r.deltaHvPct, abl.models.find((m) => m.modelId === r.modelId)!.deltaHvPct)),
    13: () => plots.convergenceSeries.length === 12 && plots.convergenceSeries.every(({ key }) => {
      const e = byAlg.get(key as any)!;
      const v = plots.plot13Convergence.map((r) => r[key]).filter((x): x is number => typeof x === "number");
      const logged = (e.convergence || []).map((c) => c.hvMedian);
      return v.length === logged.length && v.every((x, i) => close(x, logged[i] as number) && (i === 0 || x >= v[i - 1] - 1e-12));
    }),
    14: () => plots.plot14SearchBudgetVsQuality.every((r) => plots.convergenceSeries.every(({ key }) => r[key] === (plots.plot13Convergence.find((c) => c.iteration === r.budgetTrials) || {})[key])),
    15: () => plots.plot15RuntimeByOptimizer.every((r, i) => r.runtimeMs === comp.entries[i].executionTimeMs),
    16: () => plots.plot16QualityVsRuntime.every((r, i) => close(r.qualityGainPct, Number((comp.entries[i].hypervolume * 100).toFixed(2)))),
    20: () => plots.plot20SmellTypeHeatmap.length > 0 && plots.plot20SmellTypeHeatmap.every((r) => ['hqCcmo', 'qiea', 'nsga2', 'motpe', 'ga', 'cmaes'].every((k) => typeof r[k] === 'number' && (r[k] as number) >= 0 && (r[k] as number) <= 100)),
    21: () => plots.plot21ImprovementDistribution.every((b, i) => close(b.median, comp.entries[i].hvStats!.median!) && b.min <= b.q1 && b.q1 <= b.median && b.median <= b.q3 && b.q3 <= b.max),
    22: () => plots.plot22RuntimeDistribution.every((b, i) => close(b.median, comp.entries[i].runtimeStats!.median!)),
    25: () => plots.plot25EffectSize.every((r) => r.ciLower <= r.a12 + 1e-9 && r.a12 <= r.ciUpper + 1e-9),
    26: () => plots.plot26StatisticalSignificance.every((r, i) => close(r.pValue, Number((comp.entries[i + 1].stats!.pVsBestHolm ?? 1).toFixed(5))) && r.significant === r.pValue < 0.05),
    27: () => plots.plot27ParameterSensitivity.length === 3,
    28: () => plots.plot28ParetoDiversity.every((r, i) => close(r.spacingMetric, comp.entries[i].spacingMetric)),
    29: () => plots.plot29CandidateCount.every((r, i) => r.candidatesEvaluated === comp.entries[i].totalEvaluated && r.paretoOptimalFound === comp.entries[i].paretoSize),
    30: () => plots.plot30StabilityAcrossRuns.every((b, i) => close(b.median, comp.entries[i].igdStats!.median!)),
  };

  console.log('\n=== 30 FIGURES ===');
  for (const m of THESIS_PLOTS_METADATA) {
    const data = rows[m.id];
    const status = data.length ? `${String(data.length).padStart(3)} rows` : '  EMPTY ';
    const reason = plots.availability[m.id];
    const consistent = consistency[m.id] ? consistency[m.id]() : null;
    if (consistent === false) failures++;
    console.log(`  Fig ${String(m.id).padStart(2)} ${m.title.padEnd(44)} ${status}  consistency: ${consistent === null ? 'n/a ' : consistent ? 'PASS' : 'FAIL'}`);
    if (reason) console.log(`         note: ${reason}`);
    if (plots.interpretations[m.id]) console.log(`         finding: ${plots.interpretations[m.id].slice(0, 240)}`);
    if (data.length && !plots.interpretations[m.id] && !reason && ![9, 12, 14, 16, 20, 22, 25, 27, 28, 30].includes(m.id)) console.log("         (no data-driven finding text)");
    if (!data.length && !reason) {
      failures++;
      console.log('         FAIL: empty figure without an explanation');
    }
  }
  console.log(`\nnot measured in pipeline: ${pipeline.notMeasured.join(' | ')}`);
  console.log(`\nRESULT: ${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('ERROR', e);
  process.exit(1);
});
