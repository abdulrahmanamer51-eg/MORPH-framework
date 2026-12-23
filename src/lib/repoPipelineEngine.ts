import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  ClosedLoopSummary,
  CodeKnowledgeGraph,
  CodeSmell,
  CompileRepairSummary,
  Defects4JVerification,
  FileCoverage,
  JavacError,
  LlmModelComparison,
  LlmProvider,
  LlmTokenUsage,
  MultiOptimizerComparison,
  OllamaConfig,
  OptimizationResult,
  OptimizerConfig,
  OptimizerQualityAttributes,
  OptimizerSelectionMode,
  RefactoringResponse,
  RepoAblationStudyResult,
  RepoPipelineLog,
  RepoPipelineResult,
  RepoPipelineStage,
  RepoRefactoredFile,
  RepoScanSummary,
  RepoVerificationSettings,
  RoundSummary,
  RunProvenance,
  SelectionStrategy,
  SmellOutcome,
  SmellOutcomeKind,
  SonarBeforeAfterComparison,
  SonarMeasuredAnalysis,
  SonarQubeIssue,
  SupportedLanguage,
} from '../types';
import { parseSourceCode } from './astParser';
import { changedLines } from './lineDiff';
import { buildOptimizerPayload, predictedRisk, riskFeatures, riskModelLabel } from './optimizerProblem';
import { buildRepoKnowledgeGraphFromFiles, compareRepoKnowledgeGraphs, extractTripletsFromGraph, performGraphRagRetrieval } from './graphEngine';
import { apiServerReachable, runAllOptimizersBenchmark, runOptimization, serverUnreachableMessage } from './optunaEngine';
import { collectRepoSmells, extractOptimizerQualityAttributes, runRepoAblationStudy } from './ablationStudyEngine';
import {
  benchmarkFromDefects4J,
  benchmarkFromRepoTests,
  compileDefects4J,
  emptyBenchmark,
  fetchDefects4JSource,
  runDefects4JVerification,
  runRepoTestVerification,
} from './defects4jEngine';

/** Code model: general models (llama3) often return snippets with unbalanced braces that are rejected. */
export const DEFAULT_OLLAMA_MODEL = 'qwen2.5-coder:7b';

export const DEFAULT_OPTIMIZER_CONFIG: OptimizerConfig = {
  algorithm: 'HYBRID_QUANTUM_CIRCULAR_MEMETIC',
  // 3000 evaluations: at 300 (≈2 per smell) results are dominated by initialisation (see experiments/).
  nTrials: 3000,
  nStartupTrials: 10,
  riskToleranceWeight: 1.5,
  debtPriorityWeight: 1.2,
  maxMethodLines: 30,
  maxParamsAllowed: 4,
  maxComplexityAllowed: 8,
  benchmarkRuns: 10,
  seed: 1,
  seeding: 'extremes',
  tune: false,
  tuneRuns: 3,
};

const fmt = (v: number | null | undefined, digits = 2, suffix = '') =>
  v === null || v === undefined || Number.isNaN(v) ? 'not measured' : `${Number(v).toFixed(digits)}${suffix}`;
const pctOf = (v: number | null | undefined) => (v === null || v === undefined ? 'not measured' : `${(v * 100).toFixed(1)}%`);

function thresholdsOf(cfg: OptimizerConfig) {
  return {
    maxMethodLines: cfg.maxMethodLines,
    maxParams: cfg.maxParamsAllowed,
    maxComplexity: cfg.maxComplexityAllowed,
    maxClassMethods: 15,
  };
}

function analyse(code: string, language: SupportedLanguage, cfg: OptimizerConfig, filePath: string, sonarIssues: SonarQubeIssue[] = []) {
  const { graph, smells } = parseSourceCode(code, language, sonarIssues, thresholdsOf(cfg));
  const fns = graph.nodes.filter((n) => n.type === 'Method' || n.type === 'Function');
  return {
    graph,
    smells: smells.map((s) => ({ ...s, id: `${filePath}::${s.id}`, filePath })),
    complexity: fns.reduce((a, n) => a + (n.complexity || 0), 0),
    debtMinutes: smells.reduce((a, s) => a + (s.metrics?.debtMinutes || 15), 0),
  };
}

/** Smell identity independent of line numbers (used to decide whether a smell survived refactoring). */
const smellKey = (s: CodeSmell) => `${s.metrics?.ruleId || s.name}@${s.affectedNode}`;

export interface RepoPipelineRunOptions {
  summary: RepoScanSummary;
  optimizerConfig?: OptimizerConfig;
  runAllOptimizersBenchmarkMode?: boolean;
  provider?: LlmProvider;
  geminiModel?: string;
  /** Model id for the cloud providers (openai / anthropic); default OPENAI_MODEL / ANTHROPIC_MODEL in the server .env. */
  llmModel?: string;
  temperature?: number;
  ollamaConfig?: OllamaConfig;
  verification?: RepoVerificationSettings;
  /** Which optimizer's knee solution decides the LLM fixes (default: the selected one). */
  optimizerSelection?: OptimizerSelectionMode;
  /** Cap on files sent to the LLM (run type smoke/quick); the smallest files with approved fixes go first. */
  maxLlmFiles?: number | null;
  /** Cap on method regions sent per large file (run type smoke/quick); null = all. */
  maxLlmRegionsPerFile?: number | null;
  /**
   * Which files the LLM cap keeps: 'priority' = most approved remediation minutes first (the selection decides — needed
   * for a fair method-vs-baseline comparison), 'smallest' = smallest files first (fastest; smoke).
   */
  llmFileOrder?: 'priority' | 'smallest';
  /** Ollama models to compare (LLM + verification stages once per model); empty = ollamaConfig.model only. */
  ollamaModels?: string[];
  /** Models left out of an "ALL" comparison, with the measured reason (reported in the comparison). */
  excludedModels?: { model: string; reason: string }[];
  /** Defects4J mode: javac errors are sent back to the model up to this many times; 0 = no compile repair. */
  compileRepairAttempts?: number;
  /** How the LLM fixes are chosen: the optimizer's knee (method) or a baseline (all / random / greedy with the same k). */
  selectionStrategy?: SelectionStrategy;
  /** selectionStrategy 'matched': optimizer whose Pareto front supplies the plan (size matched to the optimizer's k). */
  planAlgorithm?: OptimizerConfig['algorithm'];
  /** Text of the prompt's OPTIMIZER line; default = the selector's name. A constant value makes the prompts of all selection conditions identical apart from the plan. */
  promptSelectorLabel?: string;
  /** Closed loop: maximum optimize -> refactor -> verify -> feedback rounds (1 = single pass). */
  rounds?: number;
  /** Stop after this many consecutive rounds without a kept change or a removed smell. */
  roundPatience?: number;
  /** A smell is no longer offered to the optimizer after this many attempts. */
  maxAttemptsPerSmell?: number;
  /** Ollama sampling seed (default: the optimizer seed). */
  llmSeed?: number;
  /** false = ablation: the LLM prompts get no Graph RAG context (the optimizer still uses the knowledge graph). */
  graphRagContext?: boolean;
  /** Target language level told to the LLM (e.g. "Java 6"); empty = not mentioned (default). */
  languageLevel?: string;
  onProgress?: (stage: RepoPipelineStage, progressPct: number, message: string, log?: RepoPipelineLog) => void;
}

/** Multi-run benchmark of all optimizers on the repository's detected smells. */
export async function runRepoAllOptimizersBenchmark(
  summary: RepoScanSummary,
  optimizerConfig?: OptimizerConfig,
  opts: { includeAblation?: boolean; graph?: CodeKnowledgeGraph | null } = {}
): Promise<MultiOptimizerComparison> {
  const smells = collectRepoSmells(summary);
  return runAllOptimizersBenchmark(smells, optimizerConfig || DEFAULT_OPTIMIZER_CONFIG, {
    graph: opts.graph ?? summary.knowledgeGraphBefore,
    includeAblation: opts.includeAblation,
    repoName: summary.repoName,
  });
}

export async function runRepoOptimizersAndAblationStudy(
  summary: RepoScanSummary,
  optimizerConfig?: OptimizerConfig
): Promise<{
  comparison: MultiOptimizerComparison;
  qualityAttributes: OptimizerQualityAttributes[];
  ablationStudy: RepoAblationStudyResult;
}> {
  const comparison = await runRepoAllOptimizersBenchmark(summary, optimizerConfig, { includeAblation: true });
  return {
    comparison,
    qualityAttributes: extractOptimizerQualityAttributes(comparison, summary),
    ablationStudy: runRepoAblationStudy(summary, optimizerConfig, comparison),
  };
}

