import React, { useEffect, useState } from 'react';
import { TestTube, Play, Download, AlertTriangle, CheckCircle2, XCircle, RefreshCw } from 'lucide-react';
import { Defects4JInfo, Defects4JVerification, QualityAttributesBenchmark, RefactoringResponse, SupportedLanguage } from '../types';
import { benchmarkFromDefects4J, fetchDefects4JInfo, listDefects4JProjects, runDefects4JVerification } from '../lib/defects4jEngine';

interface Defects4JTestRunnerProps {
  currentSourceCode: string;
  currentLanguage: SupportedLanguage;
  refactoredCode?: string;
  refactoringPlan?: RefactoringResponse | null;
  /** Loads a checked-out Defects4J class into the editor so it can be optimised and refactored. */
  onLoadSourceCode?: (code: string, language: SupportedLanguage, origin: string) => void;
}

const fmt = (v: number | null | undefined, d = 1, s = '') => (v === null || v === undefined ? 'n/a' : `${v.toFixed(d)}${s}`);

export const Defects4JTestRunner: React.FC<Defects4JTestRunnerProps> = ({
  currentSourceCode,
  refactoredCode,
  refactoringPlan,
  onLoadSourceCode,
}) => {
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState('Lang');
  const [bugId, setBugId] = useState(1);
  const [version, setVersion] = useState<'b' | 'f'>('f');
  const [info, setInfo] = useState<Defects4JInfo | null>(null);
  const [targetPath, setTargetPath] = useState('');
  const [runCoverage, setRunCoverage] = useState(false);
  const [runMutation, setRunMutation] = useState(false);
  const [busy, setBusy] = useState<'info' | 'verify' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Defects4JVerification | null>(null);
  const [benchmark, setBenchmark] = useState<QualityAttributesBenchmark | null>(null);
  const [toolStatus, setToolStatus] = useState<string>('checking…');

  useEffect(() => {
    listDefects4JProjects().then(setProjects).catch(() => setProjects(['Lang']));
    fetch('/api/tooling/status')
      .then((r) => r.json())
      .then((s) => setToolStatus(s.defects4j?.ok ? `defects4j available via "${s.defects4j.shell}"` : `defects4j NOT available via "${s.defects4j?.shell}" — ${s.defects4j?.output || 'see AGENTS.md'}`))
      .catch(() => setToolStatus('tooling status unavailable'));
  }, []);

  const handleCheckout = async () => {
    setBusy('info');
    setError(null);
    try {
      const i = await fetchDefects4JInfo(project, bugId, version);
      setInfo(i);
      setTargetPath(i.files[0]?.path || '');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleVerify = async () => {
    const code = refactoredCode || '';
    if (!targetPath || !code.trim()) {
      setError('Load a modified class, refactor it, then verify (refactored code is empty).');
      return;
    }
    if (code === currentSourceCode) {
      setError('Refactored code is identical to the original; nothing to verify.');
      return;
    }
    setBusy('verify');
    setError(null);
    try {
      const v = await runDefects4JVerification({ project, bugId, version, files: [{ path: targetPath, content: code }], runCoverage, runMutation });
      setResult(v);
      setBenchmark(
        benchmarkFromDefects4J(v, {
          cyclomaticReductionPct: refactoringPlan?.metrics?.cyclomaticReductionPct ?? null,
          technicalDebtMinutesSaved: refactoringPlan?.metrics?.technicalDebtMinutesSaved ?? null,
        })
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const downloadJson = () => {
    if (!result) return;
    const blob = new Blob([JSON.stringify({ result, benchmark }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `defects4j_${project}-${bugId}${version}_verification.json`;
    a.click();
  };

  return (
    <div id="defects4j-regression-runner-panel" className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4">
      <div className="flex items-center gap-3">
        <div className="p-2 rounded-lg bg-indigo-950/80 border border-indigo-700/50 text-indigo-400">
          <TestTube className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-sm font-bold text-slate-100">Defects4J Regression Verification (real execution)</h3>
          <p className="text-[11px] text-slate-400">{toolStatus}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
        <select value={project} onChange={(e) => setProject(e.target.value)} className="bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-slate-200">
          {projects.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <input type="number" min={1} value={bugId} onChange={(e) => setBugId(Number(e.target.value))} className="bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-slate-200" placeholder="Bug id" />
        <select value={version} onChange={(e) => setVersion(e.target.value as 'b' | 'f')} className="bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-slate-200">
          <option value="f">fixed version (f) — regression check</option>
          <option value="b">buggy version (b)</option>
        </select>
        <button onClick={handleCheckout} disabled={!!busy} className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded px-3 py-1.5 font-semibold text-white flex items-center justify-center gap-1.5">
          {busy === 'info' ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Checkout & list modified classes
        </button>
      </div>

      {info && (
        <div className="text-xs space-y-2 bg-slate-950/60 border border-slate-800 rounded p-3">
          <div className="text-slate-300">
            Modified classes: <span className="font-mono">{info.modifiedClasses.join(', ') || 'none'}</span> · Trigger tests: {info.triggerTests.length}
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <select value={targetPath} onChange={(e) => setTargetPath(e.target.value)} className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono">
              {info.files.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.path}
                </option>
              ))}
            </select>
            {onLoadSourceCode && (
              <button
                onClick={() => {
                  const f = info.files.find((x) => x.path === targetPath);
                  if (f) onLoadSourceCode(f.content, 'Java', `Defects4J ${project}-${bugId}${version}: ${f.path}`);
                }}
                className="bg-slate-700 hover:bg-slate-600 rounded px-2 py-1 text-white"
              >
                Load into editor
              </button>
            )}
          </div>
          <p className="text-slate-500">Then run the pipeline (optimizer + LLM refactoring) and come back to verify the refactored class.</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={runCoverage} onChange={(e) => setRunCoverage(e.target.checked)} /> defects4j coverage
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={runMutation} onChange={(e) => setRunMutation(e.target.checked)} /> defects4j mutation (slow)
        </label>
        <button onClick={handleVerify} disabled={!!busy || !info} className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded px-3 py-1.5 font-semibold text-white flex items-center gap-1.5">
          {busy === 'verify' ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Verify refactored code
        </button>
        {result && (
          <button onClick={downloadJson} className="bg-slate-700 hover:bg-slate-600 rounded px-3 py-1.5 text-white">
            Export JSON
          </button>
        )}
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-800 rounded p-2 flex gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" /> <span className="whitespace-pre-wrap">{error}</span>
        </div>
      )}

      {result && (
        <div className="text-xs space-y-2">
          <div className={`flex items-center gap-2 font-bold ${result.verdict === 'NO_REGRESSIONS' ? 'text-emerald-400' : 'text-rose-400'}`}>
            {result.verdict === 'NO_REGRESSIONS' ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
            {result.verdict} — {result.project}-{result.bugId}{result.version} ({(result.durationMs / 1000).toFixed(0)}s, {result.executedAt})
          </div>
          <table className="w-full text-left text-slate-300">
            <tbody>
              <tr><td>Compiled before / after</td><td>{String(result.compiledBefore)} / {String(result.compiledAfter)}</td></tr>
              <tr><td>Failing tests before / after</td><td>{result.failingBefore.length} / {result.failingAfter.length}</td></tr>
              <tr><td>Regressions (pass → fail)</td><td className="font-mono">{result.regressions.join(', ') || 'none'}</td></tr>
              <tr><td>Fixed (fail → pass)</td><td className="font-mono">{result.fixedTests.join(', ') || 'none'}</td></tr>
              <tr><td>Line coverage before / after</td><td>{fmt(result.coverageBefore?.lineCoveragePct, 1, '%')} / {fmt(result.coverageAfter?.lineCoveragePct, 1, '%')}</td></tr>
              <tr><td>Mutation score before / after</td><td>{fmt(result.mutationBefore?.mutationScorePct, 1, '%')} / {fmt(result.mutationAfter?.mutationScorePct, 1, '%')}</td></tr>
              {benchmark && (
                <tr><td>Precision / Recall / F1 (failing-test union)</td><td>{fmt(benchmark.precision, 3)} / {fmt(benchmark.recall, 3)} / {fmt(benchmark.f1Score, 3)}</td></tr>
              )}
            </tbody>
          </table>
          {result.logTail && <pre className="bg-slate-950 border border-slate-800 rounded p-2 text-[10px] text-slate-400 max-h-40 overflow-auto">{result.logTail}</pre>}
        </div>
      )}
    </div>
  );
};
