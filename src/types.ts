export type SupportedLanguage = 'Python' | 'Java' | 'JavaScript' | 'TypeScript';

export interface CodeSmell {
  id: string;
  name: string;
  category: 'ClassLevel' | 'MethodLevel' | 'SonarQube' | 'Architectural' | 'Heuristic';
  filePath?: string;
  affectedNode: string;
  nodeType: 'Class' | 'Method' | 'Function' | 'Module';
  severity: 'INFO' | 'MINOR' | 'MAJOR' | 'CRITICAL' | 'BLOCKER';
  description: string;
  lineStart: number;
  lineEnd: number;
  metrics?: {
    lines?: number;
    params?: number;
    complexity?: number;
    methodsCount?: number;
    debtMinutes?: number;
    ruleId?: string;
    sonarEquivalent?: string;
    fanIn?: number;
  };
  riskScore: number; // 0 to 1
  debtScore: number; // 1 to 10
  /** Closed loop: measured outcomes of earlier rounds for this smell, turned into optimizer inputs. */
  feedback?: SmellFeedback;
}

/**
 * Beta-Bernoulli posterior of earlier attempts on one smell (prior strength 2, centred on the predicted risk / 0.5):
 *   risk      = (breaks + 2 * priorRisk) / (attempts + 2)        -> replaces the predicted risk
 *   debtFactor = (removed + 1) / (attempts + 2)                  -> multiplies the debt the fix is expected to remove
 */
export interface SmellFeedback {
  attempts: number;
  broke: number;
  removed: number;
  risk: number;
  debtFactor: number;
}

/** Per-smell inputs of the risk model (also logged with every outcome so the model can be calibrated). */
export interface RiskFeatures {
  analyzerRisk: number;
  fanInNorm: number;
  complexityNorm: number;
  severityOrdinal: number;
  isSonar: number;
  isClassLevel: number;
  debtMinutesLog: number;
}

/** Logistic risk model fitted on measured smell outcomes (`scripts/calibrate_risk.ts`); replaces the formula when selected. */
export interface LearnedRiskModel {
  target: 'broke' | 'failed';
  features: (keyof RiskFeatures)[];
  mean: number[];
  std: number[];
  coef: number[];
  intercept: number;
  nSamples: number;
  nPositive: number;
  cvAuc: number | null;
  fittedAt: string;
  source: string;
}

export interface AstNode {
  id: string;
  name: string;
  type: 'Class' | 'Method' | 'Function' | 'Field' | 'CodeSmell' | 'SonarQubeRule' | 'Module' | 'File';
  lineStart: number;
  lineEnd: number;
  methodsCount?: number;
  linesCount?: number;
  paramCount?: number;
  complexity?: number;
  dependencies?: string[];
  calls?: string[];
  file?: string;
  filePath?: string;
  status?: 'ORIGINAL' | 'REFACTORED' | 'REMEDIATED' | 'PRESERVED';
  debtMinutes?: number;
  severity?: string;
  originalComplexity?: number;
  refactoredComplexity?: number;
}

export interface AstEdge {
  source: string;
  target: string;
  relation: 'AFFECTS' | 'CALLS' | 'INHERITS' | 'CONTAINS' | 'DEPENDS_ON';
}

export interface CodeKnowledgeGraph {
  nodes: AstNode[];
  edges: AstEdge[];
}

export interface SonarQubeIssue {
  key: string;
  rule: string;
  severity: 'INFO' | 'MINOR' | 'MAJOR' | 'CRITICAL' | 'BLOCKER';
  message: string;
  line: number;
  type: string;
  debt?: string;
  effort?: string;
  status?: 'OPEN' | 'RESOLVED' | 'RETAINED_HIGH_RISK';
}

export type OptimizerAlgorithm =
  | 'HYBRID_QUANTUM_CIRCULAR_MEMETIC'
  | 'QUANTUM_QIEA'
  | 'CIRCULAR_CYCLIC_COORDINATE'
  | 'HYBRID_NSGA2_LOCAL_SEARCH'
  | 'HYBRID_MOTPE_NSGA3'
  | 'HYBRID_GA_GREEDY'
  | 'HYBRID_CMAES_SIMULATED_ANNEALING'
  | 'OPTUNA_MOTPE'
  | 'OPTUNA_NSGA2'
  | 'OPTUNA_CMAES'
  | 'PYMOO_NSGA2'
  | 'GREEDY_BASELINE';

export interface OptimizerAlgorithmOption {
  value: OptimizerAlgorithm;
  label: string;
  category: string;
  badge?: string;
  description: string;
}