/** End-to-end pipeline. Each stage reports what it actually executed; nothing is simulated. */
export async function runWholeRepoPipeline({
  summary,
  optimizerConfig,
  runAllOptimizersBenchmarkMode = true,
  provider = 'heuristic',
  geminiModel,
  llmModel,
  temperature,
  ollamaConfig,
  verification = {},
  optimizerSelection = 'selected',
  maxLlmFiles = null,
  maxLlmRegionsPerFile = null,
  llmFileOrder = 'priority',
  ollamaModels,
  excludedModels = [],
  compileRepairAttempts = 2,
  selectionStrategy = 'optimizer',
  planAlgorithm,
  promptSelectorLabel,
  rounds = 1,
  roundPatience = 1,
  maxAttemptsPerSmell = 2,
  llmSeed,
  graphRagContext = true,
  languageLevel,
  onProgress,
}: RepoPipelineRunOptions): Promise<RepoPipelineResult> {
  const startTime = Date.now();
  const logs: RepoPipelineLog[] = [];
  const notMeasured: string[] = [];
  const cfg: OptimizerConfig = { ...DEFAULT_OPTIMIZER_CONFIG, ...(optimizerConfig || {}) };
  const baseOllama: OllamaConfig = ollamaConfig || { baseUrl: 'http://localhost:11434', model: DEFAULT_OLLAMA_MODEL, temperature: temperature ?? 0.2 };
  const activeOllama: OllamaConfig = { ...baseOllama, seed: baseOllama.seed ?? llmSeed ?? cfg.seed ?? 1 };
  const requestedModels: (string | undefined)[] =
    provider === 'ollama' ? [...new Set((ollamaModels?.length ? ollamaModels : [activeOllama.model]).filter(Boolean))] : [undefined];
  const cloud = provider === 'openai' || provider === 'anthropic';
  /** Name of the model that refactors (for logs, token usage and the results). */
  const modelLabel = (m: OllamaConfig) => (provider === 'ollama' ? m.model : cloud ? `${provider}:${llmModel || 'server default'}` : geminiModel || provider);
  const provenancePromise: Promise<any> = fetch('/api/provenance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl: activeOllama.baseUrl, models: provider === 'ollama' ? requestedModels : [] }),
  })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  const stagePct: Record<string, number> = {
    ast_graph: 15, sonarqube_audit: 30, optuna_nsga2: 50, graphrag_refactor: 70, regression_verification: 88, benchmark_reporting: 96, completed: 100, failed: 100,
  };
  const addLog = (stage: RepoPipelineStage, message: string, type: RepoPipelineLog['type'] = 'info', file?: string) => {
    const logItem: RepoPipelineLog = { timestamp: new Date().toLocaleTimeString(), stage, message, type, file };
    logs.push(logItem);
    onProgress?.(stage, stagePct[stage] ?? 5, message, logItem);
  };

  const files = [...(summary?.files || [])];
  const wholeRepo = summary.scanMaxFiles === 0;
  addLog(
    'ast_graph',
    `Pipeline for ${summary.repoOwner}/${summary.repoName}@${summary.branch}: ${files.length} files` +
      (summary.totalSourceFiles != null ? ` of ${summary.totalSourceFiles} eligible source files (${wholeRepo ? 'whole repository' : `largest ${summary.scanMaxFiles}`})` : '')
  );

  if (!graphRagContext) addLog('graphrag_refactor', 'Ablation condition: the LLM prompts get NO Graph RAG context (the optimizer still uses the knowledge graph).', 'warn');
  if (languageLevel) addLog('graphrag_refactor', `Condition: the LLM prompts state the target language level "${languageLevel}".`, 'info');

  // Stage 1: fetch real source and analyse it. Defects4J mode takes the files from the Defects4J checkout so that
  // the refactored code is exactly the code `defects4j compile/test` verifies (GitHub HEAD would not compile there).
  const code: Record<string, string> = {};
  const before: Record<string, ReturnType<typeof analyse>> = {};
  let d4j = verification.defects4j;
  const d4jLabel = d4j ? `${d4j.project}-${d4j.bugId}${d4j.version}` : '';
  let sourceOrigin = `GitHub ${summary.repoOwner}/${summary.repoName}@${summary.branch}`;
  if (d4j) {
    addLog('ast_graph', `Defects4J mode: checking out ${d4jLabel} and reading the scanned files from that checkout...`);
    try {
      const src = await fetchDefects4JSource(d4j.project, d4j.bugId, d4j.version, files.map((f) => f.path), wholeRepo);
      src.files.forEach((f) => (code[f.path] = f.content));
      // Whole-repository scope: the checkout's own source tree defines "the repository", including files later removed from GitHub HEAD.
      const extra = new Set(src.checkoutOnly || []);
      for (const p of extra) {
        files.push({
          path: p,
          fileName: p.split('/').pop() || p,
          language: 'Java',
          lines: code[p].split('\n').length,
          bytes: code[p].length,
          smellsCount: 0,
          smells: [],
          complexity: 0,
          debtMinutes: 0,
          rawUrl: '',
        });
      }
      const fromScan = src.files.length - extra.size;
      sourceOrigin =
        `Defects4J ${d4jLabel} checkout (${fromScan} of ${files.length - extra.size} scanned files exist there` +
        `${extra.size ? `, + ${extra.size} checkout-only files` : ''}; ${src.javaFilesInCheckout} Java files in ${src.sourceDir})`;
      addLog(
        'ast_graph',
        `Source: ${sourceOrigin}.` + (src.missing.length ? ` Not in this Defects4J version (excluded): ${src.missing.slice(0, 8).join(', ')}${src.missing.length > 8 ? ` +${src.missing.length - 8} more` : ''}.` : ''),
        src.files.length ? 'success' : 'error'
      );
      if (!src.files.length) throw new Error(`none of the scanned file paths exist in ${d4jLabel}`);
    } catch (err: any) {
      addLog('ast_graph', `Defects4J source failed (${err.message}). Falling back to GitHub HEAD; Defects4J verification is NOT run.`, 'error');
      notMeasured.push('Defects4J verification (checkout/source error)');
      d4j = undefined;
      Object.keys(code).forEach((k) => delete code[k]);
    }
  }
  for (const f of files) {
    if (!d4j) {
      try {
        const resp = await fetch(f.rawUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        code[f.path] = await resp.text();
      } catch (err: any) {
        addLog('ast_graph', `Could not download ${f.path} (${err.message}); file excluded`, 'warn', f.fileName);
        continue;
      }
    }
    if (code[f.path] === undefined) continue;
    before[f.path] = analyse(code[f.path], f.language, cfg, f.path);
  }
  const analysedFiles = files.filter((f) => code[f.path] !== undefined);
  // SonarQube must analyse the same source: in Defects4J mode the scanner gets these files instead of a clone.
  const sonarBaseFiles = d4j ? analysedFiles.map((f) => ({ path: f.path, content: code[f.path] })) : undefined;

  // Stage 2: smell audit = heuristic analyzer + real SonarQube issues (when a server is configured in the UI or .env).
  // `before` stays heuristic-only: the re-analysis of refactored code cannot see SonarQube issues, so before/after
  // deltas compare like with like; SonarQube fixes are measured by the "after" scan in stage 5b.
  const audited: Record<string, ReturnType<typeof analyse>> = { ...before };
  // Separate SonarQube projects for Defects4J sources so they never mix with GitHub HEAD analyses.
  const withD4j = (base: string) => (d4j ? `${base}-d4j-${d4jLabel}` : base);
  const sonar = verification.sonar && {
    ...verification.sonar,
    projectKeyBase: withD4j(verification.sonar.projectKeyBase),
    /** Where the stage-2 analysis comes from: this run's own <base>-before, or (read-only) an earlier experiment's. */
    beforeBase: withD4j(verification.sonar.beforeFrom || verification.sonar.projectKeyBase),
  };
  const sonarReadOnlyBefore = !!verification.sonar?.beforeFrom;
  let sonarScanned = false;
  let sonarBefore: { analyzedAt: string; ceTaskId?: string } | null = null;
  /** Issues of the current (accepted) state; stage 2 scan first, then each accepted round's after-scan. */
  let sonarIssuesNow: (SonarQubeIssue & { component: string })[] | null = null;
  if (sonar && sonar.useAsSmellSource !== false) {
    addLog(
      'sonarqube_audit',
      sonarReadOnlyBefore
        ? `Reading the existing SonarQube analysis ${sonar.beforeBase}-before (read-only, no scan) so this run starts from the same issues as that experiment...`
        : `Running sonar-scanner on ${sourceOrigin} (${sonar.url || 'SONAR_URL from server .env'})...`
    );
    try {
      const r = await fetch('/api/sonarqube/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sqUrl: sonar.url,
          sqToken: sonar.token,
          projectKey: `${sonar.beforeBase}-before`,
          readOnly: sonarReadOnlyBefore,
          repoUrl: summary.repoUrl,
          branch: summary.branch,
          githubToken: verification.githubToken,
          baseFiles: sonarBaseFiles,
          label: 'before',
        }),
      });
      const data = await r.json();
      if (!r.ok || data.error) throw new Error(data.error || `HTTP ${r.status}`);
      sonarScanned = true;
      sonarBefore = { analyzedAt: data.analyzedAt, ceTaskId: data.ceTaskId };
      sonarIssuesNow = data.issues;
      const byFile = new Map<string, SonarQubeIssue[]>();
      (data.issues as (SonarQubeIssue & { component: string })[]).forEach((i) => byFile.set(i.component, [...(byFile.get(i.component) || []), i]));
      let inScope = 0;
      for (const f of analysedFiles) {
        const issues = byFile.get(f.path);
        if (!issues?.length) continue;
        inScope += issues.length;
        audited[f.path] = analyse(code[f.path], f.language, cfg, f.path, issues);
      }
      addLog(
        'sonarqube_audit',
        `SonarQube: ${data.issues.length} open issues in the repository, ${inScope} in the ${analysedFiles.length} analysed files ` +
          `(code_smells ${fmt(data.measures?.code_smells, 0)}, sqale_index ${fmt(data.measures?.sqale_index, 0, ' min')}).`,
        'success'
      );
    } catch (err: any) {
      addLog('sonarqube_audit', `SonarQube audit failed: ${err.message}. Continuing with heuristic smells only.`, 'error');
      notMeasured.push('SonarQube smell audit (scanner error)');
    }
  }

  const knowledgeGraphBefore = buildRepoKnowledgeGraphFromFiles(
    analysedFiles.map((f) => ({ ...f, code: code[f.path], originalCode: code[f.path], smells: audited[f.path].smells })),
    false
  );
  addLog('ast_graph', `Knowledge graph (before): ${knowledgeGraphBefore.nodes.length} nodes, ${knowledgeGraphBefore.edges.length} edges`, 'success');

  const allSmells = analysedFiles.flatMap((f) => audited[f.path].smells);
  const initialTotalDebt = analysedFiles.reduce((a, f) => a + audited[f.path].debtMinutes, 0);
  const smellSources = {
    heuristic: allSmells.filter((s) => s.category !== 'SonarQube').length,
    sonarqube: allSmells.filter((s) => s.category === 'SonarQube').length,
  };
  addLog(
    'sonarqube_audit',
    `Smells for the optimizers: ${allSmells.length} = ${smellSources.heuristic} heuristic AST analyzer + ${smellSources.sonarqube} SonarQube ` +
      `(${initialTotalDebt} min remediation effort; SonarQube issues already covered by a heuristic smell are not double-counted).` +
      (sonarScanned ? '' : ' No SonarQube results: configure SonarQube in the settings or SONAR_URL / SONAR_TOKEN in .env.'),
    sonarScanned ? 'success' : allSmells.length ? 'warn' : 'info'
  );

  // Stages 3-5b as a closed loop. Each round optimises the smells of the current (accepted) code; smells attempted in
  // earlier rounds carry their measured outcomes as feedback (SmellFeedback). The approved fixes are refactored, the
  // cumulative change is verified against the pristine source, and the round's change is kept only if it did not break
  // the build or the tests. rounds = 1 is the single-pass pipeline.
  const originalCode: Record<string, string> = { ...code };
  const before0 = { ...before };
  const audited0 = { ...audited };
  const sonarIssues0 = sonarIssuesNow;
  const maxRounds = Math.max(1, Math.floor(rounds));
  const loop = maxRounds > 1;
  let approved = new Set<string>();
  let optunaTotalTrials = 0;
  let paretoFrontierCount = 0;
  let multiOptimizerComparison: MultiOptimizerComparison | undefined;
  let chosenAlgorithm = cfg.algorithm;
  let selectorLabel: string = cfg.algorithm;
  let selection: RepoPipelineResult['selection'];
  let round = 1;
  let withFixes: typeof analysedFiles = [];
  let llmAllowed: Set<string> | null = null;
  let models = requestedModels;
  let multi = models.length > 1;
  const SEVERITY_FACTOR: Record<string, number> = { INFO: 0.8, MINOR: 0.9, MAJOR: 1.0, CRITICAL: 1.5, BLOCKER: 1.8 };

  const runBenchmark = async (smells: CodeSmell[], graph: CodeKnowledgeGraph) => {
    addLog(
      'optuna_nsga2',
      `Benchmark: 12 optimizers × ${verification.benchmarkRuns ?? cfg.benchmarkRuns} runs × ${cfg.nTrials} evaluations on ${smells.length} smells` +
        `${verification.includeAblation !== false ? ' + ablation M0–M5' : ''} ... Optuna MOTPE / CMA-ES runtime grows steeply with smells × evaluations ` +
        `(hours per run at several hundred smells); progress is printed in the "npm run dev" terminal and finished runs are checkpointed, so a re-run resumes.`
    );
    try {
      multiOptimizerComparison = await runAllOptimizersBenchmark(smells, cfg, {
        graph,
        includeAblation: verification.includeAblation !== false,
        runs: verification.benchmarkRuns ?? cfg.benchmarkRuns,
        repoName: summary.repoName,
      });
      addLog('optuna_nsga2', multiOptimizerComparison.academicTradeoffRecommendation?.reasoning || multiOptimizerComparison.summary, 'success');
    } catch (err: any) {
      addLog('optuna_nsga2', `Benchmark failed: ${err.message}`, 'error');
      notMeasured.push('Multi-optimizer benchmark (service error)');
    }
  };

  /** Deterministic PRNG (mulberry32) for the random baseline. */
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  /** Stage 3 of one round: optimizer knee (method) or a baseline with the optimizer's k. */
  const chooseFixes = async (candidates: CodeSmell[], graph: CodeKnowledgeGraph): Promise<Set<string>> => {
    if (!candidates.length) return new Set();
    let opt: OptimizationResult | undefined;
    if (selectionStrategy !== 'all') {
      if (round === 1 && optimizerSelection === 'benchmark-best') {
        await runBenchmark(candidates, graph);
        const mc = multiOptimizerComparison as MultiOptimizerComparison | undefined;
        const best = mc?.entries.find((e) => e.algorithm === mc.bestAlgorithm);
        if (best?.result) {
          opt = best.result;
          chosenAlgorithm = best.algorithm;
          addLog('optuna_nsga2', `LLM fixes chosen by the benchmark-recommended optimizer (highest median HV ${best.hypervolume}): ${opt.summary}`, 'success');
        } else {
          addLog('optuna_nsga2', `No benchmark recommendation available: the selected optimizer ${cfg.algorithm} chooses the LLM fixes instead.`, 'warn');
        }
      }
      if (!opt) {
        opt = await runOptimization(candidates, { ...cfg, algorithm: chosenAlgorithm }, graph);
        addLog('optuna_nsga2', `${loop ? `[round ${round}] ` : ''}${opt.summary}`, 'success');
      }
      optunaTotalTrials += opt.totalEvaluated;
      if (round === 1) paretoFrontierCount = opt.paretoFront.length;
    }
    if (round === 1 && optimizerSelection !== 'benchmark-best' && runAllOptimizersBenchmarkMode) await runBenchmark(candidates, graph);
    const knee = new Set((opt?.approvedSmells || []).map((s) => s.id));
    const k = knee.size;
    let ids = knee;
    let note = `knee solution of ${chosenAlgorithm}`;
    if (selectionStrategy === 'all') {
      ids = new Set(candidates.map((s) => s.id));
      note = 'every detected smell (LLM without optimizer)';
    } else if (selectionStrategy === 'random') {
      const r = rng((cfg.seed ?? 1) * 1000 + round);
      const pool = [...candidates];
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(r() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      ids = new Set(pool.slice(0, k).map((s) => s.id));
      note = `${k} random smells (seed ${(cfg.seed ?? 1) * 1000 + round}; k = ${chosenAlgorithm}'s approved count)`;
    } else if (selectionStrategy === 'greedy') {
      const payload = buildOptimizerPayload(candidates, cfg, graph);
      const ranked = [...payload.smells].sort(
        (a, b) => (b.debtScore * (SEVERITY_FACTOR[b.severity] ?? 1)) / b.riskScore - (a.debtScore * (SEVERITY_FACTOR[a.severity] ?? 1)) / a.riskScore
      );
      ids = new Set(ranked.slice(0, k).map((s) => s.id));
      note = `top ${k} smells by debt × severity / risk (k = ${chosenAlgorithm}'s approved count)`;
    } else if (selectionStrategy === 'matched') {
      if (!planAlgorithm) throw new Error("selection 'matched' needs planAlgorithm");
      const alt = await runOptimization(candidates, { ...cfg, algorithm: planAlgorithm }, graph);
      optunaTotalTrials += alt.totalEvaluated;
      const order = alt.orderedSmellIds || [];
      const size = (d: number[]) => d.reduce((a, x) => a + (x === 1 ? 1 : 0), 0);
      // closest size to k; ties: lower predicted risk (deterministic)
      const pick = [...alt.paretoFront].sort((a, b) => Math.abs(size(a.decisions) - k) - Math.abs(size(b.decisions) - k) || a.riskScore - b.riskScore)[0];
      ids = new Set(pick ? order.filter((_, i) => pick.decisions[i] === 1) : []);
      note = `${ids.size} smells = member of ${planAlgorithm}'s Pareto front (${alt.paretoFront.length} plans) closest to ${chosenAlgorithm}'s k = ${k}`;
    }
    selectorLabel = selectionStrategy === 'optimizer' ? chosenAlgorithm : selectionStrategy === 'matched' ? `${planAlgorithm}` : `${selectionStrategy} baseline`;
    if (round === 1) selection = { strategy: selectionStrategy, k: selectionStrategy === 'all' ? null : k, seed: cfg.seed ?? null, note };
    if (selectionStrategy !== 'optimizer') addLog('optuna_nsga2', `${loop ? `[round ${round}] ` : ''}Baseline "${selectionStrategy}": ${ids.size} fixes = ${note}.`, 'info');
    return ids;
  };

  /** Re-analyses a file after new code (repair) with the same analyzer as the refactoring stage. */
  const remeasure = (f: RepoRefactoredFile, newCode: string) => {
    const b = audited[f.path];
    const h = before[f.path];
    const sonarSmells = b.smells.filter((s) => s.category === 'SonarQube');
    const a = analyse(newCode, f.language, cfg, f.path);
    const keys = new Set(a.smells.map(smellKey));
    const gone = h.smells.filter((s) => !keys.has(smellKey(s)));
    Object.assign(f, {
      lines: newCode.split('\n').length,
      refactoredCode: newCode,
      refactoredComplexity: a.complexity,
      cyclomaticReductionPct: b.complexity > 0 ? Math.round(((b.complexity - a.complexity) / b.complexity) * 100) : 0,
      smellsFixed: gone.map((s) => s.name),
      smellIdsFixed: gone.map((s) => s.id),
      remainingSmells: [...a.smells, ...sonarSmells],
      debtMinutesSaved: h.debtMinutes - a.debtMinutes,
      diffSummary:
        `Measured after compile repair: heuristic smells ${h.smells.length} -> ${a.smells.length}, branch complexity ${b.complexity} -> ${a.complexity}` +
        (sonarSmells.length ? `; ${sonarSmells.length} SonarQube smells checked by the SonarQube after-scan` : ''),
    });
  };
  /** Back to the original code: the change is not counted anywhere (status SKIPPED with the reason). */
  const revert = (f: RepoRefactoredFile, reason: string) =>
    Object.assign(f, {
      lines: f.originalCode.split('\n').length,
      refactoredCode: f.originalCode,
      refactoredComplexity: f.originalComplexity,
      cyclomaticReductionPct: 0,
      smellsFixed: [],
      smellIdsFixed: [],
      remainingSmells: f.smells,
      debtMinutesSaved: 0,
      status: 'SKIPPED' as const,
      refactorError: reason,
      diffSummary: `Reverted: ${reason}`,
    });
  /** Changes kept from earlier rounds (cumulative patch on the pristine source), except the given paths. */
  const carriedPatches = (exclude: Set<string>) =>
    analysedFiles.filter((f) => code[f.path] !== originalCode[f.path] && !exclude.has(f.path)).map((f) => ({ path: f.path, content: code[f.path] }));

  const runModelStages = async (model: string | undefined) => {
    const stageStart = Date.now();
    const local: string[] = [];
    const errors: string[] = [];
    const tag = `${loop ? `[round ${round}] ` : ''}${multi ? `[${model}] ` : ''}`;
    const log = (stage: RepoPipelineStage, message: string, type: RepoPipelineLog['type'] = 'info', file?: string) => addLog(stage, tag + message, type, file);
    const ollama: OllamaConfig = model ? { ...activeOllama, model } : activeOllama;
    const usage: LlmTokenUsage | null =
      provider === 'ollama' || cloud
        ? { model: modelLabel(ollama), trainedContext: null, maxUsableContext: 0, calls: 0, retries: 0, promptTokens: 0, outputTokens: 0, maxPromptTokens: 0, maxNumCtx: 0, graphContextLinesDropped: 0, contextSkips: [] }
        : null;
    let llmMs = 0;
    const addUsage = (u: LlmTokenUsage | undefined, label: string) => {
      if (!usage || !u) return;
      mergeUsage(usage, u, label);
    };
    // Free the model's RAM (5-8 GB with its KV cache) before Defects4J / SonarQube JVMs and the next model start.
    const unloadModel = () =>
      provider === 'ollama' && usage?.calls
        ? fetch('/api/ollama/unload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ baseUrl: ollama.baseUrl, model: ollama.model }),
          }).catch(() => null)
        : Promise.resolve(null);
    const refactoredFiles: RepoRefactoredFile[] = [];
    let serverDown: string | null = null;
    for (const f of analysedFiles) {
      const b = audited[f.path];
      const h = before[f.path];
      const sonarSmells = b.smells.filter((s) => s.category === 'SonarQube');
      const fileApproved = b.smells.filter((s) => approved.has(s.id));
      const baseRecord = {
        path: f.path,
        fileName: f.fileName,
        language: f.language,
        rawUrl: f.rawUrl,
        originalCode: code[f.path],
        originalComplexity: b.complexity,
        smellsCount: b.smells.length,
        smells: b.smells,
        initialDebtMinutes: b.debtMinutes,
        invariantsVerifiedCount: 0,
      };
      if (!fileApproved.length) {
        refactoredFiles.push({
          ...baseRecord,
          lines: code[f.path].split('\n').length,
          refactoredCode: code[f.path],
          refactoredComplexity: b.complexity,
          cyclomaticReductionPct: 0,
          smellsFixed: [],
          remainingSmells: b.smells,
          debtMinutesSaved: 0,
          status: 'CLEAN_PRESERVED',
          optunaDecision: b.smells.length ? `No fix approved by ${selectorLabel}` : 'No smells detected',
        });
        continue;
      }
      if (llmAllowed && !llmAllowed.has(f.path)) {
        refactoredFiles.push({
          ...baseRecord,
          lines: code[f.path].split('\n').length,
          refactoredCode: code[f.path],
          refactoredComplexity: b.complexity,
          cyclomaticReductionPct: 0,
          smellsFixed: [],
          remainingSmells: b.smells,
          debtMinutesSaved: 0,
          status: 'SKIPPED',
          optunaDecision: `${selectorLabel} approved ${fileApproved.length}/${b.smells.length} fixes`,
          diffSummary: `Not sent to the LLM: run-type limit of ${llmAllowed.size} files`,
        });
        continue;
      }
      const contextStrings = graphRagContext ? performGraphRagRetrieval(b.graph, fileApproved).contextStrings : [];
      let resp: RefactoringResponse;
      if (serverDown === null && !(await apiServerReachable())) {
        serverDown = serverUnreachableMessage('no answer from /api/health');
        log('graphrag_refactor', `${serverDown} Remaining files are not sent to the LLM.`, 'error');
      }
      const callStart = Date.now();
      if (serverDown !== null) {
        resp = { success: false, error: 'API server unreachable', refactoredCode: code[f.path] };
      } else try {
        const r = await fetch('/api/llm/refactor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceCode: code[f.path],
            language: f.language,
            graphContext: contextStrings,
            ...(graphRagContext ? {} : { noGraphContext: true }),
            ...(languageLevel ? { languageLevel } : {}),
            optimizerType: promptSelectorLabel ?? selectorLabel,
            selectedSmells: fileApproved,
            provider,
            geminiModel,
            llmModel,
            ollamaConfig: ollama,
            thresholds: thresholdsOf(cfg),
            maxRegions: maxLlmRegionsPerFile ?? undefined,
          }),
        });
        resp = await r.json();
      } catch (err: any) {
        resp = { success: false, error: err.message, refactoredCode: code[f.path] };
        if (!(await apiServerReachable())) {
          serverDown = serverUnreachableMessage(err);
          log('graphrag_refactor', `${serverDown} Remaining files are not sent to the LLM.`, 'error');
        }
      }
      llmMs += Date.now() - callStart;
      const u = resp.tokenUsage;
      addUsage(u, f.fileName);
      if (!resp.success) errors.push(`${f.fileName}: ${resp.error}`);
      const newCode = resp.success ? resp.refactoredCode : code[f.path];
      const a = analyse(newCode, f.language, cfg, f.path);
      const remainingKeys = new Set(a.smells.map(smellKey));
      // Heuristic smells: decided by re-analysis. SonarQube smells stay "remaining" until the after-scan (stage 5b) shows them gone.
      const fixed = resp.success ? h.smells.filter((s) => !remainingKeys.has(smellKey(s))) : [];
      refactoredFiles.push({
        ...baseRecord,
        lines: newCode.split('\n').length,
        refactoredCode: newCode,
        refactoredComplexity: a.complexity,
        cyclomaticReductionPct: b.complexity > 0 ? Math.round(((b.complexity - a.complexity) / b.complexity) * 100) : 0,
        smellsFixed: fixed.map((s) => s.name),
        smellIdsFixed: fixed.map((s) => s.id),
        remainingSmells: [...a.smells, ...sonarSmells],
        debtMinutesSaved: h.debtMinutes - a.debtMinutes,
        status: resp.success ? 'REFACTORED' : 'SKIPPED',
        refactorError: resp.success ? undefined : resp.error,
        llmModel: resp.modelUsed,
        optunaDecision: `${selectorLabel} approved ${fileApproved.length}/${b.smells.length} fixes`,
        diffSummary: resp.success
          ? `Measured: heuristic smells ${h.smells.length} -> ${a.smells.length}, branch complexity ${b.complexity} -> ${a.complexity}` +
            (sonarSmells.length ? `; ${sonarSmells.length} SonarQube smells checked by the SonarQube after-scan` : '')
          : `Not refactored: ${resp.error}`,
        unitTestCode: resp.unitTestCode ? `// ${resp.unitTestProvenance}\n${resp.unitTestCode}` : undefined,
        round: loop ? round : undefined,
      });
      if (serverDown !== null && !resp.success) continue;
      const regionNote =
        resp.refactorMode === 'method-regions'
          ? ` [method regions ${resp.regionsApplied ?? 0}/${resp.regionsAttempted ?? 0} applied` +
            `${resp.skippedSmells?.length ? `, ${resp.skippedSmells.length} smells skipped` : ''}` +
            `${resp.regionErrors?.length ? `; first error: ${resp.regionErrors[0]}` : ''}]`
          : '';
      const tokenNote = u?.calls ? ` [tokens: prompt ≤ ${u.maxPromptTokens}, num_ctx ≤ ${u.maxNumCtx} of ${u.maxUsableContext} usable]` : '';
      log(
        'graphrag_refactor',
        resp.success
          ? `[${resp.modelUsed}] ${f.fileName}: heuristic smells ${h.smells.length} -> ${a.smells.length} (re-measured)` +
            `${sonarSmells.length ? `, ${sonarSmells.length} SonarQube smells to be checked by the after-scan` : ''}, complexity ${b.complexity} -> ${a.complexity}${regionNote}${tokenNote}`
          : `${f.fileName}: not refactored (${resp.error})${regionNote}${tokenNote}`,
        resp.success ? 'success' : 'warn',
        f.fileName
      );
    }
    if (serverDown === null) await unloadModel();

    // Compile repair (Defects4J mode): real full rebuild of the patched checkout; javac errors go back to the same model,
    // which fixes its own output; recompile. Files that still do not compile after the last attempt are reverted to the
    // original (and reported) so the remaining changes can still be verified by the developer tests.
    let compileRepair: CompileRepairSummary | null = null;
    const initiallyChanged = refactoredFiles.filter((f) => f.status === 'REFACTORED');
    if (d4j && initiallyChanged.length && compileRepairAttempts > 0 && serverDown === null) {
      const rep: CompileRepairSummary = {
        maxAttempts: compileRepairAttempts,
        attemptsUsed: 0,
        errorsPerCompile: [],
        filesRepaired: [],
        filesReverted: [],
        compiledInTheEnd: null,
        firstErrors: [],
      };
      compileRepair = rep;
      let current = initiallyChanged;
      const fmtErr = (e: JavacError) => `${e.path.split('/').pop()}:${e.line}: ${e.message}`;
      const compileNow = async () => {
        await unloadModel();
        const carried = carriedPatches(new Set(current.map((f) => f.path)));
        const c = await compileDefects4J({
          project: d4j!.project,
          bugId: d4j!.bugId,
          version: d4j!.version,
          files: [...carried, ...current.map((f) => ({ path: f.path, content: f.refactoredCode }))],
        });
        rep.errorsPerCompile.push(c.errors.length);
        const what = `${current.length} files${carried.length ? ` + ${carried.length} kept from earlier rounds` : ''}, full rebuild`;
        log(
          'regression_verification',
          c.compiled
            ? `Compile check ${rep.errorsPerCompile.length} (${what}): compiles.`
            : `Compile check ${rep.errorsPerCompile.length} (${what}): ${c.errors.length} javac errors, e.g. ${c.errors.slice(0, 2).map(fmtErr).join(' | ')}`,
          c.compiled ? 'success' : 'warn'
        );
        return c;
      };
      const own = (f: RepoRefactoredFile, errs: JavacError[]) => errs.filter((e) => e.path === f.path);
      // Errors in unchanged files that name this file's class (e.g. "cannot access DateParser") are caused by its changes.
      const caused = (f: RepoRefactoredFile, errs: JavacError[]) => {
        const cls = f.fileName.replace(/\.\w+$/, '');
        const re = new RegExp(`\\b${cls}\\b`);
        return errs.filter((e) => !current.some((x) => x.path === e.path) && (current.length === 1 || [e.message, ...e.detail].some((t) => re.test(t))));
      };
      try {
        let c = await compileNow();
        rep.firstErrors = c.errors.slice(0, 5).map(fmtErr);
        while (!c.compiled && rep.attemptsUsed < compileRepairAttempts) {
          rep.attemptsUsed++;
          const orphan = c.errors.filter((e) => !current.some((f) => own(f, [e]).length || caused(f, [e]).length));
          for (const f of current) {
            const mine = own(f, c.errors);
            const deps = mine.length || caused(f, c.errors).length ? caused(f, c.errors) : orphan;
            if (!mine.length && !deps.length) continue;
            log('graphrag_refactor', `Repair attempt ${rep.attemptsUsed}/${compileRepairAttempts}: sending ${mine.length} javac errors in ${f.fileName}${deps.length ? ` + ${deps.length} in files using it` : ''} back to ${modelLabel(ollama)}...`, 'info', f.fileName);
            const t0 = Date.now();
            let resp: RefactoringResponse;
            try {
              const r = await fetch('/api/llm/refactor', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  sourceCode: f.originalCode,
                  language: f.language,
                  provider,
                  geminiModel,
                  llmModel,
                  ollamaConfig: ollama,
                  thresholds: thresholdsOf(cfg),
                  ...(languageLevel ? { languageLevel } : {}),
                  repair: {
                    refactoredCode: f.refactoredCode,
                    errors: mine.map((e) => ({ line: e.line, message: e.message, detail: e.detail })),
                    dependentErrors: deps.slice(0, 12),
                  },
                }),
              });
              resp = await r.json();
            } catch (err: any) {
              resp = { success: false, error: err.message, refactoredCode: f.refactoredCode };
            }
            llmMs += Date.now() - t0;
            addUsage(resp.tokenUsage, `${f.fileName} (repair ${rep.attemptsUsed})`);
            if (resp.success) {
              remeasure(f, resp.refactoredCode);
              if (!rep.filesRepaired.includes(f.path)) rep.filesRepaired.push(f.path);
              log('graphrag_refactor', `Repair attempt ${rep.attemptsUsed}: ${f.fileName} corrected by ${resp.modelUsed} (${resp.refactorMode}); recompiling.`, 'success', f.fileName);
            } else {
              log('graphrag_refactor', `Repair attempt ${rep.attemptsUsed}: ${f.fileName} not corrected (${resp.error})`, 'warn', f.fileName);
            }
          }
          c = await compileNow();
        }
        // Still failing: revert the files the errors point to (all files if none can be singled out) and recompile.
        while (!c.compiled && current.length) {
          const blamed = current.filter((f) => own(f, c.errors).length || caused(f, c.errors).length);
          const out = blamed.length ? blamed : [...current];
          for (const f of out) {
            const e = own(f, c.errors)[0] ?? caused(f, c.errors)[0] ?? c.errors[0];
            const reason = `did not compile after ${rep.attemptsUsed} repair attempt(s)${e ? `: ${fmtErr(e)}` : ''}`;
            revert(f, reason);
            rep.filesReverted.push({ path: f.path, reason });
            errors.push(`${f.fileName}: ${reason}`);
            log('graphrag_refactor', `${f.fileName}: reverted to the original (${reason})`, 'warn', f.fileName);
          }
          current = current.filter((f) => !out.includes(f));
          if (current.length) c = await compileNow();
        }
        rep.compiledInTheEnd = current.length ? c.compiled : null;
      } catch (err: any) {
        log('regression_verification', `Compile repair could not run: ${err.message}`, 'error');
        local.push('Compile repair loop (Defects4J compile check failed to run)');
      }
    }
    const changed = refactoredFiles.filter((f) => f.status === 'REFACTORED');
    if (serverDown !== null) {
      local.push('Refactoring of the remaining files (API server unreachable)');
    } else if (!changed.length && approved.size) {
      local.push(`Refactoring outcome (no LLM produced code${model ? ` with ${model}` : ''} — see the errors per file)`);
    }

    const knowledgeGraphAfter = buildRepoKnowledgeGraphFromFiles(refactoredFiles, true);
    const kgDelta = compareRepoKnowledgeGraphs(knowledgeGraphBefore, knowledgeGraphAfter);
    log('graphrag_refactor', kgDelta.summary, 'info');

    // Stage 5: behavioural verification with the repository's own tests (real execution). The patch is cumulative:
    // this round's changes + changes kept from earlier rounds, applied to the pristine source.
    const carried = carriedPatches(new Set(changed.map((f) => f.path)));
    const patchFiles = changed.length ? [...carried, ...changed.map((f) => ({ path: f.path, content: f.refactoredCode }))] : [];
    const patchDesc = `${changed.length} refactored files${carried.length ? ` + ${carried.length} kept from earlier rounds` : ''}`;
    let testVerification: RepoPipelineResult['testVerification'];
    let defects4jVerification: RepoPipelineResult['defects4jVerification'];
    if (patchFiles.length && d4j) {
      log(
        'regression_verification',
        `Defects4J ${d4jLabel}: compile + run all developer tests before and after applying ${patchDesc}` +
          `${d4j.runCoverage ? ' + coverage of the patched classes' : ''}${d4j.runMutation ? ' + mutation (slow)' : ''}...`
      );
      try {
        defects4jVerification = await runDefects4JVerification({
          project: d4j.project,
          bugId: d4j.bugId,
          version: d4j.version,
          files: patchFiles,
          runCoverage: d4j.runCoverage,
          runMutation: d4j.runMutation,
        });
        const v = defects4jVerification;
        log(
          'regression_verification',
          `Defects4J ${d4jLabel}: compiled before/after ${v.compiledBefore}/${v.compiledAfter}; failing tests ${v.failingBefore.length} -> ${v.failingAfter.length}; ` +
            `regressions ${v.regressions.length}${v.regressions.length ? ` (${v.regressions.slice(0, 5).join(', ')})` : ''}` +
            `${v.coverageAfter ? `; line coverage of the patched classes ${fmt(v.coverageBefore?.lineCoveragePct, 1, '%')} -> ${fmt(v.coverageAfter.lineCoveragePct, 1, '%')}` : ''}` +
            `${v.mutationAfter ? `; mutation score ${fmt(v.mutationBefore?.mutationScorePct, 1, '%')} -> ${fmt(v.mutationAfter.mutationScorePct, 1, '%')}` : ''}. Verdict: ${v.verdict}` +
            `${v.compileErrorsAfter?.length ? `. javac: ${v.compileErrorsAfter.slice(0, 3).join(' | ')}` : ''}`,
          v.verdict === 'NO_REGRESSIONS' ? 'success' : 'error'
        );
      } catch (err: any) {
        log('regression_verification', `Defects4J verification failed to run: ${err.message}`, 'error');
        local.push('Defects4J verification (execution error)');
      }
    }
    if (!patchFiles.length) {
      log('regression_verification', 'No files changed: behavioural verification not needed.', 'info');
    } else if (d4j) {
      if (verification.testCommand) {
        log('regression_verification', `Repository test command skipped: it runs on a GitHub HEAD clone, but the refactored files come from ${d4jLabel} (Defects4J ran the tests instead).`, 'info');
      }
    } else if (verification.testCommand) {
      log('regression_verification', `Running "${verification.testCommand}" on original and refactored checkouts (${patchDesc})...`);
      try {
        testVerification = await runRepoTestVerification({
          repoUrl: summary.repoUrl,
          branch: summary.branch,
          githubToken: verification.githubToken,
          files: patchFiles,
          buildCommand: verification.buildCommand,
          testCommand: verification.testCommand,
          junitReportPaths: verification.junitReportPaths,
        });
        const tv = testVerification;
        changed.forEach((f) => (f.invariantsVerifiedCount = tv.after.tests.length));
        log(
          'regression_verification',
          `Tests before: ${tv.before.counts.passed} passed / ${tv.before.counts.failed + tv.before.counts.error} failing; ` +
            `after: ${tv.after.counts.passed} passed / ${tv.after.counts.failed + tv.after.counts.error} failing. ` +
            `Regressions: ${tv.regressions.length}. Verdict: ${tv.verdict}`,
          tv.verdict === 'NO_REGRESSIONS' ? 'success' : 'error'
        );
      } catch (err: any) {
        log('regression_verification', `Test verification failed to run: ${err.message}`, 'error');
        local.push('Behavioural verification (test run error)');
      }
    } else {
      log('regression_verification', 'Behavioural verification NOT performed: no test command configured.', 'warn');
      local.push('Behavioural verification (no test command configured)');
    }

    // Stage 5b: SonarQube before (pristine) / after (cumulative patch) with the real scanner, if configured
    let sonarComparison: SonarBeforeAfterComparison | undefined;
    if (patchFiles.length && sonar) {
      log('sonarqube_audit', `Running sonar-scanner on the ${sonarScanned ? 'refactored checkout (original reused from stage 2)' : 'original and refactored checkouts'} (${sonar.url || 'SONAR_URL from server .env'})...`);
      try {
        const r = await fetch('/api/sonarqube/compare', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sqUrl: sonar.url,
            sqToken: sonar.token,
            // Without a stage-2 analysis the before-scan is made here, always into this run's own project.
            projectKeyBase: sonarBefore ? sonar.beforeBase : sonar.projectKeyBase,
            afterProjectKeyBase: sonar.projectKeyBase,
            repoUrl: summary.repoUrl,
            branch: summary.branch,
            githubToken: verification.githubToken,
            files: patchFiles,
            baseFiles: sonarBaseFiles,
            reuseBefore: sonarBefore,
            afterKeySuffix: [multi ? model : '', loop ? `r${round}` : ''].filter(Boolean).join('-') || undefined,
          }),
        });
        const data: SonarBeforeAfterComparison & { error?: string } = await r.json();
        if (!r.ok || data.error) throw new Error(data.error || `HTTP ${r.status}`);
        sonarComparison = data;
        // Approved SonarQube smells count as fixed only as far as the after-scan shows fewer issues of that rule in that
        // file than at the start of this round (stage-2 scan, or the previous kept round's after-scan).
        const startIssues = sonarIssuesNow ?? data.before.issues;
        const count = (issues: { component?: string; rule: string }[], file: string, rule?: string) => issues.filter((i) => i.component === file && i.rule === rule).length;
        let sonarFixed = 0;
        for (const f of changed) {
          const byRule = new Map<string, CodeSmell[]>();
          f.smells.filter((s) => s.category === 'SonarQube' && approved.has(s.id)).forEach((s) => {
            const rule = s.metrics?.ruleId || '';
            byRule.set(rule, [...(byRule.get(rule) || []), s]);
          });
          for (const [rule, list] of byRule) {
            const gone = list.slice(0, Math.min(list.length, Math.max(0, count(startIssues, f.path, rule) - count(data.after.issues, f.path, rule))));
            f.smellsFixed.push(...gone.map((s) => s.name));
            f.smellIdsFixed = [...(f.smellIdsFixed || []), ...gone.map((s) => s.id)];
            f.remainingSmells = (f.remainingSmells || []).filter((s) => !gone.includes(s));
            sonarFixed += gone.length;
          }
        }
        log(
          'sonarqube_audit',
          `SonarQube code_smells ${data.before.measures.code_smells} -> ${data.after.measures.code_smells}, ` +
            `sqale_index ${data.before.measures.sqale_index} -> ${data.after.measures.sqale_index} min; ` +
            `${sonarFixed} approved SonarQube smells gone in the after-scan (per file and rule)`,
          'success'
        );
      } catch (err: any) {
        log('sonarqube_audit', `SonarQube comparison failed: ${err.message}`, 'error');
        local.push('SonarQube before/after (scanner error)');
      }
    } else if (patchFiles.length) {
      local.push('SonarQube before/after (no SonarQube server configured)');
    }
    if (usage?.contextSkips.length) {
      log('graphrag_refactor', `${usage.contextSkips.length} prompt(s) did not fit ${usage.model}'s usable context of ${usage.maxUsableContext} tokens and were skipped (never truncated); see token usage.`, 'warn');
    }
    return {
      model: model ?? null,
      refactoredFiles,
      changed,
      knowledgeGraphAfter,
      testVerification,
      defects4jVerification,
      sonarComparison,
      notMeasured: local,
      errors,
      usage,
      compileRepair,
      llmMs,
      stageMs: Date.now() - stageStart,
      serverDown,
    };
  };
  type ModelRun = Awaited<ReturnType<typeof runModelStages>>;

  // Ranking: verified behaviour first, then measured remediation; every input is a value measured in this run.
  const verdictOf = (r: ModelRun) => r.defects4jVerification?.verdict ?? r.testVerification?.verdict ?? null;
  const tier = (r: ModelRun) => {
    const v = verdictOf(r);
    if (!r.changed.length) return 1;
    if (v === 'NO_REGRESSIONS') return 3;
    if (!v || v === 'BASELINE_BROKEN' || v === 'NO_TEST_REPORTS') return 2;
    return 0;
  };
  const statsOf = (r: ModelRun) => {
    const sumB = analysedFiles.reduce((a, f) => a + before[f.path].complexity, 0);
    const sumA = r.refactoredFiles.reduce((a, f) => a + f.refactoredComplexity, 0);
    return {
      smells: r.refactoredFiles.reduce((a, f) => a + f.smellsFixed.length, 0),
      debt: r.refactoredFiles.reduce((a, f) => a + f.debtMinutesSaved, 0),
      complexityPct: sumB > 0 ? Math.round(((sumB - sumA) / sumB) * 100) : 0,
    };
  };
  /** A round's change is rejected when it broke the build or the tests; unverifiable changes are kept and labelled. */
  const rejectedVerdict = (v: string | null) => v === 'REGRESSIONS_DETECTED' || v === 'COMPILATION_FAILED' || v === 'BUILD_FAILED_AFTER';

  const evidence = new Map<string, { attempts: number; broke: number; removed: number }>();
  const evKey = (s: CodeSmell) => `${s.filePath}|${smellKey(s)}`;
  const smellOutcomes: SmellOutcome[] = [];
  const roundSummaries: RoundSummary[] = [];
  const keptRound: Record<string, number> = {};
  /** Record of the round whose change of the file was kept / of the file's latest attempt (for files left unchanged). */
  const lastKept: Record<string, RepoRefactoredFile> = {};
  const lastAttempt: Record<string, RepoRefactoredFile> = {};
  const usageTotals = new Map<string, LlmTokenUsage>();
  const allRepairs: { round: number; rep: CompileRepairSummary }[] = [];
  let lastAccepted: ModelRun | null = null;
  let modelComparison: LlmModelComparison | undefined;
  let round1Runs: ModelRun[] = [];
  let round1Best: ModelRun | null = null;
  let lastBest: ModelRun | null = null;
  let stopReason = loop ? `maximum of ${maxRounds} rounds reached` : 'single pass';
  let noProgress = 0;
  const emptyOutcomes = (): Record<SmellOutcomeKind, number> => ({ removed: 0, not_removed: 0, llm_failed: 0, compile_reverted: 0, regression: 0 });

  /** Original smells (stage 1/2) no longer present in the current state: heuristic by re-analysis, SonarQube per file + rule. */
  const originalSmellsRemoved = () => {
    let n = 0;
    for (const f of analysedFiles) {
      const keys = new Set(before[f.path].smells.map(smellKey));
      n += before0[f.path].smells.filter((s) => !keys.has(smellKey(s))).length;
      if (sonarIssues0 && sonarIssuesNow) {
        const rules = new Map<string, number>();
        sonarIssues0.filter((i) => i.component === f.path).forEach((i) => rules.set(i.rule, (rules.get(i.rule) || 0) + 1));
        for (const [rule, c] of rules) n += Math.max(0, c - sonarIssuesNow.filter((i) => i.component === f.path && i.rule === rule).length);
      }
    }
    return n;
  };

  for (round = 1; round <= maxRounds; round++) {
    const roundStart = Date.now();
    if (loop) addLog('optuna_nsga2', `=== Closed loop round ${round}/${maxRounds} ===`, 'info');
    const current = analysedFiles.flatMap((f) => audited[f.path].smells);
    const graphNow =
      round === 1
        ? knowledgeGraphBefore
        : buildRepoKnowledgeGraphFromFiles(analysedFiles.map((f) => ({ ...f, code: code[f.path], originalCode: originalCode[f.path], smells: audited[f.path].smells })), false);
    const feats = riskFeatures(current, graphNow, { activeInputs: cfg.activeInputs });
    let exhausted = 0;
    const candidates: CodeSmell[] = [];
    for (const s of current) {
      const ev = evidence.get(evKey(s));
      if (ev && ev.attempts >= maxAttemptsPerSmell) {
        exhausted++;
        continue;
      }
      if (!ev) {
        candidates.push(s);
        continue;
      }
      const prior = predictedRisk(feats.get(s.id)!, cfg.learnedRisk);
      candidates.push({
        ...s,
        feedback: { ...ev, risk: (ev.broke + 2 * prior) / (ev.attempts + 2), debtFactor: (ev.removed + 1) / (ev.attempts + 2) },
      });
    }
    if (loop) {
      addLog(
        'optuna_nsga2',
        `[round ${round}] ${current.length} smells in the current code; ${candidates.length} offered to the optimizer ` +
          `(${candidates.filter((s) => s.feedback).length} with feedback from earlier rounds, ${exhausted} left out after ${maxAttemptsPerSmell} attempts).`
      );
    }
    /** Ends the loop; round 1 still produces the per-file records (nothing is sent to the LLM). */
    const finishWithoutLlm = async (reason: string) => {
      stopReason = reason;
      if (round > 1) return;
      approved = new Set();
      const r = await runModelStages(models[0]);
      round1Runs = [r];
      round1Best = lastBest = r;
    };
    if (!candidates.length) {
      if (round === 1) addLog('optuna_nsga2', 'No smells detected: nothing to optimise.', 'info');
      await finishWithoutLlm(round === 1 ? 'no smells detected' : `no smells left that have had fewer than ${maxAttemptsPerSmell} attempts`);
      break;
    }

    approved = await chooseFixes(candidates, graphNow);
    withFixes = analysedFiles.filter((f) => audited[f.path].smells.some((s) => approved.has(s.id)));
    const approvedMinutes = (p: string) => audited[p].smells.filter((s) => approved.has(s.id)).reduce((a, s) => a + (s.metrics?.debtMinutes ?? 15), 0);
    const bySize = (x: (typeof withFixes)[number], y: (typeof withFixes)[number]) => code[x.path].length - code[y.path].length;
    llmAllowed =
      maxLlmFiles != null && withFixes.length > maxLlmFiles
        ? new Set(
            [...withFixes]
              .sort((x, y) => (llmFileOrder === 'priority' ? approvedMinutes(y.path) - approvedMinutes(x.path) || bySize(x, y) : bySize(x, y)))
              .slice(0, maxLlmFiles)
              .map((f) => f.path)
          )
        : null;
    if (llmAllowed) {
      addLog(
        'graphrag_refactor',
        `${loop ? `[round ${round}] ` : ''}Run-type limit: ${llmAllowed.size} of ${withFixes.length} files with approved fixes are sent to the LLM ` +
          `(${llmFileOrder === 'priority' ? 'most approved remediation minutes first' : 'smallest first'}): ${[...llmAllowed].map((p) => p.split('/').pop()).join(', ')}; the rest are reported as not refactored.`,
        'warn'
      );
      if (round === 1) notMeasured.push(`LLM refactoring of ${withFixes.length - llmAllowed.size} more files with approved fixes (run-type limit of ${llmAllowed.size} files)`);
    }
    if (multi) {
      addLog(
        'graphrag_refactor',
        `Comparing ${models.length} Ollama models on the same ${approved.size} approved fixes: ${models.join(', ')}` +
          (excludedModels.length ? `. Not run: ${excludedModels.map((e) => `${e.model} (${e.reason})`).join('; ')}` : ''),
        'info'
      );
    }

    if (!approved.size) {
      addLog('optuna_nsga2', `${loop ? `[round ${round}] ` : ''}No fix approved: nothing is sent to the LLM.`, 'info');
      await finishWithoutLlm(`no fix approved in round ${round}`);
      break;
    }
    const runs: ModelRun[] = [];
    for (const model of models) runs.push(await runModelStages(model));

    const order = runs
      .map((r, i) => ({ r, i, t: tier(r), s: statsOf(r) }))
      .sort((x, y) => y.t - x.t || y.s.smells - x.s.smells || y.s.debt - x.s.debt || y.r.changed.length - x.r.changed.length || x.r.llmMs - y.r.llmMs);
    const bestEntry = order[0];
    const best = bestEntry.r;
    if (round === 1) {
      round1Runs = runs;
      round1Best = best;
    }
    lastBest = best;
    // "Best" needs a change that passed verification (tier 3) or could not be verified (tier 2); a model that changed
    // nothing or broke the build is never called best, even when it ranks first.
    const anyChange = bestEntry.t >= 2;
    if (multi) {
      modelComparison = {
        criterion:
          'Ranked by (1) behavioural verification: no regressions > changed but not verifiable > no change > regressions or compilation failure; ' +
          '(2) smells remediated (heuristic re-analysis + SonarQube after-scan); (3) remediation minutes removed; (4) files changed; (5) lower LLM time. ' +
          `All models refactored the same files with the same fixes (${selection?.note ?? selectorLabel})${loop ? '; comparison made in round 1, later rounds use the best model' : ''}.`,
        bestModel: anyChange ? best.model : null,
        excluded: excludedModels,
        entries: order.map(({ r, s }, k) => {
          const tv = r.testVerification;
          const dv = r.defects4jVerification;
          return {
            model: r.model || '',
            rank: k + 1,
            isBest: anyChange && k === 0,
            filesSent: r.refactoredFiles.filter((f) => f.status === 'REFACTORED' || (f.status === 'SKIPPED' && f.refactorError)).length,
            filesChanged: r.changed.length,
            filesFailed: r.refactoredFiles.filter((f) => f.status === 'SKIPPED' && f.refactorError).length,
            smellsRemediated: s.smells,
            debtMinutesRemoved: s.debt,
            complexityChangePct: s.complexityPct,
            verdict: verdictOf(r),
            verification: dv ? 'defects4j' : tv ? 'repo-tests' : null,
            failingTestsAfter: dv ? dv.failingAfter.length : tv ? tv.after.counts.failed + tv.after.counts.error : null,
            regressions: dv ? dv.regressions.length : tv ? tv.regressions.length : null,
            sonarCodeSmellsAfter: r.sonarComparison?.after.measures.code_smells ?? null,
            llmDurationMs: r.llmMs,
            stageDurationMs: r.stageMs,
            tokenUsage: r.usage,
            compileRepair: r.compileRepair,
            errors: r.errors.slice(0, 20),
            notMeasured: r.notMeasured,
          };
        }),
      };
      addLog(
        'graphrag_refactor',
        anyChange
          ? `Best LLM model: ${best.model} (${verdictOf(best) ?? 'not verified'}, ${bestEntry.s.smells} smells remediated, ${best.changed.length} files changed). ` +
              `Ranking: ${order.map(({ r, s }, k) => `${k + 1}. ${r.model} (${verdictOf(r) ?? (r.changed.length ? 'unverified' : 'no change')}, ${s.smells} smells)`).join('; ')}`
          : `No compared model produced a change that passed verification (${order.map(({ r }) => `${r.model}: ${verdictOf(r) ?? (r.changed.length ? 'unverified' : 'no change')}`).join('; ')}); no best model. Reported result is the top-ranked ${best.model}'s.`,
        anyChange ? 'success' : 'warn'
      );
      if (loop) {
        models = [best.model ?? undefined];
        multi = false;
      }
    }
    best.notMeasured.forEach((n) => notMeasured.includes(n) || notMeasured.push(n));
    if (best.usage) {
      const tot = usageTotals.get(best.usage.model);
      if (tot) mergeUsage(tot, best.usage, `round ${round}`);
      else usageTotals.set(best.usage.model, { ...best.usage, contextSkips: [...best.usage.contextSkips] });
    }
    if (best.compileRepair) allRepairs.push({ round, rep: best.compileRepair });

    // Measured outcome of every approved smell whose file was sent to the LLM (feedback + calibration data).
    const verdict = verdictOf(best);
    const rejected = best.changed.length > 0 && rejectedVerdict(verdict);
    const reverted = new Set((best.compileRepair?.filesReverted || []).map((x) => x.path));
    const outcomes = emptyOutcomes();
    const sonarMeasured = !!best.sonarComparison;
    for (const f of best.refactoredFiles) {
      const sent = f.status === 'REFACTORED' || (f.status === 'SKIPPED' && !!f.refactorError);
      if (!sent) continue;
      const fixedIds = new Set(f.smellIdsFixed || []);
      for (const s of audited[f.path].smells.filter((x) => approved.has(x.id))) {
        if (s.category === 'SonarQube' && f.status === 'REFACTORED' && !rejected && !sonarMeasured) continue; // not measurable this round
        let kind: SmellOutcomeKind;
        if (reverted.has(f.path)) kind = 'compile_reverted';
        else if (f.status !== 'REFACTORED') kind = 'llm_failed';
        else if (rejected) kind = 'regression';
        else kind = fixedIds.has(s.id) ? 'removed' : 'not_removed';
        outcomes[kind]++;
        const fe = feats.get(s.id)!;
        const cand = candidates.find((c) => c.id === s.id);
        const prior = predictedRisk(fe, cfg.learnedRisk);
        const broke = kind === 'compile_reverted' || kind === 'regression';
        smellOutcomes.push({
          round,
          model: best.model,
          smellId: s.id,
          file: f.path,
          rule: s.metrics?.ruleId || s.name,
          name: s.name,
          category: s.category,
          severity: s.severity,
          features: fe,
          predictedRisk: prior,
          riskUsed: cand?.feedback ? cand.feedback.risk : prior,
          outcome: kind,
          broke,
          removed: kind === 'removed',
          sharedBlame: kind === 'regression' && best.changed.length > 1,
        });
        const ev = evidence.get(evKey(s)) || { attempts: 0, broke: 0, removed: 0 };
        ev.attempts++;
        if (broke) ev.broke++;
        if (kind === 'removed') ev.removed++;
        evidence.set(evKey(s), ev);
      }
    }

    // Keep the round's change only if it did not break the build / tests; the next round starts from that state.
    const accepted = best.changed.length > 0 && !rejected;
    if (loop && rejected) best.changed.forEach((f) => (f.refactorError = `change rejected: ${verdict} for the cumulative patch of round ${round}`));
    for (const f of best.refactoredFiles) if (f.status !== 'CLEAN_PRESERVED') lastAttempt[f.path] = f;
    if (accepted) {
      lastAccepted = best;
      for (const f of best.changed) {
        code[f.path] = f.refactoredCode;
        keptRound[f.path] = round;
        lastKept[f.path] = f;
      }
      if (best.sonarComparison) sonarIssuesNow = best.sonarComparison.after.issues as (SonarQubeIssue & { component: string })[];
      const reanalyse = best.sonarComparison ? analysedFiles : analysedFiles.filter((f) => best.changed.some((c) => c.path === f.path));
      for (const f of reanalyse) {
        before[f.path] = analyse(code[f.path], f.language, cfg, f.path);
        const issues = sonarIssuesNow?.filter((i) => i.component === f.path);
        audited[f.path] = issues?.length ? analyse(code[f.path], f.language, cfg, f.path, issues) : before[f.path];
      }
    }

    const removedTotal = originalSmellsRemoved();
    const prevRemoved = roundSummaries.length ? roundSummaries[roundSummaries.length - 1].originalSmellsRemoved : 0;
    const sonarRemaining = sonarIssuesNow ? analysedFiles.reduce((a, f) => a + audited[f.path].smells.filter((s) => s.category === 'SonarQube').length, 0) : null;
    roundSummaries.push({
      round,
      algorithm: chosenAlgorithm,
      strategy: selectionStrategy,
      candidates: candidates.length,
      exhausted,
      approved: approved.size,
      filesSent: best.refactoredFiles.filter((f) => f.status === 'REFACTORED' || (f.status === 'SKIPPED' && f.refactorError)).length,
      filesChanged: best.changed.length,
      accepted,
      verdict,
      outcomes,
      smellsRemaining: analysedFiles.reduce((a, f) => a + audited[f.path].smells.length, 0),
      sonarRemaining,
      originalSmellsRemoved: removedTotal,
      debtRemainingMin: analysedFiles.reduce((a, f) => a + audited[f.path].debtMinutes, 0),
      filesChangedTotal: analysedFiles.filter((f) => code[f.path] !== originalCode[f.path]).length,
      durationMs: Date.now() - roundStart,
    });
    if (loop) {
      addLog(
        'benchmark_reporting',
        `[round ${round}] ${accepted ? `kept ${best.changed.length} changed files (${verdict ?? 'not verifiable'})` : best.changed.length ? `change rejected (${verdict}); state rolled back to the previous round` : 'no change'}; ` +
          `outcomes: ${Object.entries(outcomes).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}; ` +
          `original smells removed so far ${removedTotal}, smells remaining ${roundSummaries[roundSummaries.length - 1].smellsRemaining}.`,
        accepted ? 'success' : 'warn'
      );
    }
    if (best.serverDown) {
      stopReason = 'API server unreachable';
      break;
    }
    noProgress = accepted || removedTotal > prevRemoved ? 0 : noProgress + 1;
    if (loop && noProgress >= roundPatience) {
      stopReason = `no kept change or removed smell for ${noProgress} round(s) (patience ${roundPatience})`;
      break;
    }
  }
  const roundsRun = Math.min(round, maxRounds);
  if (loop) addLog('benchmark_reporting', `Closed loop finished after ${roundsRun} round(s): ${stopReason}.`, 'info');

  // Final state. Single pass: the (best model's) run as executed. Closed loop: the kept changes of all rounds, measured
  // against the original code, with the verification of the last kept round (which tested exactly that cumulative patch).
  const best = round1Best ?? lastBest!;
  let refactoredFiles: RepoRefactoredFile[];
  let testVerification: RepoPipelineResult['testVerification'];
  let defects4jVerification: RepoPipelineResult['defects4jVerification'];
  let sonarComparison: RepoPipelineResult['sonarComparison'];
  let knowledgeGraphAfter: CodeKnowledgeGraph;
  if (!loop) {
    ({ refactoredFiles, testVerification, defects4jVerification, sonarComparison, knowledgeGraphAfter } = best);
  } else {
    refactoredFiles = analysedFiles.map((f) => {
      const b0 = audited0[f.path];
      const h0 = before0[f.path];
      const rec = code[f.path] !== originalCode[f.path] ? lastKept[f.path] : lastAttempt[f.path];
      const base = {
        path: f.path,
        fileName: f.fileName,
        language: f.language,
        rawUrl: f.rawUrl,
        originalCode: originalCode[f.path],
        originalComplexity: b0.complexity,
        smellsCount: b0.smells.length,
        smells: b0.smells,
        initialDebtMinutes: b0.debtMinutes,
        invariantsVerifiedCount: rec?.invariantsVerifiedCount ?? 0,
      };
      if (code[f.path] === originalCode[f.path]) {
        return {
          ...base,
          lines: originalCode[f.path].split('\n').length,
          refactoredCode: originalCode[f.path],
          refactoredComplexity: b0.complexity,
          cyclomaticReductionPct: 0,
          smellsFixed: [],
          smellIdsFixed: [],
          remainingSmells: b0.smells,
          debtMinutesSaved: 0,
          // A REFACTORED record here belongs to a rejected round (its change was rolled back).
          status: rec ? (rec.status === 'REFACTORED' ? 'SKIPPED' : rec.status) : 'CLEAN_PRESERVED',
          optunaDecision: rec?.optunaDecision ?? (b0.smells.length ? `No fix approved in ${roundsRun} round(s)` : 'No smells detected'),
          diffSummary: rec ? `${rec.round ? `Round ${rec.round}: ` : ''}${rec.refactorError || rec.diffSummary || ''}` : undefined,
          refactorError: rec?.refactorError,
          llmModel: rec?.llmModel,
        } as RepoRefactoredFile;
      }
      const a = before[f.path];
      const keys = new Set(a.smells.map(smellKey));
      const goneH = h0.smells.filter((s) => !keys.has(smellKey(s)));
      const goneS: CodeSmell[] = [];
      if (sonarIssues0 && sonarIssuesNow) {
        const byRule = new Map<string, CodeSmell[]>();
        b0.smells.filter((s) => s.category === 'SonarQube').forEach((s) => byRule.set(s.metrics?.ruleId || '', [...(byRule.get(s.metrics?.ruleId || '') || []), s]));
        const cnt = (issues: { component?: string; rule: string }[], rule: string) => issues.filter((i) => i.component === f.path && i.rule === rule).length;
        for (const [rule, list] of byRule) goneS.push(...list.slice(0, Math.max(0, cnt(sonarIssues0, rule) - cnt(sonarIssuesNow, rule))));
      }
      return {
        ...base,
        lines: code[f.path].split('\n').length,
        refactoredCode: code[f.path],
        refactoredComplexity: a.complexity,
        cyclomaticReductionPct: b0.complexity > 0 ? Math.round(((b0.complexity - a.complexity) / b0.complexity) * 100) : 0,
        smellsFixed: [...goneH, ...goneS].map((s) => s.name),
        smellIdsFixed: [...goneH, ...goneS].map((s) => s.id),
        remainingSmells: audited[f.path].smells,
        debtMinutesSaved: h0.debtMinutes - a.debtMinutes,
        status: 'REFACTORED',
        optunaDecision: rec?.optunaDecision ?? '',
        llmModel: rec?.llmModel,
        round: keptRound[f.path],
        diffSummary: `Kept change (last modified in round ${keptRound[f.path]}): heuristic smells ${h0.smells.length} -> ${a.smells.length}, branch complexity ${b0.complexity} -> ${a.complexity} (vs. the original code)`,
        unitTestCode: rec?.unitTestCode,
      } as RepoRefactoredFile;
    });
    testVerification = lastAccepted?.testVerification;
    defects4jVerification = lastAccepted?.defects4jVerification;
    sonarComparison = lastAccepted?.sonarComparison;
    knowledgeGraphAfter = buildRepoKnowledgeGraphFromFiles(refactoredFiles, true);
  }
  const changed = refactoredFiles.filter((f) => f.status === 'REFACTORED');

  // Coverage of the refactored files and of the changed lines (Defects4J coverage run of the verified patch).
  const changedCodeCoverage: FileCoverage[] | undefined = coverageOfChanges(defects4jVerification, changed);
  if (d4j?.runCoverage && changed.length && !changedCodeCoverage?.length) notMeasured.push('Coverage of the changed lines (no per-file coverage data from Defects4J)');

  // Stage 6: metrics strictly from what ran
  const sumBefore = analysedFiles.reduce((a, f) => a + before0[f.path].complexity, 0);
  const sumAfter = refactoredFiles.reduce((a, f) => a + f.refactoredComplexity, 0);
  const n = Math.max(1, refactoredFiles.length);
  const avgInitialComplexity = Number((sumBefore / n).toFixed(1));
  const avgRefactoredComplexity = Number((sumAfter / n).toFixed(1));
  const overallComplexityReductionPct = sumBefore > 0 ? Math.round(((sumBefore - sumAfter) / sumBefore) * 100) : 0;
  const remediatedSmellsCount = refactoredFiles.reduce((a, f) => a + f.smellsFixed.length, 0);
  const remediatedDebtMinutes = refactoredFiles.reduce((a, f) => a + f.debtMinutesSaved, 0);
  const measured = { cyclomaticReductionPct: overallComplexityReductionPct, technicalDebtMinutesSaved: remediatedDebtMinutes };
  const benchmarkMetrics = testVerification
    ? benchmarkFromRepoTests(testVerification, measured)
    : defects4jVerification
      ? benchmarkFromDefects4J(defects4jVerification, measured)
      : emptyBenchmark(['Complexity/debt: heuristic analyzer re-run on refactored code', 'Test metrics: not measured (no test run)'], measured);
  if (!testVerification && !defects4jVerification) notMeasured.push('Accuracy / precision / recall / F1 / specificity (require a test run)');
  if (!defects4jVerification?.coverageAfter) notMeasured.push('Coverage (enable Defects4J coverage for Defects4J subjects)');
  if (!defects4jVerification?.mutationAfter) notMeasured.push('Mutation score (enable Defects4J mutation for Defects4J subjects)');

  const closedLoop: ClosedLoopSummary | undefined = loop
    ? {
        maxRounds,
        roundsRun: roundSummaries.length,
        patience: roundPatience,
        maxAttemptsPerSmell,
        stopReason,
        feedbackModel:
          'Beta-Bernoulli per smell (prior strength 2): risk = (breaks + 2·predicted risk)/(attempts + 2), debt × (removed + 1)/(attempts + 2); ' +
          `smells with ${maxAttemptsPerSmell} attempts are no longer offered; a round is kept only if the cumulative patch passed verification (or none is configured).`,
        rounds: roundSummaries,
      }
    : undefined;
  const compileRepair: CompileRepairSummary | undefined = !loop
    ? best.compileRepair ?? undefined
    : allRepairs.length
      ? {
          maxAttempts: compileRepairAttempts,
          attemptsUsed: allRepairs.reduce((a, x) => a + x.rep.attemptsUsed, 0),
          errorsPerCompile: allRepairs.flatMap((x) => x.rep.errorsPerCompile),
          filesRepaired: allRepairs.flatMap((x) => x.rep.filesRepaired.map((p) => `${p} (round ${x.round})`)),
          filesReverted: allRepairs.flatMap((x) => x.rep.filesReverted.map((r) => ({ path: r.path, reason: `round ${x.round}: ${r.reason}` }))),
          compiledInTheEnd: allRepairs[allRepairs.length - 1].rep.compiledInTheEnd,
          firstErrors: allRepairs[0].rep.firstErrors,
        }
      : undefined;

  const p = await provenancePromise;
  if (!p) notMeasured.push('Run provenance (Ollama version, model digests, git commit: /api/provenance unreachable)');
  // Cloud models may reject temperature / seed; record the sampling actually used (null = provider default / none).
  const rejectedParams: string[] = cloud
    ? await fetch('/api/llm/cloud-params')
        .then((r) => (r.ok ? r.json() : { rejected: [] }))
        .then((d) => d.rejected || [], () => [])
    : [];
  const rejectedFor = (param: string) => rejectedParams.some((x) => x === `${provider}:${llmModel}:${param}`);
  const provenance: RunProvenance = {
    capturedAt: p?.capturedAt ?? new Date().toISOString(),
    ollamaVersion: p?.ollamaVersion ?? null,
    models: p?.models ?? [],
    // Anthropic's API has no sampling seed; OpenAI and Ollama receive the run seed.
    llmSeed: provider === 'ollama' || (provider === 'openai' && !rejectedFor('seed')) ? activeOllama.seed ?? null : null,
    llmTemperature: provider === 'ollama' || (cloud && !rejectedFor('temperature')) ? activeOllama.temperature ?? null : null,
    llmModel: cloud || provider === 'gemini' ? modelLabel(activeOllama) : null,
    gitCommit: p?.gitCommit ?? null,
    gitDirty: p?.gitDirty ?? null,
    node: p?.node ?? null,
    platform: p?.platform ?? null,
    optimizerLibraries: p?.optimizerLibraries ?? multiOptimizerComparison?.experiment?.libraries ?? null,
    sonarVersion: p?.sonarVersion ?? null,
    riskModel: riskModelLabel(cfg.learnedRisk),
  };

  const durationMs = Date.now() - startTime;
  addLog('completed', `Pipeline finished in ${(durationMs / 1000).toFixed(1)}s. Not measured: ${notMeasured.length ? notMeasured.join('; ') : 'nothing'}`, 'success');

  return {
    repoOwner: summary.repoOwner,
    repoName: summary.repoName,
    branch: summary.branch,
    repoUrl: summary.repoUrl,
    startedAt: new Date(startTime).toISOString(),
    completedAt: new Date().toISOString(),
    durationMs,
    totalFilesProcessed: analysedFiles.length,
    filesRefactoredCount: changed.length,
    filesCleanCount: refactoredFiles.length - changed.length,
    initialTotalSmells: allSmells.length,
    remediatedSmellsCount,
    initialTotalDebtMinutes: initialTotalDebt,
    remediatedDebtMinutes,
    avgInitialComplexity,
    avgRefactoredComplexity,
    overallComplexityReductionPct,
    optunaTotalTrials,
    paretoFrontierCount,
    refactoredFiles,
    benchmarkMetrics,
    logs,
    optimizerUsed: { ...cfg, algorithm: chosenAlgorithm },
    optimizerSelection,
    smellSources,
    llmProviderUsed: provider,
    ollamaModelUsed: provider === 'ollama' ? best.model || activeOllama.model : undefined,
    llmModelUsed: cloud || provider === 'gemini' ? modelLabel(activeOllama) : undefined,
    llmGraphContext: graphRagContext,
    llmLanguageLevel: languageLevel || null,
    multiOptimizerComparison,
    qualityAttributesComparison: multiOptimizerComparison ? extractOptimizerQualityAttributes(multiOptimizerComparison, summary) : undefined,
    ablationStudy: multiOptimizerComparison?.ablation,
    knowledgeGraphBefore,
    knowledgeGraphAfter,
    testVerification,
    sonarComparison,
    defects4jVerification,
    sourceOrigin,
    modelComparison,
    modelRuns:
      round1Runs.length > 1
        ? round1Runs.map((r) => ({
            model: r.model || '',
            refactoredFiles: r.refactoredFiles.filter((f) => f.status === 'REFACTORED' || (f.status === 'SKIPPED' && f.refactorError)),
            testVerification: r.testVerification,
            sonarComparison: r.sonarComparison,
            defects4jVerification: r.defects4jVerification,
          }))
        : undefined,
    tokenUsage: loop ? [...usageTotals.values()][0] : best.usage ?? undefined,
    compileRepair,
    selection: selection ?? { strategy: selectionStrategy, k: null, seed: cfg.seed ?? null, note: 'no fixes were selected (no smells)' },
    closedLoop,
    smellOutcomes,
    provenance,
    changedCodeCoverage,
    notMeasured,
  };
}

