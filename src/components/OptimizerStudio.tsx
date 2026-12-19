import React, { useState } from 'react';
import {
  OptimizerConfig,
  OptimizerAlgorithm,
  OptimizationResult,
  CodeSmell,
  MultiOptimizerComparison,
} from '../types';
import {
  Cpu,
  Sliders,
  CheckCircle2,
  XCircle,
  TrendingDown,
  Target,
  Zap,
  BarChart3,
  HelpCircle,
  Award,
  Scale,
  Download,
  Sparkles,
  Trophy,
  ArrowRight,
  Layers,
  Table,
  Atom,
  RotateCw,
  BookOpen,
  Binary,
  Check,
  Activity,
  FileText,
  ChevronRight,
} from 'lucide-react';
import {
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  LineChart,
  Line,
  BarChart,
  Bar,
  Legend,
} from 'recharts';
import { exportOptimizerComparisonExcel } from '../lib/exportUtils';
import { nm, pValue } from '../lib/format';

interface OptimizerStudioProps {
  config: OptimizerConfig;
  setConfig: React.Dispatch<React.SetStateAction<OptimizerConfig>>;
  optimizationResult: OptimizationResult | null;
  onRunOptimizer: () => void;
  isRunning: boolean;
  smellsCount: number;
  multiOptimizerComparison?: MultiOptimizerComparison | null;
  onRunAllOptimizers?: () => void;
  isRunningBenchmark?: boolean;
  onSelectWinningOptimizer?: (result: OptimizationResult) => void;
}

