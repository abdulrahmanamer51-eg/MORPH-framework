/**
 * Thesis plot datasets — derived ONLY from logged results:
 *  - optimizer benchmark / ablation / sensitivity runs of the Python service (per-run HV, IGD+, runtime,
 *    convergence history, fronts, statistics);
 *  - the repository pipeline (re-analysed smells / complexity, real test runs, real SonarQube scans).
 * When the data needed for a figure was not produced, the series is empty and `availability[id]`
 * explains what has to be run. No curve, constant or multiplier is used to fill a figure.
 */

import {
  RepoScanSummary,
  RepoPipelineResult,
  MultiOptimizerComparison,
  OptimizerQualityAttributes,
  RepoAblationStudyResult,
  OptimizerBenchmarkEntry,
  DistributionStats,
} from '../types';
import { extractOptimizerQualityAttributes, runRepoAblationStudy } from './ablationStudyEngine';

export interface ThesisPlotMetadata {
  id: number;
  title: string;
  graphType: string;
  variables: string;
  purpose: string;
  priority: 3 | 4 | 5;
  researchQuestion: string;
  category: 'quality' | 'correctness' | 'pareto' | 'ablation' | 'convergence' | 'statistical';
  categoryLabel: string;
  figureCaption: string;
  /** How to read the figure. The data-driven finding is in ThesisAllPlotsData.interpretations[id]. */
  academicInterpretation: string;
}

export interface BoxPlotStats {
  name: string;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  mean: number;
  outliers: number[];
  category?: string;
}

type Num = number | null;

export interface ThesisAllPlotsData {
  plot1BeforeAfterQuality: { metric: string; before: number; after: number; unit: string; changePct: number }[];
  plot2QualityImprovementPct: { algorithm: string; improvementPct: number; debtSavedPct: number; category: string }[];
  plot3OptimizerComparison: { algorithm: string; overallScore: number; rank: number; hv: number; tdr: number; category: string }[];
  plot4SmellReduction: { smellType: string; initial: number; remediated: number; reductionPct: number }[];
  plot5ComplexityReduction: { metric: string; before: number; after: number; reductionPct: number; unit: string }[];
  plot6Defects4JPreservation: { suite: string; testsBefore: number; testsAfter: number; passingRatePct: number; invariantScore: number }[];
  plot7RegressionRate: { algorithm: string; regressionRatePct: number; invariantsBroken: number; safetyRating: string }[];
  plot8QualityVsCorrectness: { id: string; name: string; qualityGainPct: number; correctnessPct: number; isParetoOptimal: boolean; riskLevel: string }[];
  plot9ParetoFront: { id: number; debtReductionPct: number; riskScore: number; isNonDominated: boolean; algorithm: string }[];
  plot10Hypervolume: { algorithm: string; hypervolume: number; igdPlus: number; rank: number; category: string }[];
  plot11AblationStudy: { modelId: string; name: string; accuracyPct: Num; hypervolume: number; tdrReductionPct: number; component: string }[];
  plot12AblationLoss: { modelId: string; name: string; deltaAccuracyPct: Num; deltaHvPct: number; deltaRiskSurgePct: number }[];
  plot13Convergence: { iteration: number; [key: string]: number | null }[];
  plot14SearchBudgetVsQuality: { budgetTrials: number; [key: string]: number | null }[];
  plot15RuntimeByOptimizer: { algorithm: string; runtimeMs: number; runtimeSec: number; category: string }[];
  plot16QualityVsRuntime: { algorithm: string; runtimeMs: number; qualityGainPct: number; efficiencyRatio: number; category: string }[];
  plot17ProjectSizeVsRuntime: { fileOrModule: string; loc: number; runtimeMs: number; smellsCount: number }[];
  plot18ProjectSizeVsImprovement: { fileOrModule: string; loc: number; improvementPct: number; complexityReductionPct: number }[];
  plot19PerformanceByProject: { project: string; hqCcmoTdr: Num; nsga2Tdr: Num; motpeTdr: Num; gaTdr: Num; testPreservationPct: Num }[];
  plot20SmellTypeHeatmap: { smellType: string; [key: string]: number | string | null }[];
  plot21ImprovementDistribution: BoxPlotStats[];
  plot22RuntimeDistribution: BoxPlotStats[];
  plot23InitialQualityVsImprovement: { file: string; initialDebtMin: number; initialSmells: number; improvementPct: number; debtSavedMin: number }[];
  plot24IssuesVsRuntime: { file: string; issuesCount: number; runtimeMs: number; complexity: number }[];
  plot25EffectSize: { pair: string; a12: number; cohenD: number; ciLower: number; ciUpper: number; magnitude: string }[];
  plot26StatisticalSignificance: { comparison: string; pValue: number; zScore: number; significant: boolean; stars: string; ci95: string }[];
  plot27ParameterSensitivity: { parameter: string; value: string | number; hypervolume: number; f1Score: Num; invariantPct: Num }[];
  plot28ParetoDiversity: { algorithm: string; spacingMetric: number; spreadDelta: number; paretoSolutionsCount: number }[];
  plot29CandidateCount: { algorithm: string; candidatesEvaluated: number; paretoOptimalFound: number; ratioPct: number }[];
  plot30StabilityAcrossRuns: BoxPlotStats[];
  /** Series (algorithm id -> display name) present in Fig 13 / 14, in rank order. */
  convergenceSeries: { key: string; label: string }[];
  /** Reason a figure has no data (missing => data available). */
  availability: Record<number, string>;
  /** Data-driven one-line finding per figure (only when data exists). */
  interpretations: Record<number, string>;
}