export const ALL_OPTIMIZER_ALGORITHMS: OptimizerAlgorithmOption[] = [
  {
    value: 'HYBRID_QUANTUM_CIRCULAR_MEMETIC',
    label: 'Hybrid Quantum-Inspired Circular Memetic (HQ-CCMO)',
    category: 'Proposed Hybrid',
    badge: 'Proposed (custom)',
    description: 'QIEA exploration -> graph-ordered cyclic coordinate descent -> Pareto local search',
  },
  {
    value: 'QUANTUM_QIEA',
    label: 'Quantum-Inspired Evolutionary Algorithm (QIEA)',
    category: 'Quantum-Inspired',
    badge: 'Custom (Han & Kim)',
    description: 'Q-bit angle representation, archive-guided rotation gate, H-epsilon and NOT gates',
  },
  {
    value: 'CIRCULAR_CYCLIC_COORDINATE',
    label: 'Circular Permutation & Cyclic Coordinate (CCMO)',
    category: 'Circular & Coordinate',
    badge: 'Custom',
    description: 'Tchebycheff decomposition + cyclic coordinate descent over a coupling-graph ring order',
  },
  {
    value: 'HYBRID_NSGA2_LOCAL_SEARCH',
    label: 'Hybrid Memetic NSGA-II + Local Search',
    category: 'Hybrid Metaheuristics',
    badge: 'pymoo + PLS',
    description: 'pymoo NSGA-II followed by Pareto local search',
  },
  {
    value: 'HYBRID_MOTPE_NSGA3',
    label: 'Hybrid Optuna MOTPE + NSGA-III Reference Directions',
    category: 'Hybrid Metaheuristics',
    badge: 'Optuna + pymoo',
    description: 'Optuna MOTPE seeds a pymoo NSGA-III population (Das-Dennis reference directions)',
  },
  {
    value: 'HYBRID_GA_GREEDY',
    label: 'Hybrid GA + Graph Blast-Radius Decomposition',
    category: 'Hybrid Metaheuristics',
    badge: 'pymoo + custom ops',
    description: 'Greedy-seeded pymoo NSGA-II with coupling-graph group mutation',
  },
  {
    value: 'HYBRID_CMAES_SIMULATED_ANNEALING',
    label: 'Hybrid CMA-ES + Metropolis Simulated Annealing',
    category: 'Hybrid Metaheuristics',
    badge: 'Optuna + SA',
    description: 'Decomposed Optuna CMA-ES followed by multi-objective simulated annealing',
  },
  {
    value: 'OPTUNA_MOTPE',
    label: 'Optuna Multi-Objective TPE (MOTPE)',
    category: 'Standard Optimizers',
    badge: 'optuna',
    description: 'optuna.samplers.TPESampler (multivariate) on two minimised objectives',
  },
  {
    value: 'OPTUNA_NSGA2',
    label: 'Optuna NSGA-II Sampler',
    category: 'Standard Optimizers',
    badge: 'optuna',
    description: 'optuna.samplers.NSGAIISampler',
  },
  {
    value: 'OPTUNA_CMAES',
    label: 'Optuna CMA-ES (Tchebycheff decomposition)',
    category: 'Standard Optimizers',
    badge: 'optuna',
    description: 'optuna.samplers.CmaEsSampler per weight vector (CMA-ES is single-objective in Optuna)',
  },
  {
    value: 'PYMOO_NSGA2',
    label: 'PyMoo Classic NSGA-II',
    category: 'Standard Optimizers',
    badge: 'pymoo',
    description: 'pymoo.algorithms.moo.nsga2.NSGA2 (Deb et al., 2002)',
  },
  {
    value: 'GREEDY_BASELINE',
    label: 'Greedy Heuristic Baseline',
    category: 'Standard Optimizers',
    badge: 'Baseline',
    description: 'Prefixes of the standalone debt/risk ratio ordering (ignores smell interactions)',
  },
];

export interface OptimizerConfig {
  algorithm: OptimizerAlgorithm;
  nTrials: number; // evaluation budget per run
  nStartupTrials: number;
  riskToleranceWeight: number; // 0.5 to 3.0
  debtPriorityWeight: number; // 0.5 to 3.0
  maxMethodLines: number; // threshold
  maxParamsAllowed: number; // threshold
  maxComplexityAllowed: number; // threshold
  crossoverProb?: number;
  mutationProb?: number;
  pruningEnabled?: boolean;
  /** Independent seeded runs per algorithm in benchmarks (thesis: >= 30). */
  benchmarkRuns?: number;
  /** Population size override; when unset every algorithm uses its own default (or its tuned value). */
  popSize?: number;
  seed?: number;
  /** Fair seeding: give every optimizer the "fix nothing" / "fix everything" plans (default: extremes). */
  seeding?: 'extremes' | 'none';
  /** Equal-effort tuning before the benchmark (4 configs x tuneRuns per optimizer, disjoint seeds). */
  tune?: boolean;
  tuneRuns?: number;
  /** Calibrated risk model; when set it replaces the documented risk formula as the risk input. */
  learnedRisk?: LearnedRiskModel | null;
  /** Repaired graph inputs (method complexity from the graph, strongest coupling edges under the cap); default off = as executed in E1-E9. */
  activeInputs?: boolean;
}

export interface OptimizationTrial {
  trialNumber: number;
  decisions: number[]; // 1 for fix, 0 for ignore
  riskScore: number;
  debtScore: number;
  effortScore: number;
  isParetoOptimal: boolean;
  hyperparams?: Record<string, number>;
}

export interface OptimizationResult {
  algorithm: OptimizerAlgorithm;
  totalEvaluated: number;
  approvedSmells: CodeSmell[];
  rejectedSmells: CodeSmell[];
  trials: OptimizationTrial[];
  paretoFront: OptimizationTrial[];
  /** Smell ids in the order of the decision vectors (index i of decisions = orderedSmellIds[i]). */
  orderedSmellIds?: string[];
  bestTrial: OptimizationTrial;
  summary: string;
  executionTimeMs: number;
  paramImportances: { param: string; importance: number }[];
  engine?: string;
}

