import React, { useState } from 'react';
import { SonarQubeIssue, CodeSmell, OptimizationResult, SonarQubeInvestigationReport } from '../types';
import { ShieldCheck, ShieldAlert, CheckCircle2, AlertTriangle, FileSpreadsheet, Activity, BarChart2, ArrowRight, Check, X, Filter } from 'lucide-react';
import { exportSonarQubeIssuesCsv } from '../lib/exportUtils';

interface SonarQubeInvestigationViewProps {
  sqIssues: SonarQubeIssue[];
  smells: CodeSmell[];
  optimizationResult: OptimizationResult | null;
}

export const SonarQubeInvestigationView: React.FC<SonarQubeInvestigationViewProps> = ({
  sqIssues,
  smells,
  optimizationResult,
}) => {
  const [filterSeverity, setFilterSeverity] = useState<string>('ALL');
  const [filterStatus, setFilterStatus] = useState<string>('ALL');

  // Compute SonarQube Diagnostic Metrics
  const approvedIds = new Set(optimizationResult?.approvedSmells?.map((s) => s.id) || []);
  const rejectedIds = new Set(optimizationResult?.rejectedSmells?.map((s) => s.id) || []);

  const safeSmells = smells || [];
  const safeSqIssues = sqIssues || [];
  const totalIssuesCount = Math.max(safeSmells.length, safeSqIssues.length);
  const resolvedCount = optimizationResult?.approvedSmells?.length || 0;
  const retainedCount = optimizationResult?.rejectedSmells?.length || 0;

  // Debt calculations
  const totalDebtMinutes = safeSmells.reduce((acc, s) => acc + (s.metrics?.debtMinutes || 15), 0);
  const debtReducedMinutes = optimizationResult?.approvedSmells
    ? optimizationResult.approvedSmells.reduce((acc, s) => acc + (s.metrics?.debtMinutes || 15), 0)
    : 0;
  const residualDebtMinutes = totalDebtMinutes - debtReducedMinutes;

  const sonarCount = safeSmells.filter((s) => s.category === "SonarQube").length;

  // Filtered issues list
  const combinedList = smells.map((smell) => {
    const isApproved = approvedIds.has(smell.id);
    const isRejected = rejectedIds.has(smell.id);
    const status: 'RESOLVED' | 'RETAINED' | 'PENDING' = isApproved
      ? 'RESOLVED'
      : isRejected
      ? 'RETAINED'
      : 'PENDING';

    return {
      id: smell.id,
      rule: smell.metrics?.ruleId || `rule:${smell.name.toLowerCase().replace(/\s+/g, '-')}`,
      name: smell.name,
      severity: smell.severity,
      node: smell.affectedNode,
      line: smell.lineStart,
      description: smell.description,
      debtMinutes: smell.metrics?.debtMinutes || 15,
      complexity: smell.metrics?.complexity || 1,
      status,
    };
  }).filter((item) => {
    if (filterSeverity !== 'ALL' && item.severity !== filterSeverity) return false;
    if (filterStatus !== 'ALL' && item.status !== filterStatus) return false;
    return true;
  });

  return (
    <div id="sonarqube-investigation-report-panel" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
      {/* Header bar */}
      <div className="px-4 py-3 bg-slate-850 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-lg bg-cyan-950/80 border border-cyan-700/50 text-cyan-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="text-sm font-bold text-slate-100">Smell Investigation & Optimizer Decisions</h3>
              <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-slate-800 text-slate-300 border border-slate-700">
                {sonarCount} from SonarQube server · {safeSmells.length - sonarCount} heuristic
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Planned decisions only. Whether a smell is actually removed is measured after refactoring (re-analysis / SonarQube re-scan).
            </p>
          </div>
        </div>

        <button
          id="btn-export-sonarqube-csv"
          onClick={() => exportSonarQubeIssuesCsv(sqIssues, optimizationResult?.approvedSmells || [], optimizationResult?.rejectedSmells || [])}
          className="flex items-center space-x-1.5 px-3 py-1.5 bg-emerald-600/90 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold transition-all shadow-sm"
        >
          <FileSpreadsheet className="h-3.5 w-3.5" />
          <span>Export issues & decisions (CSV)</span>
        </button>
      </div>

      {/* Metrics overview cards */}
      <div className="p-4 grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-950/40 border-b border-slate-800">
        <div className="p-3 bg-slate-900/80 rounded-lg border border-slate-800">
          <div className="text-[11px] text-slate-400 font-medium">Total Smells Detected</div>
          <div className="text-xl font-bold text-slate-100 mt-0.5">{totalIssuesCount}</div>
          <div className="text-[10px] text-slate-500 mt-1">Pre-refactor baseline</div>
        </div>

        <div className="p-3 bg-slate-900/80 rounded-lg border border-slate-800">
          <div className="text-[11px] text-emerald-400 font-medium">Approved by Optimizer</div>
          <div className="text-xl font-bold text-emerald-400 mt-0.5">{resolvedCount}</div>
          <div className="text-[10px] text-emerald-500/80 mt-1">Knee-point plan (not yet applied)</div>
        </div>

        <div className="p-3 bg-slate-900/80 rounded-lg border border-slate-800">
          <div className="text-[11px] text-amber-400 font-medium">Not Approved</div>
          <div className="text-xl font-bold text-amber-400 mt-0.5">{retainedCount}</div>
          <div className="text-[10px] text-amber-500/80 mt-1">Rejected by the knee solution</div>
        </div>

        <div className="p-3 bg-slate-900/80 rounded-lg border border-slate-800">
          <div className="text-[11px] text-cyan-400 font-medium">Planned Debt Removal</div>
          <div className="text-xl font-bold text-cyan-400 mt-0.5">
            {debtReducedMinutes}<span className="text-xs font-normal text-slate-400"> mins</span>
          </div>
          <div className="text-[10px] text-slate-500 mt-1">Residual: {residualDebtMinutes} mins</div>
        </div>
      </div>

      {/* Filters bar */}
      <div className="p-4 bg-slate-900/70 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs">
        <span className="text-slate-500">Maintainability rating / cognitive complexity: measured only by a SonarQube re-scan (repository pipeline).</span>
        {/* Filters */}
        <div className="flex items-center space-x-2">
          <Filter className="h-3.5 w-3.5 text-slate-400" />
          <select
            value={filterSeverity}
            onChange={(e) => setFilterSeverity(e.target.value)}
            className="bg-slate-800 border border-slate-700 text-slate-300 text-xs rounded-md px-2 py-1"
          >
            <option value="ALL">All Severities</option>
            <option value="BLOCKER">Blocker</option>
            <option value="CRITICAL">Critical</option>
            <option value="MAJOR">Major</option>
            <option value="MINOR">Minor</option>
          </select>

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="bg-slate-800 border border-slate-700 text-slate-300 text-xs rounded-md px-2 py-1"
          >
            <option value="ALL">All Statuses</option>
            <option value="RESOLVED">Approved</option>
            <option value="RETAINED">Not approved</option>
            <option value="PENDING">Pending</option>
          </select>
        </div>
      </div>

      {/* Comparative Issues Table */}
      <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
        <table className="w-full text-left text-xs text-slate-300 border-collapse">
          <thead className="sticky top-0 bg-slate-950 text-slate-400 font-semibold border-b border-slate-800 text-[11px]">
            <tr>
              <th className="p-2.5">Rule ID</th>
              <th className="p-2.5">Severity</th>
              <th className="p-2.5">Component / Line</th>
              <th className="p-2.5">Description</th>
              <th className="p-2.5 text-right">Est. Debt</th>
              <th className="p-2.5 text-center">Optimizer Decision</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {combinedList.map((item, idx) => (
              <tr key={idx} className="hover:bg-slate-850/50 transition-colors">
                <td className="p-2.5 font-mono text-cyan-300 text-[11px] font-medium whitespace-nowrap">
                  {item.rule}
                </td>
                <td className="p-2.5 whitespace-nowrap">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                    item.severity === 'CRITICAL' || item.severity === 'BLOCKER'
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                      : item.severity === 'MAJOR'
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                      : 'bg-slate-800 text-slate-300'
                  }`}>
                    {item.severity}
                  </span>
                </td>
                <td className="p-2.5 whitespace-nowrap">
                  <span className="text-slate-200 font-medium">{item.node}</span>
                  <span className="text-slate-500 ml-1.5 font-mono text-[10px]">L{item.line}</span>
                </td>
                <td className="p-2.5 text-slate-300 max-w-xs truncate" title={item.description}>
                  {item.description}
                </td>
                <td className="p-2.5 text-right font-mono text-amber-400/90 whitespace-nowrap">
                  {`${item.debtMinutes} min`}
                </td>
                <td className="p-2.5 text-center whitespace-nowrap">
                  {item.status === 'RESOLVED' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold text-[10px]">
                      <Check className="h-3 w-3" /> Approved
                    </span>
                  ) : item.status === 'RETAINED' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 font-semibold text-[10px]">
                      <ShieldAlert className="h-3 w-3" /> Not approved
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 text-[10px]">
                      Optimizer not run
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {combinedList.length === 0 && (
              <tr>
                <td colSpan={6} className="p-6 text-center text-slate-500">
                  No issues matching the selected filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
