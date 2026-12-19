import React from 'react';
import { BookOpen, AlertTriangle } from 'lucide-react';
import { BASELINE_PARADIGMS, RESEARCH_QUESTIONS } from '../data/thesisExperimentalData';

/**
 * Experiment design overview. It deliberately shows no result numbers: results come from the optimizer
 * benchmark, ablation, pipeline and Defects4J runs (see the Thesis Plots panel), and related-work numbers
 * must be cited from the original papers.
 */
export const EmpiricalThesisExperimentationPanel: React.FC = () => (
  <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-5 text-xs">
    <div className="flex items-center gap-2">
      <BookOpen className="h-5 w-5 text-indigo-400" />
      <h3 className="text-sm font-bold text-slate-100">Experiment design: research questions & measurement protocol</h3>
    </div>
    <div className="flex gap-2 p-3 rounded border border-amber-700/50 bg-amber-950/30 text-amber-200">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span>
        No results are pre-written here. Measured results appear in the benchmark, ablation, pipeline and Defects4J panels and in the
        Thesis Plots panel. Baseline numbers from related work must be copied from the cited papers (with table/page).
      </span>
    </div>

    <div className="space-y-2">
      {RESEARCH_QUESTIONS.map((rq) => (
        <div key={rq.id} className="p-3 bg-slate-950 border border-slate-800 rounded-lg space-y-1">
          <div className="font-bold text-slate-100">{rq.title}</div>
          <div className="text-slate-300">{rq.description}</div>
          <div className="text-slate-400"><span className="text-slate-500">Hypothesis:</span> {rq.hypothesis}</div>
          <div className="text-slate-400"><span className="text-slate-500">Measurement:</span> {rq.measurement}</div>
          <div className="text-slate-400"><span className="text-slate-500">Evidence:</span> {rq.evidenceSource}</div>
        </div>
      ))}
    </div>

    <div>
      <div className="font-bold text-slate-200 mb-2">Related-work paradigms (qualitative)</div>
      <table className="w-full text-left text-slate-300">
        <thead className="text-slate-500">
          <tr><th className="py-1">Paradigm</th><th>References</th><th>Limitation addressed</th><th>Reported results</th></tr>
        </thead>
        <tbody>
          {BASELINE_PARADIGMS.map((p) => (
            <tr key={p.id} className="border-t border-slate-800 align-top">
              <td className="py-1.5 pr-2">{p.category}</td>
              <td className="pr-2">{p.literaturePrecedents}</td>
              <td className="pr-2">{p.coreLimitation}</td>
              <td className="text-slate-500">
                {p.reportedResults?.length
                  ? p.reportedResults.map((r) => `${r.metric}: ${r.value} (${r.source})`).join('; ')
                  : 'add from paper'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);