export interface DistributionStats {
  median: number | null;
  mean: number | null;
  std: number | null;
  q1: number | null;
  q3: number | null;
  min: number | null;
  max: number | null;
  n: number;
}

export interface ConvergencePoint {
  evals: number;
  hvMedian: number | null;
  hvQ1: number | null;
  hvQ3: number | null;
}

export interface OptimizerPairwiseStats {
  pVsBaseline?: number | null;
  pVsBaselineHolm?: number | null;
  a12VsBaseline?: number | null;
  a12VsBaselineMagnitude?: string;
  pVsBest?: number | null;
  pVsBestHolm?: number | null;
  a12VsBest?: number | null;
  a12VsBestMagnitude?: string;
  pVsFull?: number | null;
  pVsFullHolm?: number | null;
  a12VsFull?: number | null;
  a12VsFullMagnitude?: string;
}

export interface OptimizerBenchmarkEntry {
  algorithm: OptimizerAlgorithm;
  algorithmName: string;
  category: string;
  implementation?: string;
  description?: string;
  rank?: number;
  executionTimeMs: number; // median over runs
  totalEvaluated: number;
  paretoSize: number; // representative (median-HV) run
  hypervolume: number; // median HV over runs (normalised, ref point 1.1)
  igdPlus: number; // median IGD+ vs union reference front
  spacingMetric: number; // median Schott spacing
  approvedFixes: number;
  rejectedFixes: number;
  bestDebtScore: number;
  bestRiskScore: number;
  bestEffortScore: number;
  tdrReductionPct: number; // planned debt reduction of the knee solution (optimizer model, not measured on code)
  isRecommended: boolean;
  result: OptimizationResult;
  /** Two-sided Wilcoxon rank-sum (Mann-Whitney U) p-value of HV vs the greedy baseline, Holm-adjusted. */
  wilcoxonPValue?: number | null;
  /** Vargha-Delaney A12 of HV vs the greedy baseline. */
  a12EffectSize?: number | null;
  convergenceGen?: number; // median evaluations to reach 95% of final HV
  accuracyPct?: number | null; // not measurable by the optimizer -> always null
  quantumTunnelingEvents?: number; // measured: median Q-bit NOT-gate mutations (QIEA / HQ-CCMO only)
  cyclicLoopsResolved?: number | null; // not measured -> null
  runs?: number;
  hvStats?: DistributionStats;
  igdStats?: DistributionStats;
  spacingStats?: DistributionStats;
  runtimeStats?: DistributionStats;
  perRunHv?: number[];
  convergence?: ConvergencePoint[];
  stats?: OptimizerPairwiseStats;
  events?: Record<string, number>;
  /** Algorithm-specific parameters used in the reported runs (tuned values when tuning ran). */
  params?: Record<string, unknown>;
}

export interface OptimizerExperimentMeta {
  engine: string;
  libraries: Record<string, string>;
  runs: number;
  budget: number;
  seeds: number[];
  params: Record<string, unknown>;
  nSmells: number;
  nCouplingEdges: number;
  riskWeight: number;
  debtWeight: number;
  normalization: { riskBound: number; debtBound: number };
  referencePoint: number[];
  statisticalTests: string;
  kruskalWallisP?: number | null;
  /** How optimizers were initialised (fair seeding mode). */
  seeding?: string;
  /** Equal-effort tuning record (null when tuning was not run). */
  tuning?: OptimizerTuningRecord | null;
  /** Parameters shared by all ablation variants (ablation runs only). */
  hqParams?: Record<string, unknown>;
}

export interface OptimizerTuningRecord {
  protocol: string;
  configsPerAlgorithm: number;
  tuneRuns: number;
  seeds: number[];
  tunedParams: Record<string, Record<string, unknown>>;
  table: { algorithm: string; configIndex: number; config: Record<string, unknown>; isDefault: boolean; hv: DistributionStats; chosen: boolean }[];
}

export interface MultiOptimizerComparison {
  timestamp: string;
  totalSmells: number;
  entries: OptimizerBenchmarkEntry[];
  bestAlgorithm: OptimizerAlgorithm;
  hypervolumeLeader: OptimizerAlgorithm;
  fastestAlgorithm: OptimizerAlgorithm;
  summary: string;
  academicTradeoffRecommendation?: {
    recommendedAlgorithm: OptimizerAlgorithm;
    reasoning: string;
    hybridizationAdvantage: string;
    circularOptimizerRole: string;
    quantumAdvantage: string;
    statisticalVerdict: string;
  };
  experiment?: OptimizerExperimentMeta;
  referenceFront?: number[][];
  ablation?: RepoAblationStudyResult;
}

