import React from 'react';
import { Trophy, Bot } from 'lucide-react';
import { CompileRepairSummary, LlmModelComparison, LlmTokenUsage } from '../types';
import { nm } from '../lib/format';

const tokens = (u: LlmTokenUsage | null | undefined) =>
  u
    ? u.calls
      ? `${u.calls} calls · prompt ≤ ${u.maxPromptTokens.toLocaleString()} · num_ctx ≤ ${u.maxNumCtx.toLocaleString()} / ${u.maxUsableContext.toLocaleString()}` +
        `${u.retries ? ` · ${u.retries} retries` : ''}${u.contextSkips.length ? ` · ${u.contextSkips.length} did not fit` : ''}`
      : `0 calls${u.contextSkips.length ? ` · ${u.contextSkips.length} did not fit ${u.maxUsableContext.toLocaleString()}` : ''}`
    : 'not measured';

/** Same approved fixes refactored by several Ollama models; the best (by the stated, measured criterion) is highlighted. */
export const LlmModelComparisonPanel: React.FC<{ comparison?: LlmModelComparison; tokenUsage?: LlmTokenUsage; compileRepair?: CompileRepairSummary }> = ({
  comparison,
  tokenUsage,
  compileRepair,
}) => {
  if (!comparison) {
    return tokenUsage || compileRepair ? (
      <div className="p-3 border-b border-slate-800 text-[11px] text-slate-300 flex items-start gap-2">
        <Bot className="h-4 w-4 text-cyan-400 shrink-0" />
        <div className="space-y-0.5">
          {tokenUsage && (
            <div>
              Token use ({tokenUsage.model}, trained context {nm(tokenUsage.trainedContext)}): {tokens(tokenUsage)}.
              {tokenUsage.contextSkips.length > 0 && ` Skipped (not truncated): ${tokenUsage.contextSkips.slice(0, 3).join('; ')}`}
            </div>
          )}
          {compileRepair && (
            <div>
              Compile repair: {compileRepair.attemptsUsed}/{compileRepair.maxAttempts} attempts, javac errors {compileRepair.errorsPerCompile.join(' → ') || '—'},{' '}
              {compileRepair.filesRepaired.length} repaired, {compileRepair.filesReverted.length} reverted
              {compileRepair.compiledInTheEnd === null ? ' (no change kept)' : compileRepair.compiledInTheEnd ? ' — kept changes compile.' : ' — still does not compile.'}
            </div>
          )}
        </div>
      </div>
    ) : null;
  }
  return (
    <div id="llm-model-comparison" className="p-4 border-b border-slate-800 space-y-2">
      <div className="flex items-center gap-2 text-sm font-bold text-white">
        <Trophy className="h-4 w-4 text-amber-400" />
        LLM model comparison
        <span className="text-xs font-normal text-slate-400">
          {comparison.bestModel ? (
            <>
              best: <span className="text-amber-300 font-mono">{comparison.bestModel}</span>
            </>
          ) : (
            'no model produced a change that passed verification'
          )}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[11px] text-slate-300">
          <thead className="text-slate-500 text-left">
            <tr>
              {['#', 'Model', 'Verdict', 'Files changed / sent', 'Smells remediated', 'Debt removed (min)', 'Complexity Δ', 'Failing tests after', 'SonarQube smells after', 'Compile repair', 'LLM time', 'Tokens'].map((h) => (
                <th key={h} className="py-1 pr-3 font-medium whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {comparison.entries.map((e) => (
              <tr key={e.model} className={e.isBest ? 'bg-amber-950/40 text-amber-100 font-semibold' : 'border-t border-slate-800/70'}>
                <td className="py-1 pr-3">{e.isBest ? <Trophy className="h-3.5 w-3.5 text-amber-400" /> : e.rank}</td>
                <td className="py-1 pr-3 font-mono whitespace-nowrap">{e.model}</td>
                <td className="py-1 pr-3">{e.verdict ?? (e.filesChanged ? 'not verified' : 'no change')}</td>
                <td className="py-1 pr-3">
                  {e.filesChanged} / {e.filesSent}
                </td>
                <td className="py-1 pr-3">{e.smellsRemediated}</td>
                <td className="py-1 pr-3">{e.debtMinutesRemoved}</td>
                <td className="py-1 pr-3">{e.complexityChangePct}%</td>
                <td className="py-1 pr-3">{nm(e.failingTestsAfter)}</td>
                <td className="py-1 pr-3">{nm(e.sonarCodeSmellsAfter)}</td>
                <td className="py-1 pr-3 whitespace-nowrap">
                  {e.compileRepair
                    ? `${e.compileRepair.attemptsUsed}/${e.compileRepair.maxAttempts} · errors ${e.compileRepair.errorsPerCompile.join('→') || '—'} · ` +
                      `${e.compileRepair.filesReverted.length} reverted`
                    : '—'}
                </td>
                <td className="py-1 pr-3 whitespace-nowrap">{(e.llmDurationMs / 60000).toFixed(1)} min</td>
                <td className="py-1 pr-3 whitespace-nowrap">{tokens(e.tokenUsage)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[10px] text-slate-500">{comparison.criterion}</p>
      {comparison.excluded.length > 0 && (
        <p className="text-[10px] text-slate-500">Not run: {comparison.excluded.map((x) => `${x.model} (${x.reason})`).join('; ')}</p>
      )}
      {comparison.entries.some((e) => e.errors.length) && (
        <details className="text-[10px] text-slate-400">
          <summary className="cursor-pointer">Errors per model</summary>
          {comparison.entries
            .filter((e) => e.errors.length)
            .map((e) => (
              <div key={e.model} className="mt-1">
                <span className="font-mono text-slate-300">{e.model}</span>: {e.errors.slice(0, 5).join(' | ')}
              </div>
            ))}
        </details>
      )}
    </div>
  );
};
