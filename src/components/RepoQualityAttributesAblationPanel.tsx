import { byNullableDesc, nm, pValue } from '../lib/format';
import React, { useState } from 'react';
import {
  RepoScanSummary,
  RepoPipelineResult,
  OptimizerQualityAttributes,
  RepoAblationStudyResult,
  AblationModelVariant,
} from '../types';
import {
  Award,
  Download,
  FileSpreadsheet,
  FileCode,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  TrendingUp,
  TrendingDown,
  Shield,
  Activity,
  Layers,
  Cpu,
  Zap,
  HelpCircle,
  BarChart3,
  Sliders,
  Sparkles,
  ChevronRight,
  ExternalLink,
  GitCommit,
  Check,
  X,
  Target,
  FlaskConical,
  Scale,
} from 'lucide-react';

interface RepoQualityAttributesAblationPanelProps {
  summary: RepoScanSummary;
  qualityAttributes: OptimizerQualityAttributes[];
  ablationStudy: RepoAblationStudyResult;
  pipelineResult?: RepoPipelineResult;
  onExportExcel: () => void;
  onExportCSV: () => void;
  onExportJSON: () => void;
  onRecomputeAblation?: () => void;
  isComputing?: boolean;
}

export const RepoQualityAttributesAblationPanel: React.FC<RepoQualityAttributesAblationPanelProps> = ({
  summary,
  qualityAttributes,
  ablationStudy,
  pipelineResult,
  onExportExcel,
  onExportCSV,
  onExportJSON,
  onRecomputeAblation,
  isComputing = false,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'matrix' | 'ablation' | 'thesis'>('matrix');
  const [selectedModel, setSelectedModel] = useState<AblationModelVariant>(
    ablationStudy.models[0] || null
  );
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'rank' | 'hypervolume' | 'tdr' | 'accuracy' | 'f1'>('rank');

  // Filter & Sort Quality Attributes
  const filteredAttributes = (qualityAttributes || [])
    .filter((qa) => (categoryFilter === 'all' ? true : qa.category === categoryFilter))
    .sort((a, b) => {
      if (sortBy === 'hypervolume') return b.hypervolume - a.hypervolume;
      if (sortBy === 'tdr') return b.tdrReductionPct - a.tdrReductionPct;
      if (sortBy === 'accuracy') return byNullableDesc(a.invariantAccuracyPct, b.invariantAccuracyPct);
      if (sortBy === 'f1') return byNullableDesc(a.f1Score, b.f1Score);
      return a.rank - b.rank;
    });

  const m0 = ablationStudy.models.find((m) => m.modelId === 'M0') || ablationStudy.models[0];
  const impactOf = (id: string) => {
    const m = ablationStudy.models.find((x) => x.modelId === id);
    return m ? `ΔHV ${m.deltaHvPct >= 0 ? '+' : ''}${m.deltaHvPct}% (p=${pValue(m.wilcoxonPValue)})` : 'not run';
  };
  if (!m0 && !(qualityAttributes || []).length) {
    return (
      <div id="repo-quality-ablation-panel" className="p-5 bg-slate-900 border border-slate-800 rounded-xl text-xs text-slate-300 space-y-2">
        <p className="font-bold text-slate-100">Quality attributes & ablation study</p>
        <p>Nothing measured yet. Run the multi-optimizer benchmark (with ablation) from the pipeline runner.</p>
        {onRecomputeAblation && (
          <button onClick={onRecomputeAblation} disabled={isComputing} className="px-3 py-1.5 rounded bg-indigo-600 text-white disabled:opacity-50">
            {isComputing ? 'Running…' : 'Run benchmark + ablation'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6" id="repo-quality-ablation-panel">
      {/* Top Header & Export Banner */}
      <div className="p-5 bg-gradient-to-r from-slate-900 via-indigo-950/40 to-slate-900 border border-indigo-500/30 rounded-xl shadow-lg relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center space-x-2">
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                Master's Thesis Empirical Framework
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-cyan-950 text-cyan-300 border border-cyan-800">
                ISO/IEC 25010 Quality Model
              </span>
            </div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <FlaskConical className="h-5 w-5 text-indigo-400" />
              <span>Multi-Optimizer Quality Attributes & RQ3 Component Ablation Study</span>
            </h3>
            <p className="text-xs text-slate-300 max-w-3xl leading-relaxed">
              Empirical extraction of maintainability, reliability, modularity, and algorithmic performance across all
              12 metaheuristics, combined with systematic ablation (M0–M5) to prove the marginal contribution of
              each HQ-CCMO component (measured; unmeasured attributes are shown as "not measured").
            </p>
          </div>

          {/* Export Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="btn-export-full-qa-excel"
              onClick={onExportExcel}
              className="flex items-center space-x-2 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition-all shadow-md shadow-emerald-600/30 cursor-pointer"
              title="Download 4-sheet Master's Thesis Excel Report (.xlsx)"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span>Export Full Excel (.xlsx)</span>
            </button>

            <button
              type="button"
              id="btn-export-ablation-csv"
              onClick={onExportCSV}
              className="flex items-center space-x-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/30 rounded-lg text-xs font-medium transition-colors cursor-pointer"
              title="Download Ablation Study CSV for R, Python Pandas, or LaTeX"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Ablation CSV</span>
            </button>

            <button
              type="button"
              id="btn-export-data-json"
              onClick={onExportJSON}
              className="flex items-center space-x-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 rounded-lg text-xs font-medium transition-colors cursor-pointer"
              title="Download JSON Payload"
            >
              <FileCode className="h-3.5 w-3.5" />
              <span>JSON</span>
            </button>

            {onRecomputeAblation && (
              <button
                type="button"
                id="btn-recompute-ablation"
                onClick={onRecomputeAblation}
                disabled={isComputing}
                className="flex items-center space-x-1.5 px-3 py-2 bg-indigo-950 hover:bg-indigo-900 text-indigo-300 border border-indigo-700 rounded-lg text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer"
                title="Recalculate with repository current state"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isComputing ? 'animate-spin' : ''}`} />
                <span>Recalculate</span>
              </button>
            )}
          </div>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="flex items-center space-x-2 mt-5 pt-3 border-t border-slate-800/80">
          <button
            type="button"
            onClick={() => setActiveSubTab('matrix')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition-all ${
              activeSubTab === 'matrix'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-900/60 text-slate-400 hover:text-slate-200'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>12-Optimizer Quality Attributes Matrix</span>
            <span className="px-1.5 py-0.2 rounded text-[10px] bg-slate-950/80 text-indigo-300 font-mono">
              {qualityAttributes.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('ablation')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition-all ${
              activeSubTab === 'ablation'
                ? 'bg-amber-600 text-white shadow-sm'
                : 'bg-slate-900/60 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            <span>Component Ablation Study (M0–M5)</span>
            <span className="px-1.5 py-0.2 rounded text-[10px] bg-slate-950/80 text-amber-300 font-mono">
              6 Models
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('thesis')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition-all ${
              activeSubTab === 'thesis'
                ? 'bg-purple-600 text-white shadow-sm'
                : 'bg-slate-900/60 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Scale className="h-3.5 w-3.5" />
            <span>Academic Thesis Takeaway Dossier</span>
          </button>
        </div>
      </div>

      {/* SUB-TAB 1: QUALITY ATTRIBUTES EXTRACTION MATRIX */}
      {activeSubTab === 'matrix' && (
        <div className="space-y-4">
          {/* Filter & Sorting Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-slate-950 border border-slate-800 rounded-lg text-xs">
            <div className="flex items-center space-x-2">
              <span className="text-slate-400 font-medium">Category Filter:</span>
              {['all', 'Hybrid Metaheuristic', 'Quantum Metaheuristic', 'Circular & Orbit Optimizer', 'Bayesian / TPE', 'Genetic / Evolutionary', 'Baseline Heuristic'].map(
                (cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-2 py-1 rounded text-[11px] transition-colors ${
                      categoryFilter === cat
                        ? 'bg-indigo-600 text-white font-semibold'
                        : 'bg-slate-900 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    {cat === 'all' ? 'All (12)' : cat.replace(' Metaheuristic', '')}
                  </button>
                )
              )}
            </div>

            <div className="flex items-center space-x-2">
              <span className="text-slate-400 font-medium">Sort By:</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="bg-slate-900 border border-slate-700 text-slate-200 rounded px-2.5 py-1 text-xs focus:ring-1 focus:ring-indigo-500"
              >
                <option value="rank">Academic Composite Rank</option>
                <option value="hypervolume">Hypervolume (HV)</option>
                <option value="tdr">Technical Debt Reduction (TDR %)</option>
                <option value="accuracy">Invariant Accuracy %</option>
                <option value="f1">F1-Score</option>
              </select>
            </div>
          </div>

          {/* Master Table of Quality Attributes across all 12 Optimizers */}
          <div className="overflow-x-auto rounded-xl border border-slate-800 shadow-md bg-slate-950">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-900/90 text-[11px] text-slate-400 font-semibold tracking-wide">
                  <th className="p-3">Rank & Algorithm</th>
                  <th className="p-3">Category</th>
                  <th className="p-3 text-center">Maintainability (TDR % / MI)</th>
                  <th className="p-3 text-center">Reliability (Accuracy / F1)</th>
                  <th className="p-3 text-center">Modularity (Loops / CBO)</th>
                  <th className="p-3 text-center">Safety (Risk Score)</th>
                  <th className="p-3 text-right">Hypervolume (HV)</th>
                  <th className="p-3 text-right">IGD+ Metric</th>
                  <th className="p-3 text-right">Runtime</th>
                  <th className="p-3">Statistical Significance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 font-mono text-[11px]">
                {filteredAttributes.map((qa) => {
                  const isTop = qa.rank === 1;
                  return (
                    <tr
                      key={qa.algorithm}
                      className={`hover:bg-slate-900/50 transition-colors ${
                        isTop ? 'bg-indigo-950/20' : ''
                      }`}
                    >
                      <td className="p-3 font-sans">
                        <div className="flex items-center space-x-2">
                          <span
                            className={`w-5 h-5 rounded-full flex items-center justify-center font-mono font-bold text-[10px] ${
                              isTop
                                ? 'bg-amber-500 text-slate-950 font-extrabold ring-2 ring-amber-400/40'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {qa.rank}
                          </span>
                          <div>
                            <div className="font-semibold text-slate-200 flex items-center gap-1.5">
                              <span>{qa.algorithmName}</span>
                              {qa.isRecommended && (
                                <span className="px-1.5 py-0.2 rounded text-[9px] bg-amber-500/20 text-amber-300 font-bold border border-amber-500/40">
                                  BEST TRADE-OFF
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] text-slate-400 font-mono">{qa.algorithm}</span>
                          </div>
                        </div>
                      </td>

                      <td className="p-3 font-sans">
                        <span className="px-2 py-0.5 rounded text-[10px] bg-slate-800 text-slate-300 border border-slate-700">
                          {qa.category}
                        </span>
                      </td>

                      {/* Maintainability */}
                      <td className="p-3 text-center font-mono">
                        <div className="text-emerald-400 font-bold">
                          {qa.tdrReductionPct}% <span className="text-[10px] text-slate-400 font-normal">TDR</span>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          planned (knee) · MI: {nm(qa.maintainabilityIndexBefore)} → {nm(qa.maintainabilityIndexAfter)}
                        </div>
                      </td>

                      {/* Reliability */}
                      <td className="p-3 text-center font-mono">
                        <div className="text-indigo-400 font-bold">
                          {nm(qa.invariantAccuracyPct, 1, '%')} <span className="text-[10px] text-slate-400 font-normal">Acc</span>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          F1: <span className="text-slate-200 font-semibold">{nm(qa.f1Score, 3)}</span> | Mut: {nm(qa.mutationScorePct, 1, '%')}
                        </div>
                      </td>

                      {/* Modularity */}
                      <td className="p-3 text-center font-mono">
                        <div className="text-cyan-400 font-bold">
                          {nm(qa.circularLoopsResolved)}{' '}
                          <span className="text-[10px] text-slate-400 font-normal">cycles</span>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          CBO: {nm(qa.cboReductionPct, 1, '%')} | LCOM: {nm(qa.lcomImprovementPct, 1, '%')}
                        </div>
                      </td>

                      {/* Safety */}
                      <td className="p-3 text-center font-mono">
                        <div
                          className={`font-bold ${
                            qa.blastRadiusRiskScore <= 15
                              ? 'text-emerald-400'
                              : qa.blastRadiusRiskScore <= 25
                              ? 'text-amber-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {qa.blastRadiusRiskScore}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          knee risk (% of max) · Hotspots: {nm(qa.securityHotspotsCleared)}
                        </div>
                      </td>

                      {/* Hypervolume */}
                      <td className="p-3 text-right font-mono font-bold text-slate-200">
                        {qa.hypervolume.toFixed(4)}
                      </td>

                      {/* IGD+ */}
                      <td className="p-3 text-right font-mono text-slate-300">
                        {qa.igdPlus.toFixed(4)}
                      </td>

                      {/* Runtime */}
                      <td className="p-3 text-right font-mono text-slate-400">
                        {qa.executionTimeMs}ms
                      </td>

                      {/* Statistical Significance */}
                      <td className="p-3 font-sans">
                        <div className="text-[10px] font-mono text-slate-300">
                          p = <span className="text-emerald-400 font-bold">{pValue(qa.wilcoxonPValue)}</span> | A12 ={' '}
                          <span className="text-indigo-400 font-bold">{nm(qa.a12EffectSize, 3)}</span> | n = {qa.runs ?? '?'}
                        </div>
                        <span className="text-[10px] text-slate-400 truncate block max-w-xs" title={qa.statisticalVerdict}>
                          {qa.statisticalVerdict}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: COMPONENT ABLATION STUDY (M0–M5) */}
      {activeSubTab === 'ablation' && (
        <div className="space-y-6">
          {/* Theoretical Foundations & Research Scope */}
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            {[
              {
                title: 'QIEA exploration',
                desc: 'Q-bit EA phase (replaced by random sampling)',
                ablatedIn: 'M1',
                impact: impactOf('M1'),
                color: 'indigo',
              },
              {
                title: 'Cyclic coordinate descent',
                desc: 'Ring-ordered coordinate sweeps (phase removed)',
                ablatedIn: 'M2',
                impact: impactOf('M2'),
                color: 'rose',
              },
              {
                title: 'Memetic Local Search',
                desc: 'Pareto local search (phase removed)',
                ablatedIn: 'M3',
                impact: impactOf('M3'),
                color: 'amber',
              },
              {
                title: 'Graph Blast-Radius Guidance',
                desc: 'Graph ring order + coupled-pair moves',
                ablatedIn: 'M4',
                impact: impactOf('M4'),
                color: 'rose',
              },
              {
                title: 'Multi-Objective Balance',
                desc: 'Single weighted sum instead of Pareto',
                ablatedIn: 'M5',
                impact: impactOf('M5'),
                color: 'purple',
              },
            ].map((box) => (
              <div
                key={box.title}
                className="p-3 bg-slate-950 border border-slate-800 rounded-lg space-y-1"
              >
                <div className="text-[10px] font-mono text-slate-400 uppercase">{box.ablatedIn} Ablation</div>
                <div className="text-xs font-bold text-slate-200">{box.title}</div>
                <p className="text-[10px] text-slate-400 leading-tight">{box.desc}</p>
                <div className="text-[10px] font-bold text-amber-400 pt-1 border-t border-slate-900">
                  {box.impact}
                </div>
              </div>
            ))}
          </div>

          {/* Ablation Matrix Table (M0 to M5) */}
          <div className="overflow-x-auto rounded-xl border border-slate-800 shadow-md bg-slate-950">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-900/90 text-[11px] text-slate-400 font-semibold tracking-wide">
                  <th className="p-3">Model</th>
                  <th className="p-3">Component Variant</th>
                  <th className="p-2 text-center" title="QIEA exploration phase">QIEA</th>
                  <th className="p-2 text-center" title="Circular Orbit & SCC Decoupling">Circular</th>
                  <th className="p-2 text-center" title="Memetic Local Search">Memetic</th>
                  <th className="p-2 text-center" title="Dynamic Graph Blast-Radius Guidance">Blast-Graph</th>
                  <th className="p-2 text-center" title="Multi-Objective Fitness Balance">Multi-Obj</th>
                  <th className="p-3 text-right">Hypervolume (Δ %)</th>
                  <th className="p-3 text-right">IGD+</th>
                  <th className="p-3 text-center">Accuracy (Δ %)</th>
                  <th className="p-3 text-center">Risk Score (Δ %)</th>
                  <th className="p-3 text-right">TDR %</th>
                  <th className="p-3 text-right">Wilcoxon p / A12</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 font-mono text-[11px]">
                {ablationStudy.models.map((m) => {
                  const isBaseline = m.modelId === 'M0';
                  const isSelected = selectedModel?.modelId === m.modelId;
                  return (
                    <tr
                      key={m.modelId}
                      onClick={() => setSelectedModel(m)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-amber-950/30 border-l-4 border-amber-500'
                          : isBaseline
                          ? 'bg-indigo-950/20'
                          : 'hover:bg-slate-900/50'
                      }`}
                    >
                      <td className="p-3 font-sans">
                        <span
                          className={`px-2 py-0.5 rounded font-mono font-bold text-xs ${
                            isBaseline
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-slate-800 text-slate-300 border border-slate-700'
                          }`}
                        >
                          {m.modelId}
                        </span>
                      </td>

                      <td className="p-3 font-sans">
                        <div className="font-semibold text-slate-200">{m.name}</div>
                        <p className="text-[10px] text-slate-400 font-sans max-w-sm truncate" title={m.description}>
                          {m.description}
                        </p>
                      </td>

                      {/* Component active checkboxes */}
                      <td className="p-2 text-center">
                        {m.hasQuantumExploration ? (
                          <Check className="h-4 w-4 text-emerald-400 mx-auto" />
                        ) : (
                          <span className="text-rose-500 font-bold">✗</span>
                        )}
                      </td>
                      <td className="p-2 text-center">
                        {m.hasCircularDecoupling ? (
                          <Check className="h-4 w-4 text-emerald-400 mx-auto" />
                        ) : (
                          <span className="text-rose-500 font-bold">✗</span>
                        )}
                      </td>
                      <td className="p-2 text-center">
                        {m.hasMemeticLocalSearch ? (
                          <Check className="h-4 w-4 text-emerald-400 mx-auto" />
                        ) : (
                          <span className="text-rose-500 font-bold">✗</span>
                        )}
                      </td>
                      <td className="p-2 text-center">
                        {m.hasGraphBlastRadius ? (
                          <Check className="h-4 w-4 text-emerald-400 mx-auto" />
                        ) : (
                          <span className="text-rose-500 font-bold">✗</span>
                        )}
                      </td>
                      <td className="p-2 text-center">
                        {m.hasMultiObjectiveWeights ? (
                          <Check className="h-4 w-4 text-emerald-400 mx-auto" />
                        ) : (
                          <span className="text-rose-500 font-bold">✗</span>
                        )}
                      </td>

                      {/* Hypervolume */}
                      <td className="p-3 text-right font-mono">
                        <span className="font-bold text-slate-200">{m.hypervolume.toFixed(4)}</span>
                        {!isBaseline && (
                          <div className="text-[10px] text-rose-400 font-semibold">
                            {m.deltaHvPct}%
                          </div>
                        )}
                      </td>

                      {/* IGD+ */}
                      <td className="p-3 text-right font-mono text-slate-300">
                        {m.igdPlus.toFixed(4)}
                      </td>

                      {/* Invariant Accuracy */}
                      <td className="p-3 text-center font-mono">
                        <span className="font-bold text-slate-500">{nm(m.invariantAccuracyPct, 1, '%')}</span>
                      </td>

                      {/* Blast Risk */}
                      <td className="p-3 text-center font-mono">
                        <span className="font-bold text-slate-200">{m.blastRadiusRisk}</span>
                        {!isBaseline && (
                          <div className={`text-[10px] font-semibold ${m.deltaRiskSurgePct > 0 ? 'text-rose-400' : 'text-slate-400'}`}>
                            {m.deltaRiskSurgePct > 0 ? '+' : ''}{m.deltaRiskSurgePct}%
                          </div>
                        )}
                      </td>

                      {/* TDR % */}
                      <td className="p-3 text-right font-mono font-bold text-emerald-400">
                        {m.tdrReductionPct}%
                      </td>

                      {/* Wilcoxon p / A12 */}
                      <td className="p-3 text-right font-mono text-[10px] text-slate-300">
                        <div>p={pValue(m.wilcoxonPValue)}</div>
                        <div className="text-indigo-400">A12={nm(m.a12EffectSize, 3)}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Interactive Inspection Detail Card for Selected Model */}
          {selectedModel && (
            <div className="p-5 bg-slate-900/90 border border-slate-800 rounded-xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div className="flex items-center space-x-3">
                  <span className="px-3 py-1 rounded bg-amber-500/20 text-amber-300 font-mono font-bold text-sm border border-amber-500/30">
                    {selectedModel.modelId} Detailed Inspection
                  </span>
                  <h4 className="text-sm font-bold text-slate-100">{selectedModel.name}</h4>
                </div>
                <span className="text-xs text-slate-400 font-mono">
                  Median runtime: {selectedModel.executionTimeMs}ms • runs: {selectedModel.runs ?? '?'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-lg space-y-1.5">
                  <span className="text-[10px] font-bold text-cyan-400 uppercase tracking-wide block">
                    Empirical Ablation Verdict
                  </span>
                  <p className="text-slate-300 leading-relaxed font-sans">{selectedModel.empiricalVerdict}</p>
                </div>

                <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-lg space-y-1.5">
                  <span className="text-[10px] font-bold text-purple-400 uppercase tracking-wide block">
                    Software Engineering Architectural Implication
                  </span>
                  <p className="text-slate-300 leading-relaxed font-sans">{selectedModel.architecturalImplication}</p>
                </div>
              </div>

              {/* Degradation Deltas vs M0 Baseline */}
              {selectedModel.modelId !== 'M0' && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                  <div className="p-3 bg-slate-950 border border-rose-500/30 rounded-lg text-center">
                    <span className="text-[10px] text-slate-400 block">Δ median HV vs M0</span>
                    <span className="text-base font-bold text-rose-400 font-mono">{selectedModel.deltaHvPct}%</span>
                    <span className="text-[9px] text-slate-500 block">Relative to M0 ({m0.hypervolume})</span>
                  </div>

                  <div className="p-3 bg-slate-950 border border-rose-500/30 rounded-lg text-center">
                    <span className="text-[10px] text-slate-400 block">Planned TDR (knee)</span>
                    <span className="text-base font-bold text-emerald-400 font-mono">{selectedModel.tdrReductionPct}%</span>
                    <span className="text-[9px] text-slate-500 block">M0: {m0.tdrReductionPct}%</span>
                  </div>

                  <div className="p-3 bg-slate-950 border border-amber-500/30 rounded-lg text-center">
                    <span className="text-[10px] text-slate-400 block">Knee risk change</span>
                    <span className="text-base font-bold text-amber-400 font-mono">{selectedModel.deltaRiskSurgePct}%</span>
                    <span className="text-[9px] text-slate-500 block">Relative to M0 ({m0.blastRadiusRisk})</span>
                  </div>

                  <div className="p-3 bg-slate-950 border border-indigo-500/30 rounded-lg text-center">
                    <span className="text-[10px] text-slate-400 block">Vargha-Delaney Effect (A12)</span>
                    <span className="text-base font-bold text-indigo-400 font-mono">{nm(selectedModel.a12EffectSize, 3)}</span>
                    <span className="text-[9px] text-slate-500 block">Mann-Whitney p (Holm) = {pValue(selectedModel.wilcoxonPValue)}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Key Findings Card */}
          <div className="p-4 bg-slate-950 border border-slate-800 rounded-xl space-y-3">
            <h5 className="text-xs font-bold text-slate-200 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span>Conclusive Ablation Findings for Repository {summary.repoOwner}/{summary.repoName}</span>
            </h5>
            <ul className="space-y-2 text-xs text-slate-300 font-sans">
              {ablationStudy.keyFindings.map((finding, idx) => (
                <li key={idx} className="flex items-start space-x-2">
                  <span className="text-amber-400 font-bold">•</span>
                  <span>{finding}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: MASTER'S THESIS RESEARCH QUESTIONS & DEFENSE DOSSIER */}
      {activeSubTab === 'thesis' && (
        <div className="space-y-5">
          <div className="p-5 bg-slate-950 border border-purple-500/30 rounded-xl space-y-4">
            <div className="flex items-center space-x-2 text-purple-400">
              <Scale className="h-5 w-5" />
              <h4 className="text-sm font-bold text-white">Master's Thesis Research Hypotheses Validation (RQ1, RQ2, RQ3)</h4>
            </div>

            <div className="space-y-2 text-xs leading-relaxed text-slate-300 font-sans">
              <p className="text-slate-400">
                Hypotheses are evaluated only by the measured ablation runs below; nothing here is pre-written.
                A component is supported if removing it lowers HV significantly (Holm-adjusted Mann-Whitney U, α = 0.05).
              </p>
              {ablationStudy.keyFindings.map((k, i) => (
                <div key={i} className="p-3 bg-slate-900 border border-slate-800 rounded-lg">{k}</div>
              ))}
            </div>
          </div>

          <div className="p-4 bg-slate-900/90 border border-slate-800 rounded-xl space-y-2">
            <span className="text-[10px] font-bold text-slate-400 uppercase">Theoretical Conclusion</span>
            <p className="text-xs text-slate-300 font-sans leading-relaxed">
              {ablationStudy.theoreticalConclusion}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