export interface SonarQubeInvestigationReport {
  beforeIssues: SonarQubeIssue[];
  afterIssues: SonarQubeIssue[];
  remediatedCount: number;
  retainedCount: number;
  debtBeforeMinutes: number;
  debtAfterMinutes: number;
  debtReducedMinutes: number;
  cognitiveComplexityBefore: number;
  cognitiveComplexityAfter: number;
  qualityGateStatus: 'PASSED' | 'FAILED';
  maintainabilityRatingBefore: 'A' | 'B' | 'C' | 'D' | 'E';
  maintainabilityRatingAfter: 'A' | 'B' | 'C' | 'D' | 'E';
  rulesBreakdown: { rule: string; count: number; severity: string; remediated: number }[];
}

export interface SonarMeasuredAnalysis {
  projectKey: string;
  analyzedAt: string;
  ceTaskId: string;
  measures: Record<string, number | null>;
  issues: (SonarQubeIssue & { component?: string })[];
  issuesByRule: Record<string, number>;
}

export interface SonarBeforeAfterComparison {
  before: SonarMeasuredAnalysis;
  after: SonarMeasuredAnalysis;
  delta: Record<string, number | null>;
  rulesBreakdown: { rule: string; before: number; after: number }[];
}

export interface Defects4JInfo {
  project: string;
  bugId: number;
  version: 'b' | 'f';
  modifiedClasses: string[];
  sourceDir: string | null;
  triggerTests: string[];
  files: { path: string; content: string }[];
}

export interface Defects4JCoverage {
  linesTotal: number | null;
  linesCovered: number | null;
  lineCoveragePct: number | null;
  branchCoveragePct: number | null;
}

export interface Defects4JMutation {
  mutantsGenerated: number | null;
  mutantsCovered: number | null;
  mutantsKilled: number | null;
  mutationScorePct: number | null;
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
  coverageBefore: Defects4JCoverage | null;
  coverageAfter: Defects4JCoverage | null;
  mutationBefore: Defects4JMutation | null;
  mutationAfter: Defects4JMutation | null;
  verdict: 'NO_REGRESSIONS' | 'REGRESSIONS_DETECTED' | 'COMPILATION_FAILED' | 'BASELINE_BROKEN';
  logTail: string;
  /** javac error lines of the after-patch compile (full rebuild); empty when it compiled. */
  compileErrorsAfter?: string[];
  /** Coverage run: classes instrumented (the patched files' classes, `defects4j coverage -i`). */
  coverageInstrumented?: string[];
  /** Per-file line coverage from coverage.xml (executable and covered line numbers). */
  fileCoverageBefore?: RawFileCoverage[];
  fileCoverageAfter?: RawFileCoverage[];
}

export interface RawFileCoverage {
  /** Path relative to the checkout root (matched to the patched file). */
  path: string;
  executable: number[];
  covered: number[];
}

/** Line coverage of a refactored file and of the lines the LLM changed (Defects4J coverage of the patched classes). */
export interface FileCoverage {
  path: string;
  linesExecutable: number;
  linesCovered: number;
  pct: number | null;
  /** Lines added/modified by the refactoring (line diff of original vs final code). */
  changedLines: number;
  changedExecutable: number;
  changedCovered: number;
  changedPct: number | null;
  /** Same file before the change (original code, same tests). */
  pctBefore: number | null;
}

export type TestCaseStatus = 'passed' | 'failed' | 'error' | 'skipped';

export interface RepoTestVerification {
  executedAt: string;
  buildCommand?: string;
  testCommand: string;
  before: { tests: { id: string; status: TestCaseStatus }[]; counts: Record<TestCaseStatus, number>; reportsFound: string[] };
  after: { tests: { id: string; status: TestCaseStatus }[]; counts: Record<TestCaseStatus, number>; reportsFound: string[] };
  compiledAfter: boolean | null;
  regressions: { id: string; before: TestCaseStatus; after: TestCaseStatus | 'missing'; message?: string }[];
  fixedTests: string[];
  newTests: string[];
  verdict: 'NO_REGRESSIONS' | 'REGRESSIONS_DETECTED' | 'BUILD_FAILED_AFTER' | 'NO_TEST_REPORTS';
}

export interface MeasuredRefactoringMetrics {
  source: string;
  originalComplexity: number;
  refactoredComplexity: number;
  cyclomaticReductionPct: number;
  smellsBefore: number;
  smellsAfter: number;
  technicalDebtMinutesSaved: number;
  locBefore: number;
  locAfter: number;
}

export interface RefactoringResponse {
  success?: boolean;
  error?: string;
  refactoringSummary?: string;
  stepByStepGuide?: string[];
  refactoredCode: string;
  diffHighlights?: {
    smellFixed: string;
    beforeDesc: string;
    afterDesc: string;
  }[];
  unitTestCode?: string;
  unitTestProvenance?: string;
  metrics?: MeasuredRefactoringMetrics;
  llmClaimedMetrics?: Record<string, unknown> | null;
  remainingSmells?: { id: string; ruleId?: string; name: string; affectedNode: string }[];
  modelUsed?: string;
  providerUsed?: LlmProvider;
  /** whole-file for small files; method-regions = only the methods containing the smells were sent and spliced back */
  refactorMode?: 'whole-file' | 'method-regions' | 'repair-whole-file' | 'repair-method-regions';
  regionsAttempted?: number;
  regionsApplied?: number;
  regionErrors?: string[];
  skippedSmells?: { id: string; name: string; reason: string }[];
  /** Ollama only: context sizes requested and Ollama's own token counts for this request. */
  tokenUsage?: LlmTokenUsage;
}

