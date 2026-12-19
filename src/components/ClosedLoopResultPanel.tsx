import React from 'react';
import { Repeat } from 'lucide-react';
import { RepoPipelineResult } from '../types';

const pct = (v: number | null | undefined) => (v === null || v === undefined ? 'not measured' : `${v.toFixed(1)}%`);

/** Fix selection, closed-loop rounds (convergence) and coverage of the changed lines for a finished run. */
export const ClosedLoopResultPanel: React.FC<{ result: RepoPipelineResult }> = ({ result }) => {
  const cl = result.closedLoop;
  const cc = result.changedCodeCoverage || [];
  const so = result.smellOutcomes || [];
  const cmp = result.conditionComparison;
  if (!cl && !cc.length && !so.length && !cmp && result.selection?.strategy === 'optimizer') return null;
  const rate = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);
  const holm = (cond: string) => cmp?.stats?.find((s) => s.metric === 'smellsRemoved' && s.condition === cond);
  const exe = cc.reduce((a, c) => a + c.changedExecutable, 0);
  const cov = cc.reduce((a, c) => a + c.changedCovered, 0);
  return (
    <div id="closed-loop-result" className="p-4 border-b border-slate-800 space-y-3 text-xs text-slate-300">
      <div className="flex items-center gap-2 font-bold text-white">
        <Repeat className="h-4 w-4 text-emerald-400" />
        <span>
          Fix selection: {result.selection?.strategy ?? 'optimizer'}
          {result.selection && result.selection.strategy !== 'optimizer' ? ' (baseline)' : ''}
        </span>
        <span className="font-normal text-slate-400">— {result.selection?.note}</span>
      </div>
      {cl && (
        <div className="space-y-1">
          <div className="text-slate-400">
            Closed loop: {cl.roundsRun} of at most {cl.maxRounds} rounds, stopped because {cl.stopReason}.
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="text-slate-500">
                <tr>
                  {['Round', 'Candidates', 'Approved', 'Sent / changed', 'Kept', 'Verdict', 'Removed', 'Not removed', 'LLM failed', 'Reverted', 'Regression', 'Smells left', 'Original removed'].map((h) => (
                    <th key={h} className="text-left px-1.5 py-1 font-semibold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cl.rounds.map((x) => (
                  <tr key={x.round} className={`border-t border-slate-800 ${x.accepted ? '' : 'text-slate-500'}`}>
                    <td className="px-1.5 py-1">{x.round}</td>
                    <td className="px-1.5 py-1">{x.candidates}{x.exhausted ? ` (−${x.exhausted})` : ''}</td>
                    <td className="px-1.5 py-1">{x.approved}</td>
                    <td className="px-1.5 py-1">{x.filesSent} / {x.filesChanged}</td>
                    <td className="px-1.5 py-1">{x.accepted ? 'yes' : 'no'}</td>
                    <td className="px-1.5 py-1">{x.verdict ?? 'not verified'}</td>
                    <td className="px-1.5 py-1 text-emerald-300">{x.outcomes.removed}</td>
                    <td className="px-1.5 py-1">{x.outcomes.not_removed}</td>
                    <td className="px-1.5 py-1">{x.outcomes.llm_failed}</td>
                    <td className="px-1.5 py-1 text-amber-300">{x.outcomes.compile_reverted}</td>
                    <td className="px-1.5 py-1 text-rose-300">{x.outcomes.regression}</td>
                    <td className="px-1.5 py-1">{x.smellsRemaining}</td>
                    <td className="px-1.5 py-1 font-semibold text-white">{x.originalSmellsRemoved}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {cmp && (
        <div id="baseline-comparison" className="space-y-1">
          <div className="font-semibold text-white">Method vs baselines ({cmp.seeds.length} seed{cmp.seeds.length > 1 ? 's' : ''} per condition)</div>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="text-slate-500">
                <tr>
                  {['Condition', 'Seed', 'Smells removed', 'Files kept', 'Removal rate', 'Break rate', 'Verified', 'Holm p (smells)', 'A12', 'Minutes'].map((h) => (
                    <th key={h} className="text-left px-1.5 py-1 font-semibold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cmp.runs.map((x) => {
                  const m = x.metrics;
                  const st = x.strategy !== 'optimizer' ? holm(x.strategy) : undefined;
                  return (
                    <tr key={`${x.strategy}-${x.seed}`} className={`border-t border-slate-800 ${x.strategy === 'optimizer' ? 'text-emerald-200' : ''}`}>
                      <td className="px-1.5 py-1">{x.strategy === 'optimizer' ? `method (${cmp.algorithm})` : `baseline: ${x.strategy}`}</td>
                      <td className="px-1.5 py-1">{x.seed}</td>
                      <td className="px-1.5 py-1 font-semibold">{x.error ? 'failed' : m?.smellsRemoved}</td>
                      <td className="px-1.5 py-1">{m?.filesChanged ?? '—'}</td>
                      <td className="px-1.5 py-1">{rate(m?.removalRate)}</td>
                      <td className="px-1.5 py-1">{rate(m?.breakRate)}</td>
                      <td className="px-1.5 py-1">{m?.verifiedNoRegression === 1 ? 'yes' : m?.verifiedNoRegression === 0 ? 'no' : '—'}</td>
                      <td className="px-1.5 py-1">{st?.pHolm != null ? st.pHolm.toFixed(3) : '—'}</td>
                      <td className="px-1.5 py-1">{st?.a12VsReference != null ? st.a12VsReference.toFixed(2) : '—'}</td>
                      <td className="px-1.5 py-1">{m ? m.durationMin.toFixed(0) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="text-[10px] text-slate-500">{cmp.note}</div>
        </div>
      )}
      {so.length > 0 && (
        <div className="text-slate-400">
          Measured fix outcomes (risk calibration data): {so.length} attempted, {so.filter((o) => o.removed).length} removed, {so.filter((o) => o.broke).length} broke the build/tests.
        </div>
      )}
      {cc.length > 0 && (
        <div className="text-slate-400">
          Coverage of the changed code: {cov} of {exe} executable changed lines covered by the developer tests ({exe ? pct((100 * cov) / exe) : 'no executable changed lines'});
          per file: {cc.map((c) => `${c.path.split('/').pop()} ${pct(c.changedPct)}`).join(', ')}.
        </div>
      )}
    </div>
  );
};