/** Adds one request's token usage to a running total. */
function mergeUsage(total: LlmTokenUsage, u: LlmTokenUsage, label: string) {
  total.trainedContext = u.trainedContext;
  total.maxUsableContext = u.maxUsableContext;
  total.calls += u.calls;
  total.retries += u.retries;
  total.promptTokens += u.promptTokens;
  total.outputTokens += u.outputTokens;
  total.maxPromptTokens = Math.max(total.maxPromptTokens, u.maxPromptTokens);
  total.maxNumCtx = Math.max(total.maxNumCtx, u.maxNumCtx);
  total.graphContextLinesDropped += u.graphContextLinesDropped;
  total.contextSkips.push(...u.contextSkips.map((s) => `${label}: ${s}`));
}

const pct1 = (a: number, b: number) => (b > 0 ? Math.round((1000 * a) / b) / 10 : null);

/** Line coverage of each changed file and of its added/modified lines, from the per-file Defects4J coverage data. */
export function coverageOfChanges(v: Defects4JVerification | undefined, files: RepoRefactoredFile[]): FileCoverage[] | undefined {
  if (!v?.fileCoverageAfter?.length || !files.length) return undefined;
  const out: FileCoverage[] = [];
  for (const f of files) {
    const after = v.fileCoverageAfter.find((c) => c.path === f.path);
    if (!after) continue;
    const exe = new Set(after.executable);
    const cov = new Set(after.covered);
    const { added } = changedLines(f.originalCode, f.refactoredCode);
    const chExe = added.filter((l) => exe.has(l));
    const chCov = chExe.filter((l) => cov.has(l));
    const b = v.fileCoverageBefore?.find((c) => c.path === f.path);
    out.push({
      path: f.path,
      linesExecutable: exe.size,
      linesCovered: cov.size,
      pct: pct1(cov.size, exe.size),
      changedLines: added.length,
      changedExecutable: chExe.length,
      changedCovered: chCov.length,
      changedPct: pct1(chCov.length, chExe.length),
      pctBefore: b ? pct1(b.covered.length, b.executable.length) : null,
    });
  }
  return out;
}