const RQ = {
  q: { category: 'quality' as const, categoryLabel: 'Code Quality & Complexity', researchQuestion: 'RQ1: Code Quality & Remediation' },
  c: { category: 'correctness' as const, categoryLabel: 'Correctness & Defects4J Safety', researchQuestion: 'RQ2: Functional Correctness & Safety' },
  p: { category: 'pareto' as const, categoryLabel: 'Multi-Objective & Pareto Optimization', researchQuestion: 'RQ3: Multi-Objective Search Quality' },
  a: { category: 'ablation' as const, categoryLabel: 'Ablation Studies M0–M5', researchQuestion: 'RQ4: Ablation Studies M0–M5' },
  v: { category: 'convergence' as const, categoryLabel: 'Convergence, Budget & Scalability', researchQuestion: 'RQ5: Convergence, Budget & Scalability' },
  s: { category: 'statistical' as const, categoryLabel: 'Distributions & Statistical Rigor', researchQuestion: 'RQ6: Robustness & Empirical Stability' },
};

const meta = (
  id: number, title: string, graphType: string, variables: string, purpose: string, priority: 3 | 4 | 5,
  rq: (typeof RQ)[keyof typeof RQ], figureCaption: string, academicInterpretation: string
): ThesisPlotMetadata => ({ id, title, graphType, variables, purpose, priority, ...rq, figureCaption, academicInterpretation });

