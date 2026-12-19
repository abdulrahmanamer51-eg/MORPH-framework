import React, { useEffect, useState } from 'react';
import { Bot, RefreshCw, AlertCircle } from 'lucide-react';
import { OllamaModelInfo } from '../types';

export const ALL_MODELS = 'ALL';

interface ModelsResponse {
  connected: boolean;
  error?: string;
  models: OllamaModelInfo[];
  memory?: { totalGB: number; freeGB: number; budgetGB: number; ctxCap: number };
}

/** Models an "ALL" comparison runs (distinct weights that fit the memory budget) and the ones it leaves out, with reasons. */
export function splitForAll(models: OllamaModelInfo[]) {
  const run = models.filter((m) => m.fitsInMemory && !m.duplicateOf).map((m) => m.name);
  const excluded = models
    .filter((m) => !m.fitsInMemory || m.duplicateOf)
    .map((m) => ({ model: m.name, reason: m.duplicateOf ? `same weights as ${m.duplicateOf} (digest ${m.digest.slice(0, 12)})` : m.memoryNote }));
  return { run, excluded };
}

const ctxLabel = (m: OllamaModelInfo) =>
  m.fitsInMemory
    ? `ctx ${m.maxUsableContext.toLocaleString()}${m.trainedContext && m.trainedContext > m.maxUsableContext ? ` of ${m.trainedContext.toLocaleString()}` : ''} tokens`
    : 'too large for RAM';

/** Import GitHub setup: lists the installed Ollama models with their measured token limits; pick one or ALL. */
export const OllamaModelPicker: React.FC<{
  baseUrl: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  onModelsLoaded: (models: OllamaModelInfo[]) => void;
}> = ({ baseUrl, value, disabled, onChange, onModelsLoaded }) => {
  const [data, setData] = useState<ModelsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/ollama/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl }),
      });
      const d: ModelsResponse = await r.json();
      setData(d);
      onModelsLoaded(d.models || []);
      if (d.models?.length && value !== ALL_MODELS && !d.models.some((m) => m.name === value && m.fitsInMemory)) {
        const first = d.models.find((m) => m.fitsInMemory);
        if (first) onChange(first.name);
      }
    } catch (err: any) {
      setData({ connected: false, error: err.message, models: [] });
      onModelsLoaded([]);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, [baseUrl]);

  const models = data?.models || [];
  const { run, excluded } = splitForAll(models);
  const selected = models.find((m) => m.name === value);

  return (
    <div id="pipeline-llm-models" className="flex flex-col gap-1.5 p-2 rounded-xl border border-slate-800 bg-slate-950/70">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-300 flex items-center gap-1">
          <Bot className="h-3.5 w-3.5 text-cyan-400" /> LLM model (Ollama):
        </span>
        <select
          value={value}
          disabled={disabled || !models.length}
          onChange={(e) => onChange(e.target.value)}
          className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-purple-500 font-medium max-w-full"
        >
          {!models.length && <option value={value}>{value}</option>}
          {models.map((m) => (
            <option key={m.name} value={m.name} disabled={!m.fitsInMemory}>
              {m.name} — {m.parameterSize ?? '?'} · {ctxLabel(m)}
              {m.duplicateOf ? ` · same weights as ${m.duplicateOf}` : ''}
            </option>
          ))}
          {run.length > 1 && (
            <option value={ALL_MODELS}>
              ALL — compare {run.length} models on the same fixes, best highlighted
            </option>
          )}
        </select>
        <button
          type="button"
          onClick={load}
          disabled={loading || disabled}
          className="px-2 py-1 rounded-lg border border-slate-700 text-[11px] text-slate-300 hover:text-white hover:border-cyan-500 flex items-center gap-1 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} /> Retrieve models
        </button>
      </div>
      {data && !data.connected && (
        <span className="text-[10px] text-rose-300 flex items-center gap-1">
          <AlertCircle className="h-3 w-3" /> {data.error || 'Ollama not reachable'}
        </span>
      )}
      {value === ALL_MODELS ? (
        <span className="text-[10px] text-slate-400">
          Runs LLM refactoring, verification and the SonarQube after-scan once per model ({run.join(', ')}), one model in memory at a time; the
          optimizer stages run once. Takes about {run.length}× the LLM stage time.
          {excluded.length > 0 && <> Not run: {excluded.map((e) => `${e.model} (${e.reason})`).join('; ')}.</>}
        </span>
      ) : (
        selected && (
          <span className="text-[10px] text-slate-400">
            {selected.family ?? ''} {selected.parameterSize ?? ''} {selected.quantization ?? ''} · {selected.memoryNote}. Each prompt is sized to this
            model's context; anything that cannot fit is skipped and reported, never truncated.
          </span>
        )
      )}
      {data?.memory && (
        <span className="text-[10px] text-slate-500">
          RAM {data.memory.totalGB.toFixed(1)} GB (free {data.memory.freeGB.toFixed(1)} GB), model budget {data.memory.budgetGB.toFixed(1)} GB
          (OLLAMA_MEMORY_BUDGET_GB), context cap {data.memory.ctxCap.toLocaleString()} tokens (OLLAMA_NUM_CTX).
        </span>
      )}
    </div>
  );
};
