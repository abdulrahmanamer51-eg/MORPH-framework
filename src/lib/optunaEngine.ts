/**
 * Client for the Python optimizer service (optimizer_service/, called via server.ts).
 * All optimisation runs happen in Python with real Optuna / pymoo and the custom metaheuristics;
 * there is no in-browser approximation any more, so results are never silently simulated.
 */
import {
  AblationModelVariant,
  CodeKnowledgeGraph,
  CodeSmell,
  MultiOptimizerComparison,
  OptimizationResult,
  OptimizationTrial,
  OptimizerAlgorithm,
  OptimizerBenchmarkEntry,
  OptimizerConfig,
  RepoAblationStudyResult,
} from '../types';
import { buildOptimizerPayload } from './optimizerProblem';

/** Message for a browser-level network failure (the API server itself is unreachable, not a tool error). */
export const serverUnreachableMessage = (err: any) =>
  `Lost connection to the API server (${err?.message || err}). The "npm run dev" process stopped or the PC went to ` +
  `sleep: check its terminal for a crash message and restart it.`;

/** True if the Express API answers /api/health (3 tries, 3 s apart: one probe can fail while the PC is swapping). */
export async function apiServerReachable(): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if ((await fetch('/api/health', { cache: 'no-store' })).ok) return true;
    } catch {
      // retry below
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

async function callService(command: 'benchmark' | 'ablation' | 'optimize' | 'sensitivity', body: unknown): Promise<any> {
  let resp: Response;
  try {
    resp = await fetch(`/api/optimizer/${command}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err: any) {
    throw new Error(serverUnreachableMessage(err));
  }
  const data = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
  if (!resp.ok || data?.error) {
    throw new Error(`Optimizer service error: ${data?.error || resp.status}`);
  }
  return data;
}

function settings(config: OptimizerConfig, runs?: number) {
  return {
    budget: Math.max(10, config.nTrials || 3000),
    runs: runs ?? config.benchmarkRuns ?? 10,
    seed: config.seed ?? 1,
    seeding: config.seeding ?? 'extremes',
    tune: !!config.tune,
    tuneRuns: config.tuneRuns ?? 3,
    // Only explicit overrides; otherwise each algorithm keeps its own default / tuned parameters.
    params: {
      ...(config.popSize ? { popSize: config.popSize } : {}),
      nStartupTrials: config.nStartupTrials ?? 10,
    },
  };
}

const finite = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function toResult(entry: any, smells: CodeSmell[], smellIds: string[]): OptimizationResult {
  const byId = new Map(smells.map((s) => [s.id, s]));
  const ordered = smellIds.map((id) => byId.get(id)!).filter(Boolean);
  const trials: OptimizationTrial[] = (entry.sampledTrials || []).map((t: any) => ({ ...t }));
  const paretoFront: OptimizationTrial[] = (entry.front || []).map((p: any, i: number) => ({
    trialNumber: i + 1,
    decisions: p.decisions,
    riskScore: p.risk,
    debtScore: p.debt,
    effortScore: p.effort,
    isParetoOptimal: true,
  }));
  const knee = entry.knee;
  const bestTrial: OptimizationTrial = knee
    ? { trialNumber: 0, decisions: knee.decisions, riskScore: knee.risk, debtScore: knee.debt, effortScore: knee.effort, isParetoOptimal: true }
    : { trialNumber: 0, decisions: [], riskScore: 0, debtScore: 0, effortScore: 0, isParetoOptimal: true };
  const approvedSmells = ordered.filter((_, i) => bestTrial.decisions[i] === 1);
  const rejectedSmells = ordered.filter((_, i) => bestTrial.decisions[i] !== 1);

  // Measured main effect: mean residual debt of sampled trials with x_i = 0 minus with x_i = 1.
  const paramImportances = ordered
    .map((s, i) => {
      const on = trials.filter((t) => t.decisions[i] === 1);
      const off = trials.filter((t) => t.decisions[i] === 0);
      const mean = (arr: OptimizationTrial[]) => (arr.length ? arr.reduce((a, t) => a + t.debtScore, 0) / arr.length : 0);
      return { param: s.name.length > 20 ? `${s.name.slice(0, 18)}..` : s.name, importance: Number((mean(off) - mean(on)).toFixed(3)) };
    })
    .sort((a, b) => b.importance - a.importance);

  return {
    algorithm: entry.algorithm,
    totalEvaluated: Math.round(finite(entry.evaluations?.median)),
    approvedSmells,
    rejectedSmells,
    trials,
    paretoFront,
    orderedSmellIds: ordered.map((s) => s.id),
    bestTrial,
    summary:
      `${entry.algorithmName} [${entry.implementation}] — representative run (seed ${entry.representativeSeed}, median HV): ` +
      `${paretoFront.length} non-dominated solutions, knee approves ${approvedSmells.length}/${ordered.length} fixes ` +
      `(residual debt ${bestTrial.debtScore.toFixed(2)}, risk ${bestTrial.riskScore.toFixed(2)}).`,
    executionTimeMs: Math.round(finite(entry.runtimeMs?.median)),
    paramImportances,
    engine: entry.implementation,
  };
}

function toEntry(entry: any, smells: CodeSmell[], smellIds: string[], recommended: string): OptimizerBenchmarkEntry {
  const result = toResult(entry, smells, smellIds);
  const s = entry.stats || {};
  return {
    algorithm: entry.algorithm,
    algorithmName: entry.algorithmName,
    category: entry.category,
    implementation: entry.implementation,
    description: entry.description,
    rank: entry.rank,
    executionTimeMs: result.executionTimeMs,
    totalEvaluated: result.totalEvaluated,
    paretoSize: result.paretoFront.length,
    hypervolume: Number(finite(entry.hv?.median).toFixed(4)),
    igdPlus: Number(finite(entry.igdPlus?.median, 1).toFixed(4)),
    spacingMetric: Number(finite(entry.spacing?.median).toFixed(4)),
    approvedFixes: result.approvedSmells.length,
    rejectedFixes: result.rejectedSmells.length,
    bestDebtScore: result.bestTrial.debtScore,
    bestRiskScore: result.bestTrial.riskScore,
    bestEffortScore: result.bestTrial.effortScore,
    tdrReductionPct: Math.round(finite(entry.kneeTdrReductionPct)),
    isRecommended: entry.algorithm === recommended,
    result,
    wilcoxonPValue: s.pVsBaselineHolm ?? null,
    a12EffectSize: s.a12VsBaseline ?? null,
    convergenceGen: Math.round(finite(entry.convergenceEval?.median)),
    accuracyPct: null,
    quantumTunnelingEvents: entry.events?.qbit_not_gate_mutations,
    cyclicLoopsResolved: null,
    runs: entry.perRun?.length,
    hvStats: entry.hv,
    igdStats: entry.igdPlus,
    spacingStats: entry.spacing,
    runtimeStats: entry.runtimeMs,
    perRunHv: (entry.perRun || []).map((r: any) => r.hv),
    convergence: entry.convergence,
    stats: s,
    events: entry.events,
    params: entry.params,
  };
}

export function mapAblation(raw: any, repoName = '', totalSmells = 0): RepoAblationStudyResult {
  const models: AblationModelVariant[] = (raw.models || []).map((m: any) => {
    const f = m.flags || {};
    const s = m.stats || {};
    const knee = m.knee;
    const riskBound = raw.experiment?.normalization?.riskBound || 1;
    return {
      modelId: m.algorithm,
      name: m.algorithmName,
      description: m.description,
      hasQuantumExploration: !!f.quantum,
      hasCircularDecoupling: !!f.circular,
      hasMemeticLocalSearch: !!f.memetic,
      hasGraphBlastRadius: !!f.graph,
      hasMultiObjectiveWeights: !!f.multi_objective,
      hypervolume: Number(finite(m.hv?.median).toFixed(4)),
      deltaHvPct: Number(finite(m.deltaHvPct).toFixed(2)),
      igdPlus: Number(finite(m.igdPlus?.median, 1).toFixed(4)),
      invariantAccuracyPct: null,
      deltaAccuracyPct: null,
      blastRadiusRisk: knee ? Number(((knee.risk / riskBound) * 100).toFixed(1)) : 0,
      deltaRiskSurgePct: 0,
      tdrReductionPct: Math.round(finite(m.kneeTdrReductionPct)),
      circularLoopsResolved: null,
      mutationScorePct: null,
      cyclomaticReductionPct: null,
      executionTimeMs: Math.round(finite(m.runtimeMs?.median)),
      wilcoxonPValue: s.pVsFullHolm ?? null,
      a12EffectSize: s.a12VsFull ?? null,
      empiricalVerdict: m.verdict,
      architecturalImplication: `Median HV ${finite(m.hv?.median).toFixed(4)} (IQR ${finite(m.hv?.q1).toFixed(4)}–${finite(m.hv?.q3).toFixed(4)}) over ${m.perRun?.length ?? 0} runs.`,
      hvStats: m.hv,
      runs: m.perRun?.length,
    };
  });
  const m0 = models.find((m) => m.modelId === 'M0');
  models.forEach((m) => {
    if (m0 && m0.blastRadiusRisk > 0) m.deltaRiskSurgePct = Number((((m.blastRadiusRisk - m0.blastRadiusRisk) / m0.blastRadiusRisk) * 100).toFixed(1));
  });
  const best = [...models].sort((a, b) => b.hypervolume - a.hypervolume)[0];
  const keyFindings = models
    .filter((m) => m.modelId !== 'M0')
    .map((m) => `${m.name}: ΔHV ${m.deltaHvPct >= 0 ? '+' : ''}${m.deltaHvPct}% vs M0 (Holm p = ${m.wilcoxonPValue?.toFixed(4) ?? 'n/a'}, A12 = ${m.a12EffectSize?.toFixed(3) ?? 'n/a'}) — ${m.empiricalVerdict}`);
  const significant = models.filter((m) => m.modelId !== 'M0' && m.wilcoxonPValue !== null && m.wilcoxonPValue < 0.05 && (m.a12EffectSize ?? 0.5) < 0.5);
  return {
    timestamp: new Date().toISOString(),
    repoName,
    totalSmells,
    models,
    fullModelWinner: best ? best.name : 'n/a',
    keyFindings,
    theoreticalConclusion: significant.length
      ? `Components whose removal significantly lowers HV (Holm-adjusted, alpha 0.05): ${significant.map((m) => m.name).join('; ')}. Other components show no demonstrated contribution on this problem instance.`
      : 'No ablated component produced a statistically significant HV loss on this problem instance; the contribution of individual components is not demonstrated here.',
    experiment: raw.experiment,
  };
}

/** Single optimisation run of one algorithm (Python service). */
export async function runOptimization(
  smells: CodeSmell[],
  config: OptimizerConfig,
  graph?: CodeKnowledgeGraph | null
): Promise<OptimizationResult> {
  const payload = { ...buildOptimizerPayload(smells, config, graph), ...settings(config, 1), algorithm: config.algorithm };
  const data = await callService('optimize', payload);
  return toResult(data.entry, smells, data.smellIds);
}

/** Multi-run benchmark of all (or selected) algorithms with identical budgets and real statistics. */
export async function runAllOptimizersBenchmark(
  smells: CodeSmell[],
  config: OptimizerConfig,
  opts: { graph?: CodeKnowledgeGraph | null; runs?: number; includeAblation?: boolean; algorithms?: OptimizerAlgorithm[]; repoName?: string } = {}
): Promise<MultiOptimizerComparison> {
  if (smells.length === 0) throw new Error('No detected smells: there is nothing to optimise.');
  const payload = {
    ...buildOptimizerPayload(smells, config, opts.graph),
    ...settings(config, opts.runs),
    includeAblation: !!opts.includeAblation,
    algorithms: opts.algorithms,
  };
  const data = await callService('benchmark', payload);
  const rec = data.recommendation;
  const entries: OptimizerBenchmarkEntry[] = data.entries.map((e: any) => toEntry(e, smells, data.smellIds, rec.recommendedAlgorithm));
  const fastest = [...entries].sort((a, b) => a.executionTimeMs - b.executionTimeMs)[0];
  const exp = data.experiment;
  return {
    timestamp: new Date().toISOString(),
    totalSmells: smells.length,
    entries,
    bestAlgorithm: rec.recommendedAlgorithm,
    hypervolumeLeader: entries[0].algorithm,
    fastestAlgorithm: fastest.algorithm,
    summary:
      `${entries.length} optimizers × ${exp.runs} seeded runs × ${exp.budget} evaluations on ${smells.length} smells ` +
      `(${exp.nCouplingEdges} coupling edges). ${rec.reasoning}`,
    academicTradeoffRecommendation: rec,
    experiment: exp,
    referenceFront: data.referenceFront,
    ablation: data.ablation ? mapAblation(data.ablation, opts.repoName, smells.length) : undefined,
  };
}

export async function runAblationStudyRemote(
  smells: CodeSmell[],
  config: OptimizerConfig,
  opts: { graph?: CodeKnowledgeGraph | null; runs?: number; repoName?: string } = {}
): Promise<RepoAblationStudyResult> {
  const payload = { ...buildOptimizerPayload(smells, config, opts.graph), ...settings(config, opts.runs) };
  return mapAblation(await callService('ablation', payload), opts.repoName, smells.length);
}

export async function runSensitivityRemote(
  smells: CodeSmell[],
  config: OptimizerConfig,
  grid: Record<string, (number | string)[]>,
  opts: { graph?: CodeKnowledgeGraph | null; runs?: number } = {}
): Promise<{ parameter: string; value: number | string; hv: any }[]> {
  const payload = { ...buildOptimizerPayload(smells, config, opts.graph), ...settings(config, opts.runs), algorithm: config.algorithm, grid };
  return (await callService('sensitivity', payload)).rows;
}
