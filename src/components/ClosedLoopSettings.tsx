import React, { useEffect, useState } from 'react';
import { Repeat } from 'lucide-react';
import { LearnedRiskModel } from '../types';
import { LoopSettings, SELECTION_OPTIONS } from '../lib/runModes';

/** Import GitHub setup: fix selection (method or baseline), closed-loop rounds and the risk model. */
export const ClosedLoopSettings: React.FC<{
  value: LoopSettings;
  defaultRounds: number;
  /** Run type's baseline defaults (Quick / Full: all three; Smoke: none). */
  defaultCompare: boolean;
  conditionSeeds: number;
  disabled?: boolean;
  onChange: (value: LoopSettings) => void;
  onRiskModelLoaded: (model: LearnedRiskModel | null) => void;
}> = ({ value, defaultRounds, defaultCompare, conditionSeeds, disabled, onChange, onRiskModelLoaded }) => {
  const [riskModel, setRiskModel] = useState<LearnedRiskModel | null>(null);
  useEffect(() => {
    fetch('/api/risk-model')
      .then((r) => r.json())
      .then((d) => {
        setRiskModel(d.model ?? null);
        onRiskModelLoaded(d.model ?? null);
      })
      .catch(() => onRiskModelLoaded(null));
  }, []);
  const rounds = value.rounds ?? defaultRounds;
  const hint = SELECTION_OPTIONS.find((o) => o.value === value.selection)?.hint;
  const compare = (value.compareBaselines ?? defaultCompare) && value.selection === 'optimizer';

  return (
    <div id="pipeline-closed-loop" className="flex flex-col gap-1.5 p-2 rounded-xl border border-slate-800 bg-slate-950/70">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-300 flex items-center gap-1">
          <Repeat className="h-3.5 w-3.5 text-emerald-400" /> Fix selection:
        </span>
        <select
          value={value.selection}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, selection: e.target.value as LoopSettings['selection'] })}
          className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-purple-500 font-medium"
        >
          {SELECTION_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="text-xs font-semibold text-slate-300 ml-2">Closed-loop rounds:</span>
        <input
          type="number"
          min={1}
          max={10}
          value={rounds}
          disabled={disabled}
          onChange={(e) => {
            const v = Math.max(1, Math.min(10, Math.floor(Number(e.target.value) || 1)));
            onChange({ ...value, rounds: v === defaultRounds ? null : v });
          }}
          className="w-14 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-purple-500"
        />
        <span className="text-[10px] text-slate-500">{value.rounds == null ? `run-type default ${defaultRounds}` : `run-type default is ${defaultRounds}`}</span>
        <label className={`flex items-center gap-1 text-xs ml-2 ${riskModel ? 'text-slate-300' : 'text-slate-600'}`}>
          <input
            type="checkbox"
            checked={value.useLearnedRisk && !!riskModel}
            disabled={disabled || !riskModel}
            onChange={(e) => onChange({ ...value, useLearnedRisk: e.target.checked })}
          />
          Calibrated risk model
        </label>
        <label className={`flex items-center gap-1 text-xs ml-2 ${value.selection === 'optimizer' ? 'text-slate-300' : 'text-slate-600'}`}>
          <input
            type="checkbox"
            checked={compare}
            disabled={disabled || value.selection !== 'optimizer'}
            onChange={(e) => onChange({ ...value, compareBaselines: e.target.checked === defaultCompare ? null : e.target.checked })}
          />
          Compare with baselines
        </label>
      </div>
      {compare && (
        <span className="text-[10px] text-amber-300">
          After the method, the baselines all smells / random-k / greedy-k run the same closed loop on the same code ({conditionSeeds} seed
          {conditionSeeds > 1 ? 's' : ''} per condition = {4 * conditionSeeds} closed loops, ≈ {4 * conditionSeeds}× the LLM + verification time).{' '}
          {conditionSeeds > 1 ? 'Seed-paired Wilcoxon tests with Holm correction and A12 in the results.' : 'One run per condition: descriptive comparison, no significance test.'}
        </span>
      )}
      <span className="text-[10px] text-slate-400">
        {hint}{' '}
        {rounds > 1
          ? `Up to ${rounds} rounds: each round re-optimises the current code with the measured outcomes of earlier fixes as feedback, verifies the cumulative change and keeps it only if nothing broke. Each round adds an LLM + verification stage.`
          : 'Single pass (no feedback round).'}
      </span>
      <span className="text-[10px] text-slate-500">
        {riskModel
          ? `Calibrated model available: logistic, target "${riskModel.target}", ${riskModel.nSamples} outcomes (${riskModel.nPositive} positive), CV AUC ${riskModel.cvAuc?.toFixed(3) ?? 'n/a'}, fitted ${riskModel.fittedAt}. ${value.useLearnedRisk ? 'Used as the risk input.' : 'Off: the documented risk formula is used.'}`
          : 'Risk input: documented formula (no calibrated model yet; create one from measured outcomes with npx tsx scripts/calibrate_risk.ts).'}
      </span>
    </div>
  );
};
