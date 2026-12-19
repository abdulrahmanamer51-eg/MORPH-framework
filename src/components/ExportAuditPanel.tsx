import React from 'react';
import {
  CodeSmell,
  SonarQubeIssue,
  OptimizationResult,
  Defects4JVerification,
  RefactoringResponse,
  SupportedLanguage,
  SonarQubeInvestigationReport,
  QualityAttributesBenchmark,
  MultiOptimizerComparison,
} from '../types';
import {
  exportSonarQubeIssuesCsv,
  exportOptimizerTrialsCsv,
  exportFullAuditTrailCsv,
  exportElementAsPng,
  exportAuditReportMarkdown,
  exportFullAuditExcelReport,
  exportOptimizerComparisonExcel,
} from '../lib/exportUtils';
import {
  FileSpreadsheet,
  FileText,
  Image,
  Download,
  FolderArchive,
  CheckCircle2,
  Sparkles,
  Layers,
  BarChart2,
  Award,
} from 'lucide-react';

interface ExportAuditPanelProps {
  sourceCode: string;
  language: SupportedLanguage;
  originInfo?: string;
  smells: CodeSmell[];
  sqIssues: SonarQubeIssue[];
  optimizationResult: OptimizationResult | null;
  sqReport?: SonarQubeInvestigationReport | null;
  refactoringPlan: RefactoringResponse | null;
  defects4jSummary?: Defects4JVerification | null;
  qualityBenchmark?: QualityAttributesBenchmark | null;
  multiOptimizerComparison?: MultiOptimizerComparison | null;
}

