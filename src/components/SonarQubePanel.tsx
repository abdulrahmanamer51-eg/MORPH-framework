import React, { useState } from 'react';
import { SonarQubeIssue } from '../types';
import { ShieldCheck, ShieldAlert, AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, RefreshCw, ExternalLink, Sliders } from 'lucide-react';

interface SonarQubePanelProps {
  useSonarQube: boolean;
  setUseSonarQube: (val: boolean) => void;
  sqUrl: string;
  setSqUrl: (val: string) => void;
  sqProject: string;
  setSqProject: (val: string) => void;
  sqToken: string;
  setSqToken: (val: string) => void;
  sqIssues: SonarQubeIssue[];
  isFetching: boolean;
  onFetchSmells: () => void;
  onLoadProfilePreset: (preset: 'clean_code' | 'high_complexity' | 'security_hotspots') => void;
}

export const SonarQubePanel: React.FC<SonarQubePanelProps> = ({
  useSonarQube,
  setUseSonarQube,
  sqUrl,
  setSqUrl,
  sqProject,
  setSqProject,
  sqToken,
  setSqToken,
  sqIssues,
  isFetching,
  onFetchSmells,
  onLoadProfilePreset,
}) => {
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <div id="sonarqube-integration-panel" className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
      {/* Header bar */}
      <div className="px-4 py-3 bg-slate-850 border-b border-slate-800/80 flex items-center justify-between">
        <div className="flex items-center space-x-3">
          <div className="p-1.5 rounded-lg bg-cyan-950/80 border border-cyan-800/50 text-cyan-400">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="text-xs font-semibold text-slate-200">SonarQube Code Smells Engine</span>
              <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                sqIssues.length > 0
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
              }`}>
                {sqIssues.length} issues mapped
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Correlates AST graph nodes with static analysis & cognitive complexity rules
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-3">
          <label className="flex items-center space-x-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              id="checkbox-enable-sonarqube"
              checked={useSonarQube}
              onChange={(e) => setUseSonarQube(e.target.checked)}
              className="rounded bg-slate-800 border-slate-700 text-indigo-600 focus:ring-0 h-3.5 w-3.5"
            />
            <span className="font-medium">Active</span>
          </label>

          <button
            id="btn-toggle-sq-details"
            onClick={() => setIsExpanded(!isExpanded)}
            className="p-1 text-slate-400 hover:text-white rounded hover:bg-slate-800 transition-colors"
          >
            {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Expanded configuration and presets */}
      {isExpanded && (
        <div className="p-4 space-y-4 bg-slate-900/50 text-xs border-b border-slate-800/60">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 mb-1 font-medium">SonarQube Host URL</label>
              <input
                type="text"
                id="input-sq-url"
                value={sqUrl}
                onChange={(e) => setSqUrl(e.target.value)}
                placeholder="http://localhost:9000"
                className="w-full bg-slate-800/80 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-200 text-xs focus:ring-1 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1 font-medium">Project Key</label>
              <input
                type="text"
                id="input-sq-project"
                value={sqProject}
                onChange={(e) => setSqProject(e.target.value)}
                placeholder="my_codebase"
                className="w-full bg-slate-800/80 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-200 text-xs focus:ring-1 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1 font-medium">Auth Token (Optional)</label>
              <input
                type="password"
                id="input-sq-token"
                value={sqToken}
                onChange={(e) => setSqToken(e.target.value)}
                placeholder="sqp_..."
                className="w-full bg-slate-800/80 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-200 text-xs focus:ring-1 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => onLoadProfilePreset('clean_code')}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-750 text-slate-300 border border-slate-700 transition-colors"
              >
                Clear loaded SonarQube issues
              </button>
              <span className="text-[10px] text-slate-500">Issues are only ever loaded from a real server.</span>
            </div>

            <button
              id="btn-fetch-sonarqube"
              onClick={onFetchSmells}
              disabled={isFetching}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg font-medium transition-colors shadow-sm disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
              <span>{isFetching ? 'Fetching...' : 'Query SonarQube API'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Issues list pill preview */}
      {sqIssues.length > 0 && (
        <div className="p-3 bg-slate-950/40 flex flex-wrap gap-2 items-center">
          <span className="text-[11px] text-slate-400 font-medium mr-1">Active Rules:</span>
          {sqIssues.slice(0, 4).map((issue, idx) => (
            <div
              key={idx}
              className="flex items-center space-x-1.5 px-2 py-1 rounded-md bg-slate-800/90 border border-slate-700/80 text-[11px] text-slate-300"
            >
              <span className={`w-1.5 h-1.5 rounded-full ${
                issue.severity === 'CRITICAL' || issue.severity === 'BLOCKER'
                  ? 'bg-rose-400'
                  : issue.severity === 'MAJOR'
                  ? 'bg-amber-400'
                  : 'bg-cyan-400'
              }`} />
              <span className="font-mono text-cyan-300">{issue.rule.split(':').pop() || issue.key}</span>
              <span className="text-slate-400 truncate max-w-[200px]">{issue.message}</span>
              {issue.debt && <span className="text-amber-400/90 font-mono text-[10px]">+{issue.debt}</span>}
            </div>
          ))}
          {sqIssues.length > 4 && (
            <span className="text-[10px] text-slate-400 font-medium">+{sqIssues.length - 4} more</span>
          )}
        </div>
      )}
    </div>
  );
};
