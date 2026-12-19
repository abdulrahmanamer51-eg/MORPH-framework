import React, { useState, useMemo } from 'react';
import {
  RepoScanSummary,
  RepoPipelineResult,
  MultiOptimizerComparison,
  OptimizerQualityAttributes,
  RepoAblationStudyResult,
} from '../types';
import {
  generateThesisAllPlotsData,
  THESIS_PLOTS_METADATA,
  ThesisPlotMetadata,
  ThesisAllPlotsData,
  BoxPlotStats,
} from '../lib/thesisResearchPlotsData';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Cell,
  ReferenceLine,
  ZAxis,
} from 'recharts';
import {
  BarChart3,
  LineChart as LineChartIcon,
  Layers,
  Award,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Download,
  FileSpreadsheet,
  Maximize2,
  Minimize2,
  Search,
  SlidersHorizontal,
  ArrowUpRight,
  Zap,
  Target,
  BookOpen,
  Scale,
  Sparkles,
  Filter,
  TrendingUp,
  Cpu,
  RefreshCw,
  FolderGit2,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { runSensitivityRemote } from '../lib/optunaEngine';
import { collectRepoSmells } from '../lib/ablationStudyEngine';
import { DEFAULT_OPTIMIZER_CONFIG } from '../lib/repoPipelineEngine';

interface ThesisResearchPlotsPanelProps {
  summary: RepoScanSummary;
  pipelineResult?: RepoPipelineResult | null;
  multiOptimizerComparison?: MultiOptimizerComparison | null;
  qualityAttributes?: OptimizerQualityAttributes[] | null;
  ablationStudy?: RepoAblationStudyResult | null;
}

export const ThesisResearchPlotsPanel: React.FC<ThesisResearchPlotsPanelProps> = ({
  summary,
  pipelineResult,
  multiOptimizerComparison,
  qualityAttributes,
  ablationStudy,
}) => {
  // Filter states
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [onlyHighPriority, setOnlyHighPriority] = useState<boolean>(false);
  const [presentationModeFigId, setPresentationModeFigId] = useState<number | null>(null);
  const [expandedCardId, setExpandedCardId] = useState<number | null>(null);

  // Compute all 30 datasets
  const [sensitivityRows, setSensitivityRows] = useState<{ parameter: string; value: number | string; hv: any }[] | null>(null);
  const [sensitivityState, setSensitivityState] = useState<string>('');
  const handleRunSensitivity = async () => {
    setSensitivityState('Running HQ-CCMO with popSize 10 / 20 / 40, 5 seeded runs each…');
    try {
      const rows = await runSensitivityRemote(
        collectRepoSmells(summary),
        { ...DEFAULT_OPTIMIZER_CONFIG, algorithm: 'HYBRID_QUANTUM_CIRCULAR_MEMETIC' },
        { popSize: [10, 20, 40] },
        { runs: 5, graph: summary.knowledgeGraphBefore }
      );
      setSensitivityRows(rows);
      setSensitivityState('');
    } catch (e: any) {
      setSensitivityState(`Sensitivity run failed: ${e.message}`);
    }
  };
  const plotsData: ThesisAllPlotsData = useMemo(() => {
    return generateThesisAllPlotsData(
      summary,
      pipelineResult,
      multiOptimizerComparison,
      qualityAttributes,
      ablationStudy,
      sensitivityRows
    );
  }, [summary, pipelineResult, multiOptimizerComparison, qualityAttributes, ablationStudy, sensitivityRows]);

  // Filtered plots list
  const filteredPlots = useMemo(() => {
    return THESIS_PLOTS_METADATA.filter((p) => {
      const matchesCategory = selectedCategory === 'all' || p.category === selectedCategory;
      const matchesPriority = !onlyHighPriority || p.priority === 5;
      const matchesSearch =
        !searchQuery.trim() ||
        p.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.purpose.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.variables.toLowerCase().includes(searchQuery.toLowerCase()) ||
        p.researchQuestion.toLowerCase().includes(searchQuery.toLowerCase()) ||
        `#${p.id}`.includes(searchQuery);
      return matchesCategory && matchesPriority && matchesSearch;
    });
  }, [selectedCategory, onlyHighPriority, searchQuery]);

  // Export full 30-figure dataset as Excel Workbook
  const handleExportAllFiguresExcel = () => {
    try {
      const wb = XLSX.utils.book_new();

      // Master catalog sheet
      const catalogSheetData = THESIS_PLOTS_METADATA.map((p) => ({
        'Figure #': `Fig ${p.id}`,
        'Title': p.title,
        'Graph Type': p.graphType,
        'Research Question': p.researchQuestion,
        'Variables Analyzed': p.variables,
        'Purpose': p.purpose,
        'Priority': '★'.repeat(p.priority),
        'How to read': p.academicInterpretation,
        'Finding (from data)': plotsData.interpretations[p.id] || '',
        'Data availability': plotsData.availability[p.id] || 'available',
      }));
      const wsCatalog = XLSX.utils.json_to_sheet(catalogSheetData);
      XLSX.utils.book_append_sheet(wb, wsCatalog, 'Thesis_Plots_Catalog');

      // Key sheets
      const wsQuality = XLSX.utils.json_to_sheet(plotsData.plot1BeforeAfterQuality);
      XLSX.utils.book_append_sheet(wb, wsQuality, 'Fig1_Quality_BeforeAfter');

      const wsOpt = XLSX.utils.json_to_sheet(plotsData.plot2QualityImprovementPct);
      XLSX.utils.book_append_sheet(wb, wsOpt, 'Fig2_Optimizer_Improvement');

      const wsSmell = XLSX.utils.json_to_sheet(plotsData.plot4SmellReduction);
      XLSX.utils.book_append_sheet(wb, wsSmell, 'Fig4_Smell_Reduction');

      const wsDefects = XLSX.utils.json_to_sheet(plotsData.plot6Defects4JPreservation);
      XLSX.utils.book_append_sheet(wb, wsDefects, 'Fig6_Defects4J_Tests');

      const wsPareto = XLSX.utils.json_to_sheet(plotsData.plot9ParetoFront);
      XLSX.utils.book_append_sheet(wb, wsPareto, 'Fig9_Pareto_Frontier');

      const wsAblation = XLSX.utils.json_to_sheet(plotsData.plot11AblationStudy);
      XLSX.utils.book_append_sheet(wb, wsAblation, 'Fig11_Ablation_M0_M5');

      const wsStats = XLSX.utils.json_to_sheet(plotsData.plot26StatisticalSignificance);
      XLSX.utils.book_append_sheet(wb, wsStats, 'Fig26_MannWhitney_Holm');

      const wsEffect = XLSX.utils.json_to_sheet(plotsData.plot25EffectSize);
      XLSX.utils.book_append_sheet(wb, wsEffect, 'Fig25_Effect_Size_A12');

      const fileName = `${summary.repoName || 'Repo'}_Thesis_30_Research_Plots_Data.xlsx`;
      XLSX.writeFile(wb, fileName);
    } catch (err: any) {
      console.error('Failed to export Excel:', err);
    }
  };

  // Export single figure to CSV
  const handleExportSingleFigureCSV = (plot: ThesisPlotMetadata, data: any[]) => {
    try {
      const ws = XLSX.utils.json_to_sheet(data);
      const csv = XLSX.utils.sheet_to_csv(ws);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `Fig${plot.id}_${plot.title.replace(/[^a-zA-Z0-9]/g, '_')}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err: any) {
      console.error('Failed to export single figure CSV:', err);
    }
  };

  // Category definitions
  const CATEGORIES = [
    { key: 'all', label: 'All 30 Visualizations', count: 30 },
    { key: 'quality', label: 'RQ1: Code Quality & Complexity', count: 5 },
    { key: 'correctness', label: 'RQ2: Defects4J & Correctness', count: 3 },
    { key: 'pareto', label: 'RQ3: Multi-Objective & Pareto', count: 4 },
    { key: 'ablation', label: 'RQ4: Ablation Studies M0–M5', count: 2 },
    { key: 'convergence', label: 'RQ5: Convergence & Scalability', count: 8 },
    { key: 'statistical', label: 'RQ6: Statistical Rigor & Stability', count: 8 },
  ];

  // Box plots scaled to the measured range of all boxes in the figure
  const renderBoxes = (boxes: BoxPlotStats[], unit: string, digits: number) => {
    if (!boxes.length) return <div className="text-slate-500 text-xs py-8 text-center">No measured runs.</div>;
    const lo = Math.min(...boxes.map((b) => b.min));
    const hi = Math.max(...boxes.map((b) => b.max));
    const span = hi - lo || 1;
    const pos = (v: number) => `${((v - lo) / span) * 96 + 2}%`;
    const wid = (a: number, b: number) => `${Math.max(0.5, ((b - a) / span) * 96)}%`;
    return (
      <div className="space-y-2.5 pt-2">
        {boxes.map((box, bIdx) => (
          <div key={bIdx} className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span className="font-semibold text-slate-300">{box.name}</span>
              <span className="text-slate-400 text-[10px]">
                median {box.median.toFixed(digits)} {unit} [IQR {box.q1.toFixed(digits)}–{box.q3.toFixed(digits)}, range {box.min.toFixed(digits)}–{box.max.toFixed(digits)}]
              </span>
            </div>
            <div className="relative h-4 bg-slate-950 rounded-lg overflow-hidden border border-slate-800">
              <div className="absolute top-[7px] h-0.5 bg-slate-600" style={{ left: pos(box.min), width: wid(box.min, box.max) }} />
              <div className="absolute top-0.5 h-3 rounded bg-indigo-500" style={{ left: pos(box.q1), width: wid(box.q1, box.q3) }} />
              <div className="absolute top-0 h-4 w-1 bg-white rounded" style={{ left: pos(box.median) }} />
            </div>
          </div>
        ))}
        <div className="flex justify-between text-[10px] text-slate-500 font-mono">
          <span>{lo.toFixed(digits)} {unit}</span>
          <span>{hi.toFixed(digits)} {unit}</span>
        </div>
      </div>
    );
  };

  // Helper renderer for each graph
  const renderGraphById = (id: number) => {
    switch (id) {
      // 1. Before vs After Code Quality
      case 1:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot1BeforeAfterQuality} margin={{ top: 15, right: 20, left: -10, bottom: 25 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="metric" stroke="#94a3b8" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }}
                formatter={(val: any, name: any) => [`${val}`, name === 'before' ? 'Before refactoring' : 'After refactoring (re-measured)']}
              />
              <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
              <Bar dataKey="before" name="Before refactoring" fill="#f43f5e" radius={[4, 4, 0, 0]} />
              <Bar dataKey="after" name="After refactoring (re-measured)" fill="#10b981" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        );

      // 2. Percentage Quality Improvement
      case 2:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot2QualityImprovementPct} margin={{ top: 15, right: 20, left: -10, bottom: 40 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="algorithm" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-30} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} domain={[0, 100]} label={{ value: 'TDR %', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }}
                formatter={(val: any) => [`${val}%`, 'Planned TDR % (knee solution)']}
              />
              <Bar dataKey="improvementPct" name="Planned TDR % (knee)" fill="#6366f1" radius={[4, 4, 0, 0]}>
                {plotsData.plot2QualityImprovementPct.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={index === 0 ? '#ec4899' : index < 3 ? '#8b5cf6' : '#3b82f6'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        );

      // 3. Optimizer Comparison
      case 3:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot3OptimizerComparison} margin={{ top: 15, right: 20, left: -10, bottom: 40 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="algorithm" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-30} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} domain={[(min: number) => Math.floor(min - 1), (max: number) => Math.ceil(max + 0.5)]} label={{ value: 'Median HV × 100 (axis not from 0)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }}
                formatter={(val: any) => [`${val}`, 'Median HV × 100']}
              />
              <Bar dataKey="overallScore" name="Median HV × 100" fill="#3b82f6" radius={[4, 4, 0, 0]}>
                {plotsData.plot3OptimizerComparison.map((entry, index) => (
                  <Cell key={`cell-opt-${index}`} fill={index === 0 ? '#f59e0b' : index < 3 ? '#6366f1' : '#0ea5e9'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        );

      // 4. Code Smell Reduction
      case 4:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot4SmellReduction} margin={{ top: 15, right: 20, left: -10, bottom: 35 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="smellType" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-20} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }}
              />
              <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
              <Bar dataKey="initial" name="Initial Smells Detected" fill="#e11d48" radius={[4, 4, 0, 0]} />
              <Bar dataKey="remediated" name="No longer detected after refactoring" fill="#10b981" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        );

      // 5. Complexity Reduction
      case 5:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot5ComplexityReduction} margin={{ top: 15, right: 20, left: -10, bottom: 30 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="metric" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-15} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
              <Bar dataKey="before" name="Pre-Refactoring Complexity" fill="#f97316" radius={[4, 4, 0, 0]} />
              <Bar dataKey="after" name="Post-Refactoring Complexity" fill="#06b6d4" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        );

      // 6. Defects4J Test Preservation
      case 6:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot6Defects4JPreservation} margin={{ top: 15, right: 20, left: -10, bottom: 25 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="suite" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-15} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
              <Bar dataKey="testsBefore" name="Pre-Refactor Passing Tests" fill="#64748b" radius={[4, 4, 0, 0]} />
              <Bar dataKey="testsAfter" name="Post-Refactor Passing Tests" fill="#10b981" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        );

      // 7. Regression Rate
      case 7:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot7RegressionRate} margin={{ top: 15, right: 20, left: -10, bottom: 35 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="algorithm" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-25} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} label={{ value: 'Regression % (Lower is Safer)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} formatter={(val: any) => [`${val}%`, 'Regression Rate']} />
              <Bar dataKey="regressionRatePct" name="Behavioral Regression Rate %" fill="#f43f5e" radius={[4, 4, 0, 0]}>
                {plotsData.plot7RegressionRate.map((entry, index) => (
                  <Cell key={`cell-reg-${index}`} fill={entry.regressionRatePct < 1 ? '#10b981' : entry.regressionRatePct < 2 ? '#f59e0b' : '#ef4444'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        );

      // 8. Quality vs Correctness
      case 8:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <ScatterChart margin={{ top: 20, right: 25, bottom: 20, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis type="number" dataKey="qualityGainPct" name="Quality Gain %" stroke="#94a3b8" domain={['auto', 'auto']} label={{ value: 'Planned TDR %', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis type="number" dataKey="correctnessPct" name="Correctness %" stroke="#94a3b8" domain={['auto', 'auto']} label={{ value: 'Invariant Preservation %', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }}
                cursor={{ strokeDasharray: '3 3' }}
                formatter={(val: any, name: any) => [`${val}%`, name]}
              />
              
              <Scatter name="Optimizer Configs" data={plotsData.plot8QualityVsCorrectness}>
                {plotsData.plot8QualityVsCorrectness.map((entry, index) => (
                  <Cell key={`cell-scatter-qc-${index}`} fill={entry.isParetoOptimal ? '#ec4899' : '#38bdf8'} />
                ))}
              </Scatter>
            </ScatterChart>
          </ResponsiveContainer>
        );

      // 9. Pareto Front
      case 9:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <ScatterChart margin={{ top: 20, right: 25, bottom: 20, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis type="number" dataKey="debtReductionPct" name="Debt Reduction %" stroke="#94a3b8" domain={['auto', 'auto']} label={{ value: 'Debt reduction % (1 - normalised residual debt)', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis type="number" dataKey="riskScore" name="Risk Score" stroke="#94a3b8" domain={['auto', 'auto']} label={{ value: 'Normalised regression risk (minimise)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip
                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }}
                formatter={(val: any, name: any) => [name === 'riskScore' ? `${val} (Risk)` : `${val}%`, name]}
              />
              <Scatter name="Reference front (union of all runs)" data={plotsData.plot9ParetoFront.filter((d) => d.isNonDominated)} fill="#ec4899" line={{ stroke: '#ec4899', strokeWidth: 2 }} shape="circle" />
              <Scatter name="Representative-run fronts (per optimizer)" data={plotsData.plot9ParetoFront.filter((d) => !d.isNonDominated)} fill="#64748b" shape="cross" />
            </ScatterChart>
          </ResponsiveContainer>
        );

      // 10. Hypervolume
      case 10:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot10Hypervolume} margin={{ top: 15, right: 20, left: -10, bottom: 35 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="algorithm" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-25} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} domain={[(min: number) => Number((min - 0.01).toFixed(3)), (max: number) => Number((max + 0.005).toFixed(3))]} label={{ value: 'Median HV (axis not from 0)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} formatter={(val: any) => [`${val}`, 'Hypervolume Indicator']} />
              <Bar dataKey="hypervolume" name="Hypervolume Indicator (HV)" fill="#8b5cf6" radius={[4, 4, 0, 0]}>
                {plotsData.plot10Hypervolume.map((entry, index) => (
                  <Cell key={`cell-hv-${index}`} fill={index === 0 ? '#ec4899' : index < 3 ? '#a855f7' : '#0ea5e9'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        );

      // 11. Ablation Study
      case 11:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot11AblationStudy} margin={{ top: 15, right: 20, left: -10, bottom: 30 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="modelId" stroke="#94a3b8" tick={{ fontSize: 10 }} />
              <YAxis yAxisId="hv" stroke="#ec4899" tick={{ fontSize: 10 }} domain={[(min: number) => Number((min - 0.01).toFixed(3)), (max: number) => Number((max + 0.005).toFixed(3))]} label={{ value: 'Median HV (axis not from 0)', angle: -90, position: 'insideLeft', fill: '#ec4899', fontSize: 10 }} />
              <YAxis yAxisId="tdr" orientation="right" stroke="#6366f1" tick={{ fontSize: 10 }} domain={[0, 100]} label={{ value: 'Planned TDR %', angle: 90, position: 'insideRight', fill: '#6366f1', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
              <Bar yAxisId="hv" dataKey="hypervolume" name="Median HV" fill="#ec4899" radius={[4, 4, 0, 0]} />
              <Bar yAxisId="tdr" dataKey="tdrReductionPct" name="Planned TDR % (knee)" fill="#6366f1" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        );

      // 12. Ablation Performance Loss
      case 12:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot12AblationLoss} margin={{ top: 15, right: 20, left: -10, bottom: 25 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="modelId" stroke="#94a3b8" tick={{ fontSize: 10 }} />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} domain={['auto', 'auto']} label={{ value: 'Delta % relative to M0', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
              <ReferenceLine y={0} stroke="#94a3b8" />
              <Bar dataKey="deltaHvPct" name="Δ median HV vs M0 (%)" fill="#f59e0b" radius={[0, 0, 4, 4]} />
              <Bar dataKey="deltaRiskSurgePct" name="Δ knee risk vs M0 (%)" fill="#ef4444" radius={[0, 0, 4, 4]} />
            </BarChart>
          </ResponsiveContainer>
        );

      // 13. Fitness Convergence
      case 13:
        return (
          <ResponsiveContainer width="100%" height={430}>
            <LineChart data={plotsData.plot13Convergence} margin={{ top: 10, right: 25, left: -10, bottom: 15 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="iteration" stroke="#94a3b8" tick={{ fontSize: 10 }} label={{ value: 'Evaluations', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} domain={['auto', 'auto']} label={{ value: 'Median archive HV', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Legend verticalAlign="bottom" wrapperStyle={{ fontSize: '9px', paddingTop: 18, lineHeight: '14px' }} />
              {plotsData.convergenceSeries.map((sr, i) => (
                <Line key={sr.key} type="monotone" dataKey={sr.key} name={sr.label} stroke={['#ec4899','#8b5cf6','#0ea5e9','#10b981','#f59e0b','#ef4444','#14b8a6','#a3e635','#f472b6','#60a5fa','#c084fc','#94a3b8'][i % 12]} strokeWidth={sr.key === 'HYBRID_QUANTUM_CIRCULAR_MEMETIC' ? 2.5 : 1.5} dot={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        );

      // 14. Search Budget vs Quality
      case 14:
        return (
          <ResponsiveContainer width="100%" height={430}>
            <LineChart data={plotsData.plot14SearchBudgetVsQuality} margin={{ top: 10, right: 25, left: -10, bottom: 15 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="budgetTrials" stroke="#94a3b8" tick={{ fontSize: 10 }} label={{ value: 'Evaluation budget', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} domain={['auto', 'auto']} label={{ value: 'Median HV', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Legend verticalAlign="bottom" wrapperStyle={{ fontSize: '9px', paddingTop: 18, lineHeight: '14px' }} />
              
              {plotsData.convergenceSeries.map((sr, i) => (
                <Line key={sr.key} type="monotone" dataKey={sr.key} name={sr.label} stroke={['#ec4899','#8b5cf6','#0ea5e9','#10b981','#f59e0b','#ef4444','#14b8a6','#a3e635','#f472b6','#60a5fa','#c084fc','#94a3b8'][i % 12]} strokeWidth={sr.key === 'HYBRID_QUANTUM_CIRCULAR_MEMETIC' ? 2.5 : 1.5} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        );

      // 15. Runtime by Optimizer
      case 15:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot15RuntimeByOptimizer} margin={{ top: 15, right: 20, left: -10, bottom: 35 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="algorithm" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-25} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} label={{ value: 'Execution Latency (ms)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} formatter={(val: any) => [`${val} ms (${(val/1000).toFixed(2)}s)`, 'Execution Time']} />
              <Bar dataKey="runtimeMs" name="Runtime (ms)" fill="#38bdf8" radius={[4, 4, 0, 0]}>
                {plotsData.plot15RuntimeByOptimizer.map((entry, index) => (
                  <Cell key={`cell-rt-${index}`} fill={entry.runtimeMs < 800 ? '#10b981' : entry.runtimeMs < 1200 ? '#6366f1' : '#f59e0b'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        );

      // 16. Quality vs Runtime
      case 16:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <ScatterChart margin={{ top: 20, right: 25, bottom: 20, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis type="number" dataKey="runtimeMs" name="Runtime (ms)" stroke="#94a3b8" domain={['auto', 'auto']} label={{ value: 'Median runtime (ms)', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis type="number" dataKey="qualityGainPct" name="Quality Gain %" stroke="#94a3b8" domain={[(min: number) => Math.floor(min - 1), (max: number) => Math.ceil(max + 0.5)]} label={{ value: 'Median HV × 100 (axis not from 0)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Scatter name="Efficiency Plane" data={plotsData.plot16QualityVsRuntime}>
                {plotsData.plot16QualityVsRuntime.map((entry, index) => (
                  <Cell key={`cell-qvr-${index}`} fill={index === 0 ? '#ec4899' : index < 3 ? '#8b5cf6' : '#0ea5e9'} />
                ))}
              </Scatter>
            </ScatterChart>
          </ResponsiveContainer>
        );

      // 17. Project Size vs Runtime
      case 17:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <ScatterChart margin={{ top: 20, right: 25, bottom: 20, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis type="number" dataKey="loc" name="Lines of Code" stroke="#94a3b8" label={{ value: 'Module Size (LOC)', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis type="number" dataKey="runtimeMs" name="Runtime (ms)" stroke="#94a3b8" label={{ value: 'Optimization Runtime (ms)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Scatter name="Scalability" data={plotsData.plot17ProjectSizeVsRuntime} fill="#0ea5e9" line={{ stroke: '#0ea5e9', strokeWidth: 1.5 }} />
            </ScatterChart>
          </ResponsiveContainer>
        );

      // 18. Project Size vs Improvement
      case 18:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <ScatterChart margin={{ top: 20, right: 25, bottom: 20, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis type="number" dataKey="loc" name="Lines of Code" stroke="#94a3b8" label={{ value: 'Module Size (LOC)', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis type="number" dataKey="improvementPct" name="Improvement %" stroke="#94a3b8" domain={['auto', 'auto']} label={{ value: 'Improvement %', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              
              <Scatter name="Efficacy by Scale" data={plotsData.plot18ProjectSizeVsImprovement} fill="#a855f7" />
            </ScatterChart>
          </ResponsiveContainer>
        );

      // 19. Performance by Defects4J Project
      case 19:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot19PerformanceByProject} margin={{ top: 15, right: 20, left: -10, bottom: 25 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="project" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-15} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} domain={['auto', 'auto']} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
              <Bar dataKey="hqCcmoTdr" name="HQ-CCMO" fill="#ec4899" radius={[4, 4, 0, 0]} />
              <Bar dataKey="nsga2Tdr" name="Optuna NSGA-II" fill="#3b82f6" radius={[4, 4, 0, 0]} />
              <Bar dataKey="motpeTdr" name="Optuna MOTPE" fill="#10b981" radius={[4, 4, 0, 0]} />
              <Bar dataKey="gaTdr" name="Greedy baseline" fill="#64748b" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        );

      // 20. Performance by Smell Type (Heatmap Matrix rendered cleanly)
      case 20:
        return (
          <div className="overflow-x-auto text-xs py-2">
            <table className="w-full text-left font-mono">
              <thead className="bg-slate-900 border-b border-slate-800 text-[10px] text-slate-400">
                <tr>
                  <th className="py-2 px-3 font-sans">Smell rule (planned fix %)</th>
                  <th className="py-2 px-2 text-center text-pink-400">HQ-CCMO</th>
                  <th className="py-2 px-2 text-center text-purple-400">QIEA</th>
                  <th className="py-2 px-2 text-center text-blue-400">NSGA-II</th>
                  <th className="py-2 px-2 text-center text-emerald-400">MOTPE</th>
                  <th className="py-2 px-2 text-center text-amber-400">CMA-ES</th>
                  <th className="py-2 px-2 text-center text-slate-400">Greedy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {plotsData.plot20SmellTypeHeatmap.map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-900/60 transition-colors">
                    <td className="py-2 px-3 text-slate-200 font-sans text-[11px] font-medium">{row.smellType}</td>
                    {[row.hqCcmo, row.qiea, row.nsga2, row.motpe, row.cmaes, row.ga].map((raw, sIdx) => {
                      const score = typeof raw === 'number' ? raw : -1;
                      const bg = score < 0 ? 'text-slate-600' : score >= 90 ? 'bg-emerald-950/80 text-emerald-300 font-bold' : score >= 80 ? 'bg-indigo-950/60 text-indigo-300 font-semibold' : score >= 70 ? 'bg-blue-950/40 text-blue-300' : 'bg-rose-950/30 text-rose-300';
                      return (
                        <td key={sIdx} className={`py-2 px-2 text-center text-[11px] rounded ${bg}`}>
                          {score < 0 ? 'n/a' : `${score}%`}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );

      // 21 / 22. Distributions across runs (auto-scaled)
      case 21:
        return renderBoxes(plotsData.plot21ImprovementDistribution, "HV", 4);
      case 22:
        return renderBoxes(plotsData.plot22RuntimeDistribution, "ms", 0);

      // 23. Initial Quality vs Improvement
      case 23:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <ScatterChart margin={{ top: 20, right: 25, bottom: 20, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis type="number" dataKey="initialDebtMin" name="Initial Debt (min)" stroke="#94a3b8" label={{ value: 'Initial Technical Debt (Minutes)', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis type="number" dataKey="improvementPct" name="Improvement %" stroke="#94a3b8" domain={['auto', 'auto']} label={{ value: 'Measured debt removed %', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Scatter name="Debt vs Improvement" data={plotsData.plot23InitialQualityVsImprovement} fill="#10b981" line={{ stroke: '#10b981', strokeWidth: 1.5 }} />
            </ScatterChart>
          </ResponsiveContainer>
        );

      // 24. Issues vs Runtime
      case 24:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <ScatterChart margin={{ top: 20, right: 25, bottom: 20, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis type="number" dataKey="issuesCount" name="Issues Count" stroke="#94a3b8" label={{ value: 'Issues count', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis type="number" dataKey="runtimeMs" name="Runtime (ms)" stroke="#94a3b8" label={{ value: 'Runtime (ms)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Scatter name="Complexity vs Runtime" data={plotsData.plot24IssuesVsRuntime} fill="#f59e0b" line={{ stroke: '#f59e0b', strokeWidth: 1.5 }} />
            </ScatterChart>
          </ResponsiveContainer>
        );

      // 25. Effect Size (Cohen's d & Vargha-Delaney A12)
      case 25:
        return (
          <ResponsiveContainer width="100%" height={340}>
            <BarChart data={plotsData.plot25EffectSize} layout="vertical" margin={{ top: 15, right: 25, left: 10, bottom: 20 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis type="number" domain={[0, 1]} ticks={[0, 0.29, 0.5, 0.71, 1]} stroke="#94a3b8" tick={{ fontSize: 10 }} label={{ value: 'Â12 vs top-ranked (0.5 = no difference; <0.29 or >0.71 = large)', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 10 }} />
              <YAxis type="category" dataKey="pair" stroke="#94a3b8" tick={{ fontSize: 9 }} width={190} tickFormatter={(v: string) => (v.length > 32 ? `${v.slice(0, 30)}…` : v)} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} formatter={(val: any, _n: any, p: any) => [`Â12 = ${val} (95% CI ${p?.payload?.ciLower}–${p?.payload?.ciUpper}, Cohen's d ${p?.payload?.cohenD})`, 'Effect size']} />
              <ReferenceLine x={0.5} stroke="#ec4899" strokeDasharray="3 3" label={{ value: 'No difference (0.5)', fill: '#ec4899', fontSize: 9 }} />
              <Bar dataKey="a12" name="Vargha-Delaney Â12" fill="#ec4899" radius={[0, 4, 4, 0]} minPointSize={3}>
                {plotsData.plot25EffectSize.map((entry, index) => (
                  <Cell key={`cell-es-${index}`} fill={Math.abs(entry.a12 - 0.5) >= 0.21 ? '#ef4444' : Math.abs(entry.a12 - 0.5) >= 0.06 ? '#f59e0b' : '#64748b'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        );

      // 26. Statistical Significance
      case 26:
        return (
          <div className="overflow-x-auto text-xs py-2">
            <table className="w-full text-left font-mono">
              <thead className="bg-slate-900 border-b border-slate-800 text-[10px] text-slate-400">
                <tr>
                  <th className="py-2 px-3 font-sans">Pairwise comparison (vs top-ranked optimizer)</th>
                  <th className="py-2 px-2 text-right">Mann-Whitney p (Holm)</th>
                  <th className="py-2 px-2 text-right">Z-Score</th>
                  <th className="py-2 px-2 text-center">Significance</th>
                  <th className="py-2 px-3 text-right">Bootstrap 95% CI of ΔHV median</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {plotsData.plot26StatisticalSignificance.map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-900/60 transition-colors">
                    <td className="py-2 px-3 text-slate-200 font-sans text-[11px] font-semibold">{row.comparison}</td>
                    <td className="py-2 px-2 text-right text-cyan-300 font-bold">{row.pValue.toExponential(2)}</td>
                    <td className="py-2 px-2 text-right text-slate-300">{row.zScore.toFixed(2)}</td>
                    <td className="py-2 px-2 text-center">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${row.significant ? 'bg-emerald-950/80 text-emerald-300 border-emerald-800' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                        {row.significant ? `${row.stars} significant` : 'not significant'}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-right text-emerald-400">{row.ci95}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );

      // 27. Parameter Sensitivity
      case 27:
        if (!plotsData.plot27ParameterSensitivity.length) {
          return (
            <div className="py-10 text-center space-y-2 text-xs">
              <button
                type="button"
                id="btn-run-sensitivity"
                onClick={handleRunSensitivity}
                disabled={!!sensitivityState && !sensitivityState.startsWith('Sensitivity run failed')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold"
              >
                Run sensitivity experiment (HQ-CCMO popSize 10 / 20 / 40)
              </button>
              {sensitivityState && <p className="text-slate-400">{sensitivityState}</p>}
            </div>
          );
        }
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot27ParameterSensitivity} margin={{ top: 15, right: 20, left: -10, bottom: 40 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="parameter" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-25} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} domain={[(min: number) => Number((min - 0.01).toFixed(3)), (max: number) => Number((max + 0.005).toFixed(3))]} label={{ value: 'Median HV (axis not from 0)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Bar dataKey="hypervolume" name="Median HV" fill="#8b5cf6" radius={[4, 4, 0, 0]}>
                {plotsData.plot27ParameterSensitivity.map((entry, index) => (
                  <Cell key={`cell-sens-${index}`} fill="#6366f1" />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        );

      // 28. Pareto Diversity
      case 28:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot28ParetoDiversity} margin={{ top: 15, right: 20, left: -10, bottom: 30 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="algorithm" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-20} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} label={{ value: 'Spacing Metric S (Lower is More Uniform)', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Bar dataKey="spacingMetric" name="Spacing Metric (S)" fill="#0ea5e9" radius={[4, 4, 0, 0]}>
                {plotsData.plot28ParetoDiversity.map((entry, index) => (
                  <Cell key={`cell-div-${index}`} fill={entry.spacingMetric < 0.05 ? '#10b981' : entry.spacingMetric < 0.08 ? '#38bdf8' : '#f59e0b'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        );

      // 29. Candidate/Solution Count
      case 29:
        return (
          <ResponsiveContainer width="100%" height={290}>
            <BarChart data={plotsData.plot29CandidateCount} margin={{ top: 15, right: 20, left: -10, bottom: 25 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.5} />
              <XAxis dataKey="algorithm" stroke="#94a3b8" tick={{ fontSize: 9 }} interval={0} angle={-20} textAnchor="end" />
              <YAxis stroke="#94a3b8" tick={{ fontSize: 10 }} />
              <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '8px', fontSize: '11px' }} />
              <Legend verticalAlign="top" height={30} wrapperStyle={{ fontSize: '11px' }} />
              <Bar dataKey="candidatesEvaluated" name="Evaluations used (median)" fill="#475569" radius={[4, 4, 0, 0]} />
              <Bar dataKey="paretoOptimalFound" name="Non-dominated solutions (representative run)" fill="#ec4899" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        );

      // 30. IGD+ distribution across runs
      case 30:
        return renderBoxes(plotsData.plot30StabilityAcrossRuns, "IGD+", 4);

      default:
        return <div className="text-slate-500 text-xs py-8 text-center">Plot visualization not found.</div>;
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner: Master's Thesis Empirical Research Suite */}
      <div className="p-5 bg-gradient-to-r from-slate-950 via-purple-950/40 to-slate-950 border border-slate-800 rounded-2xl shadow-xl flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-purple-600/20 border border-purple-500/30 text-purple-400">
              <BookOpen className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-white tracking-wide">
                  Master's Thesis Research Visualizations (30 Figures)
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-pink-500/20 text-pink-300 border border-pink-500/30 font-mono">
                  Measured data only
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/30 font-mono">
                  Empty figures explain what to run
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Complete empirical analysis suite evaluated directly on <strong className="text-purple-300 font-mono">{summary.repoName}</strong> ({summary.totalLinesOfCode} LOC, {summary.totalSmells} smells).
              </p>
            </div>
          </div>
        </div>

        {/* Global Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportAllFiguresExcel}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-lg shadow-emerald-600/20 cursor-pointer"
            title="Download full publication spreadsheet with all 30 datasets and statistics"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>Export 30-Figure Workbook (.xlsx)</span>
          </button>
        </div>
      </div>

      {/* Filter and Navigation Toolbar */}
      <div className="p-4 bg-slate-950/80 border border-slate-800 rounded-xl space-y-3">
        {/* Research Question Category Selector */}
        <div className="flex flex-wrap items-center gap-1.5 overflow-x-auto pb-1">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.key}
              onClick={() => setSelectedCategory(cat.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                selectedCategory === cat.key
                  ? 'bg-purple-600 text-white shadow-md shadow-purple-600/30'
                  : 'bg-slate-900 text-slate-400 hover:text-white hover:bg-slate-850 border border-slate-800'
              }`}
            >
              <span>{cat.label}</span>
              <span className={`ml-1.5 text-[10px] px-1.5 py-0.2 rounded-full ${
                selectedCategory === cat.key ? 'bg-purple-950 text-purple-200' : 'bg-slate-800 text-slate-400'
              }`}>
                {cat.count}
              </span>
            </button>
          ))}
        </div>

        {/* Search, Jump Selector, and Priority Filter */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center gap-2 flex-1 max-w-xl">
            {/* Search Input */}
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search figure by #, name, variable, or hypothesis..."
                className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500"
              />
            </div>

            {/* Jump to specific Figure dropdown */}
            <select
              onChange={(e) => {
                const targetId = Number(e.target.value);
                if (targetId) {
                  const el = document.getElementById(`thesis-plot-card-${targetId}`);
                  if (el) {
                    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    setExpandedCardId(targetId);
                  }
                }
              }}
              className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-300 focus:outline-none focus:border-purple-500 font-mono"
            >
              <option value="">Jump to Figure (1 to 30)...</option>
              {THESIS_PLOTS_METADATA.map((p) => (
                <option key={p.id} value={p.id}>
                  #{p.id}: {p.title}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            {/* High Priority 5-Star Filter */}
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-800 hover:bg-slate-850">
              <input
                type="checkbox"
                checked={onlyHighPriority}
                onChange={(e) => setOnlyHighPriority(e.target.checked)}
                className="rounded border-slate-700 text-purple-600 focus:ring-purple-500 h-3.5 w-3.5 bg-slate-950"
              />
              <span className="text-amber-400 font-bold">⭐⭐⭐⭐⭐ Essential Only</span>
            </label>

            <span className="text-[11px] text-slate-400 font-mono">
              Showing <strong>{filteredPlots.length}</strong> of 30 Plots
            </span>
          </div>
        </div>
      </div>

      {/* Grid of 30 Master's Thesis Plots */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {filteredPlots.map((plot) => {
          const isExpanded = expandedCardId === plot.id;
          return (
            <div
              key={plot.id}
              id={`thesis-plot-card-${plot.id}`}
              className={`bg-slate-950 border rounded-2xl overflow-hidden shadow-lg transition-all ${
                isExpanded
                  ? 'border-purple-500 ring-2 ring-purple-500/20 col-span-1 lg:col-span-2'
                  : 'border-slate-800 hover:border-slate-700'
              }`}
            >
              {/* Card Header */}
              <div className="p-4 bg-slate-900/90 border-b border-slate-800 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded font-mono text-[10px] font-bold bg-purple-950 text-purple-300 border border-purple-800">
                      Fig #{plot.id}
                    </span>
                    <h4 className="text-xs font-bold text-white tracking-wide flex items-center gap-1.5">
                      <span>{plot.title}</span>
                    </h4>
                    <span className="text-amber-400 text-xs" title={`Priority: ${plot.priority} Stars`}>
                      {'★'.repeat(plot.priority)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                    <span className="text-indigo-400 font-mono">{plot.graphType}</span>
                    <span>•</span>
                    <span className="text-slate-300 font-medium">{plot.researchQuestion}</span>
                  </div>
                </div>

                {/* Card Actions */}
                <div className="flex items-center space-x-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPresentationModeFigId(plot.id)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                    title="Thesis Defense Presentation View (Fullscreen)"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const dataKey = `plot${plot.id}` as keyof ThesisAllPlotsData;
                      const d = (plotsData as any)[dataKey];
                      if (d) handleExportSingleFigureCSV(plot, Array.isArray(d) ? d : []);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-slate-800 transition-colors"
                    title="Export Figure Raw Data (.csv)"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setExpandedCardId(isExpanded ? null : plot.id)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                    title={isExpanded ? 'Collapse' : 'Expand full width'}
                  >
                    <ArrowUpRight className={`h-3.5 w-3.5 transition-transform ${isExpanded ? 'rotate-90 text-purple-400' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Research Question & Purpose Box */}
              <div className="px-4 py-2 bg-slate-900/40 border-b border-slate-800/80 flex items-center justify-between text-[11px] gap-2">
                <span className="text-slate-300 font-medium">
                  <strong className="text-purple-400">Research Focus:</strong> {plot.purpose}
                </span>
                <span className="text-slate-500 font-mono text-[10px] hidden sm:inline">
                  Variables: {plot.variables}
                </span>
              </div>

              {/* Graph Container */}
              <div className="p-4 bg-slate-950">
                {renderGraphById(plot.id)}
              </div>

              {/* Academic Interpretation & Figure Caption Footer */}
              <div className="px-4 py-3 bg-slate-900/60 border-t border-slate-800 space-y-1.5 text-xs">
                <p className="text-[11px] text-slate-300 italic font-serif leading-relaxed">
                  {plot.figureCaption}
                </p>
                <div className="p-2 rounded-lg bg-slate-950 border border-slate-800/80 text-[11px] text-slate-400 leading-relaxed flex items-start gap-2">
                  <Sparkles className="h-3.5 w-3.5 text-purple-400 shrink-0 mt-0.5" />
                  <span>
                    {plotsData.availability[plot.id] && <span className="block text-amber-300 mb-1">No measured data: {plotsData.availability[plot.id]}</span>}
                    <strong className="text-slate-200">Finding (from data):</strong> {plotsData.interpretations[plot.id] || '—'}
                    <span className="block text-slate-500 mt-1">How to read: {plot.academicInterpretation}</span>
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Fullscreen Presentation Modal for Thesis Defense */}
      {presentationModeFigId && (() => {
        const plot = THESIS_PLOTS_METADATA.find((p) => p.id === presentationModeFigId);
        if (!plot) return null;
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4 sm:p-8 animate-in fade-in duration-200">
            <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
              {/* Modal Header */}
              <div className="p-5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded font-mono text-xs font-bold bg-pink-500/20 text-pink-300 border border-pink-500/30">
                      Master's Thesis Presentation Figure #{plot.id}
                    </span>
                    <span className="text-amber-400 text-xs font-mono">
                      {'★'.repeat(plot.priority)} Priority
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-white tracking-wide">
                    {plot.title}
                  </h3>
                  <p className="text-xs text-purple-300 font-medium">
                    {plot.researchQuestion} • {plot.purpose}
                  </p>
                </div>

                <div className="flex items-center space-x-2">
                  {/* Prev / Next navigation */}
                  <button
                    type="button"
                    onClick={() => {
                      const prevId = plot.id > 1 ? plot.id - 1 : 30;
                      setPresentationModeFigId(prevId);
                    }}
                    className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs font-bold transition-all"
                  >
                    ← Prev (Fig #{plot.id > 1 ? plot.id - 1 : 30})
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const nextId = plot.id < 30 ? plot.id + 1 : 1;
                      setPresentationModeFigId(nextId);
                    }}
                    className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs font-bold transition-all"
                  >
                    Next (Fig #{plot.id < 30 ? plot.id + 1 : 1}) →
                  </button>

                  <button
                    type="button"
                    onClick={() => setPresentationModeFigId(null)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                  >
                    <Minimize2 className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Main Presentation Stage */}
              <div className="p-6 bg-slate-950 flex-1 overflow-y-auto space-y-5">
                <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl min-h-[360px] flex items-center justify-center">
                  {renderGraphById(plot.id)}
                </div>

                {/* Formal Thesis Caption & Defense Discussion */}
                <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl space-y-2">
                  <h5 className="text-xs font-bold text-slate-200 uppercase tracking-wider font-mono">
                    Thesis Defense Formal Caption & Empirical Evidence
                  </h5>
                  <p className="text-xs text-slate-300 font-serif leading-relaxed italic">
                    {plot.figureCaption}
                  </p>
                  <p className="text-xs text-purple-300 leading-relaxed pt-1">
                    {plotsData.availability[plot.id] && <span className="block text-amber-300 mb-1">No measured data: {plotsData.availability[plot.id]}</span>}
                    <strong>Finding (from data):</strong> {plotsData.interpretations[plot.id] || '—'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
