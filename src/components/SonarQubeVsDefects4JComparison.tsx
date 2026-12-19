import React from 'react';
import { Scale } from 'lucide-react';
import { CodeSmell, SonarQubeIssue, SupportedLanguage } from '../types';

interface SonarQubeVsDefects4JComparisonProps {
  language: SupportedLanguage;
  smells: CodeSmell[];
  sqIssues: SonarQubeIssue[];
  currentSourceCode: string;
  refactoredCode?: string;
}

/** Explains which evidence source produced which finding. Shows only data that was actually obtained. */
export const SonarQubeVsDefects4JComparison: React.FC<SonarQubeVsDefects4JComparisonProps> = ({ smells, sqIssues }) => {
  const heuristic = smells.filter((s) => s.category !== 'SonarQube');
  const sonar = smells.filter((s) => s.category === 'SonarQube');
  return (
    <div id="sonarqube-vs-defects4j-panel" className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4 text-xs">
      <div className="flex items-center gap-3">
        <div className="p-2.5 rounded-xl bg-slate-950 border border-cyan-700/40 text-cyan-400">
          <Scale className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-sm font-bold text-slate-100">Evidence sources in this session</h3>
          <p className="text-slate-400">Static findings decide what to optimise; executed tests decide whether a refactoring is safe.</p>
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg">
          <div className="font-semibold text-amber-300 mb-1">Heuristic AST analyzer ({heuristic.length})</div>
          <p className="text-slate-400 mb-2">Regex-based method/class extraction with configurable thresholds. Rule ids prefixed <code>MR:</code>. Not SonarQube.</p>
          <ul className="max-h-28 overflow-y-auto space-y-0.5 font-mono text-[11px] text-slate-300">
            {heuristic.map((s) => (
              <li key={s.id}>{s.metrics?.ruleId} · {s.affectedNode}</li>
            ))}
          </ul>
        </div>
        <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg">
          <div className="font-semibold text-cyan-300 mb-1">SonarQube server ({sqIssues.length} issues, {sonar.length} mapped)</div>
          <p className="text-slate-400">
            {sqIssues.length
              ? 'Issues fetched from a real SonarQube server.'
              : 'No SonarQube issues loaded. Fetch them from a configured server, or run sonar-scanner via the repository pipeline (before/after).'}
          </p>
        </div>
        <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-lg">
          <div className="font-semibold text-indigo-300 mb-1">Executed tests</div>
          <p className="text-slate-400">
            Behaviour preservation is only claimed after a real run: the Defects4J runner (checkout / compile / test, optional coverage and
            mutation) or the repository’s own test command in the repository pipeline. Nothing is assumed to pass.
          </p>
        </div>
      </div>
    </div>
  );
};
