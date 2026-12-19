import React from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { BarChart3 } from 'lucide-react';
import { CodeSmell, OptimizationResult, QualityAttributesBenchmark, RepoScanSummary } from '../types';

interface BenchmarkAnalyticsVisualizerProps {
  /** Measured metrics (repository pipeline test run or Defects4J run). */
  currentMetrics?: QualityAttributesBenchmark | null;
  optimizationResult?: OptimizationResult | null;
  repoScanSummary?: RepoScanSummary | null;
  originalSmells?: CodeSmell[];
}

const ROWS: { key: keyof QualityAttributesBenchmark; label: string; formula: string; pct?: boolean }[] = [
  { key: 'accuracy', label: 'Accuracy', formula: '(TP + TN) / total', pct: true },
  { key: 'precision', label: 'Precision', formula: 'TP / (TP + FP)', pct: true },
  { key: 'recall', label: 'Recall', formula: 'TP / (TP + FN)', pct: true },
  { key: 'specificity', label: 'Specificity', formula: 'TN / (TN + FP)', pct: true },
  { key: 'f1Score', label: 'F1-Score', formula: '2PR / (P + R)', pct: true },
  { key: 'behavioralEquivalenceScore', label: 'Behavioural equivalence %', formula: 'TN / (TN + FP) × 100' },
  { key: 'mutationScorePct', label: 'Mutation score %', formula: 'defects4j mutation (Major)' },
  { key: 'coveragePct', label: 'Line coverage %', formula: 'defects4j coverage (Cobertura)' },
  { key: 'cyclomaticReductionPct', label: 'Branch complexity reduction %', formula: 'heuristic analyzer, before vs after' },
  { key: 'technicalDebtMinutesSaved', label: 'Estimated remediation minutes removed', formula: 'heuristic analyzer, before vs after' },
];

export const BenchmarkAnalyticsVisualizer: React.FC<BenchmarkAnalyticsVisualizerProps> = ({ currentMetrics, optimizationResult, originalSmells = [] }) => {
  const value = (k: keyof QualityAttributesBenchmark, pct?: boolean) => {
    const v = currentMetrics?.[k] as number | null | undefined;
    return v === null || v === undefined ? null : pct ? v * 100 : v;
  };
  const chart = ROWS.filter((r) => r.pct && value(r.key, true) !== null).map((r) => ({ attribute: r.label, value: Number(value(r.key, true)!.toFixed(1)) }));
  return (
    <div id="benchmark-analytics-visualizer" className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4 text-xs">
      <div className="flex items-center gap-3">
        <div className="p-2.5 rounded-xl bg-indigo-600 text-white">
          <BarChart3 className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-sm font-bold text-white">Measured Quality Attributes</h2>
          <p className="text-slate-400">
            Test-based metrics use TP = failing→passing, TN = passing→passing, FP = passing→failing, FN = failing→failing.
            Values appear only after a real test / Defects4J run.
          </p>
        </div>
      </div>
      {!currentMetrics && (
        <div className="p-3 rounded border border-amber-700/50 bg-amber-950/30 text-amber-200">
          No measured metrics yet. Run the repository pipeline with a test command, or the Defects4J runner. Detected smells: {originalSmells.length};
          optimizer plan: {optimizationResult ? `${optimizationResult.approvedSmells.length} approved / ${optimizationResult.rejectedSmells.length} rejected` : 'not run'}.
        </div>
      )}
      <table className="w-full text-left text-slate-300">
        <thead className="text-slate-500">
          <tr><th className="py-1">Metric</th><th>Value</th><th>How it was obtained</th></tr>
        </thead>
        <tbody>
          {ROWS.map((r) => {
            const v = value(r.key, r.pct);
            return (
              <tr key={r.key} className="border-t border-slate-800">
                <td className="py-1">{r.label}</td>
                <td className={v === null ? 'text-slate-500 italic' : 'font-mono text-white'}>{v === null ? 'not measured' : v.toFixed(r.pct ? 1 : 2)}</td>
                <td className="text-slate-500">{r.formula}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {currentMetrics?.provenance?.length ? <div className="text-slate-500">Provenance: {currentMetrics.provenance.join(' · ')}</div> : null}
      {chart.length > 0 && (
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chart}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
              <XAxis dataKey="attribute" stroke="#94a3b8" fontSize={10} />
              <YAxis domain={[0, 100]} stroke="#94a3b8" fontSize={10} />
              <Tooltip />
              <Bar dataKey="value" fill="#6366f1" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
};