export const OptimizerStudio: React.FC<OptimizerStudioProps> = ({
  config,
  setConfig,
  optimizationResult,
  onRunOptimizer,
  isRunning,
  smellsCount,
  multiOptimizerComparison = null,
  onRunAllOptimizers,
  isRunningBenchmark = false,
  onSelectWinningOptimizer,
}) => {
  const [activeTab, setActiveTab] = useState<'single' | 'comparison'>(
    multiOptimizerComparison ? 'comparison' : 'single'
  );
  const [activeChart, setActiveChart] = useState<'pareto' | 'history' | 'importance'>('pareto');
  const [showAdvancedTuning, setShowAdvancedTuning] = useState(false);

  // Format data for Pareto scatter plot
  const paretoScatterData =
    optimizationResult?.trials.map((t) => ({
      trial: t.trialNumber,
      risk: t.riskScore,
      debt: t.debtScore,
      effort: t.effortScore,
      isPareto: t.isParetoOptimal,
      isBest: t.trialNumber === optimizationResult.bestTrial.trialNumber,
    })) || [];

  // Format data for convergence history
  const historyData =
    optimizationResult?.trials.map((t, i) => {
      const subTrials = optimizationResult.trials.slice(0, i + 1);
      const minDebt = Math.min(...subTrials.map((st) => st.debtScore));
      const minRisk = Math.min(...subTrials.map((st) => st.riskScore));
      return {
        trial: t.trialNumber,
        debt: t.debtScore,
        bestDebt: minDebt,
        risk: t.riskScore,
        bestRisk: minRisk,
      };
    }) || [];

  // Data for multi-optimizer comparison bar chart
  const comparisonBarData =
    multiOptimizerComparison?.entries.map((e) => ({
      name:
        e.algorithm === 'HYBRID_QUANTUM_CIRCULAR_MEMETIC'
          ? 'HQ-CCMO'
          : e.algorithm === 'QUANTUM_QIEA'
          ? '🌌 Quantum QIEA'
          : e.algorithm === 'CIRCULAR_CYCLIC_COORDINATE'
          ? '🔄 Circular Orbit'
          : e.algorithm === 'HYBRID_NSGA2_LOCAL_SEARCH'
          ? 'Hybrid NSGA-II'
          : e.algorithm === 'HYBRID_MOTPE_NSGA3'
          ? 'Hybrid MOTPE'
          : e.algorithm === 'HYBRID_GA_GREEDY'
          ? 'Hybrid GA'
          : e.algorithm === 'HYBRID_CMAES_SIMULATED_ANNEALING'
          ? 'Hybrid CMA-ES'
          : e.algorithm === 'OPTUNA_MOTPE'
          ? 'Optuna MOTPE'
          : e.algorithm === 'OPTUNA_NSGA2'
          ? 'Optuna NSGA-II'
          : e.algorithm === 'OPTUNA_CMAES'
          ? 'Optuna CMA-ES'
          : e.algorithm === 'PYMOO_NSGA2'
          ? 'PyMoo NSGA-II'
          : 'Greedy Base',
      hypervolume: e.hypervolume,
      tdrReduction: e.tdrReductionPct,
      timeMs: e.executionTimeMs,
      paretoSize: e.paretoSize,
      isRecommended: e.isRecommended,
    })) || [];

  const handleExportComparison = () => {
    if (multiOptimizerComparison) {
      exportOptimizerComparisonExcel(multiOptimizerComparison);
    }
  };

  return (
    <div
      id="metaheuristic-optuna-optimizer-studio"
      className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col"
    >
      {/* Top Header Bar */}
      <div className="px-4 py-3 bg-slate-850 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <div className="p-1.5 rounded-lg bg-indigo-950 border border-indigo-800 text-indigo-400">
            <Cpu className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="text-xs font-bold text-slate-200">
                Optuna & Metaheuristic Optimizer Engine
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-mono">
                {config.algorithm}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Python service: Optuna / pymoo / custom — 2 objectives (risk, residual debt); effort reported
            </p>
          </div>
        </div>

        {/* View Mode Switcher Pills */}
        <div className="flex items-center space-x-2">
          <div className="flex bg-slate-800 rounded-lg p-0.5 border border-slate-700 text-xs">
            <button
              id="btn-view-single-optimizer"
              onClick={() => setActiveTab('single')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center space-x-1.5 transition-colors ${
                activeTab === 'single'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Cpu className="h-3.5 w-3.5" />
              <span>Single Optimizer</span>
            </button>
            <button
              id="btn-view-multi-optimizer-comparison"
              onClick={() => setActiveTab('comparison')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center space-x-1.5 transition-colors ${
                activeTab === 'comparison'
                  ? 'bg-cyan-600 text-white shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Scale className="h-3.5 w-3.5" />
              <span>Compare All 12 Optimizers</span>
              {multiOptimizerComparison && (
                <span className="ml-1 px-1.5 py-0.2 rounded-full bg-cyan-900 text-cyan-200 text-[10px] font-bold">
                  {multiOptimizerComparison.entries.length}
                </span>
              )}
            </button>
          </div>

          {/* Algorithm Selection Dropdown */}
          <select
            id="select-optimizer-algorithm"
            value={config.algorithm}
            onChange={(e) =>
              setConfig((prev) => ({ ...prev, algorithm: e.target.value as OptimizerAlgorithm }))
            }
            className="bg-slate-800 text-xs text-slate-200 border border-slate-700 rounded-lg px-2.5 py-1.5 font-medium focus:ring-1 focus:ring-indigo-500"
          >
            <optgroup label="Proposed hybrid (custom)">
              <option value="HYBRID_QUANTUM_CIRCULAR_MEMETIC">Hybrid Quantum-Inspired Circular Memetic (HQ-CCMO)</option>
            </optgroup>
            <optgroup label="Quantum-inspired (custom)">
              <option value="QUANTUM_QIEA">🌌 Quantum-Inspired Evolutionary Algorithm (QIEA)</option>
            </optgroup>
            <optgroup label="Cyclic coordinate (custom)">
              <option value="CIRCULAR_CYCLIC_COORDINATE">🔄 Circular Permutation & Cyclic Coordinate</option>
            </optgroup>
            <optgroup label="Hybrids (library + custom)">
              <option value="HYBRID_NSGA2_LOCAL_SEARCH">🔬 Hybrid Memetic NSGA-II + Local Search</option>
              <option value="HYBRID_MOTPE_NSGA3">📐 Hybrid Optuna MOTPE + NSGA-III Reference Directions</option>
              <option value="HYBRID_GA_GREEDY">⚡ Hybrid GA + Graph Blast-Radius Decomposition</option>
              <option value="HYBRID_CMAES_SIMULATED_ANNEALING">🔥 Hybrid CMA-ES + Metropolis Simulated Annealing</option>
            </optgroup>
            <optgroup label="Standard Optimizers">
              <option value="OPTUNA_MOTPE">Optuna MOTPE (Tree Parzen Estimator)</option>
              <option value="OPTUNA_NSGA2">Optuna NSGA-II Sampler</option>
              <option value="OPTUNA_CMAES">Optuna CMA-ES (Tchebycheff decomposition)</option>
              <option value="PYMOO_NSGA2">PyMoo Classic NSGA-II</option>
              <option value="GREEDY_BASELINE">Greedy Heuristic Baseline</option>
            </optgroup>
          </select>

          {/* Hyperparameters Drawer Button */}
          <button
            id="btn-toggle-advanced-tuning"
            onClick={() => setShowAdvancedTuning(!showAdvancedTuning)}
            className={`p-1.5 rounded-lg border text-xs flex items-center gap-1 transition-colors ${
              showAdvancedTuning
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-750'
            }`}
            title="Configure Algorithm Hyperparameters"
          >
            <Sliders className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Hyperparams</span>
          </button>

          {/* Run Single Optimizer */}
          <button
            id="btn-re-optimize"
            onClick={onRunOptimizer}
            disabled={isRunning || smellsCount === 0}
            className="flex items-center space-x-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg shadow-sm disabled:opacity-50 transition-all"
            title="Run active algorithm"
          >
            <Zap className="h-3.5 w-3.5 fill-current" />
            <span>{isRunning ? 'Optimizing...' : 'Run Selected'}</span>
          </button>

          {/* Run All Optimizers Benchmark */}
          {onRunAllOptimizers && (
            <button
              id="btn-run-all-optimizers"
              onClick={() => {
                setActiveTab('comparison');
                onRunAllOptimizers();
              }}
              disabled={isRunningBenchmark || isRunning || smellsCount === 0}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-gradient-to-r from-cyan-600 to-emerald-600 hover:from-cyan-500 hover:to-emerald-500 text-white text-xs font-semibold rounded-lg shadow-sm disabled:opacity-50 transition-all"
              title="Benchmark and compare all 12 metaheuristics"
            >
              <Trophy className="h-3.5 w-3.5 text-amber-300 fill-amber-300" />
              <span>{isRunningBenchmark ? 'Benchmarking 12...' : 'Compare All 12 Optimizers'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Advanced Hyperparameter Tuning Slider Drawer */}
      {showAdvancedTuning && (
        <div className="p-4 bg-slate-925 border-b border-slate-800 text-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 animate-in fade-in duration-200">
          <div>
            <div className="flex justify-between text-slate-300 mb-1">
              <span>Evaluation budget per run:</span>
              <span className="font-mono text-cyan-400 font-bold">{config.nTrials}</span>
            </div>
            <input
              type="range"
              min="100"
              max="10000"
              step="100"
              value={config.nTrials}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, nTrials: parseInt(e.target.value, 10) }))
              }
              className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
          </div>

          <div>
            <div className="flex justify-between text-slate-300 mb-1">
              <span>Independent runs per algorithm (benchmark):</span>
              <span className="font-mono text-cyan-400 font-bold">{config.benchmarkRuns ?? 10}</span>
            </div>
            <input
              type="range"
              min="2"
              max="50"
              step="1"
              value={config.benchmarkRuns ?? 10}
              onChange={(e) => setConfig((prev) => ({ ...prev, benchmarkRuns: parseInt(e.target.value, 10) }))}
              className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
            <p className="text-[10px] text-slate-500 mt-1">Use ≥ 30 for thesis results (Arcuri &amp; Briand).</p>
          </div>

          <div>
            <div className="text-slate-300 mb-1">Fair initialisation</div>
            <select
              id="select-seeding-mode"
              value={config.seeding ?? 'extremes'}
              onChange={(e) => setConfig((prev) => ({ ...prev, seeding: e.target.value as 'extremes' | 'none' }))}
              className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200"
            >
              <option value="extremes">Seed every optimizer with “fix nothing” + “fix everything”</option>
              <option value="none">No seeding (each optimizer’s own initialisation)</option>
            </select>
            <p className="text-[10px] text-slate-500 mt-1">Run both and report both: hypervolume rewards the extreme plans.</p>
          </div>

          <div>
            <label className="flex items-center gap-2 text-slate-300 mb-1">
              <input
                id="chk-equal-tuning"
                type="checkbox"
                checked={!!config.tune}
                onChange={(e) => setConfig((prev) => ({ ...prev, tune: e.target.checked }))}
              />
              Equal-effort tuning first
            </label>
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              runs per config
              <input
                type="number"
                min={1}
                max={10}
                value={config.tuneRuns ?? 3}
                onChange={(e) => setConfig((prev) => ({ ...prev, tuneRuns: Math.max(1, Number(e.target.value) || 3) }))}
                className="w-14 bg-slate-800 border border-slate-700 rounded px-1 py-0.5"
              />
            </div>
            <p className="text-[10px] text-slate-500 mt-1">4 configurations per optimizer on separate seeds; the best median HV is used. Slow with Optuna MOTPE at large budgets.</p>
          </div>

          <div>
            <div className="flex justify-between text-slate-300 mb-1">
              <span>Startup Trials (n_startup):</span>
              <span className="font-mono text-cyan-400 font-bold">{config.nStartupTrials}</span>
            </div>
            <input
              type="range"
              min="3"
              max="20"
              step="1"
              value={config.nStartupTrials}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, nStartupTrials: parseInt(e.target.value, 10) }))
              }
              className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
          </div>

          <div>
            <div className="flex justify-between text-slate-300 mb-1">
              <span>Risk Weight Factor (λ):</span>
              <span className="font-mono text-amber-400 font-bold">{config.riskToleranceWeight}</span>
            </div>
            <input
              type="range"
              min="0.5"
              max="3.0"
              step="0.1"
              value={config.riskToleranceWeight}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  riskToleranceWeight: parseFloat(e.target.value),
                }))
              }
              className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-500"
            />
          </div>

          <div>
            <div className="flex justify-between text-slate-300 mb-1">
              <span>Debt Priority Factor:</span>
              <span className="font-mono text-emerald-400 font-bold">{config.debtPriorityWeight}</span>
            </div>
            <input
              type="range"
              min="0.5"
              max="3.0"
              step="0.1"
              value={config.debtPriorityWeight}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  debtPriorityWeight: parseFloat(e.target.value),
                }))
              }
              className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
            />
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 1: ALL 9 OPTIMIZERS BENCHMARK & COMPARISON VIEW                       */}
      {/* ========================================================================= */}
      {activeTab === 'comparison' && (
        <div className="p-4 space-y-4 bg-slate-950">
          {multiOptimizerComparison ? (
            <>
              {/* Executive Benchmark Summary Header */}
              <div className="p-3.5 rounded-lg bg-gradient-to-r from-cyan-950/40 via-slate-900 to-indigo-950/40 border border-cyan-800/40 text-xs text-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-2 pb-2 border-b border-cyan-800/30">
                  <div className="flex items-center space-x-2">
                    <Trophy className="h-4 w-4 text-amber-400" />
                    <span className="font-bold text-cyan-200 text-sm">
                      Comparative Optimizer Benchmark Summary
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-mono">
                      {multiOptimizerComparison?.entries?.length || 0} Algorithms Evaluated
                    </span>
                  </div>
                  <button
                    id="btn-export-comparison-xlsx"
                    onClick={handleExportComparison}
                    className="flex items-center space-x-1.5 px-3 py-1 bg-slate-800 hover:bg-slate-750 text-emerald-400 border border-emerald-700/50 rounded-lg text-xs font-medium transition-colors"
                    title="Export Optimizer Benchmark to Excel"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download Optimizer Comparison (.xlsx)</span>
                  </button>
                </div>

                <div
                  className="leading-relaxed text-slate-300"
                  dangerouslySetInnerHTML={{
                    __html: multiOptimizerComparison.summary.replace(
                      /\*\*(.*?)\*\*/g,
                      '<strong class="text-white">$1</strong>'
                    ),
                  }}
                />

                {/* Metric Badges */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3 pt-3 border-t border-slate-800/60">
                  <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                    <div className="text-[10px] text-slate-400">Best Overall Compromise</div>
                    <div className="font-bold text-amber-400 flex items-center space-x-1 mt-0.5">
                      <Award className="h-3.5 w-3.5" />
                      <span>{multiOptimizerComparison.bestAlgorithm}</span>
                    </div>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                    <div className="text-[10px] text-slate-400">Hypervolume (HV) Leader</div>
                    <div className="font-bold text-cyan-400 flex items-center space-x-1 mt-0.5">
                      <Target className="h-3.5 w-3.5" />
                      <span>{multiOptimizerComparison.hypervolumeLeader}</span>
                    </div>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                    <div className="text-[10px] text-slate-400">Fastest Runtime Execution</div>
                    <div className="font-bold text-emerald-400 flex items-center space-x-1 mt-0.5">
                      <Zap className="h-3.5 w-3.5" />
                      <span>{multiOptimizerComparison.fastestAlgorithm}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Comparative Chart: Hypervolume & TDR Reduction */}
              <div className="bg-slate-900 rounded-xl border border-slate-800 p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center space-x-2">
                    <BarChart3 className="h-4 w-4 text-cyan-400" />
                    <span className="text-xs font-semibold text-slate-200">
                      Hypervolume Convergence Score (Higher is Better) vs. Execution Time
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-400 font-mono">
                    HV Ref Point (1.1, 1.1)
                  </span>
                </div>
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={comparisonBarData} margin={{ top: 10, right: 10, bottom: 25, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                      <XAxis dataKey="name" stroke="#94a3b8" fontSize={9} interval={0} angle={-15} textAnchor="end" />
                      <YAxis yAxisId="left" stroke="#38bdf8" fontSize={10} domain={[0, 'auto']} label={{ value: 'Median HV', angle: -90, position: 'insideLeft', fill: '#38bdf8', fontSize: 10 }} />
                      <YAxis yAxisId="right" orientation="right" stroke="#a78bfa" fontSize={10} label={{ value: 'Time (ms)', angle: 90, position: 'insideRight', fill: '#a78bfa', fontSize: 10 }} />
                      <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', fontSize: '11px' }} />
                      <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
                      <Bar yAxisId="left" dataKey="hypervolume" name="Hypervolume (HV)" fill="#0284c7" radius={[4, 4, 0, 0]}>
                        {comparisonBarData.map((entry, index) => (
                          <Cell
                            key={`cell-${index}`}
                            fill={entry.isRecommended ? '#10b981' : '#0284c7'}
                          />
                        ))}
                      </Bar>
                      <Bar yAxisId="right" dataKey="timeMs" name="Runtime (ms)" fill="#8b5cf6" radius={[4, 4, 0, 0]} opacity={0.6} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Head-to-Head Comparison Table */}
              <div className="bg-slate-900 rounded-xl border border-slate-800 overflow-hidden shadow-sm">
                <div className="px-4 py-2.5 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <Table className="h-4 w-4 text-indigo-400" />
                    <span className="text-xs font-semibold text-slate-200">
                      Optimizer Comparison Matrix & Trade-Off Benchmarks
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-400">
                    Click "Apply Solution" to adopt any optimizer's plan
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-850/80 text-slate-400 text-[11px] border-b border-slate-800">
                        <th className="py-2.5 px-3 font-semibold">Rank</th>
                        <th className="py-2.5 px-3 font-semibold">Optimizer Algorithm</th>
                        <th className="py-2.5 px-3 font-semibold">Category</th>
                        <th className="py-2.5 px-3 font-semibold text-center">Hypervolume (HV)</th>
                        <th className="py-2.5 px-3 font-semibold text-center">IGD+</th>
                        <th className="py-2.5 px-3 font-semibold text-center">Spacing (S)</th>
                        <th className="py-2.5 px-3 font-semibold text-center">p vs greedy (MWU, Holm)</th>
                        <th className="py-2.5 px-3 font-semibold text-center">A12 Effect</th>
                        <th className="py-2.5 px-3 font-semibold text-center">HV IQR</th>
                        <th className="py-2.5 px-3 font-semibold text-center">Pareto Size</th>
                        <th className="py-2.5 px-3 font-semibold text-center">TDR Red. %</th>
                        <th className="py-2.5 px-3 font-semibold text-center">Residual Debt</th>
                        <th className="py-2.5 px-3 font-semibold text-center">Blast Risk</th>
                        <th className="py-2.5 px-3 font-semibold text-center">Runtime</th>
                        <th className="py-2.5 px-3 font-semibold text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 font-mono text-[11px]">
                      {multiOptimizerComparison.entries.map((entry, idx) => {
                        const isCurrent = config.algorithm === entry.algorithm;
                        return (
                          <tr
                            key={entry.algorithm}
                            className={`transition-colors hover:bg-slate-850/50 ${
                              entry.isRecommended
                                ? 'bg-emerald-950/20'
                                : isCurrent
                                ? 'bg-indigo-950/20'
                                : ''
                            }`}
                          >
                            <td className="py-2.5 px-3 font-bold">
                              {idx === 0 ? (
                                <span className="inline-flex items-center space-x-1 text-amber-300">
                                  <Trophy className="h-3.5 w-3.5" />
                                  <span>#1</span>
                                </span>
                              ) : (
                                <span className="text-slate-400">#{idx + 1}</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-sans">
                              <div className="font-semibold text-slate-200 flex items-center space-x-1.5">
                                <span>{entry.algorithmName}</span>
                                {entry.isRecommended && (
                                  <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-bold">
                                    ★ WINNER
                                  </span>
                                )}
                                {isCurrent && (
                                  <span className="px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 text-[9px] font-bold">
                                    ACTIVE
                                  </span>
                                )}
                              </div>
                              <span className="text-[10px] text-slate-400 font-mono">
                                {entry.algorithm}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-sans">
                              <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                                {entry.category}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <span
                                className={`font-bold ${
                                  entry.hypervolume >= 0.8
                                    ? 'text-emerald-400'
                                    : entry.hypervolume >= 0.6
                                    ? 'text-cyan-400'
                                    : 'text-slate-300'
                                }`}
                              >
                                {entry.hypervolume.toFixed(4)}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center text-slate-300">
                              {entry.igdPlus.toFixed(4)}
                            </td>
                            <td className="py-2.5 px-3 text-center text-slate-300">
                              {entry.spacingMetric.toFixed(3)}
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <span className={`px-1.5 py-0.5 rounded text-[10px] ${
                                (entry.wilcoxonPValue ?? 1) < 0.05
                                  ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                  : 'text-slate-400'
                              }`}>
                                {pValue(entry.wilcoxonPValue)}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <span className={`font-bold ${
                                (entry.a12EffectSize ?? 0.5) >= 0.71
                                  ? 'text-emerald-400'
                                  : (entry.a12EffectSize ?? 0.5) >= 0.56
                                  ? 'text-cyan-400'
                                  : 'text-slate-400'
                              }`}>
                                {nm(entry.a12EffectSize, 3)}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center text-emerald-300 font-bold">
                              {nm(entry.hvStats?.q1, 3)}–{nm(entry.hvStats?.q3, 3)}
                            </td>
                            <td className="py-2.5 px-3 text-center text-slate-200">
                              {entry.paretoSize} pts
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <span className="text-emerald-400 font-bold">
                                {entry.tdrReductionPct}%
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center text-rose-300">
                              {entry.bestDebtScore}
                            </td>
                            <td className="py-2.5 px-3 text-center text-amber-300">
                              {entry.bestRiskScore}
                            </td>
                            <td className="py-2.5 px-3 text-center text-slate-400">
                              {entry.executionTimeMs}ms
                            </td>
                            <td className="py-2.5 px-3 text-center font-sans">
                              <button
                                id={`btn-apply-optimizer-${entry.algorithm}`}
                                onClick={() => {
                                  setConfig((prev) => ({ ...prev, algorithm: entry.algorithm }));
                                  if (onSelectWinningOptimizer) {
                                    onSelectWinningOptimizer(entry.result);
                                  }
                                }}
                                className={`px-2.5 py-1 rounded text-[10px] font-semibold transition-all ${
                                  isCurrent
                                    ? 'bg-slate-800 text-slate-400 cursor-default'
                                    : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm'
                                }`}
                                disabled={isCurrent}
                              >
                                {isCurrent ? 'Current Active' : 'Apply Solution'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Data-driven results: every sentence below is generated from the benchmark runs */}
              <div id="academic-masters-proposal-dossier" className="bg-slate-900/90 rounded-xl border border-indigo-900/60 p-5 space-y-3 text-xs">
                <div className="flex items-center gap-2 font-bold text-slate-100">
                  <BookOpen className="h-4 w-4 text-indigo-300" /> Results generated from the runs
                </div>
                {multiOptimizerComparison.experiment && (
                  <div className="font-mono text-[11px] text-slate-400">
                    {multiOptimizerComparison.experiment.runs} runs × {multiOptimizerComparison.experiment.budget} evaluations · seeds{" "}
                    {multiOptimizerComparison.experiment.seeds[0]}–{multiOptimizerComparison.experiment.seeds[multiOptimizerComparison.experiment.seeds.length - 1]} ·{" "}
                    {multiOptimizerComparison.experiment.nSmells} smells / {multiOptimizerComparison.experiment.nCouplingEdges} coupling edges ·{" "}
                    {Object.entries(multiOptimizerComparison.experiment.libraries).map(([k, v]) => `${k} ${v}`).join(", ")}
                    {multiOptimizerComparison.experiment.seeding && <div>seeding: {multiOptimizerComparison.experiment.seeding}</div>}
                    <div>
                      tuning:{" "}
                      {multiOptimizerComparison.experiment.tuning
                        ? multiOptimizerComparison.experiment.tuning.protocol
                        : "none (default parameters for every optimizer)"}
                    </div>
                  </div>
                )}
                {multiOptimizerComparison.experiment?.tuning && (
                  <table className="w-full text-[10px] font-mono text-slate-300">
                    <thead className="text-slate-500"><tr><th className="text-left">optimizer</th><th className="text-left">chosen parameters</th></tr></thead>
                    <tbody>
                      {Object.entries(multiOptimizerComparison.experiment.tuning.tunedParams).map(([k, v]) => (
                        <tr key={k}><td className="pr-3">{k}</td><td>{JSON.stringify(v)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {(
                  [
                    ["Ranking", multiOptimizerComparison.academicTradeoffRecommendation?.reasoning],
                    ["Statistical verdict", multiOptimizerComparison.academicTradeoffRecommendation?.statisticalVerdict],
                    ["Hybrids vs their components", multiOptimizerComparison.academicTradeoffRecommendation?.hybridizationAdvantage],
                    ["Cyclic coordinate optimizer", multiOptimizerComparison.academicTradeoffRecommendation?.circularOptimizerRole],
                    ["QIEA", multiOptimizerComparison.academicTradeoffRecommendation?.quantumAdvantage],
                  ] as [string, string | undefined][]
                ).map(([label, text]) => (
                  <div key={label} className="p-2.5 rounded bg-slate-950 border border-slate-800">
                    <div className="text-slate-400 text-[10px] uppercase tracking-wide mb-0.5">{label}</div>
                    <div className="text-slate-200 leading-relaxed">{text || "—"}</div>
                  </div>
                ))}
                <p className="text-[10px] text-slate-500">
                  HQ-CCMO = QIEA exploration (40% of budget) → graph-ordered cyclic coordinate descent (30%) → Pareto local search (30%).
                  &quot;Quantum&quot; refers to the quantum-inspired Q-bit representation (Han &amp; Kim, 2002); no quantum hardware is involved.
                </p>
              </div>
            </>
          ) : (
            <div className="p-8 text-center bg-slate-900/60 rounded-xl border border-slate-800 text-slate-400 text-xs space-y-3">
              <Scale className="h-8 w-8 text-cyan-400 mx-auto opacity-70" />
              <p className="font-semibold text-slate-300 text-sm">
                No Multi-Optimizer Benchmark Executed Yet
              </p>
              <p className="text-slate-400 max-w-md mx-auto">
                Run all 12 metaheuristics (Quantum QIEA, Circular Orbit Optimizer, Hybrid Quantum-Circular Memetic, Hybrid NSGA-II, Optuna Samplers, and Baselines) to compare Hypervolume (HV), Inverted Generational Distance (IGD+), Mann-Whitney U p-values (Holm), A12 and Pareto fronts over independent seeded runs.
              </p>
              {onRunAllOptimizers && (
                <button
                  id="btn-trigger-benchmark-empty"
                  onClick={onRunAllOptimizers}
                  disabled={isRunningBenchmark || smellsCount === 0}
                  className="inline-flex items-center space-x-2 px-4 py-2 bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white text-xs font-semibold rounded-lg shadow-sm disabled:opacity-50 transition-all"
                >
                  <Trophy className="h-4 w-4 text-amber-300 fill-amber-300" />
                  <span>{isRunningBenchmark ? 'Benchmarking 12 Algorithms...' : 'Run All 12 Optimizers Benchmark Now'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: SINGLE OPTIMIZER STUDIO VIEW (PARETO FRONTIER & DECISION DEEP-DIVE)*/}
      {/* ========================================================================= */}
      {activeTab === 'single' && (
        <>
          {optimizationResult ? (
            <div className="p-4 space-y-4 bg-slate-950">
              {/* Executive Optimization Summary Box */}
              <div className="p-3.5 rounded-lg bg-indigo-950/30 border border-indigo-800/40 text-xs text-indigo-200 leading-relaxed">
                <div className="flex items-center space-x-2 mb-1 font-semibold text-indigo-300">
                  <Sparkles className="h-4 w-4 text-cyan-400" />
                  <span>Optimization Analysis & Pareto Compromise ({optimizationResult.algorithm})</span>
                </div>
                <div
                  dangerouslySetInnerHTML={{
                    __html: optimizationResult.summary.replace(
                      /\*\*(.*?)\*\*/g,
                      '<strong class="text-white">$1</strong>'
                    ),
                  }}
                />
              </div>

              {/* Visualization Charts Section */}
              <div className="bg-slate-900/90 rounded-xl border border-slate-800 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div className="flex items-center space-x-2">
                    <span className="text-xs font-semibold text-slate-200">
                      Pareto Analytics & Trial Convergence
                    </span>
                  </div>

                  {/* Chart Tabs */}
                  <div className="flex bg-slate-800 rounded-lg p-0.5 border border-slate-700 text-xs">
                    <button
                      id="tab-pareto-front"
                      onClick={() => setActiveChart('pareto')}
                      className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                        activeChart === 'pareto'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Pareto Front (2D)
                    </button>
                    <button
                      id="tab-history-convergence"
                      onClick={() => setActiveChart('history')}
                      className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                        activeChart === 'history'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Trial Convergence
                    </button>
                    <button
                      id="tab-param-importance"
                      onClick={() => setActiveChart('importance')}
                      className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                        activeChart === 'importance'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Feature Importance
                    </button>
                  </div>
                </div>

                {/* Render selected chart */}
                <div id="pareto-scatter-container" className="h-[240px] w-full">
                  {activeChart === 'pareto' && (
                    <ResponsiveContainer width="100%" height="100%">
                      <ScatterChart margin={{ top: 10, right: 20, bottom: 20, left: 10 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                        <XAxis
                          type="number"
                          dataKey="risk"
                          name="Breaking Risk Score"
                          stroke="#94a3b8"
                          fontSize={10}
                          label={{
                            value: 'Modification / Blast Risk (Lower is Better)',
                            position: 'insideBottom',
                            offset: -10,
                            fill: '#94a3b8',
                            fontSize: 10,
                          }}
                        />
                        <YAxis
                          type="number"
                          dataKey="debt"
                          name="Residual Debt Score"
                          stroke="#94a3b8"
                          fontSize={10}
                          label={{
                            value: 'Residual Tech Debt (Lower is Better)',
                            angle: -90,
                            position: 'insideLeft',
                            fill: '#94a3b8',
                            fontSize: 10,
                          }}
                        />
                        <Tooltip
                          cursor={{ strokeDasharray: '3 3' }}
                          content={({ payload }) => {
                            if (!payload || payload.length === 0) return null;
                            const d = payload[0].payload;
                            return (
                              <div className="bg-slate-900 border border-slate-700 p-2 rounded shadow-xl text-xs font-mono text-slate-200">
                                <p className="font-bold text-cyan-400">
                                  Trial #{d.trial}{' '}
                                  {d.isBest
                                    ? '(★ Selected Knee Point)'
                                    : d.isPareto
                                    ? '(Pareto Optimal)'
                                    : ''}
                                </p>
                                <p>
                                  Risk Score: <span className="text-amber-300">{d.risk}</span>
                                </p>
                                <p>
                                  Residual Debt: <span className="text-emerald-300">{d.debt}</span>
                                </p>
                                <p>
                                  Effort: <span className="text-indigo-300">{d.effort} pts</span>
                                </p>
                              </div>
                            );
                          }}
                        />
                        <Scatter name="Trials" data={paretoScatterData}>
                          {paretoScatterData.map((entry, index) => (
                            <Cell
                              key={`cell-${index}`}
                              fill={
                                entry.isBest ? '#38bdf8' : entry.isPareto ? '#10b981' : '#64748b'
                              }
                              stroke={
                                entry.isBest ? '#ffffff' : entry.isPareto ? '#059669' : '#334155'
                              }
                              strokeWidth={entry.isBest ? 2 : 1}
                            />
                          ))}
                        </Scatter>
                      </ScatterChart>
                    </ResponsiveContainer>
                  )}

                  {activeChart === 'history' && (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={historyData}
                        margin={{ top: 10, right: 20, bottom: 20, left: 10 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                        <XAxis
                          dataKey="trial"
                          stroke="#94a3b8"
                          fontSize={10}
                          label={{
                            value: 'Trial #',
                            position: 'insideBottom',
                            offset: -10,
                            fill: '#94a3b8',
                            fontSize: 10,
                          }}
                        />
                        <YAxis
                          stroke="#94a3b8"
                          fontSize={10}
                          label={{
                            value: 'Score',
                            angle: -90,
                            position: 'insideLeft',
                            fill: '#94a3b8',
                            fontSize: 10,
                          }}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0f172a',
                            borderColor: '#334155',
                            fontSize: '11px',
                          }}
                        />
                        <Line
                          type="monotone"
                          dataKey="debt"
                          name="Trial Debt"
                          stroke="#f43f5e"
                          strokeWidth={1}
                          dot={{ r: 2 }}
                        />
                        <Line
                          type="stepAfter"
                          dataKey="bestDebt"
                          name="Best Debt Achieved"
                          stroke="#10b981"
                          strokeWidth={2}
                          dot={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  )}

                  {activeChart === 'importance' && (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={optimizationResult.paramImportances}
                        margin={{ top: 10, right: 20, bottom: 20, left: 10 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                        <XAxis dataKey="param" stroke="#94a3b8" fontSize={10} interval={0} />
                        <YAxis
                          stroke="#94a3b8"
                          fontSize={10}
                          label={{
                            value: 'fANOVA Variance',
                            angle: -90,
                            position: 'insideLeft',
                            fill: '#94a3b8',
                            fontSize: 10,
                          }}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0f172a',
                            borderColor: '#334155',
                            fontSize: '11px',
                          }}
                        />
                        <Bar
                          dataKey="importance"
                          name="Smell Variance Contribution"
                          fill="#6366f1"
                          radius={[4, 4, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>

              {/* Approved vs Rejected Actions Columns */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                {/* Approved Fixes */}
                <div className="bg-emerald-950/20 border border-emerald-800/40 rounded-xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between pb-2 border-b border-emerald-800/30">
                    <div className="flex items-center space-x-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      <span className="font-bold text-emerald-200">
                        [OPTIMIZER APPROVED] Refactorings ({optimizationResult.approvedSmells?.length || 0})
                      </span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono">
                      Safe Blast Radius
                    </span>
                  </div>

                  {(optimizationResult.approvedSmells?.length || 0) === 0 ? (
                    <p className="text-slate-400 text-[11px] py-3 text-center">
                      No refactorings approved.
                    </p>
                  ) : (
                    (optimizationResult.approvedSmells || []).map((smell, index) => (
                      <div
                        key={`${smell.id}-${index}`}
                        className="p-2.5 rounded-lg bg-emerald-950/40 border border-emerald-700/50 space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-emerald-200">{smell.name}</span>
                          <span className="text-[10px] text-emerald-400 font-mono">
                            Lines {smell.lineStart}-{smell.lineEnd}
                          </span>
                        </div>
                        <p className="text-[11px] text-emerald-300/80">{smell.description}</p>
                        <div className="flex items-center space-x-2 text-[10px] text-slate-400 pt-0.5">
                          <span>
                            Affects: <strong className="text-slate-200">{smell.affectedNode}</strong>
                          </span>
                          <span>•</span>
                          <span>
                            Mitigation:{' '}
                            <strong className="text-emerald-300">
                              Extract Method / Clean Signature
                            </strong>
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Rejected High-Risk Fixes */}
                <div className="bg-rose-950/20 border border-rose-800/40 rounded-xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between pb-2 border-b border-rose-800/30">
                    <div className="flex items-center space-x-2">
                      <XCircle className="h-4 w-4 text-rose-400" />
                      <span className="font-bold text-rose-200">
                        [OPTIMIZER REJECTED] High-Risk Modifications (
                        {optimizationResult.rejectedSmells?.length || 0})
                      </span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-mono">
                      Mitigates Breaking APIs
                    </span>
                  </div>

                  {(optimizationResult.rejectedSmells?.length || 0) === 0 ? (
                    <p className="text-slate-400 text-[11px] py-3 text-center">
                      All candidate refactorings approved without excessive blast risk.
                    </p>
                  ) : (
                    (optimizationResult.rejectedSmells || []).map((smell, index) => (
                      <div
                        key={`${smell.id}-${index}`}
                        className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-700/50 space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-rose-200">{smell.name}</span>
                          <span className="text-[10px] text-rose-400 font-mono">
                            Risk: {(smell.riskScore * 100).toFixed(0)}%
                          </span>
                        </div>
                        <p className="text-[11px] text-rose-300/80">{smell.description}</p>
                        <div className="flex items-center space-x-2 text-[10px] text-rose-400/90 pt-0.5">
                          <span>
                            Reason:{' '}
                            <strong className="text-rose-200">
                              High upstream blast radius; filtered by Pareto constraint.
                            </strong>
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="p-8 text-center bg-slate-950 text-slate-500 text-xs">
              Click "Run Selected" to execute the Optuna Multi-Objective Pareto optimization loop for{' '}
              <strong className="text-indigo-400">{config.algorithm}</strong>.
            </div>
          )}
        </>
      )}
    </div>
  );
};

