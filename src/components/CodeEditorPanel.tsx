import React, { useRef } from 'react';
import { SupportedLanguage, CodeSmell } from '../types';
import { FileCode2, Copy, Check, AlertCircle, Sparkles } from 'lucide-react';

interface CodeEditorPanelProps {
  sourceCode: string;
  setSourceCode: (code: string) => void;
  language: SupportedLanguage;
  smells: CodeSmell[];
  onSelectSmell?: (smell: CodeSmell) => void;
}

export const CodeEditorPanel: React.FC<CodeEditorPanelProps> = ({
  sourceCode,
  setSourceCode,
  language,
  smells,
  onSelectSmell,
}) => {
  const [copied, setCopied] = React.useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const lines = sourceCode.split('\n');

  const handleCopy = () => {
    navigator.clipboard.writeText(sourceCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Map smells by start line
  const smellsByLine: Record<number, CodeSmell[]> = {};
  smells.forEach((s) => {
    if (!smellsByLine[s.lineStart]) {
      smellsByLine[s.lineStart] = [];
    }
    smellsByLine[s.lineStart].push(s);
  });

  return (
    <div id="source-code-editor-panel" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col h-full">
      {/* Top Bar */}
      <div className="px-4 py-2.5 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <FileCode2 className="h-4 w-4 text-indigo-400" />
          <span className="text-xs font-semibold text-slate-200">Source Code ({language})</span>
          <span className="text-[11px] text-slate-400 font-mono">
            {lines.length} lines • {smells.length} smells detected
          </span>
        </div>

        <div className="flex items-center space-x-2">
          <button
            id="btn-copy-original-code"
            onClick={handleCopy}
            className="flex items-center space-x-1 px-2.5 py-1 text-xs text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-750 border border-slate-700 rounded-md transition-colors"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {/* Editor with gutter */}
      <div className="relative flex-1 min-h-[320px] max-h-[500px] flex overflow-hidden font-mono text-xs bg-slate-950">
        {/* Line Numbers Gutter */}
        <div className="w-12 py-3 bg-slate-925 select-none text-slate-600 text-right pr-3 font-mono border-r border-slate-800/80 overflow-hidden shrink-0">
          {lines.map((_, i) => {
            const lineNum = i + 1;
            const lineSmells = smellsByLine[lineNum];
            return (
              <div key={i} className="h-5 flex items-center justify-end relative group leading-5">
                {lineSmells && lineSmells.length > 0 && (
                  <span
                    className="absolute left-1 w-2 h-2 rounded-full bg-rose-500 cursor-pointer animate-pulse"
                    title={lineSmells.map((s) => `${s.name}: ${s.description}`).join(' | ')}
                    onClick={() => onSelectSmell && onSelectSmell(lineSmells[0])}
                  />
                )}
                <span className={lineSmells ? 'text-rose-400 font-bold' : ''}>{lineNum}</span>
              </div>
            );
          })}
        </div>

        {/* Textarea */}
        <div className="flex-1 relative overflow-auto">
          <textarea
            ref={textareaRef}
            id="textarea-source-code"
            value={sourceCode}
            onChange={(e) => setSourceCode(e.target.value)}
            spellCheck={false}
            className="w-full h-full p-3 bg-transparent text-slate-200 font-mono text-xs leading-5 resize-none focus:outline-none focus:ring-0 overflow-y-auto whitespace-pre tab-size-4"
            style={{ minHeight: '100%' }}
          />
        </div>
      </div>

      {/* Footer Smell Markers Bar */}
      {smells.length > 0 && (
        <div className="px-3 py-2 bg-slate-950 border-t border-slate-800/80 flex items-center overflow-x-auto space-x-2 text-[11px]">
          <span className="text-slate-400 font-medium whitespace-nowrap flex items-center gap-1">
            <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
            Detected Smells:
          </span>
          {smells.map((smell, idx) => (
            <button
              key={`${smell.id}-${idx}`}
              onClick={() => onSelectSmell && onSelectSmell(smell)}
              className="inline-flex items-center space-x-1.5 px-2 py-0.5 rounded-full bg-slate-800 hover:bg-slate-750 text-slate-300 border border-slate-700/80 whitespace-nowrap transition-colors"
            >
              <span className={`w-1.5 h-1.5 rounded-full ${
                smell.severity === 'CRITICAL' || smell.severity === 'BLOCKER'
                  ? 'bg-rose-400'
                  : smell.severity === 'MAJOR'
                  ? 'bg-amber-400'
                  : 'bg-indigo-400'
              }`} />
              <span className="font-semibold text-slate-200">{smell.name}</span>
              <span className="text-slate-400 font-mono">L{smell.lineStart}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
