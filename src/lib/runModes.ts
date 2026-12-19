import type { OptimizerAlgorithm, OptimizerConfig, RepoPipelineResult, SelectionStrategy } from '../types';
import { DEFAULT_OPTIMIZER_CONFIG } from './repoPipelineEngine';

/** Run type chosen before scanning in Import GitHub (Whole Repo). Presets only; every value stays editable afterwards. */
export type PipelineRunMode = 'smoke' | 'quick' | 'full';

export interface RunModePreset {
  label: string;
  summary: string;
  /** Optimizer whose knee chooses the LLM fixes (editable after selecting the run type). */
  algorithm: OptimizerAlgorithm;
  /** Evaluation budget per optimizer run. */
  nTrials: number;
  /** Independent seeded runs per optimizer in the 12-optimizer benchmark. */
  benchmarkRuns: number;
  includeAblation: boolean;
  runCoverage: boolean;
  /** Max files sent to the LLM (smallest files with approved fixes first); null = all. */
  maxLlmFiles: number | null;
  /** Max method regions sent per large file (each is one CPU-bound LLM call of minutes); null = all. */
  maxLlmRegionsPerFile: number | null;
  /** Which files the LLM cap keeps: approved remediation minutes (fair comparison) or smallest first (speed). */
  llmFileOrder: 'priority' | 'smallest';
  /** Scan scope (0 = whole repository). */
  scanMaxFiles: number;
  /** Defects4J mode: javac errors sent back to the model up to this many times before a file is reverted. */
  compileRepairAttempts: number;
  /** Closed loop: maximum optimize -> refactor -> verify -> feedback rounds (editable in the setup card). */
  rounds: number;
  /** Baseline conditions run after the method on the same code and seeds (method vs baselines in the results). */
  baselines: SelectionStrategy[];
  /** Seeds per condition (method and every baseline); ≥ 2 enables the significance tests. */
  conditionSeeds: number;
}

export const SELECTION_OPTIONS: { value: SelectionStrategy; label: string; hint: string }[] = [
  { value: 'optimizer', label: 'Optimizer knee (method)', hint: 'The selected multi-objective optimizer chooses which smells the LLM fixes.' },
  { value: 'all', label: 'Baseline: all smells', hint: 'LLM without optimizer: every detected smell is sent (same file cap).' },
  { value: 'random', label: 'Baseline: random k', hint: 'k random smells, k = the optimizer\'s approved count (seeded).' },
  { value: 'greedy', label: 'Baseline: greedy k', hint: 'Top-k smells by debt × severity / risk, k = the optimizer\'s approved count.' },
];

export const RUN_MODES: Record<PipelineRunMode, RunModePreset> = {
  smoke: {
    label: 'Smoke run',
    summary: 'Whole repo · 200 evals × 2 runs · LLM on 2 files, 1 method each per model (fixes from Hybrid GA) · 1 compile repair · 2 closed-loop rounds · no coverage. Exercises every stage end to end, fastest.',
    // Hybrid GA + greedy gives a non-empty knee even at tiny budgets; HQ-CCMO's knee can be "fix nothing" there,
    // which would skip the LLM, Defects4J and SonarQube after-scan stages the smoke run exists to check.
    algorithm: 'HYBRID_GA_GREEDY',
    nTrials: 200,
    benchmarkRuns: 2,
    includeAblation: true,
    runCoverage: false,
    maxLlmFiles: 2,
    maxLlmRegionsPerFile: 1,
    llmFileOrder: 'smallest',
    scanMaxFiles: 0,
    compileRepairAttempts: 1,
    rounds: 2,
    baselines: [],
    conditionSeeds: 1,
  },
  quick: {
    label: 'Quick run',
    summary: 'Whole repo · 1000 evals × 3 runs · LLM on 10 files, ≤ 3 methods each per model · 2 compile repairs · 3 closed-loop rounds · coverage · method vs 3 baselines (all / random / greedy), 1 seed each (≈ 4× the LLM stage). Realistic check, descriptive comparison.',
    algorithm: DEFAULT_OPTIMIZER_CONFIG.algorithm,
    nTrials: 1000,
    benchmarkRuns: 3,
    includeAblation: true,
    runCoverage: true,
    maxLlmFiles: 10,
    maxLlmRegionsPerFile: 3,
    llmFileOrder: 'priority',
    scanMaxFiles: 0,
    compileRepairAttempts: 2,
    rounds: 3,
    baselines: ['all', 'random', 'greedy'],
    conditionSeeds: 1,
  },
  full: {
    label: 'Full run',
    summary: 'Whole repo · 3000 evals × 10 runs · LLM on all files · 3 compile repairs · up to 5 closed-loop rounds · coverage · method vs 3 baselines × 3 seeds (12 closed loops; medians + A12 — 3 pairs cannot reach p < 0.05). Days on CPU; significance needs ≥ 6 seeds and more bugs (experiment runner).',
    algorithm: DEFAULT_OPTIMIZER_CONFIG.algorithm,
    nTrials: 3000,
    benchmarkRuns: 10,
    includeAblation: true,
    runCoverage: true,
    maxLlmFiles: null,
    maxLlmRegionsPerFile: null,
    llmFileOrder: 'priority',
    scanMaxFiles: 0,
    compileRepairAttempts: 3,
    rounds: 5,
    baselines: ['all', 'random', 'greedy'],
    conditionSeeds: 3,
  },
};