export const THESIS_PLOTS_METADATA: ThesisPlotMetadata[] = [
  meta(1, 'Before vs After Code Quality', 'Grouped Bar', 'Measured quality metrics before / after refactoring', 'RQ1: Does the approach improve repository code quality?', 5, RQ.q,
    'Figure 1: Quality metrics of the original vs refactored code (heuristic analyzer; SonarQube measures when a scanner run is configured).',
    'Compare bars per metric; report SonarQube rows when available, heuristic rows otherwise, and state which.'),
  meta(2, 'Planned Debt Reduction by Optimizer', 'Bar', 'Knee-solution TDR % per optimizer (optimizer model)', 'RQ1: How much debt does each optimizer plan to remove?', 5, RQ.q,
    'Figure 2: Planned technical-debt reduction of each optimizer’s knee solution (objective model, not re-measured code).',
    'Planned values only; the realised reduction is Figure 1 / 4 for the optimizer actually used.'),
  meta(3, 'Optimizer Ranking by Median Hypervolume', 'Ranked Bar', 'Median HV × 100 per optimizer', 'RQ3: How do optimizers rank on Pareto quality?', 5, RQ.s,
    'Figure 3: Optimizers ranked by median hypervolume over independent seeded runs with equal evaluation budgets.',
    'Ranking alone is not evidence of superiority; read together with Figures 25–26.'),
  meta(4, 'Code Smell Reduction by Type', 'Grouped Bar', 'Smell type × detected vs no longer detected', 'RQ1: Which smell types are removed?', 5, RQ.q,
    'Figure 4: Smells detected before refactoring and those no longer detected after re-analysing the refactored code.',
    'Counts come from re-running the same analyzer on the LLM output.'),
  meta(5, 'Structural Complexity Reduction', 'Grouped Bar', 'Branch complexity (and SonarQube complexity / cognitive complexity if scanned)', 'RQ1: Is structural complexity reduced?', 5, RQ.q,
    'Figure 5: Complexity before and after refactoring, measured on the code.',
    'Heuristic branch complexity approximates McCabe; cite SonarQube values when present.'),
  meta(6, 'Test Preservation', 'Bar', 'Passing tests before vs after', 'RQ2: Does refactoring preserve behaviour?', 5, RQ.c,
    'Figure 6: Passing tests of the repository’s own suite on the original and refactored checkout.',
    'Any passing→failing test is a regression; see the verification log for test ids.'),
  meta(7, 'Regression Rate by Optimizer', 'Bar', 'Regression % × optimizer', 'RQ2: Do optimizers differ in regressions?', 4, RQ.c,
    'Figure 7: Regression rate when each optimizer’s plan is refactored and tested.',
    'Requires refactoring + testing each optimizer’s plan separately (not done by the default pipeline).'),
  meta(8, 'Quality vs Correctness Trade-Off', 'Scatter', 'Planned TDR % vs test preservation % per optimizer', 'RQ2: Does quality gain cost correctness?', 4, RQ.c,
    'Figure 8: Planned debt reduction vs measured test preservation per optimizer.',
    'Requires per-optimizer test runs (see Figure 7).'),
  meta(9, 'Pareto Front (Debt vs Risk)', 'Scatter', 'Normalised debt reduction vs normalised risk', 'RQ3: What trade-offs are available?', 5, RQ.p,
    'Figure 9: Union reference front (non-dominated over all runs) and each optimizer’s representative-run front.',
    'Points flagged non-dominated belong to the reference front over all optimizers and runs.'),
  meta(10, 'Hypervolume & IGD+ by Optimizer', 'Bar', 'Median HV (ref. point 1.1,1.1) and median IGD+', 'RQ3: Compare Pareto coverage and convergence.', 4, RQ.p,
    'Figure 10: Median HV (problem-fixed normalisation, reference point (1.1, 1.1)) and IGD+ against the union reference front.',
    'Higher HV and lower IGD+ are better; see Fig. 21 for spread across runs.'),
  meta(11, 'Component Ablation (M0–M5)', 'Grouped Bar', 'HQ-CCMO with one component disabled', 'RQ4: What does each component contribute?', 5, RQ.a,
    'Figure 11: Median HV and planned TDR of HQ-CCMO (M0) and variants with one component disabled (equal budgets, same seeds).',
    'A component contributes only if its removal lowers HV significantly (Holm-adjusted).'),
  meta(12, 'Ablation HV Change', 'Divergent Bar', 'ΔHV % and Δrisk % vs M0', 'RQ4: How large is each component’s effect?', 5, RQ.a,
    'Figure 12: Relative HV change and knee-risk change of each ablated variant vs M0.',
    'Negative ΔHV = loss when the component is removed.'),
  meta(13, 'Convergence (HV vs Evaluations)', 'Line', 'Median archive HV at evaluation checkpoints', 'RQ5: How fast do optimizers converge?', 4, RQ.v,
    'Figure 13: Median hypervolume of the non-dominated archive versus number of evaluations across runs (all 12 optimizers). The greedy baseline stops at n+1 evaluations.',
    'Curves are logged during the runs; x-axis is evaluations, not generations.'),
  meta(14, 'Search Budget vs Quality', 'Line', 'Median HV at budget checkpoints', 'RQ5: Do more evaluations pay off?', 4, RQ.v,
    'Figure 14: Median HV reached at selected evaluation budgets (from the logged convergence history).',
    'Identify where the curve flattens; budgets beyond the run budget are not extrapolated.'),
  meta(15, 'Runtime by Optimizer', 'Bar', 'Median wall-clock time per run', 'RQ5: What is the computational cost?', 4, RQ.v,
    'Figure 15: Median runtime per run (runs may execute in parallel processes; use workers=1 for clean timing).',
    'Runtime includes library overhead (e.g. Optuna TPE model fitting).'),
  meta(16, 'Quality vs Runtime', 'Scatter', 'Median runtime vs median HV', 'RQ5: Quality-to-cost trade-off', 5, RQ.v,
    'Figure 16: Median runtime versus median hypervolume per optimizer.',
    'Upper-left is better.'),
  meta(17, 'Project Size vs Runtime', 'Scatter', 'LOC vs runtime', 'RQ5: Does the pipeline scale?', 4, RQ.v,
    'Figure 17: Requires per-file / per-project runtime logging across several repositories.',
    'Run the pipeline on repositories of different sizes and record runtimes.'),
  meta(18, 'File Size vs Measured Improvement', 'Scatter', 'LOC vs measured debt / complexity reduction', 'RQ5: Does size affect effectiveness?', 4, RQ.v,
    'Figure 18: Per-file measured improvement after refactoring vs file size.',
    'Only files actually refactored by the LLM are meaningful.'),
  meta(19, 'Performance Across Projects', 'Grouped Bar', 'Planned TDR per project', 'RQ6: Is performance consistent across projects?', 4, RQ.s,
    'Figure 19: Planned TDR per optimizer for each analysed project (one row per pipeline run).',
    'Needs one benchmark per subject project; only the current repository is included here.'),
  meta(20, 'Planned Fix Rate by Smell Type', 'Heatmap', 'Smell type × optimizer: % approved in knee solution', 'RQ1: Which optimizers prioritise which smell types?', 4, RQ.q,
    'Figure 20: Share of smells of each type selected for fixing by each optimizer’s knee solution.',
    'This is the optimizer plan, not remediation success.'),
  meta(21, 'Hypervolume Distribution', 'Box Plot', 'Per-run HV distribution', 'RQ6: How variable are results across seeds?', 4, RQ.s,
    'Figure 21: Distribution of hypervolume over independent seeded runs (min, Q1, median, Q3, max).',
    'Wide boxes indicate seed sensitivity; deterministic baselines have zero spread.'),
  meta(22, 'Runtime Distribution', 'Box Plot', 'Per-run runtime distribution', 'RQ6: How predictable is runtime?', 3, RQ.s,
    'Figure 22: Distribution of runtime over independent runs.',
    'Parallel execution adds noise.'),
  meta(23, 'Initial Debt vs Measured Improvement', 'Scatter', 'Initial estimated debt vs % removed per file', 'RQ5: Do worse files benefit more?', 3, RQ.v,
    'Figure 23: Per-file initial heuristic debt vs share removed after refactoring (re-measured).',
    'Compute a correlation coefficient from the exported data if needed.'),
  meta(24, 'Issues vs Runtime', 'Scatter', 'Issues per file vs runtime', 'RQ5: Does smell density drive runtime?', 3, RQ.v,
    'Figure 24: Requires per-file runtime logging (not recorded by the pipeline).',
    'Not available from the current logs.'),
  meta(25, 'Effect Sizes vs Best Optimizer', 'Forest Plot', 'Vargha–Delaney A12 with bootstrap 95% CI, Cohen’s d', 'RQ6: How large are differences in practice?', 4, RQ.s,
    'Figure 25: A12 of each optimizer’s HV against the top-ranked optimizer, with 2000-sample bootstrap 95% CI.',
    'A12 < 0.5 means the optimizer tends to have lower HV than the best; magnitude thresholds per Vargha & Delaney.'),
  meta(26, 'Statistical Significance (Mann-Whitney U, Holm)', 'Table', 'Holm-adjusted p vs best, z, bootstrap CI of median difference', 'RQ6: Are differences significant at α = 0.05?', 4, RQ.s,
    'Figure 26: Two-sided Wilcoxon rank-sum (Mann-Whitney U) tests of HV against the best optimizer with Holm–Bonferroni correction.',
    'Non-significant rows mean the ranking difference is not supported by the data.'),
  meta(27, 'Parameter Sensitivity', 'Bar', 'Median HV per hyperparameter value', 'RQ6: How sensitive is the optimizer to hyperparameters?', 4, RQ.s,
    'Figure 27: Median HV of the selected optimizer for each hyperparameter value (separate sensitivity runs).',
    'Separate seeded runs per setting; compare the spread with the run-to-run spread in Fig 21.'),
  meta(28, 'Pareto Diversity', 'Bar', 'Median Schott spacing and front extent', 'RQ3: How evenly spread are the fronts?', 3, RQ.p,
    'Figure 28: Median Schott spacing (lower = more uniform) and normalised front extent of the representative run.',
    'Spacing is 0 for fronts with fewer than two points.'),
  meta(29, 'Evaluations vs Non-Dominated Yield', 'Bar', 'Evaluations used vs non-dominated solutions found', 'RQ3: Search effort vs Pareto yield', 3, RQ.p,
    'Figure 29: Evaluations used and non-dominated solutions in the representative run.',
    'The greedy baseline uses at most n+1 evaluations.'),
  meta(30, 'IGD+ Distribution Across Seeds', 'Box Plot', 'Per-run IGD+ distribution', 'RQ6: Stability of convergence across seeds', 4, RQ.s,
    'Figure 30: Distribution of IGD+ against the union reference front over independent runs.',
    'Lower is better; compare spreads, not only medians.'),
];