function benchmarkRows(r: RepoPipelineResult): (string | number)[][] {
  const b = r.benchmarkMetrics;
  return [
    ['Accuracy', pctOf(b.accuracy)],
    ['Precision', pctOf(b.precision)],
    ['Recall', pctOf(b.recall)],
    ['Specificity', pctOf(b.specificity)],
    ['F1-Score', pctOf(b.f1Score)],
    ['Behavioural equivalence (TN/(TN+FP))', fmt(b.behavioralEquivalenceScore, 1, '%')],
    ['Mutation score', fmt(b.mutationScorePct, 1, '%')],
    ['Coverage', fmt(b.coveragePct, 1, '%')],
    ['TP / TN / FP / FN', `${b.truePositives ?? '-'} / ${b.trueNegatives ?? '-'} / ${b.falsePositives ?? '-'} / ${b.falseNegatives ?? '-'}`],
    ['Provenance', b.provenance.join(' | ')],
  ];
}

/** Download complete refactored repository as a ZIP file */
export async function exportRepoPipelineZip(pipelineResult: RepoPipelineResult): Promise<void> {
  const zip = new JSZip();
  const rootFolder = zip.folder(`${pipelineResult.repoName}-refactored`) || zip;
  pipelineResult.refactoredFiles.forEach((file) => rootFolder.file(file.path, file.refactoredCode));
  const comp = pipelineResult.multiOptimizerComparison;
  const report = `# MetaRefactor Pipeline Report
Repository: ${pipelineResult.repoOwner}/${pipelineResult.repoName} (branch ${pipelineResult.branch})
Executed: ${pipelineResult.completedAt} (${(pipelineResult.durationMs / 1000).toFixed(1)}s)
Files: ${pipelineResult.totalFilesProcessed} analysed, ${pipelineResult.filesRefactoredCount} changed by the LLM

## Measured outcomes
| Metric | Value |
| :-- | :-- |
${benchmarkRows(pipelineResult).map(([k, v]) => `| ${k} | ${v} |`).join('\n')}
| Heuristic smells fixed (re-analysed) | ${pipelineResult.remediatedSmellsCount} / ${pipelineResult.initialTotalSmells} |
| Branch complexity (sum) change | ${pipelineResult.overallComplexityReductionPct}% |

## Not measured in this run
${pipelineResult.notMeasured.map((n) => `- ${n}`).join('\n') || '- (none)'}
${
  comp
    ? `
## Optimizer benchmark (${comp.experiment?.runs} runs × ${comp.experiment?.budget} evaluations, seeds ${comp.experiment?.seeds?.[0]}..)
| Rank | Algorithm | Implementation | HV median [IQR] | IGD+ median | Holm p vs greedy | A12 vs greedy | Runtime median (ms) |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
${comp.entries
  .map(
    (e) =>
      `| ${e.rank} | ${e.algorithmName}${e.isRecommended ? ' (recommended)' : ''} | ${e.implementation} | ${e.hypervolume} [${fmt(e.hvStats?.q1, 4)}, ${fmt(e.hvStats?.q3, 4)}] | ${e.igdPlus} | ${fmt(e.wilcoxonPValue, 4)} | ${fmt(e.a12EffectSize, 3)} | ${e.executionTimeMs} |`
  )
  .join('\n')}

${comp.academicTradeoffRecommendation?.reasoning || ''}

${comp.academicTradeoffRecommendation?.statisticalVerdict || ''}
`
    : ''
}
## Files
${pipelineResult.refactoredFiles
  .map((f) => `- \`${f.path}\` ${f.status}: ${f.diffSummary || f.optunaDecision}${f.refactorError ? ` (error: ${f.refactorError})` : ''}`)
  .join('\n')}
