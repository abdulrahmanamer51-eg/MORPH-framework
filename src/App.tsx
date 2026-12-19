import React, { useState, useEffect, useCallback } from 'react';
import {
  SupportedLanguage,
  CodeKnowledgeGraph,
  CodeSmell,
  SonarQubeIssue,
  OptimizerConfig,
  OptimizerAlgorithm,
  ALL_OPTIMIZER_ALGORITHMS,
  OptimizationResult,
  RefactoringResponse,
  LlmProvider,
  OllamaConfig,
  OllamaModelInfo,
  LearnedRiskModel,
  RepoScanSummary,
  RepoPipelineResult,
  MultiOptimizerComparison,
} from './types';
import { ALL_MODELS, OllamaModelPicker, splitForAll } from './components/OllamaModelPicker';
import { ClosedLoopSettings } from './components/ClosedLoopSettings';
import { SAMPLE_CODES } from './data/samplePresets';
import { parseSourceCode } from './lib/astParser';
import { performGraphRagRetrieval, GraphRagTriplet, buildRepoKnowledgeGraphFromFiles } from './lib/graphEngine';
import { runOptimization, runAllOptimizersBenchmark } from './lib/optunaEngine';
import { DEFAULT_OLLAMA_MODEL, DEFAULT_OPTIMIZER_CONFIG } from './lib/repoPipelineEngine';
import { LoopSettings, PipelineRunMode, RUN_MODES, RUN_MODE_IDS, SCAN_SCOPE_OPTIONS, applyRunMode, loadLoopSettings, loadRunMode, saveLoopSettings, saveRunMode } from './lib/runModes';
import { Header } from './components/Header';
import { SonarQubePanel } from './components/SonarQubePanel';
import { SonarQubeInvestigationView } from './components/SonarQubeInvestigationView';
import { CodeEditorPanel } from './components/CodeEditorPanel';
import { GraphVisualizer } from './components/GraphVisualizer';
import { GraphRagContextViewer } from './components/GraphRagContextViewer';
import { LlmProviderSettings } from './components/LlmProviderSettings';
import { OptimizerStudio } from './components/OptimizerStudio';
import { Defects4JTestRunner } from './components/Defects4JTestRunner';
import { SonarQubeVsDefects4JComparison } from './components/SonarQubeVsDefects4JComparison';
import { BenchmarkAnalyticsVisualizer } from './components/BenchmarkAnalyticsVisualizer';
import { RefactoringPlanViewer } from './components/RefactoringPlanViewer';
import { ExportAuditPanel } from './components/ExportAuditPanel';
import { PythonExportModal } from './components/PythonExportModal';
import { RepoPipelineRunner } from './components/RepoPipelineRunner';
import { EmpiricalThesisExperimentationPanel } from './components/EmpiricalThesisExperimentationPanel';
import { ManInTheMiddleReviewGate } from './components/ManInTheMiddleReviewGate';
import { exportFullAuditExcelReport } from './lib/exportUtils';
import confetti from 'canvas-confetti';
import {
  Network,
  Sparkles,
  Sliders,
  CheckCircle2,
  ShieldAlert,
  Cpu,
  Layers,
  ShieldCheck,
  TestTube,
  FileSpreadsheet,
  Scale,
  Github,
  X,
  BarChart3,
  FolderGit2,
  BookOpen,
  Code2,
  Play,
  RefreshCw,
  ArrowRight,
  GitBranch,
  Check,
  AlertCircle,
  FileCode,
  Terminal,
  SlidersHorizontal,
  ChevronDown,
  Download,
  Settings,
  Bot,
  Zap,
  ChevronRight,
  ExternalLink,
  UserCheck,
} from 'lucide-react';