export const RUN_MODE_IDS = Object.keys(RUN_MODES) as PipelineRunMode[];

/** maxFiles for /api/github/scan-repo; 0 = every source file (tests, build and vendor folders excluded). */
export const SCAN_SCOPE_OPTIONS: { value: number; label: string }[] = [
  { value: 20, label: '20 largest files (fast)' },
  { value: 40, label: '40 largest files' },
  { value: 60, label: '60 largest files' },
  { value: 0, label: 'Whole repository (all source files)' },
];
const STORAGE_KEY = 'metarefactor.runMode';

export const applyRunMode = (cfg: OptimizerConfig, mode: PipelineRunMode): OptimizerConfig => ({
  ...cfg,
  algorithm: RUN_MODES[mode].algorithm,
  nTrials: RUN_MODES[mode].nTrials,
  benchmarkRuns: RUN_MODES[mode].benchmarkRuns,
});

export function loadRunMode(): PipelineRunMode {
  try {
    const v = localStorage.getItem(STORAGE_KEY) as PipelineRunMode | null;
    return v && v in RUN_MODES ? v : 'smoke';
  } catch {
    return 'smoke';
  }
}

export function saveRunMode(mode: PipelineRunMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // storage unavailable: keep in memory only
  }
}

export interface SavedRunResults {
  dir: string;
  runId: string;
  version: number;
  files: string[];
}

/** Closed-loop / baseline settings chosen in the Import GitHub setup card (persisted, no secrets). */
export interface LoopSettings {
  selection: SelectionStrategy;
  /** null = the run type's default. */
  rounds: number | null;
  useLearnedRisk: boolean;
  /** Run the run type's baselines after the method (null = the run type's default: off for smoke, on for quick/full). */
  compareBaselines: boolean | null;
}
const LOOP_KEY = 'metarefactor.loopSettings';
export const DEFAULT_LOOP_SETTINGS: LoopSettings = { selection: 'optimizer', rounds: null, useLearnedRisk: false, compareBaselines: null };

export function loadLoopSettings(): LoopSettings {
  try {
    return { ...DEFAULT_LOOP_SETTINGS, ...JSON.parse(localStorage.getItem(LOOP_KEY) || '{}') };
  } catch {
    return DEFAULT_LOOP_SETTINGS;
  }
}

export function saveLoopSettings(s: LoopSettings): void {
  try {
    localStorage.setItem(LOOP_KEY, JSON.stringify(s));
  } catch {
    // storage unavailable: keep in memory only
  }
}

/** Writes the finished run to ./results/<date>_<repo>_<mode>_vNNN on the server (never overwrites earlier runs). */
export async function saveRunResults(result: RepoPipelineResult, mode: PipelineRunMode, outDir?: string, runFolder?: string): Promise<SavedRunResults> {
  const r = await fetch('/api/results/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ result, runMode: mode, preset: RUN_MODES[mode], outDir, runFolder }),
  });
  const data = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok || data.error) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
