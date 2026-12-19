import React, { useState } from 'react';
import {
  SupportedLanguage,
  RepoScanSummary,
  RepoFileScanResult,
  OptimizerConfig,
  OptimizerAlgorithm,
  ALL_OPTIMIZER_ALGORITHMS,
  LlmProvider,
  OllamaConfig,
} from '../types';
import { DEFAULT_OLLAMA_MODEL, DEFAULT_OPTIMIZER_CONFIG } from '../lib/repoPipelineEngine';
import { RepoPipelineRunner } from './RepoPipelineRunner';
import {
  Github,
  Code2,
  Download,
  CheckCircle,
  AlertCircle,
  RefreshCw,
  ExternalLink,
  FileCode,
  Sparkles,
  ClipboardPaste,
  FolderGit2,
  Search,
  FileText,
  BarChart3,
  Layers,
  ArrowRight,
  ShieldAlert,
  SlidersHorizontal,
  ChevronDown,
  ChevronRight,
  Settings,
  Bot,
  Zap,
  Scale,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  Legend,
} from 'recharts';

interface CodeImporterProps {
  currentLanguage: SupportedLanguage;
  onImportCode: (code: string, language: SupportedLanguage, originInfo: string) => void;
  onClose?: () => void;
  repoScanSummary?: RepoScanSummary | null;
  onScanRepoComplete?: (summary: RepoScanSummary) => void;
  initialOptimizerConfig?: OptimizerConfig;
  onUpdateOptimizerConfig?: (config: OptimizerConfig) => void;
  initialLlmProvider?: LlmProvider;
  initialOllamaConfig?: OllamaConfig;
}