export const ExportAuditPanel: React.FC<ExportAuditPanelProps> = ({
  sourceCode,
  language,
  originInfo = 'Active Codebase',
  smells,
  sqIssues,
  optimizationResult,
  sqReport = null,
  refactoringPlan,
  defects4jSummary = null,
  qualityBenchmark = null,
  multiOptimizerComparison = null,
}) => {
  const hasOpt = !!optimizationResult;

  const handleExportExcelReport = () => {
    exportFullAuditExcelReport({
      sourceCode,
      language,
      originInfo,
      smells,
      optResult: optimizationResult,
      sqReport,
      defects4jSummary,
      qualityBenchmark,
      refactoringPlan,
      multiOptimizerComparison,
      filename: `MetaRefactor_Comprehensive_Audit_Report_${language}.xlsx`,
    });
  };

  const handleExportAll = () => {
    // 1. Export Excel Report
    handleExportExcelReport();

    // 2. Export SonarQube CSV
    setTimeout(() => {
      exportSonarQubeIssuesCsv(
        sqIssues,
        optimizationResult?.approvedSmells || [],
        optimizationResult?.rejectedSmells || []
      );
    }, 300);

    // 3. Export Optimizer CSV if available
    if (optimizationResult) {
      setTimeout(() => {
        exportOptimizerTrialsCsv(optimizationResult);
      }, 600);
    }

    // 4. Export Markdown Report
    setTimeout(() => {
      exportAuditReportMarkdown(
        sourceCode,
        language,
        smells,
        optimizationResult,
        sqReport,
        defects4jSummary,
        refactoringPlan
      );
    }, 900);
  };

  return (
    <div id="export-documentation-center-panel" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
      {/* Header */}
      <div className="px-4 py-3 bg-slate-850 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-lg bg-emerald-950/80 border border-emerald-700/50 text-emerald-400">
            <FolderArchive className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="text-sm font-bold text-slate-100">Research & Production Documentation & Export Center</h3>
              <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                Excel (.xlsx) + CSV + PNG + Markdown
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Download every output, SonarQube matrix, Defects4J quality attributes, Pareto trials, and refactored diffs
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2">
          {multiOptimizerComparison && (
            <button
              id="btn-export-optimizer-comparison"
              onClick={() => exportOptimizerComparisonExcel(multiOptimizerComparison)}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-amber-600/90 hover:bg-amber-600 text-white rounded-lg text-xs font-semibold transition-all shadow-sm"
              title="Download standalone 9-optimizer benchmark comparison workbook with Hypervolume, IGD+, and Spacing metrics"
            >
              <Award className="h-3.5 w-3.5 text-amber-200" />
              <span>12-Optimizer Comparison (.xlsx)</span>
            </button>
          )}

          <button
            id="btn-export-excel-featured"
            onClick={handleExportExcelReport}
            className="flex items-center space-x-1.5 px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white rounded-lg text-xs font-semibold transition-all shadow-sm"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Download Excel Report (.xlsx)</span>
          </button>

          <button
            id="btn-export-all-package"
            onClick={handleExportAll}
            className="flex items-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-all"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Complete Package</span>
          </button>
        </div>
      </div>

      {/* Grid of exportable artifacts */}
      <div className="p-4 grid grid-cols-1 md:grid-cols-4 gap-3 bg-slate-950/40">
        {/* Featured Card 0: Excel Multi-Sheet Report */}
        <div className="p-3.5 bg-emerald-950/20 rounded-lg border border-emerald-800/50 flex flex-col justify-between space-y-3">
          <div className="space-y-1">
            <div className="flex items-center space-x-2 text-emerald-400 font-bold text-xs">
              <FileSpreadsheet className="h-4 w-4" />
              <span>Full Audit Workbook (.xlsx)</span>
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              Multi-sheet spreadsheet with ISO/IEC 25010 Quality Attributes (Accuracy, Recall, Precision, F1), SonarQube smells, Defects4J tests, and Pareto trials.
            </p>
          </div>

          <button
            id="btn-download-excel-card"
            onClick={handleExportExcelReport}
            className="w-full flex items-center justify-center space-x-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-md text-xs font-semibold transition-all shadow-sm"
          >
            <Download className="h-3 w-3" />
            <span>Download Excel (.xlsx)</span>
          </button>
        </div>

        {/* Card 1: SonarQube Before & After CSV */}
        <div className="p-3.5 bg-slate-900/90 rounded-lg border border-slate-800 flex flex-col justify-between space-y-3">
          <div className="space-y-1">
            <div className="flex items-center space-x-2 text-emerald-400 font-semibold text-xs">
              <FileSpreadsheet className="h-4 w-4" />
              <span>SonarQube Issues CSV</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Complete before & after breakdown of rule IDs (e.g. S3776, S107, S138), severities, lines, and remediated technical debt minutes.
            </p>
          </div>

          <button
            id="btn-download-sonarqube-csv-card"
            onClick={() =>
              exportSonarQubeIssuesCsv(
                sqIssues,
                optimizationResult?.approvedSmells || [],
                optimizationResult?.rejectedSmells || []
              )
            }
            className="w-full flex items-center justify-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 rounded-md text-xs font-medium transition-all"
          >
            <Download className="h-3 w-3 text-emerald-400" />
            <span>Download CSV (Before vs After)</span>
          </button>
        </div>

        {/* Card 2: Pareto Optimization Trials CSV */}
        <div className="p-3.5 bg-slate-900/90 rounded-lg border border-slate-800 flex flex-col justify-between space-y-3">
          <div className="space-y-1">
            <div className="flex items-center space-x-2 text-cyan-400 font-semibold text-xs">
              <BarChart2 className="h-4 w-4" />
              <span>Optimizer Pareto Trials CSV</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Raw optimization trial logs containing decision bitmasks, cyclomatic modification risk, residual debt, and Pareto status.
            </p>
          </div>

          <button
            id="btn-download-optimizer-trials-csv"
            disabled={!hasOpt}
            onClick={() => optimizationResult && exportOptimizerTrialsCsv(optimizationResult)}
            className="w-full flex items-center justify-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 rounded-md text-xs font-medium transition-all disabled:opacity-40"
          >
            <Download className="h-3 w-3 text-cyan-400" />
            <span>{hasOpt ? 'Download Pareto Trials CSV' : 'Run Optimizer First'}</span>
          </button>
        </div>

        {/* Card 3: Full Audit Trail & Research Report Markdown */}
        <div className="p-3.5 bg-slate-900/90 rounded-lg border border-slate-800 flex flex-col justify-between space-y-3">
          <div className="space-y-1">
            <div className="flex items-center space-x-2 text-indigo-400 font-semibold text-xs">
              <FileText className="h-4 w-4" />
              <span>Methodology Audit Report (.md)</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Formal audit document containing executive summaries, mathematical objectives, Quality Gate evaluations, and refactored code diffs.
            </p>
          </div>

          <button
            id="btn-download-audit-markdown"
            onClick={() =>
              exportAuditReportMarkdown(
                sourceCode,
                language,
                smells,
                optimizationResult,
                sqReport,
                defects4jSummary,
                refactoringPlan
              )
            }
            className="w-full flex items-center justify-center space-x-1.5 px-3 py-1.5 bg-indigo-600/80 hover:bg-indigo-600 text-white rounded-md text-xs font-medium transition-all shadow-sm"
          >
            <Download className="h-3 w-3" />
            <span>Download Audit Report (.md)</span>
          </button>
        </div>
      </div>

      {/* Visual Chart PNG Export Strip */}
      <div className="p-3 bg-slate-950 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center space-x-2 text-slate-300">
          <Image className="h-4 w-4 text-cyan-400" />
          <span className="font-medium">Export High-Res PNG Visualizations:</span>
        </div>

        <div className="flex items-center space-x-2">
          <button
            id="btn-export-pareto-png"
            onClick={() => exportElementAsPng('pareto-scatter-container', 'pareto_frontier_chart.png')}
            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 rounded text-[11px] font-medium transition-all"
          >
            Save Pareto Chart PNG
          </button>

          <button
            id="btn-export-graph-png"
            onClick={() => exportElementAsPng('graph-visualizer-container', 'ast_knowledge_graph.png')}
            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 rounded text-[11px] font-medium transition-all"
          >
            Save Knowledge Graph PNG
          </button>
        </div>
      </div>
    </div>
  );
};