/** Measured token use of one or more LLM calls (prompt/output tokens are Ollama's prompt_eval_count / eval_count). */
export interface LlmTokenUsage {
  model: string;
  /** Context length the model was trained with. */
  trainedContext: number | null;
  /** Largest num_ctx requested for this model (trained context ∩ OLLAMA_NUM_CTX cap ∩ memory budget). */
  maxUsableContext: number;
  calls: number;
  retries: number;
  promptTokens: number;
  outputTokens: number;
  maxPromptTokens: number;
  maxNumCtx: number;
  graphContextLinesDropped: number;
  /** Prompts that could not fit even after shrinking (reported, never truncated silently). */
  contextSkips: string[];
}

/** One javac error from a Defects4J compile (path relative to the checkout root). */
export interface JavacError {
  path: string;
  line: number;
  message: string;
  detail: string[];
}

/**
 * Compile → LLM repair → recompile loop (Defects4J mode). Every compile is a real full rebuild; files that still do not
 * compile after the last attempt are reverted to the original so the rest of the refactoring can be verified.
 */
export interface CompileRepairSummary {
  maxAttempts: number;
  attemptsUsed: number;
  /** javac error count of each compile, in order (first = right after refactoring). */
  errorsPerCompile: number[];
  filesRepaired: string[];
  filesReverted: { path: string; reason: string }[];
  /** Whether the files kept in the end compiled (null: no compile was run). */
  compiledInTheEnd: boolean | null;
  firstErrors: string[];
}

/** Installed Ollama model with the limits measured from its metadata (`/api/ollama/models`). */
export interface OllamaModelInfo {
  name: string;
  digest: string;
  sizeBytes: number;
  family: string | null;
  parameterSize: string | null;
  quantization: string | null;
  capabilities: string[];
  trainedContext: number | null;
  kvBytesPerToken: number | null;
  maxUsableContext: number;
  fitsInMemory: boolean;
  memoryNote: string;
  duplicateOf: string | null;
}

/** Outcome of the LLM + verification stages for one model (same approved fixes for every model). */
export interface LlmModelRunSummary {
  model: string;
  rank: number;
  isBest: boolean;
  filesSent: number;
  filesChanged: number;
  filesFailed: number;
  /** Heuristic smells gone in the re-analysis + approved SonarQube smells gone in the after-scan. */
  smellsRemediated: number;
  debtMinutesRemoved: number;
  complexityChangePct: number;
  /** Defects4J or repository-test verdict; null when no files changed or no verification is configured. */
  verdict: string | null;
  verification: 'defects4j' | 'repo-tests' | null;
  failingTestsAfter: number | null;
  regressions: number | null;
  sonarCodeSmellsAfter: number | null;
  llmDurationMs: number;
  stageDurationMs: number;
  tokenUsage: LlmTokenUsage | null;
  compileRepair: CompileRepairSummary | null;
  errors: string[];
  notMeasured: string[];
}

export interface LlmModelComparison {
  /** Ranking rule, stated in the report. */
  criterion: string;
  bestModel: string | null;
  entries: LlmModelRunSummary[];
  /** Models not run, with the measured reason (e.g. weights larger than the memory budget, duplicate tag). */
  excluded: { model: string; reason: string }[];
}

/** Per-model outputs kept for the results folder (the best model's are also the pipeline's main result). */
export interface LlmModelRunDetail {
  model: string;
  refactoredFiles: RepoRefactoredFile[];
  testVerification?: RepoTestVerification;
  sonarComparison?: SonarBeforeAfterComparison;
  defects4jVerification?: Defects4JVerification;
}

/** openai = ChatGPT models, anthropic = Claude models (keys only in the server .env). */
export type LlmProvider = 'ollama' | 'gemini' | 'openai' | 'anthropic' | 'heuristic';

export interface OllamaConfig {
  baseUrl: string;
  model: string;
  temperature: number;
  /** Ollama context window in tokens (server default OLLAMA_NUM_CTX or 16384) */
  numCtx?: number;
  /** Ollama sampling seed (recorded in the results; same seed + model digest + Ollama version = repeatable output). */
  seed?: number;
}

/**
 * Outcome metrics. Every field is null unless it was actually measured:
 *  - test-derived fields need a real test run (repo test command or Defects4J);
 *    TP = failing->passing, TN = passing->passing, FP = passing->failing (regression), FN = failing->failing
 *  - mutation / coverage need Defects4J mutation / coverage runs
 *  - complexity / debt come from re-analysing the refactored code with the same analyzer
 */
export interface QualityAttributesBenchmark {
  provenance: string[];
  totalTestCases: number | null;
  truePositives: number | null;
  trueNegatives: number | null;
  falsePositives: number | null;
  falseNegatives: number | null;
  accuracy: number | null;
  precision: number | null;
  recall: number | null;
  specificity: number | null;
  f1Score: number | null;
  mutationScorePct: number | null;
  coveragePct: number | null;
  behavioralEquivalenceScore: number | null;
  preFixDefectsCount: number | null;
  postFixDefectsCount: number | null;
  defectFixRatePct: number | null;
  cyclomaticReductionPct: number | null;
  technicalDebtMinutesSaved: number | null;
}