`;
  rootFolder.file('REFACTORING_AUDIT_REPORT.md', report);
  rootFolder.file(
    'METRICS_SUMMARY.json',
    JSON.stringify(
      {
        repository: `${pipelineResult.repoOwner}/${pipelineResult.repoName}`,
        branch: pipelineResult.branch,
        executedAt: pipelineResult.completedAt,
        benchmarkMetrics: pipelineResult.benchmarkMetrics,
        notMeasured: pipelineResult.notMeasured,
        testVerification: pipelineResult.testVerification || null,
        sonarComparison: pipelineResult.sonarComparison || null,
        multiOptimizerComparison: comp || null,
        files: pipelineResult.refactoredFiles.map((f) => ({
          path: f.path,
          status: f.status,
          complexityBefore: f.originalComplexity,
          complexityAfter: f.refactoredComplexity,
          smellsFixed: f.smellsFixed,
          debtSaved: f.debtMinutesSaved,
          error: f.refactorError,
        })),
      },
      null,
      2
    )
  );
  if (pipelineResult.knowledgeGraphBefore) rootFolder.file('knowledge-graph-before.json', JSON.stringify(pipelineResult.knowledgeGraphBefore, null, 2));
  if (pipelineResult.knowledgeGraphAfter) rootFolder.file('knowledge-graph-after.json', JSON.stringify(pipelineResult.knowledgeGraphAfter, null, 2));
  if (pipelineResult.knowledgeGraphBefore && pipelineResult.knowledgeGraphAfter) {
    rootFolder.file(
      'knowledge-graph-delta.json',
      JSON.stringify(compareRepoKnowledgeGraphs(pipelineResult.knowledgeGraphBefore, pipelineResult.knowledgeGraphAfter), null, 2)
    );
  }
  const zipContent = await zip.generateAsync({ type: 'blob' });
  const downloadUrl = URL.createObjectURL(zipContent);
  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = `${pipelineResult.repoName}-refactored.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(downloadUrl);
}

