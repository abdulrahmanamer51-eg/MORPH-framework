import React, { useState } from 'react';
import { generatePythonStreamlitWithOptuna } from '../lib/pythonExporter';
import { X, Copy, Check, Download, FileCode, Terminal } from 'lucide-react';

interface PythonExportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const PythonExportModal: React.FC<PythonExportModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const pythonCode = generatePythonStreamlitWithOptuna();

  if (!isOpen) return null;

  const handleCopy = () => {
    navigator.clipboard.writeText(pythonCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    const blob = new Blob([pythonCode], { type: 'text/x-python;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'app_optuna_refactor.py';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2 rounded-xl bg-cyan-950 border border-cyan-800 text-cyan-400">
              <FileCode className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Export Complete Python + Optuna + Streamlit Application</h2>
              <p className="text-xs text-slate-400">
                Ready-to-run Python script featuring Optuna MOTPE, PyMoo NSGA-II, Tree-sitter AST, and SonarQube
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Instructions strip */}
        <div className="px-6 py-3 bg-slate-925 border-b border-slate-800/80 text-xs text-slate-300 flex items-center justify-between gap-4">
          <div className="flex items-center space-x-2 font-mono text-[11px] text-cyan-300">
            <Terminal className="h-3.5 w-3.5" />
            <span>pip install streamlit optuna pymoo networkx matplotlib tree-sitter requests ollama</span>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={handleCopy}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Code'}</span>
            </button>
            <button
              onClick={handleDownload}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-semibold shadow-sm transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download .py</span>
            </button>
          </div>
        </div>

        {/* Code Content */}
        <div className="p-6 bg-slate-950 flex-1 overflow-auto">
          <pre className="font-mono text-xs text-slate-200 leading-relaxed whitespace-pre selection:bg-indigo-900 selection:text-white">
            {pythonCode}
          </pre>
        </div>
      </div>
    </div>
  );
};