export interface GitHubImportResult {
  code: string;
  fileName: string;
  language: SupportedLanguage;
  rawUrl: string;
  linesCount: number;
  bytes: number;
}

export interface RepoFileScanResult {
  path: string;
  fileName: string;
  language: SupportedLanguage;
  lines: number;
  bytes: number;
  smellsCount: number;
  smells: CodeSmell[];
  complexity: number;
  debtMinutes: number;
  rawUrl: string;
}

export interface RepoScanSummary {
  repoOwner: string;
  repoName: string;
  branch: string;
  repoUrl: string;
  totalFilesFound: number;
  /** Source files eligible for scanning (supported extension; tests, build and vendor folders excluded). */
  totalSourceFiles?: number;
  totalFilesScanned: number;
  /** maxFiles used for the scan; 0 = whole repository (every eligible source file). */
  scanMaxFiles?: number;
  totalLinesOfCode: number;
  totalSmells: number;
  totalDebtMinutes: number;
  avgComplexity: number;
  languageDistribution: { language: string; count: number; lines: number }[];
  smellDistribution: { rule: string; name: string; count: number }[];
  topSmellyFiles: { fileName: string; path: string; smellsCount: number; debtMinutes: number; complexity: number }[];
  files: RepoFileScanResult[];
  smellSource?: 'heuristic-ast' | 'sonarqube';
  thresholds?: Record<string, number>;
  benchmarkMetrics?: QualityAttributesBenchmark;
  knowledgeGraphBefore?: CodeKnowledgeGraph;
}

export type RepoPipelineStage =
  | 'idle'
  | 'ast_graph'
  | 'sonarqube_audit'
  | 'optuna_nsga2'
  | 'graphrag_refactor'
  | 'regression_verification'
  | 'benchmark_reporting'
  | 'completed'
  | 'failed';

export interface RepoPipelineLog {
  timestamp: string;
  stage: RepoPipelineStage;
  message: string;
  type: 'info' | 'success' | 'warn' | 'error';
  file?: string;
}

export interface RepoRefactoredFile {
  path: string;
  fileName: string;
  language: SupportedLanguage;
  rawUrl: string;
  lines: number;
  originalCode: string;
  refactoredCode: string;
  originalComplexity: number;
  refactoredComplexity: number;
  cyclomaticReductionPct: number;
  smellsCount: number;
  smells: CodeSmell[];
  smellsFixed: string[];
  remainingSmells?: CodeSmell[];
  initialDebtMinutes: number;
  debtMinutesSaved: number;
  status: 'REFACTORED' | 'CLEAN_PRESERVED' | 'SKIPPED' | 'FAILED';
  optunaDecision: string;
  /** Number of real test cases that ran against this change (0 when no tests were executed). */
  invariantsVerifiedCount: number;
  diffSummary?: string;
  unitTestCode?: string;
  refactorError?: string;
  llmModel?: string;
  /** Ids of this file's smells measured as gone (heuristic re-analysis; SonarQube after-scan per file + rule). */
  smellIdsFixed?: string[];
  /** Closed loop: round in which the kept change was made (null/undefined = single-pass run). */
  round?: number;
}

/**
 * How the LLM fixes are chosen. 'optimizer' = knee of the multi-objective optimizer (the method); baselines for the thesis:
 * 'all' = every detected smell (LLM without optimizer), 'random' = k random smells, 'greedy' = top-k by debt/risk ratio,
 * with k = the optimizer's approved count in the same round (equal size, so only the choice differs).
 */
export type SelectionStrategy = 'optimizer' | 'all' | 'random' | 'greedy' | 'matched';
// 'matched' = the member of a second optimizer's Pareto front (planAlgorithm) whose size is closest to the optimizer's k
// (same plan size, the other optimizer's choice; reviewer request: Hybrid GA at HQ-CCMO's plan size).

export type SmellOutcomeKind = 'removed' | 'not_removed' | 'llm_failed' | 'compile_reverted' | 'regression';

/** One approved smell that was sent to the LLM in one round, with its risk inputs and the measured outcome. */
export interface SmellOutcome {
  round: number;
  model: string | null;
  smellId: string;
  file: string;
  rule: string;
  name: string;
  category: string;
  severity: string;
  features: RiskFeatures;
  /** Risk from the documented formula (or learned model) before feedback. */
  predictedRisk: number;
  /** Risk actually given to the optimizer this round (after closed-loop feedback). */
  riskUsed: number;
  outcome: SmellOutcomeKind;
  /** Change broke the build or the tests (compile_reverted / regression). */
  broke: boolean;
  removed: boolean;
  /** Regression of a round with several changed files: the failure is attributed to every file of the round. */
  sharedBlame: boolean;
}