export default function App() {
  // 1. Two-Tab Consolidated Workflow State: 'code_snippet' | 'github_repo'
  const [activeTab, setActiveTab] = useState<'code_snippet' | 'github_repo'>('code_snippet');

  // 2. Language & Code State (For Code Snippet Tab)
  const [language, setLanguage] = useState<SupportedLanguage>('Python');
  const [sourceCode, setSourceCode] = useState<string>(SAMPLE_CODES.Python.default);
  const [originInfo, setOriginInfo] = useState<string>('Standard Code Snippet');

  // 3. SonarQube State
  const [useSonarQube, setUseSonarQube] = useState(true);
  const [sqUrl, setSqUrl] = useState('http://localhost:9000');
  const [sqProject, setSqProject] = useState('my_project');
  const [sqToken, setSqToken] = useState('');
  const [sqIssues, setSqIssues] = useState<SonarQubeIssue[]>([]);
  const [isFetchingSq, setIsFetchingSq] = useState(false);

  // 4. AST Graph & Smells State
  const [graph, setGraph] = useState<CodeKnowledgeGraph>({ nodes: [], edges: [] });
  const [detectedSmells, setDetectedSmells] = useState<CodeSmell[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  // 5. Graph RAG State
  const [graphRagContexts, setGraphRagContexts] = useState<string[]>([]);
  const [graphRagTriplets, setGraphRagTriplets] = useState<GraphRagTriplet[]>([]);

  // 6. Optimizer Configuration State
  // Run type for Import GitHub (smoke / quick / full): presets budget, runs, scope, LLM file cap and coverage.
  const [pipelineRunMode, setPipelineRunMode] = useState<PipelineRunMode>(loadRunMode);
  const [optimizerConfig, setOptimizerConfig] = useState<OptimizerConfig>(() => applyRunMode(DEFAULT_OPTIMIZER_CONFIG, loadRunMode()));
  const [optimizationResult, setOptimizationResult] = useState<OptimizationResult | null>(null);
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [multiOptimizerComparison, setMultiOptimizerComparison] = useState<MultiOptimizerComparison | null>(null);
  const [isRunningAllOptimizers, setIsRunningAllOptimizers] = useState(false);

  // 7. LLM Inference Backend (Ollama / Gemini / Heuristic)
  const [llmProvider, setLlmProvider] = useState<LlmProvider>('ollama');
  // Import GitHub: one installed Ollama model or ALL (compare every distinct model that fits the memory budget)
  const [pipelineModelChoice, setPipelineModelChoice] = useState<string>(() => localStorage.getItem('metarefactor.pipelineModel') || DEFAULT_OLLAMA_MODEL);
  const [ollamaModelList, setOllamaModelList] = useState<OllamaModelInfo[]>([]);
  const [ollamaConfig, setOllamaConfig] = useState<OllamaConfig>({
    baseUrl: 'http://localhost:11434',
    model: pipelineModelChoice !== ALL_MODELS ? pipelineModelChoice : DEFAULT_OLLAMA_MODEL,
    temperature: 0.2,
  });
  const selectPipelineModel = (choice: string) => {
    setPipelineModelChoice(choice);
    try {
      localStorage.setItem('metarefactor.pipelineModel', choice);
    } catch {
      // storage unavailable: keep in memory only
    }
    setLlmProvider('ollama');
    if (choice !== ALL_MODELS) setOllamaConfig((prev) => ({ ...prev, model: choice }));
  };
  const allModelsSplit = splitForAll(ollamaModelList);
  // Import GitHub: fix selection (method / baseline), closed-loop rounds, calibrated risk model
  const [loopSettings, setLoopSettings] = useState<LoopSettings>(loadLoopSettings);
  const [learnedRiskModel, setLearnedRiskModel] = useState<LearnedRiskModel | null>(null);
  const updateLoopSettings = (s: LoopSettings) => {
    setLoopSettings(s);
    saveLoopSettings(s);
  };

  // 8. LLM Refactoring State
  const [refactoringPlan, setRefactoringPlan] = useState<RefactoringResponse | null>(null);
  const [isGeneratingPlan, setIsGeneratingPlan] = useState(false);

  // 9. Snippet Pipeline Stepper State
  const [snippetStage, setSnippetStage] = useState<'idle' | 'ast' | 'sonarqube' | 'optuna' | 'llm' | 'defects4j' | 'completed'>('idle');
  const [snippetProgressPct, setSnippetProgressPct] = useState<number>(0);
  const [snippetStatusMsg, setSnippetStatusMsg] = useState<string>('Ready to execute full refactoring pipeline');

  // 10. Repository Scan State (For GitHub Tab)
  const [repoScanSummary, setRepoScanSummary] = useState<RepoScanSummary | null>(null);
  const [githubRepoUrl, setGithubRepoUrl] = useState<string>('https://github.com/apache/commons-lang');
  const [githubBranch, setGithubBranch] = useState<string>('main');
  const [githubPathPrefix, setGithubPathPrefix] = useState<string>('');
  const [githubLanguageFilter, setGithubLanguageFilter] = useState<'all' | 'java' | 'python' | 'typescript' | 'javascript'>('all');
  const [githubMaxFiles, setGithubMaxFiles] = useState<number>(() => RUN_MODES[loadRunMode()].scanMaxFiles); // 0 = Whole Repository (All Files)
  const selectPipelineRunMode = (mode: PipelineRunMode) => {
    setPipelineRunMode(mode);
    saveRunMode(mode);
    setOptimizerConfig((prev) => applyRunMode(prev, mode));
    setGithubMaxFiles(RUN_MODES[mode].scanMaxFiles);
  };
  const [githubToken, setGithubToken] = useState<string>('');
  const [isScanningRepo, setIsScanningRepo] = useState<boolean>(false);
  const [repoScanError, setRepoScanError] = useState<string | null>(null);
  const [autoStartRepoPipeline, setAutoStartRepoPipeline] = useState<boolean>(true);
  const [isRepoCustomConfigOpen, setIsRepoCustomConfigOpen] = useState<boolean>(true);
  const [repoCustomConfigTab, setRepoCustomConfigTab] = useState<'optimizer' | 'llm' | 'scope'>('optimizer');
  const [lastRepoPipelineResult, setLastRepoPipelineResult] = useState<RepoPipelineResult | null>(null);

  // 11. Modals
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);

  // Parse code and build AST + Graph RAG triplets
  const parseAndBuildGraph = useCallback(
    (code: string, lang: SupportedLanguage, issues: SonarQubeIssue[]) => {
      const activeSq = useSonarQube ? issues : [];
      const { graph: builtGraph, smells } = parseSourceCode(code, lang, activeSq, {
        maxMethodLines: optimizerConfig.maxMethodLines,
        maxParams: optimizerConfig.maxParamsAllowed,
        maxComplexity: optimizerConfig.maxComplexityAllowed,
        maxClassMethods: 5,
      });

      setGraph(builtGraph);
      setDetectedSmells(smells);

      const { contextStrings, triplets } = performGraphRagRetrieval(builtGraph, smells);
      setGraphRagContexts(contextStrings);
      setGraphRagTriplets(triplets);

      return { graph: builtGraph, smells, contextStrings };
    },
    [useSonarQube, optimizerConfig]
  );

  // Initial parse on mount
  useEffect(() => {
    parseAndBuildGraph(sourceCode, language, sqIssues);
  }, []);

  // Handle Language Change
  const handleLanguageChange = (newLang: SupportedLanguage) => {
    setLanguage(newLang);
    const code = SAMPLE_CODES[newLang].default;
    setSourceCode(code);
    setRefactoringPlan(null);
    setOriginInfo(`Default Preset (${newLang})`);
    setTimeout(() => {
      handleRunFullPipeline(code, newLang);
    }, 50);
  };

  // Handle Preset Code Selection with auto-run pipeline
  const handleLoadPresetAndRun = (presetKey: string) => {
    const code = SAMPLE_CODES[language][presetKey] || SAMPLE_CODES[language].default;
    setSourceCode(code);
    setRefactoringPlan(null);
    setOriginInfo(`Preset: ${presetKey} (${language})`);
    setTimeout(() => {
      handleRunFullPipeline(code, language);
    }, 50);
  };

  // Handle reset workspace
  const handleReset = () => {
    const defaultCode = SAMPLE_CODES[language].default;
    setSourceCode(defaultCode);
    setRefactoringPlan(null);
    setOptimizationResult(null);
    setSnippetStage('idle');
    setSnippetProgressPct(0);
    setSnippetStatusMsg('Workspace reset to defaults');
    parseAndBuildGraph(defaultCode, language, sqIssues);
  };

  // Run Complete Full Pipeline (Parse AST + SonarQube + Optuna NSGA-III + Graph RAG + Defects4J)
  const handleRunFullPipeline = async (codeOverride?: string, langOverride?: SupportedLanguage) => {
    const targetCode = codeOverride || sourceCode;
    const targetLang = langOverride || language;

    setIsOptimizing(true);
    setIsGeneratingPlan(true);
    setSnippetStage('ast');
    setSnippetProgressPct(15);
    setSnippetStatusMsg('Phase 1: Parsing AST & Extracting Multi-Hop Dependency Triplet Graph...');

    try {
      // 1. Build AST & Graph RAG (heuristic analyzer + SonarQube issues if fetched from a real server)
      const { graph: builtGraph, smells, contextStrings } = parseAndBuildGraph(targetCode, targetLang, sqIssues);

      setSnippetStage('sonarqube');
      setSnippetProgressPct(35);
      setSnippetStatusMsg(
        `Phase 2: ${smells.length} smells (${sqIssues.length ? `${sqIssues.length} SonarQube issues from server + ` : ''}heuristic analyzer)`
      );
      if (!smells.length) {
        setSnippetStage('completed');
        setSnippetProgressPct(100);
        setSnippetStatusMsg('No smells detected: nothing to optimise or refactor.');
        return;
      }

      // 3. Multi-objective optimisation (Python service)
      setSnippetStage('optuna');
      setSnippetProgressPct(60);
      setSnippetStatusMsg(`Phase 3: ${optimizerConfig.algorithm} (risk vs residual debt) via Python optimizer service...`);
      const optRes = await runOptimization(smells, optimizerConfig, builtGraph);
      setOptimizationResult(optRes);

      // 4. Graph RAG LLM Candidate Refactoring
      setSnippetStage('llm');
      setSnippetProgressPct(80);
      setSnippetStatusMsg('Phase 4: Prompting Graph RAG with contextual call-graph triplets for refactoring...');
      const resp = await fetch('/api/llm/refactor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceCode: targetCode,
          language: targetLang,
          graphContext: contextStrings,
          optimizerSummary: optRes.summary,
          optimizerType: optimizerConfig.algorithm,
          selectedSmells: optRes.approvedSmells,
          provider: llmProvider,
          ollamaConfig,
        }),
      });

      const planData = await resp.json();
      setRefactoringPlan(planData);

      setSnippetStage('completed');
      setSnippetProgressPct(100);
      setSnippetStatusMsg(
        planData.success
          ? `Refactored by ${planData.modelUsed}; measured smells ${planData.metrics?.smellsBefore} -> ${planData.metrics?.smellsAfter}. ` +
              'Behaviour NOT yet verified: run the Defects4J runner (Phase 5) or the repository test command.'
          : `No refactoring applied: ${planData.error}`
      );
      if (planData.success) confetti({ particleCount: 60, spread: 70, origin: { y: 0.7 } });
    } catch (err: any) {
      console.error('Pipeline execution error:', err);
      setSnippetStatusMsg(`Pipeline error: ${err.message}`);
    } finally {
      setIsOptimizing(false);
      setIsGeneratingPlan(false);
    }
  };

  // GitHub Repository Scan & Pipeline Execution
  const handleScanAndRunRepo = async (targetUrl?: string, maxFilesOverride?: number) => {
    const urlToScan = (targetUrl || githubRepoUrl).trim();
    if (!urlToScan) return;
    const filesLimit = maxFilesOverride !== undefined ? maxFilesOverride : githubMaxFiles;
    setIsScanningRepo(true);
    setRepoScanError(null);
    setAutoStartRepoPipeline(true);

    try {
      const res = await fetch('/api/github/scan-repo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl: urlToScan,
          branch: githubBranch.trim() || undefined,
          pathPrefix: githubPathPrefix.trim() || undefined,
          languageFilter: githubLanguageFilter !== 'all' ? githubLanguageFilter : undefined,
          githubToken: githubToken.trim() || undefined,
          maxFiles: filesLimit,
          thresholds: {
            maxMethodLines: optimizerConfig.maxMethodLines,
            maxParams: optimizerConfig.maxParamsAllowed,
            maxComplexity: optimizerConfig.maxComplexityAllowed,
          },
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP error ${res.status}`);
      }
      const data = await res.json();
      const summaryData: RepoScanSummary = data?.summary || data;
      if (!summaryData.knowledgeGraphBefore && summaryData.files && summaryData.files.length > 0) {
        summaryData.knowledgeGraphBefore = buildRepoKnowledgeGraphFromFiles(summaryData.files, false);
      }
      setRepoScanSummary(summaryData);
      setGithubRepoUrl(urlToScan);
    } catch (err: any) {
      setRepoScanError(err.message || 'Failed to scan repository.');
      setAutoStartRepoPipeline(false);
    } finally {
      setIsScanningRepo(false);
    }
  };

  // Helper: Open Import GitHub Tab and optionally scan if urlOverride explicitly provided
  const handleSelectGithubTabAndScan = (urlOverride?: string) => {
    setActiveTab('github_repo');
    if (urlOverride) {
      const target = urlOverride.trim();
      setGithubRepoUrl(target);
      handleScanAndRunRepo(target);
    }
  };

  // SonarQube issues are only ever loaded from a real server; "profiles" no longer inject invented issues.
  const handleLoadProfilePreset = (_profile: string) => {
    setSqIssues([]);
    parseAndBuildGraph(sourceCode, language, []);
    setSnippetStatusMsg('Cleared SonarQube issues. Use "Fetch from SonarQube" to load real issues from your server.');
  };

  // Live SonarQube Fetch
  const handleFetchSonarQube = async () => {
    if (!sqUrl || !sqProject) return;
    setIsFetchingSq(true);
    try {
      const resp = await fetch('/api/sonarqube/fetch-smells', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverUrl: sqUrl, projectKey: sqProject, token: sqToken }),
      });
      const data = await resp.json();
      if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
      setSqIssues(data.issues || []);
      parseAndBuildGraph(sourceCode, language, data.issues || []);
      setSnippetStatusMsg(`Loaded ${data.issues?.length || 0} issues from SonarQube server.`);
    } catch (err: any) {
      setSnippetStatusMsg(`SonarQube fetch failed: ${err.message}`);
    } finally {
      setIsFetchingSq(false);
    }
  };

  // Master Excel Report Generation
  const handleDownloadExcel = () => {
    exportFullAuditExcelReport({
      sourceCode,
      language,
      originInfo,
      smells: detectedSmells,
      optResult: optimizationResult,
      refactoringPlan,
      multiOptimizerComparison,
      filename: `MetaRefactor_Comprehensive_Audit_Report_${language}.xlsx`,
    });
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-indigo-900 selection:text-white">
      {/* 1. Master Header */}
      <Header
        language={language}
        onLanguageChange={handleLanguageChange}
        onLoadPreset={(preset) => handleLoadPresetAndRun(preset)}
        onRunPipeline={() => handleRunFullPipeline()}
        isRunning={isOptimizing || isGeneratingPlan}
        onOpenExportModal={() => setIsExportModalOpen(true)}
        onOpenImportModal={() => handleSelectGithubTabAndScan()}
        onDownloadExcel={handleDownloadExcel}
        onReset={handleReset}
      />

      {/* Main Workspace Layout */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
        {/* 2-Tab Master Navigation Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 p-2.5 bg-slate-900/95 border border-slate-800 rounded-2xl shadow-xl backdrop-blur-md">
          <div className="flex items-center p-1 bg-slate-950/80 rounded-xl border border-slate-800/80 gap-2 w-full sm:w-auto">
            <button
              id="tab-code-snippet"
              onClick={() => setActiveTab('code_snippet')}
              className={`flex-1 sm:flex-none px-6 py-2.5 rounded-lg flex items-center justify-center gap-2.5 font-bold text-sm transition-all ${
                activeTab === 'code_snippet'
                  ? 'bg-gradient-to-r from-indigo-600 via-indigo-500 to-cyan-600 text-white shadow-lg shadow-indigo-600/30 ring-1 ring-cyan-400/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
              }`}
            >
              <Code2 className="h-4 w-4 text-cyan-300" />
              <span>With a Code Snippet</span>
            </button>

            <button
              id="tab-github-repo"
              onClick={() => handleSelectGithubTabAndScan()}
              className={`flex-1 sm:flex-none px-6 py-2.5 rounded-lg flex items-center justify-center gap-2.5 font-bold text-sm transition-all ${
                activeTab === 'github_repo'
                  ? 'bg-gradient-to-r from-purple-600 via-purple-500 to-indigo-600 text-white shadow-lg shadow-purple-600/30 ring-1 ring-purple-400/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
              }`}
            >
              <Github className="h-4 w-4 text-purple-300" />
              <span>Import GitHub (Whole Repo)</span>
            </button>
          </div>

          <div className="hidden lg:flex items-center space-x-3 text-xs">
            <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-950/80 border border-slate-800 rounded-lg text-slate-300">
              <span className="text-slate-400">Active Workflow:</span>
              <span className="font-semibold text-white">
                {activeTab === 'code_snippet' ? `${language} Single-Module Pipeline` : 'Whole GitHub Repository Pipeline'}
              </span>
            </div>
            <span className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-950/50 text-emerald-300 border border-emerald-800/50 rounded-lg font-mono">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>NSGA-III + Graph RAG + HITL</span>
            </span>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* TAB 1: WITH A CODE SNIPPET (SELECT INPUTS & RUN EVERY STEP)               */}
        {/* ========================================================================= */}
        {activeTab === 'code_snippet' && (
          <div className="space-y-6 animate-fade-in">
            {/* 1. SELECTION CARD: Select What Needs to Be Selected */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
                <div className="flex items-center space-x-3">
                  <div className="p-2.5 rounded-xl bg-indigo-950/90 border border-indigo-700/50 text-indigo-400">
                    <Code2 className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-bold text-white flex items-center gap-2">
                      <span>Code Snippet Pipeline Setup</span>
                      <span className="text-xs px-2.5 py-0.5 rounded-full bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 font-semibold">
                        4-Phase Autonomous Execution
                      </span>
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Select target language and code scenario, then trigger the 4-Phase pipeline (AST Mapping → SonarQube → NSGA-III → Graph RAG → Invariants).
                    </p>
                  </div>
                </div>

                {/* Primary Action Button */}
                <button
                  id="btn-run-snippet-pipeline"
                  onClick={() => handleRunFullPipeline()}
                  disabled={isOptimizing || isGeneratingPlan}
                  className={`px-5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 shadow-lg transition-all ${
                    isOptimizing || isGeneratingPlan
                      ? 'bg-indigo-700/50 text-slate-300 cursor-not-allowed'
                      : 'bg-gradient-to-r from-indigo-600 via-cyan-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white shadow-indigo-600/30 active:scale-98 ring-1 ring-cyan-400/40'
                  }`}
                >
                  {isOptimizing || isGeneratingPlan ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      <span>Processing All Steps...</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 fill-current" />
                      <span>Run Every Step in Pipeline</span>
                    </>
                  )}
                </button>
              </div>

              {/* Selection Controls Grid */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                {/* Language Selection */}
                <div className="md:col-span-4 space-y-1.5">
                  <label className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                    <span>Target Language:</span>
                    <span className="text-[10px] text-slate-500">Auto AST Parser</span>
                  </label>
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-800">
                    {(['Python', 'Java', 'JavaScript', 'TypeScript'] as SupportedLanguage[]).map((lang) => (
                      <button
                        key={lang}
                        id={`btn-select-lang-${lang.toLowerCase()}`}
                        onClick={() => handleLanguageChange(lang)}
                        className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-all text-center ${
                          language === lang
                            ? 'bg-indigo-600 text-white shadow-sm'
                            : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                        }`}
                      >
                        {lang}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Preset Code Snippets */}
                <div className="md:col-span-8 space-y-1.5">
                  <label className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                    <span>Select Preset Code Snippet:</span>
                    <span className="text-[10px] text-slate-500">1-click loads and automatically processes all steps</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      onClick={() => handleLoadPresetAndRun('default')}
                      className="p-2.5 bg-slate-950/80 hover:bg-slate-850 border border-slate-800 hover:border-indigo-500/40 rounded-xl text-left transition-all group"
                    >
                      <div className="text-xs font-bold text-slate-200 group-hover:text-cyan-400 flex items-center justify-between">
                        <span>God Class & Long Method</span>
                        <span className="text-[10px] font-mono text-indigo-400">CC=28</span>
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1 line-clamp-1">Multi-responsibility class, high technical debt</p>
                    </button>

                    <button
                      onClick={() => handleLoadPresetAndRun('high_complexity')}
                      className="p-2.5 bg-slate-950/80 hover:bg-slate-850 border border-slate-800 hover:border-indigo-500/40 rounded-xl text-left transition-all group"
                    >
                      <div className="text-xs font-bold text-slate-200 group-hover:text-cyan-400 flex items-center justify-between">
                        <span>Cognitive Complexity</span>
                        <span className="text-[10px] font-mono text-cyan-400">S3776</span>
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1 line-clamp-1">Deep nested conditionals, cognitive debt 25m</p>
                    </button>

                    <button
                      onClick={() => handleLoadPresetAndRun('long_params')}
                      className="p-2.5 bg-slate-950/80 hover:bg-slate-850 border border-slate-800 hover:border-indigo-500/40 rounded-xl text-left transition-all group"
                    >
                      <div className="text-xs font-bold text-slate-200 group-hover:text-cyan-400 flex items-center justify-between">
                        <span>Long Params & Dead Code</span>
                        <span className="text-[10px] font-mono text-amber-400">S107/S1144</span>
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1 line-clamp-1">Excess parameters, unreferenced helper method</p>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* 2. REAL-TIME PIPELINE PROGRESS STEPPER */}
            <div className="p-4 bg-slate-900 border border-slate-800 rounded-2xl shadow-lg space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center space-x-2">
                  <Sparkles className="h-4 w-4 text-cyan-400" />
                  <span className="font-bold text-white">Pipeline Execution Status:</span>
                  <span className="text-slate-300">{snippetStatusMsg}</span>
                </div>
                <div className="font-mono text-slate-400">
                  <span>{snippetProgressPct}% Completed</span>
                </div>
              </div>

              {/* Progress Bar */}
              <div className="w-full bg-slate-950 h-2 rounded-full overflow-hidden border border-slate-800">
                <div
                  className="bg-gradient-to-r from-indigo-500 via-cyan-500 to-emerald-400 h-full transition-all duration-500"
                  style={{ width: `${snippetProgressPct}%` }}
                />
              </div>

              {/* Step Badges */}
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 pt-1 text-[11px]">
                <div
                  className={`p-2 rounded-lg border flex items-center gap-1.5 transition-all ${
                    snippetProgressPct >= 15
                      ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-300'
                      : 'bg-slate-950/60 border-slate-800 text-slate-500'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">1. AST Graph</span>
                </div>

                <div
                  className={`p-2 rounded-lg border flex items-center gap-1.5 transition-all ${
                    snippetProgressPct >= 35
                      ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-300'
                      : 'bg-slate-950/60 border-slate-800 text-slate-500'
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">2. SonarQube</span>
                </div>

                <div
                  className={`p-2 rounded-lg border flex items-center gap-1.5 transition-all ${
                    snippetProgressPct >= 60
                      ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-300'
                      : 'bg-slate-950/60 border-slate-800 text-slate-500'
                  }`}
                >
                  <Scale className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">3. NSGA-III</span>
                </div>

                <div
                  className={`p-2 rounded-lg border flex items-center gap-1.5 transition-all ${
                    snippetProgressPct >= 80
                      ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-300'
                      : 'bg-slate-950/60 border-slate-800 text-slate-500'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">4. Graph RAG</span>
                </div>

                <div
                  className={`p-2 rounded-lg border flex items-center gap-1.5 transition-all ${
                    snippetProgressPct >= 95
                      ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-300'
                      : 'bg-slate-950/60 border-slate-800 text-slate-500'
                  }`}
                >
                  <TestTube className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">5. Defects4J</span>
                </div>

                <div
                  className={`p-2 rounded-lg border flex items-center gap-1.5 transition-all ${
                    snippetProgressPct >= 100
                      ? 'bg-indigo-950/60 border-indigo-700/60 text-indigo-300'
                      : 'bg-slate-950/60 border-slate-800 text-slate-500'
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">6. MITM Gate</span>
                </div>
              </div>
            </div>

            {/* 3. PHASE 1: AST Code Editor & Interactive Knowledge Graph */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[11px] font-bold">1</span>
                  <span>Phase 1: AST Parser, Code Editor & Knowledge Graph Mapping</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">
                  {graph.nodes.length} Nodes • {graph.edges.length} Semantic Triplet Relations
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-5 h-[480px]">
                  <CodeEditorPanel
                    sourceCode={sourceCode}
                    setSourceCode={setSourceCode}
                    language={language}
                    smells={detectedSmells}
                    onSelectSmell={(smell) => setSelectedNodeId(smell.id)}
                  />
                </div>
                <div className="lg:col-span-7 h-[480px]">
                  <GraphVisualizer
                    graph={graph}
                    selectedNodeId={selectedNodeId}
                    onSelectNode={(nodeId) => setSelectedNodeId(nodeId)}
                  />
                </div>
              </div>

              <GraphRagContextViewer
                contextStrings={graphRagContexts}
                triplets={graphRagTriplets}
              />
            </div>

            {/* 4. PHASE 2: SonarQube Scanner Configuration & Smells Investigation */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[11px] font-bold">2</span>
                  <span>Phase 2: SonarQube Code Smell Audit & Quality Gate Diagnostics</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">
                  {detectedSmells.length} Detected Code Smells
                </span>
              </div>

              <SonarQubePanel
                useSonarQube={useSonarQube}
                setUseSonarQube={setUseSonarQube}
                sqUrl={sqUrl}
                setSqUrl={setSqUrl}
                sqProject={sqProject}
                setSqProject={setSqProject}
                sqToken={sqToken}
                setSqToken={setSqToken}
                sqIssues={sqIssues}
                isFetching={isFetchingSq}
                onFetchSmells={handleFetchSonarQube}
                onLoadProfilePreset={handleLoadProfilePreset}
              />

              <SonarQubeInvestigationView
                sqIssues={sqIssues}
                smells={detectedSmells}
                optimizationResult={optimizationResult}
              />
            </div>

            {/* 5. PHASE 3: Hybrid Optuna NSGA-III Multi-Objective Optimization Studio */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[11px] font-bold">3</span>
                  <span>Phase 3: Multi-Objective Optimization (Python service: Optuna / pymoo / custom)</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">
                  2 minimised objectives: regression risk vs residual debt
                </span>
              </div>

              <OptimizerStudio
                config={optimizerConfig}
                setConfig={setOptimizerConfig}
                optimizationResult={optimizationResult}
                onRunOptimizer={async () => {
                  setIsOptimizing(true);
                  try {
                    setOptimizationResult(await runOptimization(detectedSmells, optimizerConfig, graph));
                  } catch (e: any) {
                    setSnippetStatusMsg(e.message);
                  } finally {
                    setIsOptimizing(false);
                  }
                }}
                multiOptimizerComparison={multiOptimizerComparison}
                onRunAllOptimizers={async () => {
                  setIsRunningAllOptimizers(true);
                  try {
                    const comp = await runAllOptimizersBenchmark(detectedSmells, optimizerConfig, { graph, includeAblation: true });
                    setMultiOptimizerComparison(comp);
                  } catch (e: any) {
                    setSnippetStatusMsg(e.message);
                  } finally {
                    setIsRunningAllOptimizers(false);
                  }
                }}
                isRunningBenchmark={isRunningAllOptimizers}
                isRunning={isOptimizing}
                smellsCount={detectedSmells.length}
              />

              <LlmProviderSettings
                provider={llmProvider}
                onProviderChange={setLlmProvider}
                ollamaConfig={ollamaConfig}
                onOllamaConfigChange={setOllamaConfig}
              />
            </div>

            {/* 6. PHASE 4: Graph RAG LLM Candidate Refactoring & Side-by-Side Diff */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[11px] font-bold">4</span>
                  <span>Phase 4: Graph RAG Candidate Refactoring & Side-by-Side Diff</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">
                  Syntax Highlighting • Line Churn Metrics
                </span>
              </div>

              <RefactoringPlanViewer
                planData={refactoringPlan}
                originalCode={sourceCode}
                language={language}
                isLoading={isGeneratingPlan}
              />
            </div>

            {/* 7. PHASE 5: Defects4J Semantic Invariants & Regression Testing */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[11px] font-bold">5</span>
                  <span>Phase 5: Defects4J Semantic Invariant & Regression Verification</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">
                  Real execution only (Defects4J via bash / WSL / docker)
                </span>
              </div>

              <Defects4JTestRunner
                currentSourceCode={sourceCode}
                currentLanguage={language}
                refactoredCode={refactoringPlan?.success ? refactoringPlan.refactoredCode : undefined}
                refactoringPlan={refactoringPlan}
                onLoadSourceCode={(code, lang, origin) => {
                  setLanguage(lang);
                  setSourceCode(code);
                  setRefactoringPlan(null);
                  setOriginInfo(origin);
                  parseAndBuildGraph(code, lang, sqIssues);
                }}
              />

              <SonarQubeVsDefects4JComparison
                language={language}
                smells={detectedSmells}
                sqIssues={sqIssues}
                currentSourceCode={sourceCode}
                refactoredCode={refactoringPlan?.refactoredCode}
              />
            </div>

            {/* 8. PHASE 6: Man-in-the-Middle Post-Pareto Review Gate */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[11px] font-bold">6</span>
                  <span>Phase 6: Man-in-the-Middle Review Gate (Post-Pareto Human Arbitration)</span>
                </h3>
                <span className="text-xs text-indigo-400 font-mono font-semibold">
                  RQ5 Human Developer Acceptability
                </span>
              </div>

              <ManInTheMiddleReviewGate />
            </div>

            {/* 9. Quality Benchmarks, Thesis Paradigms & Master Excel Export */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[11px] font-bold">7</span>
                  <span>Quality Benchmark Analytics & Master Excel Export Center</span>
                </h3>
              </div>

              <BenchmarkAnalyticsVisualizer
                currentMetrics={lastRepoPipelineResult?.benchmarkMetrics ?? null}
                optimizationResult={optimizationResult}
                repoScanSummary={repoScanSummary}
                originalSmells={detectedSmells}
              />

              <EmpiricalThesisExperimentationPanel />

              <ExportAuditPanel
                sourceCode={sourceCode}
                language={language}
                originInfo={originInfo}
                smells={detectedSmells}
                sqIssues={sqIssues}
                optimizationResult={optimizationResult}
                refactoringPlan={refactoringPlan}
                multiOptimizerComparison={multiOptimizerComparison}
              />
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: IMPORT GITHUB (SELECT REPOSITORY & RUN EVERY OTHER STEP)           */}
        {/* ========================================================================= */}
        {activeTab === 'github_repo' && (
          <div className="space-y-6 animate-fade-in">
            {/* 1. SELECTION CARD: Select What Needs to Be Selected */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
                <div className="flex items-center space-x-3">
                  <div className="p-2.5 rounded-xl bg-purple-950/90 border border-purple-700/50 text-purple-400">
                    <Github className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-bold text-white flex items-center gap-2">
                      <span>GitHub Repository Pipeline Setup</span>
                      <span className="text-xs px-2.5 py-0.5 rounded-full bg-purple-500/10 text-purple-400 border border-purple-500/20 font-semibold">
                        Whole-Repository Multi-File Refactoring
                      </span>
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Select a curated benchmark repository or enter any public/private GitHub URL to automatically scan and execute every pipeline step.
                    </p>
                  </div>
                </div>

                {/* Primary Scan & Run Action */}
                <button
                  id="btn-scan-and-run-repo"
                  onClick={() => handleScanAndRunRepo()}
                  disabled={isScanningRepo}
                  className={`px-5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 shadow-lg transition-all ${
                    isScanningRepo
                      ? 'bg-purple-700/50 text-slate-300 cursor-not-allowed'
                      : 'bg-gradient-to-r from-purple-600 via-indigo-600 to-cyan-600 hover:from-purple-500 hover:to-cyan-500 text-white shadow-purple-600/30 active:scale-98 ring-1 ring-purple-400/40'
                  }`}
                >
                  {isScanningRepo ? (
                    <>
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      <span>Scanning Repository Files...</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 fill-current" />
                      <span>Scan & Run Full Repository Pipeline</span>
                    </>
                  )}
                </button>
              </div>

              {/* Repository Target Input Bar */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                  <span>GitHub Repository Target:</span>
                  <span className="text-[11px] text-purple-400 font-mono">Public & Private Repositories</span>
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3 text-slate-500">
                    <FolderGit2 className="h-4 w-4" />
                  </div>
                  <input
                    type="text"
                    value={githubRepoUrl}
                    onChange={(e) => setGithubRepoUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        handleScanAndRunRepo();
                      }
                    }}
                    placeholder="https://github.com/owner/repository (e.g. https://github.com/apache/commons-lang)"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-32 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500 shadow-inner font-mono"
                  />
                  <div className="absolute right-1.5 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleScanAndRunRepo()}
                      disabled={isScanningRepo || !githubRepoUrl.trim()}
                      className="px-3.5 py-1.5 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
                    >
                      {isScanningRepo ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                      <span>Run Pipeline</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Run type: chosen before scanning; presets budget, runs, scope, LLM file cap and coverage */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                  <span>Run type (applied to the next scan &amp; pipeline run):</span>
                  <span className="text-[10px] text-slate-500 font-mono">
                    {optimizerConfig.nTrials} evals × {optimizerConfig.benchmarkRuns} runs · results saved to ./results
                  </span>
                </label>
                <div id="pipeline-run-mode" className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {RUN_MODE_IDS.map((mode) => {
                    const preset = RUN_MODES[mode];
                    const active = pipelineRunMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        disabled={isScanningRepo}
                        onClick={() => selectPipelineRunMode(mode)}
                        className={`p-2.5 rounded-xl border text-left transition-all ${
                          active
                            ? mode === 'smoke'
                              ? 'bg-emerald-950/60 border-emerald-500/80 text-white'
                              : mode === 'quick'
                                ? 'bg-amber-950/60 border-amber-500/80 text-white'
                                : 'bg-purple-950/60 border-purple-500/80 text-white'
                            : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white hover:border-slate-600 cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs font-bold">
                          <span>{preset.label}</span>
                          {active && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                        </div>
                        <p className="text-[10px] mt-1 leading-snug">{preset.summary}</p>
                      </button>
                    );
                  })}
                </div>
                <div id="pipeline-scan-scope" className="flex flex-wrap items-center gap-2 p-2 rounded-xl border border-slate-800 bg-slate-950/70">
                  <span className="text-xs font-semibold text-slate-300">Scan scope:</span>
                  <select
                    value={githubMaxFiles}
                    disabled={isScanningRepo}
                    onChange={(e) => setGithubMaxFiles(Number(e.target.value))}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-purple-500 font-medium"
                  >
                    {SCAN_SCOPE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                        {o.value === RUN_MODES[pipelineRunMode].scanMaxFiles ? ' — run-type default' : ''}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10px] text-slate-500">
                    {githubMaxFiles > 0
                      ? 'Largest source files first (tests, build and vendor folders excluded).'
                      : 'Every source file (tests, build and vendor folders excluded). More smells make the optimizer benchmark and LLM stage much slower.'}
                  </span>
                </div>
                <OllamaModelPicker
                  baseUrl={ollamaConfig.baseUrl}
                  value={pipelineModelChoice}
                  disabled={isScanningRepo}
                  onChange={selectPipelineModel}
                  onModelsLoaded={setOllamaModelList}
                />
                <ClosedLoopSettings
                  value={loopSettings}
                  defaultRounds={RUN_MODES[pipelineRunMode].rounds}
                  defaultCompare={RUN_MODES[pipelineRunMode].baselines.length > 0}
                  conditionSeeds={RUN_MODES[pipelineRunMode].conditionSeeds}
                  disabled={isScanningRepo}
                  onChange={updateLoopSettings}
                  onRiskModelLoaded={setLearnedRiskModel}
                />
              </div>

              {/* Curated Benchmark Repositories (1-Click Instant Run) */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                  <span>Curated Benchmark Repositories (1-Click Instant Scan & Full Pipeline Run):</span>
                  <span className="text-[10px] text-slate-500 font-mono">Auto 12-Optimizer Benchmark + Ablation</span>
                </label>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  {[
                    { name: 'Commons-Lang', repo: 'apache/commons-lang', lang: 'Java (Defects4J)', badge: 'Defects4J' },
                    { name: 'Commons-Math', repo: 'apache/commons-math', lang: 'Java (Math)', badge: 'Math' },
                    { name: 'PetClinic', repo: 'spring-projects/spring-petclinic', lang: 'Java (Spring)', badge: 'Spring' },
                    { name: 'Flask', repo: 'pallets/flask', lang: 'Python', badge: 'Micro' },
                    { name: 'Requests', repo: 'psf/requests', lang: 'Python', badge: 'HTTP' },
                    { name: 'Gson', repo: 'google/gson', lang: 'Java (Google)', badge: 'Parser' },
                  ].map((item) => (
                    <button
                      key={item.repo}
                      onClick={() => handleScanAndRunRepo(`https://github.com/${item.repo}`)}
                      className={`p-2.5 rounded-xl border text-left transition-all ${
                        githubRepoUrl.includes(item.repo)
                          ? 'bg-purple-950/60 border-purple-600/80 text-white shadow-sm'
                          : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-white hover:bg-slate-850 hover:border-purple-500/40 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs font-bold">
                        <span className="truncate">{item.name}</span>
                        <span className="text-[9px] px-1 py-0.2 rounded bg-purple-900/50 text-purple-300 font-mono">
                          {item.badge}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1 truncate">{item.lang}</p>
                    </button>
                  ))}
                </div>
              </div>

              {/* Quick Pipeline Scope Settings */}
              <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-500 font-medium">Branch:</span>
                    <input
                      type="text"
                      value={githubBranch}
                      onChange={(e) => setGithubBranch(e.target.value)}
                      placeholder="main"
                      className="w-20 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none focus:border-purple-500"
                    />
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-500 font-medium">Language:</span>
                    <select
                      value={githubLanguageFilter}
                      onChange={(e) => setGithubLanguageFilter(e.target.value as any)}
                      className="bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-purple-500"
                    >
                      <option value="all">All Languages</option>
                      <option value="java">Java only (.java)</option>
                      <option value="python">Python only (.py)</option>
                      <option value="typescript">TypeScript (.ts, .tsx)</option>
                      <option value="javascript">JavaScript (.js, .jsx)</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={githubToken}
                    onChange={(e) => setGithubToken(e.target.value)}
                    placeholder="GitHub Token (Optional for private repos)"
                    className="w-56 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-purple-500"
                  />
                </div>
              </div>

              {/* Automated Execution Pipeline Banner */}
              <div className="p-2.5 bg-slate-950/70 border border-slate-800 rounded-xl flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2.5 text-slate-400">
                  <span className="flex items-center gap-1 text-emerald-400 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Zero User Interference</span>
                  </span>
                  <span className="text-slate-700">•</span>
                  <span className="flex items-center gap-1 text-cyan-300">
                    <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
                    <span>All 12 Optimizers Benchmarked</span>
                  </span>
                  <span className="text-slate-700">•</span>
                  <span className="flex items-center gap-1 text-purple-300">
                    <Layers className="h-3.5 w-3.5 text-purple-400" />
                    <span>M0–M5 Ablation Study</span>
                  </span>
                  <span className="text-slate-700">•</span>
                  <span className="flex items-center gap-1 text-amber-300">
                    <Download className="h-3.5 w-3.5 text-amber-400" />
                    <span>Auto Data Package Download</span>
                  </span>
                </div>
                <span className="text-[10px] text-slate-500 font-mono">1-Click Pipeline</span>
              </div>

              {/* Error Notice */}
              {repoScanError && (
                <div className="p-3 bg-rose-950/50 border border-rose-800/80 rounded-xl text-xs text-rose-300 flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
                  <span>{repoScanError}</span>
                </div>
              )}
            </div>

            {/* 2. AUTOMATED REPOSITORY PIPELINE RUNNER (RUNS EVERY OTHER STEP) */}
            {isScanningRepo && (
              <div className="p-12 text-center bg-slate-900 border border-slate-800 rounded-2xl shadow-xl space-y-4 animate-pulse">
                <div className="w-12 h-12 rounded-2xl bg-purple-600/20 border border-purple-500/40 flex items-center justify-center mx-auto text-purple-400">
                  <RefreshCw className="h-6 w-6 animate-spin" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Scanning GitHub Repository & Ingesting Code Tree...</h3>
                  <p className="text-xs text-slate-400 max-w-md mx-auto mt-1">
                    Fetching files from {githubRepoUrl}, filtering source files, extracting AST modules, and pre-auditing SonarQube rules.
                  </p>
                </div>
              </div>
            )}

            {!isScanningRepo && repoScanSummary && (
              <div className="space-y-6">
                <RepoPipelineRunner
                  summary={repoScanSummary}
                  initialOptimizerConfig={optimizerConfig}
                  initialLlmProvider={llmProvider}
                  initialOllamaConfig={ollamaConfig}
                  autoStart={autoStartRepoPipeline}
                  runMode={pipelineRunMode}
                  llmModels={pipelineModelChoice === ALL_MODELS ? allModelsSplit.run : undefined}
                  excludedModels={pipelineModelChoice === ALL_MODELS ? allModelsSplit.excluded : undefined}
                  selectionStrategy={loopSettings.selection}
                  rounds={loopSettings.rounds ?? RUN_MODES[pipelineRunMode].rounds}
                  learnedRisk={loopSettings.useLearnedRisk ? learnedRiskModel : null}
                  compareBaselines={(loopSettings.compareBaselines ?? RUN_MODES[pipelineRunMode].baselines.length > 0) && loopSettings.selection === 'optimizer'}
                  onPipelineCompleted={(result) => setLastRepoPipelineResult(result)}
                  onLoadFileToWorkspace={(code, lang, origin) => {
                    setLanguage(lang);
                    setSourceCode(code);
                    setOriginInfo(origin);
                    setActiveTab('code_snippet');
                    setTimeout(() => {
                      handleRunFullPipeline(code, lang);
                    }, 50);
                  }}
                />

                {/* POST-PIPELINE SPECIFIC PARAMETERS CONFIGURATION */}
                {/* Only shown after Scan & Run Full Repository Pipeline outputs everything */}
                <div className="border border-slate-800 bg-slate-950/90 rounded-2xl overflow-hidden shadow-xl">
                  <button
                    type="button"
                    onClick={() => setIsRepoCustomConfigOpen((prev) => !prev)}
                    className="w-full px-5 py-3.5 bg-slate-900/90 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-slate-850/90 transition-all cursor-pointer"
                  >
                    <div className="flex items-center space-x-2.5">
                      <div className="p-1.5 rounded-lg bg-purple-950 border border-purple-800 text-purple-400">
                        <SlidersHorizontal className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white tracking-wide">
                            Specific Parameter Fine-Tuning & Custom Re-Run
                          </span>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-950/80 text-purple-300 border border-purple-800/80 font-mono">
                            {optimizerConfig.algorithm.replace('OPTUNA_', '').replace('_LOCAL_SEARCH', '')} • {optimizerConfig.nTrials} Trials • λ_risk={optimizerConfig.riskToleranceWeight}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Tweak specific multi-objective weights (λ_risk, λ_debt), algorithm choices, or LLM parameters to re-run pipeline on {repoScanSummary.repoName}.
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-xs text-purple-400 font-semibold">
                        {isRepoCustomConfigOpen ? 'Hide Specific Parameters' : 'Adjust Specific Parameters'}
                      </span>
                      <ChevronDown
                        className={`h-4 w-4 text-purple-400 transition-transform duration-200 ${
                          isRepoCustomConfigOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </div>
                  </button>

                  {isRepoCustomConfigOpen && (
                    <div className="p-5 space-y-5 bg-slate-950/60">
                      {/* Sub-tabs for specific parameters */}
                      <div className="flex items-center space-x-1 bg-slate-900 p-1 rounded-xl border border-slate-800 text-xs w-fit">
                        <button
                          type="button"
                          onClick={() => setRepoCustomConfigTab('optimizer')}
                          className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                            repoCustomConfigTab === 'optimizer'
                              ? 'bg-purple-600 text-white shadow-sm'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          1. Optimizer Hyperparameters
                        </button>
                        <button
                          type="button"
                          onClick={() => setRepoCustomConfigTab('llm')}
                          className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                            repoCustomConfigTab === 'llm'
                              ? 'bg-purple-600 text-white shadow-sm'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          2. AI LLM Engine
                        </button>
                        <button
                          type="button"
                          onClick={() => setRepoCustomConfigTab('scope')}
                          className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                            repoCustomConfigTab === 'scope'
                              ? 'bg-purple-600 text-white shadow-sm'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          3. Subfolder & Path Prefix
                        </button>
                      </div>

                      {/* Sub-tab 1: Optimizer Hyperparameters */}
                      {repoCustomConfigTab === 'optimizer' && (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300 flex items-center justify-between">
                                <span>Primary Algorithm:</span>
                                <span className="text-[10px] text-cyan-400 font-mono">12 Optimizers</span>
                              </label>
                              <select
                                id="app-primary-algorithm-select"
                                value={optimizerConfig.algorithm}
                                onChange={(e) =>
                                  setOptimizerConfig((prev) => ({
                                    ...prev,
                                    algorithm: e.target.value as OptimizerAlgorithm,
                                  }))
                                }
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-medium"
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

                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300">Trials Count (N):</label>
                              <input
                                type="number"
                                min={100}
                                max={20000}
                                step={100}
                                value={optimizerConfig.nTrials}
                                onChange={(e) =>
                                  setOptimizerConfig((prev) => ({
                                    ...prev,
                                    nTrials: Math.max(10, Math.min(20000, parseInt(e.target.value) || 3000)),
                                  }))
                                }
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300">Risk Weight (λ_risk):</label>
                              <input
                                type="number"
                                step="0.1"
                                min={0.1}
                                max={5.0}
                                value={optimizerConfig.riskToleranceWeight}
                                onChange={(e) =>
                                  setOptimizerConfig((prev) => ({
                                    ...prev,
                                    riskToleranceWeight: parseFloat(e.target.value) || 1.5,
                                  }))
                                }
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300">Debt Weight (λ_debt):</label>
                              <input
                                type="number"
                                step="0.1"
                                min={0.1}
                                max={5.0}
                                value={optimizerConfig.debtPriorityWeight}
                                onChange={(e) =>
                                  setOptimizerConfig((prev) => ({
                                    ...prev,
                                    debtPriorityWeight: parseFloat(e.target.value) || 1.2,
                                  }))
                                }
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-800/80">
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-slate-400">Max Method Lines:</label>
                              <input
                                type="number"
                                value={optimizerConfig.maxMethodLines}
                                onChange={(e) =>
                                  setOptimizerConfig((prev) => ({ ...prev, maxMethodLines: parseInt(e.target.value) || 10 }))
                                }
                                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-slate-400">Max Parameters Allowed:</label>
                              <input
                                type="number"
                                value={optimizerConfig.maxParamsAllowed}
                                onChange={(e) =>
                                  setOptimizerConfig((prev) => ({ ...prev, maxParamsAllowed: parseInt(e.target.value) || 3 }))
                                }
                                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-slate-400">Max Cognitive Complexity:</label>
                              <input
                                type="number"
                                value={optimizerConfig.maxComplexityAllowed}
                                onChange={(e) =>
                                  setOptimizerConfig((prev) => ({ ...prev, maxComplexityAllowed: parseInt(e.target.value) || 3 }))
                                }
                                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Sub-tab 2: AI LLM Engine */}
                      {repoCustomConfigTab === 'llm' && (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300">LLM Provider:</label>
                              <select
                                value={llmProvider}
                                onChange={(e) => setLlmProvider(e.target.value as any)}
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-medium"
                              >
                                <option value="ollama">Ollama (Local Private Inference)</option>
                                <option value="gemini">Google Gemini Pro API</option>
                                <option value="heuristic">Heuristic AST Engine (Fast Local)</option>
                              </select>
                            </div>

                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300">Ollama Model:</label>
                              <input
                                type="text"
                                value={ollamaConfig.model}
                                onChange={(e) => setOllamaConfig((prev) => ({ ...prev, model: e.target.value }))}
                                placeholder="qwen2.5-coder:7b (recommended) or llama3:latest"
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300">Temperature:</label>
                              <input
                                type="number"
                                step="0.05"
                                min={0}
                                max={1}
                                value={ollamaConfig.temperature}
                                onChange={(e) =>
                                  setOllamaConfig((prev) => ({
                                    ...prev,
                                    temperature: parseFloat(e.target.value) || 0.2,
                                  }))
                                }
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Sub-tab 3: Scope & Path Prefix */}
                      {repoCustomConfigTab === 'scope' && (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300">Subfolder / Path Prefix:</label>
                              <input
                                type="text"
                                value={githubPathPrefix}
                                onChange={(e) => setGithubPathPrefix(e.target.value)}
                                placeholder="e.g. src/main/java (Optional)"
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="text-xs font-semibold text-slate-300">Target Git Branch:</label>
                              <input
                                type="text"
                                value={githubBranch}
                                onChange={(e) => setGithubBranch(e.target.value)}
                                placeholder="main"
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-purple-500 font-mono"
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Action Bar */}
                      <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-400">
                          Click below to re-execute the whole pipeline with your customized hyperparameters.
                        </span>
                        <button
                          type="button"
                          onClick={() => handleScanAndRunRepo()}
                          disabled={isScanningRepo}
                          className="px-5 py-2 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-2 shadow-lg shadow-purple-600/30 cursor-pointer"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          <span>Re-Run Pipeline With Custom Parameters</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {!isScanningRepo && !repoScanSummary && (
              <div className="p-10 text-center bg-slate-900/90 border border-slate-800 rounded-2xl shadow-xl space-y-4">
                <div className="w-14 h-14 rounded-2xl bg-purple-600/20 border border-purple-500/40 flex items-center justify-center mx-auto text-purple-400">
                  <FolderGit2 className="h-7 w-7" />
                </div>
                <div className="max-w-md mx-auto">
                  <h3 className="text-base font-bold text-white">Ready to Run Full Repository Pipeline</h3>
                  <p className="text-xs text-slate-400 mt-1">
                    Click the <strong>"Scan & Run Full Repository Pipeline"</strong> button above or pick any of the 1-click curated benchmark repositories to begin.
                  </p>
                </div>
                <div className="pt-2">
                  <button
                    onClick={() => handleScanAndRunRepo('https://github.com/apache/commons-lang')}
                    className="px-6 py-2.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs rounded-xl shadow-lg shadow-purple-600/30 transition-all inline-flex items-center gap-2"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    <span>🚀 1-Click Scan & Run: Apache Commons-Lang (Defects4J)</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="bg-slate-900 border-t border-slate-800 py-4 px-6 text-center text-xs text-slate-400">
        <p>
          MetaRefactor Studio • Graph RAG Knowledge Architecture with SonarQube & Optuna NSGA-III Multi-Objective Optimization
        </p>
      </footer>

      {/* Python Export Modal */}
      <PythonExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
      />
    </div>
  );
}