/** Excel workbook with measured results only (unmeasured values are written as "not measured"). */
export function exportRepoPipelineExcel(pipelineResult: RepoPipelineResult): void {
  const wb = XLSX.utils.book_new();
  const r = pipelineResult;
  const summaryData: (string | number)[][] = [
    ['METAREFACTOR REPOSITORY PIPELINE REPORT', ''],
    ['Repository', `${r.repoOwner}/${r.repoName}`],
    ['Branch', r.branch],
    ['Completed', r.completedAt],
    ['Duration (s)', Number((r.durationMs / 1000).toFixed(1))],
    ['Optimizer', r.optimizerUsed?.algorithm || ''],
    ['Evaluation budget per run', r.optimizerUsed?.nTrials ?? ''],
    ['LLM provider', r.llmProviderUsed || ''],
    ['', ''],
    ['Files analysed', r.totalFilesProcessed],
    ['Files changed by LLM', r.filesRefactoredCount],
    ['Heuristic smells detected', r.initialTotalSmells],
    ['Heuristic smells no longer detected after refactoring', r.remediatedSmellsCount],
    ['Estimated remediation minutes before', r.initialTotalDebtMinutes],
    ['Estimated remediation minutes removed (re-analysed)', r.remediatedDebtMinutes],
    ['Branch complexity change %', r.overallComplexityReductionPct],
    ['', ''],
    ['TEST-BASED METRICS', ''],
    ...benchmarkRows(r),
    ['', ''],
    ['NOT MEASURED IN THIS RUN', ''],
    ...r.notMeasured.map((n) => [n, '']),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryData), 'Summary');

  const fileRows = [
    ['File', 'Path', 'Language', 'Status', 'LOC', 'Complexity before', 'Complexity after', 'Smells before', 'Smells fixed', 'Debt saved (min)', 'Decision', 'Notes'],
    ...r.refactoredFiles.map((f) => [
      f.fileName, f.path, f.language, f.status, f.lines, f.originalComplexity, f.refactoredComplexity, f.smellsCount, f.smellsFixed.length, f.debtMinutesSaved, f.optunaDecision, f.refactorError || f.diffSummary || '',
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(fileRows), 'Files');

  const logRows = [['Timestamp', 'Stage', 'Type', 'File', 'Message'], ...r.logs.map((l) => [l.timestamp, l.stage, l.type, l.file || '', l.message])];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(logRows), 'Execution Log');

  if (r.testVerification) {
    const tv = r.testVerification;
    const rows = [
      ['Verdict', tv.verdict],
      ['Test command', tv.testCommand],
      ['Regressions', tv.regressions.length],
      ['Fixed tests', tv.fixedTests.length],
      ['', ''],
      ['Regressed test', 'Before', 'After', 'Message'],
      ...tv.regressions.map((x) => [x.id, x.before, x.after, x.message || '']),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Test Verification');
  }

  if (r.multiOptimizerComparison) {
    const comp = r.multiOptimizerComparison;
    const rows = [
      ['Runs', comp.experiment?.runs ?? '', 'Budget', comp.experiment?.budget ?? '', 'Kruskal-Wallis p', comp.experiment?.kruskalWallisP ?? ''],
      ['Rank', 'Algorithm', 'Implementation', 'HV median', 'HV Q1', 'HV Q3', 'IGD+ median', 'Spacing median', 'Holm p vs greedy', 'A12 vs greedy', 'Planned TDR % (knee)', 'Runtime median (ms)'],
      ...comp.entries.map((e) => [
        e.rank ?? '', e.algorithmName, e.implementation || '', e.hypervolume, e.hvStats?.q1 ?? '', e.hvStats?.q3 ?? '', e.igdPlus, e.spacingMetric, e.wilcoxonPValue ?? '', e.a12EffectSize ?? '', e.tdrReductionPct, e.executionTimeMs,
      ]),
      [''],
      ['Recommendation', comp.academicTradeoffRecommendation?.reasoning || ''],
      ['Statistical verdict', comp.academicTradeoffRecommendation?.statisticalVerdict || ''],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Optimizer Benchmark');
  }

  if (r.knowledgeGraphBefore && r.knowledgeGraphAfter) {
    const delta = compareRepoKnowledgeGraphs(r.knowledgeGraphBefore, r.knowledgeGraphAfter);
    const rows = [
      ['Summary', delta.summary],
      ['Metric', 'Before', 'After'],
      ['Nodes', delta.beforeMetrics.totalNodes, delta.afterMetrics.totalNodes],
      ['Edges', delta.beforeMetrics.totalEdges, delta.afterMetrics.totalEdges],
      ['Smell nodes', delta.beforeMetrics.smellNodesCount, delta.afterMetrics.smellNodesCount],
      ['Avg branch complexity', delta.beforeMetrics.avgComplexity, delta.afterMetrics.avgComplexity],
      ['CBO', delta.beforeMetrics.couplingBetweenObjects, delta.afterMetrics.couplingBetweenObjects],
      ['Detected cycles', delta.beforeMetrics.circularLoopsCount, delta.afterMetrics.circularLoopsCount],
      [''],
      ['State', 'Subject', 'Predicate', 'Object', 'Context', 'Hop', 'File'],
      ...extractTripletsFromGraph(r.knowledgeGraphBefore).slice(0, 100).map((t) => ['BEFORE', t.subject, t.predicate, t.object, t.context, t.hop, t.filePath || '']),
      ...extractTripletsFromGraph(r.knowledgeGraphAfter).slice(0, 100).map((t) => ['AFTER', t.subject, t.predicate, t.object, t.context, t.hop, t.filePath || '']),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Knowledge Graph Delta');
  }
  XLSX.writeFile(wb, `${r.repoName}_Pipeline_Report.xlsx`);
}