export interface RoundSummary {
  round: number;
  algorithm: string;
  strategy: SelectionStrategy;
  candidates: number;
  exhausted: number;
  approved: number;
  filesSent: number;
  filesChanged: number;
  accepted: boolean;
  verdict: string | null;
  outcomes: Record<SmellOutcomeKind, number>;
  /** Smells in the analysed files at the end of the round (heuristic re-analysis + SonarQube issues when scanned). */
  smellsRemaining: number;
  sonarRemaining: number | null;
  /** Smells of the original code no longer detected (cumulative). */
  originalSmellsRemoved: number;
  /** Heuristic remediation minutes left (cumulative state). */
  debtRemainingMin: number;
  filesChangedTotal: number;
  durationMs: number;
}

export interface ClosedLoopSummary {
  maxRounds: number;
  roundsRun: number;
  patience: number;
  maxAttemptsPerSmell: number;
  stopReason: string;
  feedbackModel: string;
  rounds: RoundSummary[];
}

/** What exactly produced this run (for reproducing it). */
export interface RunProvenance {
  capturedAt: string;
  ollamaVersion: string | null;
  models: { name: string; digest: string; sizeBytes: number; parameterSize: string | null; quantization: string | null }[];
  llmSeed: number | null;
  llmTemperature: number | null;
  /** Cloud providers (openai / anthropic / gemini): the requested model id, e.g. "openai:<model id>". */
  llmModel?: string | null;
  gitCommit: string | null;
  gitDirty: boolean | null;
  node: string | null;
  platform: string | null;
  optimizerLibraries: Record<string, string> | null;
  sonarVersion: string | null;
  riskModel: string;
}

/** 'selected': the optimizer chosen in the settings; 'benchmark-best': the 12-optimizer benchmark's recommendation. */
export type OptimizerSelectionMode = 'selected' | 'benchmark-best';

export interface RepoVerificationSettings {
  testCommand?: string;
  buildCommand?: string;
  junitReportPaths?: string[];
  githubToken?: string;
  /** url/token may be empty: the server then uses SONAR_URL / SONAR_TOKEN from .env. */
  /**
   * `beforeFrom`: project key base of an earlier experiment whose `-before` analysis is READ (no scan, nothing written
   * there), so this run starts from the identical SonarQube issues; after-scans still go to `projectKeyBase`.
   */
  sonar?: { url?: string; token?: string; projectKeyBase: string; useAsSmellSource?: boolean; beforeFrom?: string };
  benchmarkRuns?: number;
  includeAblation?: boolean;
  /**
   * Defects4J mode: refactor the files as they exist in this Defects4J checkout (instead of GitHub HEAD) and
   * verify with `defects4j compile/test` (+ optional coverage/mutation) on the same checkout.
   */
  defects4j?: { project: string; bugId: number; version: 'b' | 'f'; runCoverage?: boolean; runMutation?: boolean };
}

export interface RepoPipelineResult {
  repoOwner: string;
  repoName: string;
  branch: string;
  repoUrl: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  totalFilesProcessed: number;
  filesRefactoredCount: number;
  filesCleanCount: number;
  initialTotalSmells: number;
  remediatedSmellsCount: number;
  initialTotalDebtMinutes: number;
  remediatedDebtMinutes: number;
  avgInitialComplexity: number;
  avgRefactoredComplexity: number;
  overallComplexityReductionPct: number;
  optunaTotalTrials: number;
  paretoFrontierCount: number;
  refactoredFiles: RepoRefactoredFile[];
  benchmarkMetrics: QualityAttributesBenchmark;
  logs: RepoPipelineLog[];
  optimizerUsed?: OptimizerConfig;
  /** How the optimizer that chose the LLM fixes was picked. */
  optimizerSelection?: OptimizerSelectionMode;
  /** Smells fed to the optimizers, by analyzer. */
  smellSources?: { heuristic: number; sonarqube: number };
  llmProviderUsed?: LlmProvider;
  ollamaModelUsed?: string;
  /** Model id used by a cloud provider (openai / anthropic / gemini). */
  llmModelUsed?: string;
  /** false = the LLM prompts had no Graph RAG context (ablation condition). */
  llmGraphContext?: boolean;
  /** Target language level stated in the LLM prompts (condition), null = not stated. */
  llmLanguageLevel?: string | null;
  multiOptimizerComparison?: MultiOptimizerComparison;
  qualityAttributesComparison?: OptimizerQualityAttributes[];
  ablationStudy?: RepoAblationStudyResult;
  knowledgeGraphBefore?: CodeKnowledgeGraph;
  knowledgeGraphAfter?: CodeKnowledgeGraph;
  testVerification?: RepoTestVerification;
  sonarComparison?: SonarBeforeAfterComparison;
  defects4jVerification?: Defects4JVerification;
  /** Where the refactored source came from (GitHub HEAD or a Defects4J checkout). */
  sourceOrigin?: string;
  /** Several Ollama models refactored the same approved fixes; the main result fields are the best model's. */
  modelComparison?: LlmModelComparison;
  modelRuns?: LlmModelRunDetail[];
  /** Token use of the model whose result is reported (Ollama). */
  tokenUsage?: LlmTokenUsage;
  /** Compile repair loop of the model whose result is reported (Defects4J mode). */
  compileRepair?: CompileRepairSummary;
  /** How the LLM fixes were chosen (method or baseline). */
  selection?: { strategy: SelectionStrategy; k: number | null; seed: number | null; note: string };
  /** Multi-round optimize -> refactor -> verify -> feedback loop. */
  closedLoop?: ClosedLoopSummary;
  smellOutcomes?: SmellOutcome[];
  provenance?: RunProvenance;
  /** Defects4J coverage of the refactored files and of the changed lines (final kept state). */
  changedCodeCoverage?: FileCoverage[];
  /** Quick / Full runs: the method and the baselines on the same code, optimizer and seeds. */
  conditionComparison?: ConditionComparison;
  notMeasured: string[];
}

