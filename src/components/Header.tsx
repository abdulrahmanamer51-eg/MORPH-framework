import React from 'react';
import { SupportedLanguage } from '../types';
import { Network, Cpu, Play, Download, Sparkles, ShieldAlert, Code2, RefreshCw, Github, FileSpreadsheet } from 'lucide-react';

interface HeaderProps {
  language: SupportedLanguage;
  onLanguageChange: (lang: SupportedLanguage) => void;
  onLoadPreset: (presetKey: string) => void;
  onRunPipeline: () => void;
  isRunning: boolean;
  onOpenExportModal: () => void;
  onOpenImportModal: () => void;
  onDownloadExcel: () => void;
  onReset: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  language,
  onLanguageChange,
  onLoadPreset,
  onRunPipeline,
  isRunning,
  onOpenExportModal,
  onOpenImportModal,
  onDownloadExcel,
  onReset,
}) => {
  return (
    <header id="app-header" className="bg-slate-900 border-b border-slate-800 sticky top-0 z-30 shadow-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        {/* Brand */}
        <div className="flex items-center space-x-3">
          <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-cyan-600 via-indigo-600 to-violet-600 flex items-center justify-center shadow-md shadow-indigo-950/50">
            <Network className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h1 className="text-lg font-bold text-white tracking-tight flex items-center gap-2">
                MetaRefactor
                <span className="text-xs px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-400 border border-cyan-500/30 font-medium">
                  Optuna MOTPE + Graph RAG
                </span>
              </h1>
            </div>
            <p className="text-xs text-slate-400 hidden sm:block">
              Metaheuristic AST Smell Optimization & SonarQube Integration
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex items-center space-x-2.5">
          {/* GitHub / Code Import Button */}
          <button
            id="btn-header-import-github"
            onClick={onOpenImportModal}
            className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-purple-200 bg-purple-950/70 hover:bg-purple-900/70 border border-purple-700/60 rounded-lg transition-all shadow-sm group"
            title="Scan whole GitHub repository & run multi-file pipeline"
          >
            <Github className="h-3.5 w-3.5 text-purple-400 group-hover:text-purple-300" />
            <span>Import GitHub</span>
            <span className="hidden xl:inline text-[10px] px-1.5 py-0.2 rounded bg-purple-900/80 text-purple-300 font-mono">
              Whole Repo
            </span>
          </button>

          {/* Excel Report Download Button */}
          <button
            id="btn-header-export-excel"
            onClick={onDownloadExcel}
            className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-200 bg-emerald-950/70 hover:bg-emerald-900/70 border border-emerald-800/80 rounded-lg transition-colors shadow-sm"
            title="Export full audit report to Excel (.xlsx) with all quality attributes"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />
            <span className="hidden sm:inline">Export Excel (.xlsx)</span>
          </button>

          {/* Language Selector */}
          <div className="flex items-center bg-slate-800/80 rounded-lg p-1 border border-slate-700 hidden lg:flex">
            {(['Python', 'Java', 'JavaScript', 'TypeScript'] as SupportedLanguage[]).map((lang) => (
              <button
                key={lang}
                id={`lang-select-${lang.toLowerCase()}`}
                onClick={() => onLanguageChange(lang)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all ${
                  language === lang
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
                }`}
              >
                {lang}
              </button>
            ))}
          </div>

          {/* Reset button */}
          <button
            id="btn-reset-workspace"
            onClick={onReset}
            title="Reset code to default"
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors border border-slate-700/60"
          >
            <RefreshCw className="h-4 w-4" />
          </button>

          {/* Python Export Modal */}
          <button
            id="btn-export-python"
            onClick={onOpenExportModal}
            className="flex items-center space-x-1.5 px-2.5 py-1.5 text-xs font-semibold text-cyan-300 bg-cyan-950/60 hover:bg-cyan-900/60 border border-cyan-800/80 rounded-lg transition-colors shadow-sm hidden md:flex"
          >
            <Code2 className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">Optuna .py</span>
          </button>

          {/* Run Pipeline Button */}
          <button
            id="btn-run-full-pipeline"
            onClick={onRunPipeline}
            disabled={isRunning}
            className={`flex items-center space-x-2 px-3.5 py-1.5 text-xs font-semibold text-white rounded-lg shadow-lg transition-all ${
              isRunning
                ? 'bg-indigo-700/60 cursor-not-allowed'
                : 'bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 shadow-indigo-600/25 active:scale-98'
            }`}
          >
            {isRunning ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>Optimizing...</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Run Pipeline</span>
              </>
            )}
          </button>
        </div>
      </div>
    </header>
  );
};