export const CodeImporter: React.FC<CodeImporterProps> = ({
  currentLanguage,
  onImportCode,
  onClose,
  repoScanSummary: externalRepoScan,
  onScanRepoComplete,
  initialOptimizerConfig,
  onUpdateOptimizerConfig,
  initialLlmProvider,
  initialOllamaConfig,
}) => {
  const [importMode, setImportMode] = useState<'github_file' | 'github_repo' | 'codeblock'>('github_repo');

  // GitHub File URL State
  const [githubUrl, setGithubUrl] = useState<string>('');
  const [githubToken, setGithubToken] = useState<string>('');
  const [isFetchingGithub, setIsFetchingGithub] = useState<boolean>(false);
  const [githubError, setGithubError] = useState<string | null>(null);
  const [githubSuccessInfo, setGithubSuccessInfo] = useState<{
    fileName: string;
    language: SupportedLanguage;
    lines: number;
  } | null>(null);

  // GitHub Repo Scan State
  const [repoUrl, setRepoUrl] = useState<string>('https://github.com/apache/commons-lang');
  const [repoBranch, setRepoBranch] = useState<string>('main');
  const [repoPathPrefix, setRepoPathPrefix] = useState<string>('');
  const [repoLanguageFilter, setRepoLanguageFilter] = useState<'all' | 'java' | 'python' | 'typescript' | 'javascript'>('all');
  const [maxFilesToScan, setMaxFilesToScan] = useState<number>(0); // 0 = Whole Repo (All Files)
  const [isScanningRepo, setIsScanningRepo] = useState<boolean>(false);
  const [repoScanResult, setRepoScanResult] = useState<RepoScanSummary | null>(externalRepoScan || null);
  const [repoFilterQuery, setRepoFilterQuery] = useState<string>('');
  const [loadingFileIndex, setLoadingFileIndex] = useState<number | null>(null);
  const [repoViewMode, setRepoViewMode] = useState<'overview' | 'pipeline'>('overview');
  const [autoStartPipeline, setAutoStartPipeline] = useState<boolean>(true);
  const [isPreScanConfigOpen, setIsPreScanConfigOpen] = useState<boolean>(false);

  // Pre-scan Optimizer & LLM Hyperparameters
  const [preScanOptimizerConfig, setPreScanOptimizerConfig] = useState<OptimizerConfig>(
    initialOptimizerConfig ? { ...DEFAULT_OPTIMIZER_CONFIG, ...initialOptimizerConfig } : DEFAULT_OPTIMIZER_CONFIG
  );
  const [preScanLlmProvider, setPreScanLlmProvider] = useState<LlmProvider>(initialLlmProvider || 'ollama');
  const [preScanOllamaConfig, setPreScanOllamaConfig] = useState<OllamaConfig>(
    initialOllamaConfig || {
      baseUrl: 'http://localhost:11434',
      model: DEFAULT_OLLAMA_MODEL,
      temperature: 0.2,
    }
  );

  // Raw Code Block State
  const [rawCode, setRawCode] = useState<string>('');
  const [selectedLanguage, setSelectedLanguage] = useState<SupportedLanguage>(currentLanguage);
  const [codeBlockOrigin, setCodeBlockOrigin] = useState<string>('Custom Code Block');

  // Presets for single files
  const FILE_PRESETS = [
    {
      label: 'Apache Commons-Lang (Defects4J Lang-1)',
      url: 'https://raw.githubusercontent.com/apache/commons-lang/master/src/main/java/org/apache/commons/lang3/math/NumberUtils.java',
      lang: 'Java' as SupportedLanguage,
    },
    {
      label: 'Apache Commons-Math (Defects4J Math-5)',
      url: 'https://raw.githubusercontent.com/apache/commons-math/master/commons-math-core/src/main/java/org/apache/commons/math4/core/jdkmath/AccurateMath.java',
      lang: 'Java' as SupportedLanguage,
    },
    {
      label: 'Google Closure Compiler (Closure-14)',
      url: 'https://raw.githubusercontent.com/google/closure-compiler/master/src/com/google/javascript/jscomp/ControlFlowAnalysis.java',
      lang: 'Java' as SupportedLanguage,
    },
    {
      label: 'Requests Session Handler (Python)',
      url: 'https://raw.githubusercontent.com/psf/requests/main/src/requests/sessions.py',
      lang: 'Python' as SupportedLanguage,
    },
    {
      label: 'TypeScript Syntax Parser (TypeScript)',
      url: 'https://raw.githubusercontent.com/microsoft/TypeScript/main/src/compiler/parser.ts',
      lang: 'TypeScript' as SupportedLanguage,
    },
  ];

  // Presets for whole repositories
  const REPO_PRESETS = [
    {
      name: 'Apache Commons-Lang',
      url: 'https://github.com/apache/commons-lang',
      description: 'Canonical Defects4J Java project (org.apache.commons.lang3)',
      lang: 'Java',
    },
    {
      name: 'Apache Commons-Math',
      url: 'https://github.com/apache/commons-math',
      description: 'Defects4J complex arithmetic & mathematical algorithms',
      lang: 'Java',
    },
    {
      name: 'Pallets / Flask',
      url: 'https://github.com/pallets/flask',
      description: 'Python microframework source code modules',
      lang: 'Python',
    },
    {
      name: 'PSF / Requests',
      url: 'https://github.com/psf/requests',
      description: 'HTTP library with auth, sessions, and models',
      lang: 'Python',
    },
  ];

  // Handler: Single File Fetch
  const handleFetchFromGithub = async (urlToFetch?: string) => {
    const targetUrl = (urlToFetch || githubUrl).trim();
    if (!targetUrl) {
      setGithubError('Please provide a valid GitHub URL');
      return;
    }

    setIsFetchingGithub(true);
    setGithubError(null);
    setGithubSuccessInfo(null);

    try {
      const resp = await fetch('/api/github/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: targetUrl,
          githubToken: githubToken.trim() || undefined,
        }),
      });

      const data = await resp.json();

      if (data.isRepoUrl) {
        // User pasted a repo URL into single file input: auto-switch to repo scan!
        setRepoUrl(targetUrl);
        setImportMode('github_repo');
        setGithubError(null);
        handleScanRepository(targetUrl);
        return;
      }

      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to fetch code from GitHub');
      }

      setGithubSuccessInfo({
        fileName: data.fileName,
        language: data.language,
        lines: data.linesCount,
      });

      onImportCode(data.code, data.language, `GitHub: ${data.fileName} (${targetUrl})`);

      if (onClose) {
        setTimeout(onClose, 800);
      }
    } catch (err: any) {
      setGithubError(err.message || 'Network error fetching from GitHub');
    } finally {
      setIsFetchingGithub(false);
    }
  };

  // Handler: Whole Repository Scan
  const handleScanRepository = async (urlOverride?: string) => {
    const targetRepoUrl = (urlOverride || repoUrl).trim();
    if (!targetRepoUrl) {
      setGithubError('Please provide a valid GitHub repository URL');
      return;
    }

    setIsScanningRepo(true);
    setGithubError(null);

    try {
      const resp = await fetch('/api/github/scan-repo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl: targetRepoUrl,
          branch: repoBranch.trim() || undefined,
          pathPrefix: repoPathPrefix.trim() || undefined,
          languageFilter: repoLanguageFilter !== 'all' ? repoLanguageFilter : undefined,
          githubToken: githubToken.trim() || undefined,
          maxFiles: maxFilesToScan,
          thresholds: {
            maxMethodLines: preScanOptimizerConfig.maxMethodLines,
            maxParams: preScanOptimizerConfig.maxParamsAllowed,
            maxComplexity: preScanOptimizerConfig.maxComplexityAllowed,
          },
        }),
      });

      const data = await resp.json();

      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to scan repository from GitHub');
      }

      setRepoScanResult(data.summary);
      if (onScanRepoComplete) {
        onScanRepoComplete(data.summary);
      }
      if (onUpdateOptimizerConfig) {
        onUpdateOptimizerConfig(preScanOptimizerConfig);
      }
      if (autoStartPipeline) {
        setRepoViewMode('pipeline');
      }
    } catch (err: any) {
      setGithubError(err.message || 'Network error scanning repository');
    } finally {
      setIsScanningRepo(false);
    }
  };

  // Handler: Load specific file from repo into workspace
  const handleLoadRepoFile = async (file: RepoFileScanResult, index: number) => {
    setLoadingFileIndex(index);
    try {
      const resp = await fetch(file.rawUrl);
      if (!resp.ok) {
        throw new Error(`Failed to load file content (${resp.status})`);
      }
      const code = await resp.text();
      onImportCode(code, file.language, `GitHub Repo: ${file.path}`);
      setGithubSuccessInfo({
        fileName: file.fileName,
        language: file.language,
        lines: file.lines,
      });
      if (onClose) {
        setTimeout(onClose, 800);
      }
    } catch (err: any) {
      setGithubError(err.message || 'Failed to load file content');
    } finally {
      setLoadingFileIndex(null);
    }
  };

  // Handler: Load Raw Code Block
  const handleLoadRawCode = () => {
    if (!rawCode.trim()) {
      setGithubError('Code block cannot be empty');
      return;
    }

    onImportCode(rawCode, selectedLanguage, codeBlockOrigin.trim() || 'Custom Raw Snippet');

    if (onClose) {
      onClose();
    }
  };

  // Filtered files in repo view
  const filteredRepoFiles = repoScanResult?.files.filter((f) => {
    if (!repoFilterQuery.trim()) return true;
    const q = repoFilterQuery.toLowerCase();
    return f.fileName.toLowerCase().includes(q) || f.path.toLowerCase().includes(q) || f.language.toLowerCase().includes(q);
  }) || [];

  return (
    <div id="code-importer-component" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-lg">
      {/* Header */}
      <div className="px-5 py-4 bg-slate-850 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-lg bg-indigo-950/80 border border-indigo-700/50 text-indigo-400">
            <Github className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              Import Source Code into MetaRefactor
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                Single File or Full Repo Scan
              </span>
            </h3>
            <p className="text-xs text-slate-400">
              Scan an entire repository or import a single file from any public or private GitHub URL
            </p>
          </div>
        </div>

        {/* Mode Selector */}
        <div className="flex items-center p-1 bg-slate-950 rounded-lg border border-slate-800 text-xs font-semibold">
          <button
            id="tab-import-repo"
            onClick={() => setImportMode('github_repo')}
            className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 transition-all ${
              importMode === 'github_repo'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FolderGit2 className="h-3.5 w-3.5" />
            <span>Whole Repo Scan</span>
          </button>
          <button
            id="tab-import-single-file"
            onClick={() => setImportMode('github_file')}
            className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 transition-all ${
              importMode === 'github_file'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FileCode className="h-3.5 w-3.5" />
            <span>Single File</span>
          </button>
          <button
            id="tab-import-codeblock"
            onClick={() => setImportMode('codeblock')}
            className={`px-3 py-1.5 rounded-md flex items-center gap-1.5 transition-all ${
              importMode === 'codeblock'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>Raw Code Block</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-5 space-y-5">
        {/* SUB-MODE 1: Whole Repo Scan */}
        {importMode === 'github_repo' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="input-repo-url" className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                <span>GitHub Repository URL:</span>
                <span className="text-[11px] text-slate-500 font-normal">
                  Scans file tree and detects heuristic smells (run SonarQube separately for real Sonar issues)
                </span>
              </label>
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <div className="relative flex-1">
                  <FolderGit2 className="h-4 w-4 text-indigo-400 absolute left-3 top-2.5" />
                  <input
                    id="input-repo-url"
                    type="url"
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    placeholder="https://github.com/apache/commons-lang"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-9 pr-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 placeholder:text-slate-600"
                  />
                </div>

                <div className="flex items-center space-x-2">
                  <select
                    id="select-max-files"
                    value={maxFilesToScan}
                    onChange={(e) => setMaxFilesToScan(Number(e.target.value))}
                    className="bg-slate-950 border border-slate-700 text-slate-300 rounded-lg px-2.5 py-2 text-xs font-medium"
                    title="Number of representative source files to analyze"
                  >
                    <option value={0}>Whole Repo (All Files)</option>
                    <option value={15}>15 files (Fast)</option>
                    <option value={30}>30 files (Standard)</option>
                    <option value={60}>60 files (Deep)</option>
                  </select>

                  <button
                    id="btn-scan-repo"
                    onClick={() => handleScanRepository()}
                    disabled={isScanningRepo || !repoUrl.trim()}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm whitespace-nowrap"
                  >
                    {isScanningRepo ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        <span>Scanning Repo...</span>
                      </>
                    ) : (
                      <>
                        <Search className="h-3.5 w-3.5" />
                        <span>Scan Whole Repo</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Quick Repo Presets */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-400 block">
                Popular Benchmark Repositories (1-Click Instant Scan):
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {REPO_PRESETS.map((preset, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setRepoUrl(preset.url);
                      handleScanRepository(preset.url);
                    }}
                    className="p-2.5 bg-slate-950/70 hover:bg-slate-800 border border-slate-800 hover:border-slate-700 rounded-lg text-left transition-all group"
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-200 group-hover:text-cyan-400">
                      <span>{preset.name}</span>
                      <span className="text-[10px] font-mono text-slate-500">{preset.lang}</span>
                    </div>
                    <p className="text-[10px] text-slate-400 mt-1 line-clamp-1">{preset.description}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* PRE-SCAN CONFIGURATION ACCORDION: Configure everything before scanning */}
            <div className="border border-slate-800 bg-slate-950/90 rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => setIsPreScanConfigOpen((prev) => !prev)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-slate-900/60 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-indigo-400" />
                  <span className="text-xs font-bold text-slate-200">
                    Pre-Scan Pipeline & Optimizer Configuration
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-950 text-indigo-300 border border-indigo-800 font-mono">
                    {preScanOptimizerConfig.algorithm.replace('OPTUNA_', '').replace('_LOCAL_SEARCH', '')} • {preScanOptimizerConfig.nTrials} Trials • λ_risk={preScanOptimizerConfig.riskToleranceWeight}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <span className="text-[11px]">{isPreScanConfigOpen ? 'Hide' : 'Configure parameters before scan'}</span>
                  {isPreScanConfigOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                </div>
              </button>

              {isPreScanConfigOpen && (
                <div className="p-4 border-t border-slate-800/80 space-y-4 bg-slate-900/40">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {/* Branch */}
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-300">Target Git Branch:</label>
                      <input
                        type="text"
                        value={repoBranch}
                        onChange={(e) => setRepoBranch(e.target.value)}
                        placeholder="main or master"
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>

                    {/* Subfolder / Path Prefix */}
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-300">Subfolder / Path Prefix:</label>
                      <input
                        type="text"
                        value={repoPathPrefix}
                        onChange={(e) => setRepoPathPrefix(e.target.value)}
                        placeholder="e.g. src/main/java (Optional)"
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>

                    {/* Language Filter */}
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-300">Filter Language:</label>
                      <select
                        value={repoLanguageFilter}
                        onChange={(e) => setRepoLanguageFilter(e.target.value as any)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                      >
                        <option value="all">All Supported (.java, .py, .ts, .js)</option>
                        <option value="java">Java only (.java)</option>
                        <option value="python">Python only (.py)</option>
                        <option value="typescript">TypeScript only (.ts, .tsx)</option>
                        <option value="javascript">JavaScript only (.js, .jsx)</option>
                      </select>
                    </div>

                    {/* GitHub Token */}
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-300">GitHub Access Token:</label>
                      <input
                        type="password"
                        value={githubToken}
                        onChange={(e) => setGithubToken(e.target.value)}
                        placeholder="ghp_xxxx (Optional for private repos)"
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>

                  {/* Multi-Objective Optimizer Parameters */}
                  <div className="pt-2 border-t border-slate-800/60 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                        <Scale className="h-3.5 w-3.5 text-cyan-400" />
                        <span>Multi-Objective Optimizer Hyperparameters:</span>
                      </span>
                      <span className="text-[10px] text-slate-400">Controls Pareto frontier exploration</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      {/* Target Algorithm */}
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-300 font-semibold flex items-center justify-between">
                          <span>Primary Algorithm:</span>
                          <span className="text-[10px] text-cyan-400 font-mono">12 Optimizers Available</span>
                        </label>
                        <select
                          id="importer-primary-algorithm-select"
                          value={preScanOptimizerConfig.algorithm}
                          onChange={(e) =>
                            setPreScanOptimizerConfig((prev) => ({
                              ...prev,
                              algorithm: e.target.value as OptimizerAlgorithm,
                            }))
                          }
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500 font-medium"
                        >
                          <optgroup label="Proposed hybrid (custom)">
                            {ALL_OPTIMIZER_ALGORITHMS.filter((a) => a.category === 'Proposed Hybrid').map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Quantum-inspired (custom)">
                            {ALL_OPTIMIZER_ALGORITHMS.filter((a) => a.category === 'Quantum-Inspired').map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Cyclic coordinate (custom)">
                            {ALL_OPTIMIZER_ALGORITHMS.filter((a) => a.category === 'Circular & Coordinate').map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Hybrids (library + custom)">
                            {ALL_OPTIMIZER_ALGORITHMS.filter((a) => a.category === 'Hybrid Metaheuristics').map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Standard Optimizers & Baselines">
                            {ALL_OPTIMIZER_ALGORITHMS.filter((a) => a.category === 'Standard Optimizers').map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </div>

                      {/* Number of Trials */}
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-300">Optimization Trials (N):</label>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          step={5}
                          value={preScanOptimizerConfig.nTrials}
                          onChange={(e) =>
                            setPreScanOptimizerConfig((prev) => ({
                              ...prev,
                              nTrials: Math.max(10, Math.min(100, Number(e.target.value))),
                            }))
                          }
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>

                      {/* Risk Tolerance Weight */}
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-300">Risk Weight (λ_risk):</label>
                        <input
                          type="number"
                          min={0.2}
                          max={3.0}
                          step={0.1}
                          value={preScanOptimizerConfig.riskToleranceWeight}
                          onChange={(e) =>
                            setPreScanOptimizerConfig((prev) => ({
                              ...prev,
                              riskToleranceWeight: Math.max(0.1, Number(e.target.value)),
                            }))
                          }
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>

                      {/* Debt Priority Weight */}
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-300">Debt Priority Weight (λ_debt):</label>
                        <input
                          type="number"
                          min={0.2}
                          max={3.0}
                          step={0.1}
                          value={preScanOptimizerConfig.debtPriorityWeight}
                          onChange={(e) =>
                            setPreScanOptimizerConfig((prev) => ({
                              ...prev,
                              debtPriorityWeight: Math.max(0.1, Number(e.target.value)),
                            }))
                          }
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Smell Thresholds & AI Backend */}
                  <div className="pt-2 border-t border-slate-800/60 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-300">Max Method Lines (LOC):</label>
                      <input
                        type="number"
                        min={5}
                        max={50}
                        value={preScanOptimizerConfig.maxMethodLines}
                        onChange={(e) =>
                          setPreScanOptimizerConfig((prev) => ({
                            ...prev,
                            maxMethodLines: Number(e.target.value),
                          }))
                        }
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-300">Max Parameters Allowed:</label>
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={preScanOptimizerConfig.maxParamsAllowed}
                        onChange={(e) =>
                          setPreScanOptimizerConfig((prev) => ({
                            ...prev,
                            maxParamsAllowed: Number(e.target.value),
                          }))
                        }
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-300">AI Refactoring Provider:</label>
                      <select
                        value={preScanLlmProvider}
                        onChange={(e) => setPreScanLlmProvider(e.target.value as LlmProvider)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                      >
                        <option value="ollama">Ollama (Local Offline LLM)</option>
                        <option value="gemini">Gemini 2.5 Flash (Cloud API)</option>
                        <option value="heuristic">Deterministic AST Engine (No LLM)</option>
                      </select>
                    </div>

                    <div className="flex items-end pb-1">
                      <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={autoStartPipeline}
                          onChange={(e) => setAutoStartPipeline(e.target.checked)}
                          className="rounded border-slate-700 bg-slate-950 text-indigo-600 focus:ring-indigo-500 h-4 w-4"
                        />
                        <span>Auto-start pipeline on scan</span>
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Repository Scan Result Dashboard */}
            {repoScanResult && (
              <div className="space-y-4 pt-3 border-t border-slate-800">
                {/* View Switcher: Overview vs Whole Pipeline */}
                <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-950 p-2 rounded-xl border border-slate-800">
                  <div className="flex items-center space-x-2">
                    <button
                      id="btn-repo-mode-overview"
                      onClick={() => setRepoViewMode('overview')}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all ${
                        repoViewMode === 'overview'
                          ? 'bg-slate-800 text-white shadow-sm'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <BarChart3 className="h-3.5 w-3.5 text-cyan-400" />
                      <span>Repository Overview & Files</span>
                    </button>

                    <button
                      id="btn-repo-mode-pipeline"
                      onClick={() => setRepoViewMode('pipeline')}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all ${
                        repoViewMode === 'pipeline'
                          ? 'bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow-md shadow-indigo-600/30'
                          : 'text-indigo-400 hover:text-indigo-300 hover:bg-slate-900'
                      }`}
                    >
                      <Sparkles className="h-3.5 w-3.5 text-cyan-300" />
                      <span>⚡ Run Whole Pipeline on Repository</span>
                    </button>
                  </div>

                  <div className="flex items-center space-x-2 text-xs font-mono">
                    <span className="text-slate-400 text-[11px]">
                      {repoScanResult.totalFilesScanned} files • {repoScanResult.totalSmells} smells • {Math.round(repoScanResult.totalDebtMinutes / 60)}h debt
                    </span>
                  </div>
                </div>

                {/* MODE 1: Whole Pipeline Runner */}
                {repoViewMode === 'pipeline' ? (
                  <RepoPipelineRunner
                    summary={repoScanResult}
                    autoStart={autoStartPipeline}
                    initialOptimizerConfig={preScanOptimizerConfig}
                    initialLlmProvider={preScanLlmProvider}
                    initialOllamaConfig={preScanOllamaConfig}
                    onLoadFileToWorkspace={(code, lang, origin) => {
                      onImportCode(code, lang, origin);
                      if (onClose) onClose();
                    }}
                  />
                ) : (
                  <>
                    {/* Repo Overview Bar */}
                    <div className="p-4 bg-slate-950 rounded-xl border border-slate-800 flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <div className="flex items-center space-x-2">
                          <h4 className="text-sm font-bold text-white flex items-center gap-2">
                            <span>{repoScanResult.repoOwner} / {repoScanResult.repoName}</span>
                            <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                              branch: {repoScanResult.branch}
                            </span>
                          </h4>
                        </div>
                        <p className="text-xs text-slate-400 mt-0.5">
                          Found {repoScanResult.totalFilesFound} blobs • Scanned {repoScanResult.totalFilesScanned} source code files ({repoScanResult.totalLinesOfCode.toLocaleString()} LOC)
                        </p>
                      </div>

                      <div className="flex items-center flex-wrap gap-4 text-xs font-mono">
                        <div className="text-right">
                          <span className="text-slate-400 text-[10px] block">Heuristic Smells Detected</span>
                          <span className="text-base font-bold text-rose-400">{repoScanResult.totalSmells}</span>
                        </div>
                        <div className="text-right">
                          <span className="text-slate-400 text-[10px] block">Estimated Remediation Effort</span>
                          <span className="text-base font-bold text-amber-400">{Math.round(repoScanResult.totalDebtMinutes / 60)}h {repoScanResult.totalDebtMinutes % 60}m</span>
                        </div>
                        <div className="text-right">
                          <span className="text-slate-400 text-[10px] block">Source</span>
                          <span className="text-xs font-bold text-slate-300">regex/AST heuristics (not SonarQube)</span>
                        </div>

                        <button
                          id="btn-cta-run-repo-pipeline"
                          onClick={() => {
                            setAutoStartPipeline(true);
                            setRepoViewMode('pipeline');
                          }}
                          className="px-3.5 py-2 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-md shadow-indigo-600/30 transition-all ml-2 cursor-pointer"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-cyan-300" />
                          <span>Run Whole Pipeline (All Optimizers)</span>
                        </button>
                      </div>
                    </div>

                    {/* Graphs: Smells by File and Smell Types Breakdown */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {/* Chart 1: Smells per Top File */}
                      <div className="p-3.5 bg-slate-950 rounded-xl border border-slate-800">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-xs font-bold text-slate-200">Smells by Top Files</span>
                          <span className="text-[10px] text-slate-400 font-mono">Ranked by count</span>
                        </div>
                        <div className="h-44 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart
                              data={repoScanResult.topSmellyFiles.slice(0, 6)}
                              margin={{ top: 5, right: 10, left: -20, bottom: 20 }}
                            >
                              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                              <XAxis
                                dataKey="fileName"
                                stroke="#64748b"
                                fontSize={10}
                                interval={0}
                                angle={-20}
                                textAnchor="end"
                              />
                              <YAxis stroke="#64748b" fontSize={10} />
                              <Tooltip
                                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '6px', fontSize: '11px' }}
                              />
                              <Bar dataKey="smellsCount" name="Smells" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      </div>

                      {/* Chart 2: Smell Type Distribution */}
                      <div className="p-3.5 bg-slate-950 rounded-xl border border-slate-800">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-xs font-bold text-slate-200">Smell Distribution Across Repository</span>
                          <span className="text-[10px] text-slate-400 font-mono">Heuristic rules</span>
                        </div>
                        <div className="h-44 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart
                              data={repoScanResult.smellDistribution}
                              margin={{ top: 5, right: 10, left: -20, bottom: 20 }}
                            >
                              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                              <XAxis
                                dataKey="rule"
                                stroke="#64748b"
                                fontSize={10}
                                interval={0}
                                angle={-20}
                                textAnchor="end"
                              />
                              <YAxis stroke="#64748b" fontSize={10} />
                              <Tooltip
                                contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '6px', fontSize: '11px' }}
                              />
                              <Bar dataKey="count" name="Violations" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    </div>

                    {/* Scanned Files List & Loader */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-300">
                          Scanned Repository Files ({filteredRepoFiles.length})
                        </span>
                        <input
                          type="text"
                          placeholder="Filter file by name or language..."
                          value={repoFilterQuery}
                          onChange={(e) => setRepoFilterQuery(e.target.value)}
                          className="bg-slate-950 border border-slate-800 text-xs px-2.5 py-1 rounded text-slate-200 placeholder:text-slate-600 focus:outline-none focus:ring-1 focus:ring-indigo-500 w-64"
                        />
                      </div>

                      <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-lg overflow-hidden bg-slate-950 max-h-64 overflow-y-auto">
                        {filteredRepoFiles.map((file, idx) => (
                          <div
                            key={idx}
                            className="p-2.5 flex items-center justify-between hover:bg-slate-900/60 transition-colors text-xs"
                          >
                            <div className="flex items-center space-x-3 overflow-hidden">
                              <FileCode className="h-4 w-4 text-indigo-400 shrink-0" />
                              <div className="truncate">
                                <div className="font-mono text-slate-200 font-semibold truncate">
                                  {file.fileName}
                                </div>
                                <div className="text-[10px] text-slate-500 truncate font-mono">
                                  {file.path}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center space-x-4 shrink-0 font-mono text-[11px]">
                              <span className="text-slate-400">{file.lines} LOC</span>
                              <span className="text-cyan-400">Cplx: {file.complexity}</span>
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                file.smellsCount > 0
                                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                                  : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              }`}>
                                {file.smellsCount} smells ({file.debtMinutes}m)
                              </span>

                              <button
                                id={`btn-load-file-${idx}`}
                                onClick={() => handleLoadRepoFile(file, idx)}
                                disabled={loadingFileIndex === idx}
                                className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded text-[11px] font-bold flex items-center gap-1 transition-all"
                                title="Load this file into the Refactoring Studio & Knowledge Graph"
                              >
                                {loadingFileIndex === idx ? (
                                  <RefreshCw className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ArrowRight className="h-3 w-3" />
                                )}
                                <span>Load into Studio</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* SUB-MODE 2: Single File Fetch */}
        {importMode === 'github_file' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="input-github-url" className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                <span>GitHub File or Raw URL:</span>
                <span className="text-[11px] text-slate-500 font-normal">
                  Supports github.com/.../blob/..., raw.githubusercontent.com, and Gists
                </span>
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Github className="h-4 w-4 text-slate-500 absolute left-3 top-2.5" />
                  <input
                    id="input-github-url"
                    type="url"
                    value={githubUrl}
                    onChange={(e) => setGithubUrl(e.target.value)}
                    placeholder="https://github.com/apache/commons-lang/blob/master/src/main/java/org/apache/commons/lang3/math/NumberUtils.java"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-9 pr-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 placeholder:text-slate-600"
                  />
                </div>
                <button
                  id="btn-fetch-github"
                  onClick={() => handleFetchFromGithub()}
                  disabled={isFetchingGithub || !githubUrl.trim()}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm"
                >
                  {isFetchingGithub ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      <span>Fetching...</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" />
                      <span>Import File</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Presets Chips */}
            <div className="space-y-2 pt-1 border-t border-slate-800/80">
              <span className="text-[11px] font-semibold text-slate-400 block">
                Quick Single-File Preset Benchmarks (Defects4J & Open Source):
              </span>
              <div className="flex flex-wrap gap-2">
                {FILE_PRESETS.map((preset, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setGithubUrl(preset.url);
                      handleFetchFromGithub(preset.url);
                    }}
                    className="px-2.5 py-1 bg-slate-800/90 hover:bg-slate-750 border border-slate-700 rounded-md text-[11px] font-medium text-slate-300 hover:text-white flex items-center gap-1.5 transition-all"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                    <span>{preset.label}</span>
                    <span className="text-[9px] text-slate-500">({preset.lang})</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* SUB-MODE 3: Raw Code Block */}
        {importMode === 'codeblock' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center space-x-2">
                <span className="text-xs font-semibold text-slate-300">Target Language:</span>
                <select
                  id="select-codeblock-language"
                  value={selectedLanguage}
                  onChange={(e) => setSelectedLanguage(e.target.value as SupportedLanguage)}
                  className="bg-slate-950 border border-slate-700 text-slate-200 rounded-md px-2.5 py-1 text-xs font-medium focus:ring-1 focus:ring-indigo-500"
                >
                  <option value="Python">Python</option>
                  <option value="Java">Java</option>
                  <option value="JavaScript">JavaScript</option>
                  <option value="TypeScript">TypeScript</option>
                </select>
              </div>

              <div className="flex items-center space-x-2">
                <label htmlFor="input-origin-label" className="text-[11px] text-slate-400">Origin Label:</label>
                <input
                  id="input-origin-label"
                  type="text"
                  value={codeBlockOrigin}
                  onChange={(e) => setCodeBlockOrigin(e.target.value)}
                  placeholder="e.g. OrderProcessingModule.py"
                  className="bg-slate-950 border border-slate-800 text-slate-300 rounded px-2 py-0.5 text-xs font-mono w-44"
                />
              </div>
            </div>

            {/* Textarea for code */}
            <div className="space-y-1">
              <textarea
                id="textarea-raw-code"
                value={rawCode}
                onChange={(e) => setRawCode(e.target.value)}
                rows={10}
                placeholder={`Paste your ${selectedLanguage} code here... No mock data will be used. AST smell detector will inspect this snippet directly.`}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 font-mono text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500 placeholder:text-slate-600"
                spellCheck={false}
              />

              <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono">
                <span>{rawCode.split('\n').length} Lines | {rawCode.length} Characters</span>
                <span>Language: {selectedLanguage}</span>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                id="btn-load-codeblock"
                onClick={handleLoadRawCode}
                disabled={!rawCode.trim()}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span>Load Snippet into Refactoring Engine</span>
              </button>
            </div>
          </div>
        )}

        {/* GitHub Token (Optional for all GitHub modes) */}
        {(importMode === 'github_file' || importMode === 'github_repo') && (
          <div className="space-y-1 pt-2 border-t border-slate-800/60">
            <label htmlFor="input-github-token" className="text-[11px] font-medium text-slate-400 block">
              GitHub Personal Access Token (Optional - for private repos or rate limit avoidance):
            </label>
            <input
              id="input-github-token"
              type="password"
              value={githubToken}
              onChange={(e) => setGithubToken(e.target.value)}
              placeholder="ghp_xxxxxxxxxxxxxxxxxxxx (Optional)"
              className="w-full bg-slate-950/70 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-300 focus:outline-none focus:ring-1 focus:ring-indigo-500 placeholder:text-slate-600"
            />
          </div>
        )}

        {/* Status Messages */}
        {githubError && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-800/60 text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{githubError}</span>
          </div>
        )}

        {githubSuccessInfo && (
          <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-emerald-300 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>
                Successfully imported <strong>{githubSuccessInfo.fileName}</strong> ({githubSuccessInfo.lines} lines, {githubSuccessInfo.language})
              </span>
            </div>
            <span className="text-[11px] text-emerald-400 font-semibold">Loaded into Workspace</span>
          </div>
        )}
      </div>
    </div>
  );
};