/** Run-level outcome metrics (method vs baselines; experiment runner). */
export interface RunMetrics {
  smellsRemoved: number;
  debtRemovedMin: number;
  filesChanged: number;
  attempted: number;
  removalRate: number | null;
  breakRate: number | null;
  verifiedNoRegression: number | null;
  finalVerdict: string | null;
  changedLineCoveragePct: number | null;
  sonarSmellsDelta: number | null;
  sonarDebtDeltaMin: number | null;
  roundsRun: number;
  removedPerRound: number[];
  durationMin: number;
}

/** One condition × seed of a method-vs-baselines comparison. */
export interface ConditionRunSummary {
  strategy: SelectionStrategy;
  seed: number;
  /** The run reported as the main result (method, first seed). */
  isMain: boolean;
  error: string | null;
  selectionNote: string;
  metrics: RunMetrics | null;
  closedLoop?: ClosedLoopSummary;
  smellOutcomes: SmellOutcome[];
  /** Changed files only (code saved under code/conditions/). */
  refactoredFiles: RepoRefactoredFile[];
}

export interface ConditionComparison {
  reference: 'optimizer';
  algorithm: string;
  seeds: number[];
  runs: ConditionRunSummary[];
  /** Python experiment-stats rows (median/IQR, Holm-adjusted test vs the method, A12); null with one run per condition. */
  stats: {
    metric: string;
    condition: string;
    isReference: boolean;
    stats: { n: number; median: number | null; q1: number | null; q3: number | null; mean: number | null };
    pVsReference: number | null;
    pHolm: number | null;
    a12VsReference: number | null;
    test: string | null;
  }[] | null;
  note: string;
}

/** Per-optimizer attributes. `null` = not measured in this pipeline (never estimated). */
export interface OptimizerQualityAttributes {
  algorithm: OptimizerAlgorithm;
  algorithmName: string;
  category: string;
  isRecommended?: boolean;
  rank: number;
  // Optimizer-model quantities (planned, from the knee solution)
  tdrReductionPct: number;
  debtMinutesSaved: number;
  residualDebtMinutes: number;
  maintainabilityIndexBefore: number | null;
  maintainabilityIndexAfter: number | null;
  cognitiveComplexityReductionPct: number | null;
  cyclomaticComplexityReductionPct: number | null;
  sonarQubeRating: 'A' | 'B' | 'C' | 'D' | 'E' | null;
  // Reliability & Correctness (need real test execution per optimizer -> not available)
  invariantAccuracyPct: number | null;
  defectFixRatePct: number | null;
  mutationScorePct: number | null;
  precisionPct: number | null;
  recallPct: number | null;
  f1Score: number | null;
  regressionRatePct: number | null;
  // Modularity & Architecture
  circularLoopsResolved: number | null;
  cboReductionPct: number | null;
  lcomImprovementPct: number | null;
  // Safety & Risk (optimizer model)
  blastRadiusRiskScore: number;
  securityHotspotsCleared: number | null;
  effortScore: number;
  // Algorithmic Performance (measured)
  hypervolume: number;
  igdPlus: number;
  spacingMetric: number;
  paretoSolutions: number;
  executionTimeMs: number;
  convergenceGen: number;
  // Statistical Rigor (measured over independent runs)
  wilcoxonPValue: number | null;
  a12EffectSize: number | null;
  statisticalVerdict: string;
  hvStats?: DistributionStats;
  runtimeStats?: DistributionStats;
  runs?: number;
}

export interface AblationModelVariant {
  modelId: 'M0' | 'M1' | 'M2' | 'M3' | 'M4' | 'M5';
  name: string;
  description: string;
  hasQuantumExploration: boolean;
  hasCircularDecoupling: boolean;
  hasMemeticLocalSearch: boolean;
  hasGraphBlastRadius: boolean;
  hasMultiObjectiveWeights: boolean;
  hypervolume: number;
  deltaHvPct: number;
  igdPlus: number;
  invariantAccuracyPct: number | null;
  deltaAccuracyPct: number | null;
  blastRadiusRisk: number;
  deltaRiskSurgePct: number;
  tdrReductionPct: number;
  circularLoopsResolved: number | null;
  mutationScorePct: number | null;
  cyclomaticReductionPct: number | null;
  executionTimeMs: number;
  wilcoxonPValue: number | null;
  a12EffectSize: number | null;
  empiricalVerdict: string;
  architecturalImplication: string;
  hvStats?: DistributionStats;
  runs?: number;
}

export interface RepoAblationStudyResult {
  timestamp: string;
  repoName: string;
  totalSmells: number;
  models: AblationModelVariant[];
  fullModelWinner: string;
  keyFindings: string[];
  theoreticalConclusion: string;
  experiment?: OptimizerExperimentMeta;
}