// ----------------------------------------------------------------------------- helpers

const toBox = (name: string, d?: DistributionStats, category?: string): BoxPlotStats | null =>
  d && d.median !== null && d.min !== null && d.max !== null && d.q1 !== null && d.q3 !== null
    ? { name, min: d.min, q1: d.q1, median: d.median, q3: d.q3, max: d.max, mean: d.mean ?? d.median, outliers: [], category }
    : null;

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function a12(x: number[], y: number[]): number {
  let s = 0;
  x.forEach((a) => y.forEach((b) => (s += a > b ? 1 : a === b ? 0.5 : 0)));
  return x.length && y.length ? s / (x.length * y.length) : 0.5;
}

const median = (a: number[]) => {
  const s = [...a].sort((p, q) => p - q);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

function bootstrap(x: number[], y: number[], stat: (a: number[], b: number[]) => number, n = 2000): [number, number] {
  const rnd = mulberry32(12345);
  const pick = (a: number[]) => a.map(() => a[Math.floor(rnd() * a.length)]);
  const vals = Array.from({ length: n }, () => stat(pick(x), pick(y))).sort((p, q) => p - q);
  return [vals[Math.floor(0.025 * n)], vals[Math.floor(0.975 * n)]];
}

function cohenD(x: number[], y: number[]): number {
  const m = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
  const v = (a: number[], mu: number) => a.reduce((s, q) => s + (q - mu) ** 2, 0) / Math.max(1, a.length - 1);
  const mx = m(x), my = m(y);
  const pooled = Math.sqrt(((x.length - 1) * v(x, mx) + (y.length - 1) * v(y, my)) / Math.max(1, x.length + y.length - 2));
  return pooled > 0 ? (mx - my) / pooled : 0;
}

function zFromP(p: number): number {
  // inverse of two-sided normal tail (Acklam approximation of the quantile)
  const q = Math.min(Math.max(1 - p / 2, 1e-12), 1 - 1e-12);
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (q > 0.97575) {
    const t = Math.sqrt(-2 * Math.log(1 - q));
    return -(((((c[0] * t + c[1]) * t + c[2]) * t + c[3]) * t + c[4]) * t + c[5]) / ((((d[0] * t + d[1]) * t + d[2]) * t + d[3]) * t + 1);
  }
  const t = q - 0.5;
  const r = t * t;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * t) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

const SERIES: Record<string, string> = {
  hqCcmo: 'HYBRID_QUANTUM_CIRCULAR_MEMETIC',
  qiea: 'QUANTUM_QIEA',
  nsga2: 'OPTUNA_NSGA2',
  motpe: 'OPTUNA_MOTPE',
  ga: 'GREEDY_BASELINE',
  cmaes: 'OPTUNA_CMAES',
};

// ----------------------------------------------------------------------------- generator

export function generateThesisAllPlotsData(
  summary: RepoScanSummary,
  pipelineResult?: RepoPipelineResult | null,
  multiOptimizerComparison?: MultiOptimizerComparison | null,
  qualityAttributes?: OptimizerQualityAttributes[] | null,
  ablationStudy?: RepoAblationStudyResult | null,
  sensitivityRows?: { parameter: string; value: number | string; hv: DistributionStats }[] | null
): ThesisAllPlotsData {
  const comp = multiOptimizerComparison || pipelineResult?.multiOptimizerComparison || null;
  const entries: OptimizerBenchmarkEntry[] = comp?.entries || [];
  const qa = qualityAttributes && qualityAttributes.length ? qualityAttributes : extractOptimizerQualityAttributes(comp, summary);
  const ablation = ablationStudy?.models?.length ? ablationStudy : runRepoAblationStudy(summary, undefined, comp);
  const availability: Record<number, string> = {};
  const interpretations: Record<number, string> = {};
  const need = (ids: number[], reason: string) => ids.forEach((id) => (availability[id] = reason));
  const byAlg = new Map(entries.map((e) => [e.algorithm, e]));
  const nRuns = comp?.experiment?.runs ?? 0;

  if (!entries.length) need([2, 3, 9, 10, 13, 14, 15, 16, 20, 21, 22, 25, 26, 28, 29, 30], 'Run the multi-optimizer benchmark (Python service).');
  if (!ablation.models.length) need([11, 12], 'Run the benchmark with ablation enabled.');
  need([7, 8], 'Requires refactoring and testing each optimizer’s plan separately (not part of the pipeline).');
  need([17, 24], 'Requires per-file runtime logging across repositories (not recorded).');

  // 1 & 5 — measured before/after on code
  const plot1BeforeAfterQuality: ThesisAllPlotsData['plot1BeforeAfterQuality'] = [];
  const plot5ComplexityReduction: ThesisAllPlotsData['plot5ComplexityReduction'] = [];
  const change = (b: number, a: number) => (b ? Math.round(((b - a) / b) * 100) : 0);
  if (pipelineResult) {
    const p = pipelineResult;
    const smellsAfter = p.refactoredFiles.reduce((s, f) => s + (f.remainingSmells?.length ?? f.smellsCount), 0);
    const debtAfter = p.initialTotalDebtMinutes - p.remediatedDebtMinutes;
    plot1BeforeAfterQuality.push(
      { metric: 'Heuristic smells', before: p.initialTotalSmells, after: smellsAfter, unit: 'issues', changePct: change(p.initialTotalSmells, smellsAfter) },
      { metric: 'Heuristic remediation effort', before: p.initialTotalDebtMinutes, after: debtAfter, unit: 'min', changePct: change(p.initialTotalDebtMinutes, debtAfter) },
      { metric: 'Branch complexity (avg/file)', before: p.avgInitialComplexity, after: p.avgRefactoredComplexity, unit: 'branches', changePct: p.overallComplexityReductionPct }
    );
    plot5ComplexityReduction.push({ metric: 'Branch complexity (avg/file, heuristic)', before: p.avgInitialComplexity, after: p.avgRefactoredComplexity, reductionPct: p.overallComplexityReductionPct, unit: 'branches' });
    const sq = p.sonarComparison;
    if (sq) {
      const row = (metric: string, key: string, unit: string, target: typeof plot1BeforeAfterQuality) => {
        const b = sq.before.measures[key];
        const a = sq.after.measures[key];
        if (b !== null && a !== null && b !== undefined && a !== undefined) target.push({ metric, before: b, after: a, unit, changePct: change(b, a) });
      };
      row('SonarQube code smells', 'code_smells', 'issues', plot1BeforeAfterQuality);
      row('SonarQube technical debt', 'sqale_index', 'min', plot1BeforeAfterQuality);
      row('SonarQube bugs', 'bugs', 'issues', plot1BeforeAfterQuality);
      const cx: any[] = [];
      row('SonarQube cyclomatic complexity', 'complexity', 'McCabe', cx);
      row('SonarQube cognitive complexity', 'cognitive_complexity', 'cognitive', cx);
      cx.forEach((r) => plot5ComplexityReduction.push({ metric: r.metric, before: r.before, after: r.after, reductionPct: r.changePct, unit: r.unit }));
    }
    interpretations[1] = `Measured on ${p.filesRefactoredCount} LLM-changed file(s): heuristic smells ${p.initialTotalSmells} → ${smellsAfter}${sq ? `; SonarQube code_smells ${sq.before.measures.code_smells} → ${sq.after.measures.code_smells}` : ' (no SonarQube scan configured)'}.`;
  } else {
    need([1, 4, 5, 6, 18, 23], 'Run the repository pipeline (refactoring + re-analysis).');
  }

  // 2, 3, 10, 15, 16, 28, 29 — benchmark tables
  const plot2QualityImprovementPct = qa.map((q) => ({
    algorithm: q.algorithmName,
    improvementPct: q.tdrReductionPct,
    debtSavedPct: q.debtMinutesSaved + q.residualDebtMinutes > 0 ? Math.round((q.debtMinutesSaved / (q.debtMinutesSaved + q.residualDebtMinutes)) * 100) : 0,
    category: q.category,
  }));
  const plot3OptimizerComparison = entries.map((e) => ({
    algorithm: e.algorithmName, overallScore: Number((e.hypervolume * 100).toFixed(2)), rank: e.rank ?? 0, hv: e.hypervolume, tdr: e.tdrReductionPct, category: e.category,
  }));
  const plot10Hypervolume = entries.map((e) => ({ algorithm: e.algorithmName, hypervolume: e.hypervolume, igdPlus: e.igdPlus, rank: e.rank ?? 0, category: e.category }));
  const plot15RuntimeByOptimizer = entries.map((e) => ({ algorithm: e.algorithmName, runtimeMs: e.executionTimeMs, runtimeSec: Number((e.executionTimeMs / 1000).toFixed(2)), category: e.category }));
  const plot16QualityVsRuntime = entries.map((e) => ({
    algorithm: e.algorithmName, runtimeMs: e.executionTimeMs, qualityGainPct: Number((e.hypervolume * 100).toFixed(2)),
    efficiencyRatio: e.executionTimeMs > 0 ? Number(((e.hypervolume * 1000) / e.executionTimeMs).toFixed(4)) : 0, category: e.category,
  }));
  const plot28ParetoDiversity = entries.map((e) => {
    const front = e.result.paretoFront;
    const rb = comp?.experiment?.normalization?.riskBound || 1;
    const db = comp?.experiment?.normalization?.debtBound || 1;
    const rs = front.map((t) => t.riskScore / rb);
    const ds = front.map((t) => t.debtScore / db);
    const extent = front.length > 1 ? Math.max(...rs) - Math.min(...rs) + Math.max(...ds) - Math.min(...ds) : 0;
    return { algorithm: e.algorithmName, spacingMetric: e.spacingMetric, spreadDelta: Number(extent.toFixed(4)), paretoSolutionsCount: e.paretoSize };
  });
  const plot29CandidateCount = entries.map((e) => ({
    algorithm: e.algorithmName, candidatesEvaluated: e.totalEvaluated, paretoOptimalFound: e.paretoSize,
    ratioPct: e.totalEvaluated ? Number(((e.paretoSize / e.totalEvaluated) * 100).toFixed(1)) : 0,
  }));
  if (entries.length) {
    const top = entries[0];
    interpretations[3] = `${top.algorithmName} has the highest median HV (${top.hypervolume}) over ${nRuns} runs; ${comp?.academicTradeoffRecommendation?.statisticalVerdict ?? ''}`;
    interpretations[10] = comp?.academicTradeoffRecommendation?.reasoning || '';
    const fastest = [...entries].sort((a, b) => a.executionTimeMs - b.executionTimeMs)[0];
    interpretations[15] = `Fastest: ${fastest.algorithmName} (${fastest.executionTimeMs} ms median per run).`;
  }

  if (entries.length) {
    const top = entries[0];
    const conv = [...entries].sort((a, b) => (a.convergenceGen ?? 0) - (b.convergenceGen ?? 0))[0];
    interpretations[2] = `Highest planned TDR: ${[...entries].sort((a, b) => b.tdrReductionPct - a.tdrReductionPct)[0].algorithmName} (${[...entries].sort((a, b) => b.tdrReductionPct - a.tdrReductionPct)[0].tdrReductionPct}%). Planned values only.`;
    interpretations[13] = `Fastest to 95% of its own final HV: ${conv.algorithmName} (median ${conv.convergenceGen} evaluations). Highest final median HV: ${top.algorithmName}.`;
    interpretations[21] = `Narrowest HV IQR: ${[...entries].sort((a, b) => ((a.hvStats?.q3 ?? 0) - (a.hvStats?.q1 ?? 0)) - ((b.hvStats?.q3 ?? 0) - (b.hvStats?.q1 ?? 0)))[0].algorithmName}; widest: ${[...entries].sort((a, b) => ((b.hvStats?.q3 ?? 0) - (b.hvStats?.q1 ?? 0)) - ((a.hvStats?.q3 ?? 0) - (a.hvStats?.q1 ?? 0)))[0].algorithmName}.`;
    interpretations[29] = `Largest representative-run front: ${[...entries].sort((a, b) => b.paretoSize - a.paretoSize)[0].algorithmName} (${[...entries].sort((a, b) => b.paretoSize - a.paretoSize)[0].paretoSize} points).`;
  }
  if (pipelineResult && pipelineResult.filesRefactoredCount === 0) {
    const why = `No file was changed by an LLM in this run (${pipelineResult.llmProviderUsed}); "after" equals "before".`;
    [1, 4, 5].forEach((id) => (interpretations[id] = (interpretations[id] ? interpretations[id] + " " : "") + why));
  }

  // 4 — smell types before/after (re-analysed)
  const plot4SmellReduction: ThesisAllPlotsData['plot4SmellReduction'] = [];
  if (pipelineResult) {
    const map = new Map<string, { initial: number; remediated: number }>();
    pipelineResult.refactoredFiles.forEach((f) =>
      f.smells.forEach((s) => {
        const key = s.metrics?.ruleId || s.name;
        const cur = map.get(key) || { initial: 0, remediated: 0 };
        cur.initial++;
        if (f.smellsFixed.includes(s.name)) cur.remediated++;
        map.set(key, cur);
      })
    );
    map.forEach((v, k) => plot4SmellReduction.push({ smellType: k, initial: v.initial, remediated: v.remediated, reductionPct: v.initial ? Math.round((v.remediated / v.initial) * 100) : 0 }));
  }

  // 6 — test preservation (real test run)
  const plot6Defects4JPreservation: ThesisAllPlotsData['plot6Defects4JPreservation'] = [];
  const tv = pipelineResult?.testVerification;
  if (tv) {
    const executed = (c: typeof tv.before.counts) => c.passed + c.failed + c.error;
    plot6Defects4JPreservation.push({
      suite: `Repository tests (${tv.testCommand})`,
      testsBefore: tv.before.counts.passed,
      testsAfter: tv.after.counts.passed,
      passingRatePct: executed(tv.after.counts) ? Number(((tv.after.counts.passed / executed(tv.after.counts)) * 100).toFixed(1)) : 0,
      invariantScore: pipelineResult?.benchmarkMetrics.behavioralEquivalenceScore ?? 0,
    });
    interpretations[6] = `${tv.regressions.length} regression(s); verdict ${tv.verdict}.`;
  } else if (pipelineResult) {
    availability[6] = 'No test run: configure a test command (or use the Defects4J runner).';
  }

  // 9 — Pareto front (reference front + representative fronts), normalised
  const plot9ParetoFront: ThesisAllPlotsData['plot9ParetoFront'] = [];
  if (comp?.referenceFront?.length) {
    let id = 1;
    comp.referenceFront.forEach(([r, d]) =>
      plot9ParetoFront.push({ id: id++, debtReductionPct: Number(((1 - d) * 100).toFixed(2)), riskScore: Number(r.toFixed(4)), isNonDominated: true, algorithm: 'Reference front (all runs)' })
    );
    const rb = comp.experiment?.normalization?.riskBound || 1;
    const db = comp.experiment?.normalization?.debtBound || 1;
    entries.forEach((e) =>
      e.result.paretoFront.forEach((t) =>
        plot9ParetoFront.push({ id: id++, debtReductionPct: Number(((1 - t.debtScore / db) * 100).toFixed(2)), riskScore: Number((t.riskScore / rb).toFixed(4)), isNonDominated: false, algorithm: e.algorithmName })
      )
    );
  }

  // 11, 12 — ablation
  const plot11AblationStudy = ablation.models.map((m) => ({
    modelId: m.modelId, name: m.name, accuracyPct: m.invariantAccuracyPct, hypervolume: m.hypervolume, tdrReductionPct: m.tdrReductionPct, component: m.description,
  }));
  const plot12AblationLoss = ablation.models
    .filter((m) => m.modelId !== 'M0')
    .map((m) => ({ modelId: m.modelId, name: m.name, deltaAccuracyPct: null, deltaHvPct: m.deltaHvPct, deltaRiskSurgePct: m.deltaRiskSurgePct }));
  if (ablation.models.length) interpretations[11] = ablation.theoreticalConclusion;

  // 13, 14 — logged convergence history
  const checkpoints = Array.from(new Set(entries.flatMap((e) => (e.convergence || []).map((c) => c.evals)))).sort((a, b) => a - b);
  const seriesAt = (alg: string, evals: number) => byAlg.get(alg as any)?.convergence?.find((c) => c.evals === evals)?.hvMedian ?? null;
  const convergenceSeries = entries.map((e) => ({ key: e.algorithm, label: e.algorithmName }));
  const plot13Convergence = checkpoints.map((ev) => {
    const row: { iteration: number; [k: string]: number | null } = { iteration: ev };
    entries.forEach((e) => (row[e.algorithm] = seriesAt(e.algorithm, ev)));
    return row;
  });
  const budgetIdx = checkpoints.filter((_, i) => i % Math.max(1, Math.floor(checkpoints.length / 7)) === 0 || i === checkpoints.length - 1);
  const plot14SearchBudgetVsQuality = budgetIdx.map((ev) => {
    const row: { budgetTrials: number; [k: string]: number | null } = { budgetTrials: ev };
    entries.forEach((e) => (row[e.algorithm] = seriesAt(e.algorithm, ev)));
    return row;
  });

  // 18, 23 — per-file measured improvements
  const changedFiles = pipelineResult?.refactoredFiles.filter((f) => f.status === 'REFACTORED') || [];
  const plot18ProjectSizeVsImprovement = changedFiles.map((f) => ({
    fileOrModule: f.fileName, loc: f.lines,
    improvementPct: f.initialDebtMinutes ? Math.round((f.debtMinutesSaved / f.initialDebtMinutes) * 100) : 0,
    complexityReductionPct: f.cyclomaticReductionPct,
  }));
  const plot23InitialQualityVsImprovement = changedFiles.map((f) => ({
    file: f.fileName, initialDebtMin: f.initialDebtMinutes, initialSmells: f.smellsCount,
    improvementPct: f.initialDebtMinutes ? Math.round((f.debtMinutesSaved / f.initialDebtMinutes) * 100) : 0, debtSavedMin: f.debtMinutesSaved,
  }));
  if (pipelineResult && !changedFiles.length) need([18, 23], 'No file was changed by the LLM in this pipeline run.');

  // 19 — current project only
  const tdrOf = (alg: string) => byAlg.get(alg as any)?.tdrReductionPct ?? null;
  const plot19PerformanceByProject = entries.length
    ? [{
        project: summary.repoName || 'Current repository',
        hqCcmoTdr: tdrOf('HYBRID_QUANTUM_CIRCULAR_MEMETIC'), nsga2Tdr: tdrOf('OPTUNA_NSGA2'), motpeTdr: tdrOf('OPTUNA_MOTPE'), gaTdr: tdrOf('GREEDY_BASELINE'),
        testPreservationPct: pipelineResult?.benchmarkMetrics.behavioralEquivalenceScore ?? null,
      }]
    : [];
  if (entries.length) availability[19] = 'Only the current repository is shown; run the benchmark on each subject project and combine exports.';

  // 20 — planned fix rate per smell type from knee decisions
  const plot20SmellTypeHeatmap: ThesisAllPlotsData['plot20SmellTypeHeatmap'] = [];
  if (entries.length) {
    const types = new Map<string, Set<string>>();
    entries[0].result.approvedSmells.concat(entries[0].result.rejectedSmells).forEach((s) => {
      const key = s.metrics?.ruleId || s.name;
      if (!types.has(key)) types.set(key, new Set());
      types.get(key)!.add(s.id);
    });
    types.forEach((ids, smellType) => {
      const row: { smellType: string; [k: string]: number | string | null } = { smellType };
      Object.entries(SERIES).forEach(([k, alg]) => {
        const e = byAlg.get(alg as any);
        row[k] = e ? Math.round((e.result.approvedSmells.filter((s) => ids.has(s.id)).length / ids.size) * 100) : null;
      });
      plot20SmellTypeHeatmap.push(row);
    });
  }

  // 21, 22, 30 — distributions across runs
  const plot21ImprovementDistribution = entries.map((e) => toBox(e.algorithmName, e.hvStats, e.category)).filter(Boolean) as BoxPlotStats[];
  const plot22RuntimeDistribution = entries.map((e) => toBox(e.algorithmName, e.runtimeStats, e.category)).filter(Boolean) as BoxPlotStats[];
  const plot30StabilityAcrossRuns = entries.map((e) => toBox(`${e.algorithmName} (${e.runs} runs)`, e.igdStats, e.category)).filter(Boolean) as BoxPlotStats[];

  // 25, 26 — effect sizes and significance vs best (from per-run HV)
  const best = entries[0];
  const others = entries.slice(1).filter((e) => (e.perRunHv?.length ?? 0) > 1 && (best?.perRunHv?.length ?? 0) > 1);
  const plot25EffectSize = others.map((e) => {
    const x = e.perRunHv!, y = best.perRunHv!;
    const v = a12(x, y);
    const [lo, hi] = bootstrap(x, y, a12);
    return {
      pair: e.algorithmName, a12: Number(v.toFixed(3)), cohenD: Number(cohenD(x, y).toFixed(2)),
      ciLower: Number(lo.toFixed(3)), ciUpper: Number(hi.toFixed(3)), magnitude: e.stats?.a12VsBestMagnitude || '',
    };
  });
  const plot26StatisticalSignificance = others.map((e) => {
    const p = e.stats?.pVsBestHolm ?? 1;
    const [lo, hi] = bootstrap(e.perRunHv!, best.perRunHv!, (a, b) => median(a) - median(b));
    return {
      comparison: `${e.algorithmName} vs ${best.algorithmName}`, pValue: Number(p.toFixed(5)), zScore: Number(zFromP(p).toFixed(2)), significant: p < 0.05,
      stars: p < 0.001 ? '***' : p < 0.01 ? '**' : p < 0.05 ? '*' : 'n.s.', ci95: `[${lo.toFixed(4)}, ${hi.toFixed(4)}] ΔHV median`,
    };
  });
  if (entries.length && !others.length) need([25, 26], 'Needs at least 2 runs per optimizer.');
  if (plot25EffectSize.length) {
    const large = plot25EffectSize.filter((r) => Math.abs(r.a12 - 0.5) >= 0.21);
    interpretations[25] = `${large.length}/${plot25EffectSize.length} optimizers show a large effect vs ${best.algorithmName}; ${plot25EffectSize.filter((r) => r.a12 < 0.5).length} tend to have lower HV (A12 < 0.5).`;
  }
  if (plot26StatisticalSignificance.length) {
    const sig = plot26StatisticalSignificance.filter((r) => r.significant).length;
    interpretations[26] = `${sig}/${plot26StatisticalSignificance.length} comparisons against ${best.algorithmName} are significant after Holm correction.`;
  }

  // 27 — sensitivity runs
  const plot27ParameterSensitivity = (sensitivityRows || []).map((r) => ({
    parameter: `${r.parameter} = ${r.value}`, value: r.value, hypervolume: r.hv.median ?? 0, f1Score: null, invariantPct: null,
  }));
  if (!plot27ParameterSensitivity.length) availability[27] = 'Click "Run sensitivity experiment" (or POST /api/optimizer/sensitivity).';
  else {
    const hv = plot27ParameterSensitivity.map((r) => r.hypervolume);
    const bestRow = plot27ParameterSensitivity[hv.indexOf(Math.max(...hv))];
    interpretations[27] = `Best median HV at ${bestRow.parameter} (${bestRow.hypervolume.toFixed(4)}); spread across settings ${(Math.max(...hv) - Math.min(...hv)).toFixed(4)} HV.`;
  }

  return {
    plot1BeforeAfterQuality, plot2QualityImprovementPct, plot3OptimizerComparison, plot4SmellReduction, plot5ComplexityReduction,
    plot6Defects4JPreservation, plot7RegressionRate: [], plot8QualityVsCorrectness: [], plot9ParetoFront, plot10Hypervolume,
    plot11AblationStudy, plot12AblationLoss, plot13Convergence, plot14SearchBudgetVsQuality, plot15RuntimeByOptimizer,
    plot16QualityVsRuntime, plot17ProjectSizeVsRuntime: [], plot18ProjectSizeVsImprovement, plot19PerformanceByProject,
    plot20SmellTypeHeatmap, plot21ImprovementDistribution, plot22RuntimeDistribution, plot23InitialQualityVsImprovement,
    plot24IssuesVsRuntime: [], plot25EffectSize, plot26StatisticalSignificance, plot27ParameterSensitivity, plot28ParetoDiversity,
    plot29CandidateCount, plot30StabilityAcrossRuns, convergenceSeries, availability, interpretations,
  };
}
