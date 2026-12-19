import React, { useState } from 'react';
import { GraphRagTriplet } from '../lib/graphEngine';
import { Search, Compass, GitCommit, ArrowRight, ShieldCheck, Sparkles, Filter } from 'lucide-react';

interface GraphRagContextViewerProps {
  contextStrings: string[];
  triplets: GraphRagTriplet[];
}

export const GraphRagContextViewer: React.FC<GraphRagContextViewerProps> = ({
  contextStrings,
  triplets,
}) => {
  const [selectedHop, setSelectedHop] = useState<number | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredContexts = contextStrings.filter((ctx) => {
    if (selectedHop === 1 && !ctx.includes('Hop 1')) return false;
    if (selectedHop === 2 && !ctx.includes('Hop 2')) return false;
    if (selectedHop === 3 && !ctx.includes('Hop 3')) return false;
    if (searchQuery && !ctx.toLowerCase().includes(searchQuery.toLowerCase())) return false;
    return true;
  });

  return (
    <div id="graph-rag-retrieval-panel" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col">
      {/* Header */}
      <div className="px-4 py-2.5 bg-slate-850 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center space-x-2">
          <Compass className="h-4 w-4 text-emerald-400" />
          <span className="text-xs font-semibold text-slate-200">Graph RAG Multi-Hop Retrieval</span>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-mono">
            {contextStrings.length} facts retrieved
          </span>
        </div>

        {/* Filters */}
        <div className="flex items-center space-x-2">
          <div className="flex bg-slate-800 rounded-lg p-0.5 border border-slate-700 text-xs">
            <button
              onClick={() => setSelectedHop('ALL')}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                selectedHop === 'ALL' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              All Hops
            </button>
            <button
              onClick={() => setSelectedHop(1)}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                selectedHop === 1 ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Hop 1 (Smell)
            </button>
            <button
              onClick={() => setSelectedHop(2)}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                selectedHop === 2 ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Hop 2 (Callees)
            </button>
            <button
              onClick={() => setSelectedHop(3)}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                selectedHop === 3 ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Hop 3 (Blast)
            </button>
          </div>
        </div>
      </div>

      {/* Triplet Chips Row */}
      {triplets.length > 0 && (
        <div className="px-4 py-2 bg-slate-950/70 border-b border-slate-800/80 flex items-center overflow-x-auto space-x-2 text-[11px]">
          <span className="text-slate-400 font-medium whitespace-nowrap">Knowledge Triplets:</span>
          {triplets.slice(0, 5).map((triplet, idx) => (
            <div
              key={idx}
              className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-md bg-slate-800 border border-slate-700/80 text-[11px] whitespace-nowrap"
            >
              <span className="font-mono text-cyan-300">{triplet.subject}</span>
              <span className="text-indigo-400 font-bold text-[10px]">--[{triplet.predicate}]--&gt;</span>
              <span className="font-mono text-emerald-300">{triplet.object}</span>
            </div>
          ))}
          {triplets.length > 5 && (
            <span className="text-[10px] text-slate-400">+{triplets.length - 5} more</span>
          )}
        </div>
      )}

      {/* Retrieved Context Cards */}
      <div className="p-3 space-y-2 max-h-[260px] overflow-y-auto bg-slate-950">
        {filteredContexts.length === 0 ? (
          <div className="text-center py-6 text-slate-500 text-xs">
            No Graph RAG context matches the current filter.
          </div>
        ) : (
          filteredContexts.map((ctx, index) => {
            const isHop1 = ctx.includes('Hop 1');
            const isHop2 = ctx.includes('Hop 2');
            const isHop3 = ctx.includes('Hop 3');

            return (
              <div
                key={index}
                className={`p-3 rounded-lg border text-xs leading-relaxed transition-all ${
                  isHop1
                    ? 'bg-rose-950/20 border-rose-800/40 text-rose-200'
                    : isHop2
                    ? 'bg-sky-950/20 border-sky-800/40 text-sky-200'
                    : isHop3
                    ? 'bg-amber-950/20 border-amber-800/40 text-amber-200'
                    : 'bg-slate-800/60 border-slate-700 text-slate-300'
                }`}
              >
                <div className="flex items-start space-x-2">
                  <span className="text-base mt-0.5">🔍</span>
                  <div className="flex-1">
                    <p className="font-mono text-[11.5px]">{ctx}</p>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
