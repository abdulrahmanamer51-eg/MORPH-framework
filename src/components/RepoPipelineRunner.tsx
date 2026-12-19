import React, { useState, useEffect, useRef } from 'react';
import {
  RepoScanSummary,
  RepoPipelineResult,
  RepoPipelineStage,
  RepoPipelineLog,
  RepoRefactoredFile,
  SupportedLanguage,
  LlmProvider,
  OllamaConfig,
  OptimizerConfig,
  OptimizerSelectionMode,
  OptimizerAlgorithm,
  MultiOptimizerComparison,
  OptimizerQualityAttributes,
  RepoAblationStudyResult,
  RepoVerificationSettings,
  SelectionStrategy,
  LearnedRiskModel,
} from '../types';
import {
  runWholeRepoPipeline,
  exportRepoPipelineZip,
  exportRepoPipelineExcel,
  runRepoAllOptimizersBenchmark,
  runRepoOptimizersAndAblationStudy,
  DEFAULT_OPTIMIZER_CONFIG,
  DEFAULT_OLLAMA_MODEL,
  RepoPipelineRunOptions,
} from '../lib/repoPipelineEngine';
import { BASELINES, runWithBaselines } from '../lib/conditionComparison';
import { runAblationStudyRemote } from '../lib/optunaEngine';
import { defects4jProjectForRepo } from '../lib/defects4jEngine';
import { PipelineRunMode, RUN_MODES, saveRunResults } from '../lib/runModes';

/** Fallback benchmark runs when the config has none. */
const QUICK_CHECK_RUNS = 3;

const DEFECTS4J_PROJECT_IDS = [
  'Chart', 'Cli', 'Closure', 'Codec', 'Collections', 'Compress', 'Csv', 'Gson', 'JacksonCore',
  'JacksonDatabind', 'JacksonXml', 'Jsoup', 'JxPath', 'Lang', 'Math', 'Mockito', 'Time',
];
import { nm, nmPct } from '../lib/format';
import {
  exportOptimizerComparisonExcel,
  exportQualityAttributesAndAblationExcel,
  exportAblationStudyCSV,
  exportQualityAttributesJSON,
  exportCompleteRepositoryResearchArchive,
} from '../lib/exportUtils';
import {
  extractOptimizerQualityAttributes,
  runRepoAblationStudy,
  collectRepoSmells,
} from '../lib/ablationStudyEngine';
import { RepoQualityAttributesAblationPanel } from './RepoQualityAttributesAblationPanel';
import { ThesisResearchPlotsPanel } from './ThesisResearchPlotsPanel';
import {
  FolderGit2,
  Play,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Download,
  FileSpreadsheet,
  FileCode,
  ArrowRight,
  Layers,
  Cpu,
  ShieldCheck,
  Scale,
  BarChart3,
  Terminal,
  ChevronRight,
  ChevronDown,
  Eye,
  Archive,
  Search,
  Sparkles,
  Sliders,
  Settings,
  Bot,
  Zap,
  Globe,
  HelpCircle,
  X,
  SlidersHorizontal,
  UserCheck,
  Award,
  Trophy,
  TrendingUp,
  FlaskConical,
  BookOpen,
  Network,
  TestTube,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { ManInTheMiddleReviewGate } from './ManInTheMiddleReviewGate';
import { RepoKnowledgeGraphViewer } from './RepoKnowledgeGraphViewer';
import { LlmModelComparisonPanel } from './LlmModelComparisonPanel';
import { ClosedLoopResultPanel } from './ClosedLoopResultPanel';

interface ServerSonarConfig {
  configured: boolean;
  url: string | null;
  tokenConfigured: boolean;
  status: string | null;
  tokenValid: boolean | null;
}

/** useState backed by localStorage; `sanitize` strips secrets before saving. */
function usePersistentState<T>(key: string, initial: T, sanitize: (v: T) => T = (v) => v) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return initial;
      const saved = JSON.parse(raw);
      return initial && typeof initial === 'object' ? { ...initial, ...saved } : saved;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(sanitize(value)));
    } catch {
      // storage unavailable (private mode): keep in memory only
    }
  }, [key, value]);
  return [value, setValue] as const;
}

interface RepoPipelineRunnerProps {
  summary: RepoScanSummary;
  initialOptimizerConfig?: OptimizerConfig;
  initialLlmProvider?: LlmProvider;
  initialOllamaConfig?: OllamaConfig;
  initialGeminiModel?: string;
  onLoadFileToWorkspace?: (code: string, language: SupportedLanguage, originInfo: string) => void;
  onPipelineCompleted?: (result: RepoPipelineResult) => void;
  initialResult?: RepoPipelineResult | null;
  autoStart?: boolean;
  /** Run type chosen before the scan (smoke / quick / full). */
  runMode?: PipelineRunMode;
  /** "ALL" in the Import GitHub setup: Ollama models compared on the same fixes (2+ entries). */
  llmModels?: string[];
  excludedModels?: { model: string; reason: string }[];
  /** Import GitHub setup: method (optimizer knee) or baseline, closed-loop rounds, calibrated risk model. */
  selectionStrategy?: SelectionStrategy;
  rounds?: number;
  learnedRisk?: LearnedRiskModel | null;
  /** Run the run type's baselines after the method (Quick / Full). */
  compareBaselines?: boolean;
}

export const RepoPipelineRunner: React.FC<RepoPipelineRunnerProps> = ({
  summary,
  initialOptimizerConfig,
  initialLlmProvider,
  initialOllamaConfig,
  initialGeminiModel,
  onLoadFileToWorkspace,
  onPipelineCompleted,
  initialResult = null,
  autoStart = false,
  runMode = 'full' as PipelineRunMode,
  llmModels,
  excludedModels,
  selectionStrategy = 'optimizer' as SelectionStrategy,
  rounds = 1,
  learnedRisk = null,
  compareBaselines = false,
}) => {
  const comparingModels = (llmModels?.length ?? 0) > 1;
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [currentStage, setCurrentStage] = useState<RepoPipelineStage>(initialResult ? 'completed' : 'idle');
  const [progressPct, setProgressPct] = useState<number>(initialResult ? 100 : 0);
  const [statusMessage, setStatusMessage] = useState<string>(
    initialResult ? 'Pipeline execution finished successfully' : 'Ready to execute whole repository pipeline'
  );
  const [logs, setLogs] = useState<RepoPipelineLog[]>(initialResult ? initialResult.logs : []);
  const [pipelineResult, setPipelineResult] = useState<RepoPipelineResult | null>(initialResult);

  // Optimizer configuration state for whole repo (budget + benchmark runs come from the run type chosen in App)
  const [optimizerConfig, setOptimizerConfig] = useState<OptimizerConfig>({
    ...DEFAULT_OPTIMIZER_CONFIG,
    ...(initialOptimizerConfig || {}),
  });
  const [savedResultsNotice, setSavedResultsNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Real verification settings (all optional; whatever is not configured is reported as "not measured").
  // Persisted across re-scans / reloads (this component is re-mounted for every scan); tokens are never stored.
  const [verification, setVerification] = usePersistentState<RepoVerificationSettings>(
    'metarefactor.verification',
    { testCommand: '', buildCommand: '', junitReportPaths: [], githubToken: '', includeAblation: true },
    (v) => ({ ...v, githubToken: '' })
  );
  const [sonarSettings, setSonarSettings] = usePersistentState(
    'metarefactor.sonar',
    { url: '', token: '', projectKeyBase: '', useAsSmellSource: true },
    (v) => ({ ...v, token: '' })
  );
  // SONAR_URL / SONAR_TOKEN from the server's .env (the token itself never reaches the browser)
  const [serverSonar, setServerSonar] = useState<ServerSonarConfig | null>(null);
  const loadServerSonar = () =>
    fetch('/api/sonarqube/config').then((r) => r.json() as Promise<ServerSonarConfig>).catch(() => null);
  useEffect(() => {
    loadServerSonar().then(setServerSonar);
  }, []);
  const [optimizerSelection, setOptimizerSelection] = usePersistentState<OptimizerSelectionMode>('metarefactor.optimizerSelection', 'selected');

  // Defects4J verification: on by default for repositories that are Defects4J subjects (e.g. apache/commons-lang -> Lang)
  const detectedD4jProject = defects4jProjectForRepo(summary.repoOwner, summary.repoName);
  const [d4jSettings, setD4jSettings] = usePersistentState('metarefactor.defects4j', {
    enabled: true,
    projectOverride: '',
    bugId: 1,
    version: 'f' as 'b' | 'f',
    runCoverage: true,
    runMutation: false,
  });
  const d4jProject = d4jSettings.projectOverride || detectedD4jProject;
  const d4jActive = d4jSettings.enabled && !!d4jProject;
  const [d4jStatus, setD4jStatus] = useState<string>('checking Defects4J…');
  useEffect(() => {
    fetch('/api/tooling/status')
      .then((r) => r.json())
      .then((s) => setD4jStatus(s.defects4j?.ok ? `available via "${s.defects4j.shell}"` : `NOT available via "${s.defects4j?.shell}" — start Docker Desktop (container "defects4j")`))
      .catch(() => setD4jStatus('tooling status unavailable'));
  }, []);

  // LLM inference engine state (Ollama / Gemini / Heuristic)
  const [llmProvider, setLlmProvider] = useState<LlmProvider>(initialLlmProvider || 'ollama');
  const [ollamaConfig, setOllamaConfig] = useState<OllamaConfig>(
    initialOllamaConfig || {
      baseUrl: 'http://localhost:11434',
      model: DEFAULT_OLLAMA_MODEL,
      temperature: 0.2,
    }
  );
  const [geminiModel, setGeminiModel] = useState<string>(initialGeminiModel || 'gemini-2.5-flash');
  // ChatGPT (OpenAI) / Claude (Anthropic): model id per provider; empty = OPENAI_MODEL / ANTHROPIC_MODEL in the server .env.
  const [cloudModels, setCloudModels] = usePersistentState<Record<'openai' | 'anthropic', string>>('metarefactor.cloudModels', { openai: '', anthropic: '' });
  const [cloudCatalog, setCloudCatalog] = useState<Record<string, { configured: boolean; models?: string[]; error?: string }> | null>(null);
  const isCloud = llmProvider === 'openai' || llmProvider === 'anthropic';
  useEffect(() => {
    if (!isCloud || cloudCatalog) return;
    fetch('/api/llm/cloud-models')
      .then((r) => r.json())
      .then(setCloudCatalog)
      .catch(() => setCloudCatalog({}));
  }, [isCloud, cloudCatalog]);

  // Synchronize incoming props if changed prior to execution
  useEffect(() => {
    if (initialOptimizerConfig) {
      setOptimizerConfig({ ...DEFAULT_OPTIMIZER_CONFIG, ...initialOptimizerConfig });
    }
  }, [initialOptimizerConfig]);

  useEffect(() => {
    if (initialLlmProvider) {
      setLlmProvider(initialLlmProvider);
    }
  }, [initialLlmProvider]);

  useEffect(() => {
    if (initialOllamaConfig) {
      setOllamaConfig(initialOllamaConfig);
    }
  }, [initialOllamaConfig]);

  useEffect(() => {
    if (initialGeminiModel) {
      setGeminiModel(initialGeminiModel);
    }
  }, [initialGeminiModel]);

  // Ollama connection & model detection state
  const [isTestingOllama, setIsTestingOllama] = useState<boolean>(false);
  const [ollamaStatus, setOllamaStatus] = useState<{ connected: boolean; message: string; models?: string[] } | null>(null);
  const [availableModels, setAvailableModels] = useState<string[]>([ollamaConfig.model]);

  // Automated report download and UI drawer states
  const [autoDownloadReport, setAutoDownloadReport] = useState<boolean>(true);
  const [autoDownloadNotice, setAutoDownloadNotice] = useState<string | null>(null);
  // Open by default so the pipeline configuration is visible before (re-)running
  const [isSettingsOpen, setIsSettingsOpen] = usePersistentState<boolean>('metarefactor.pipelineSettingsOpen', true);

  // 9-Optimizer Benchmark state
  const [multiOptimizerComparison, setMultiOptimizerComparison] = useState<MultiOptimizerComparison | null>(
    initialResult?.multiOptimizerComparison || null
  );
  const [qualityAttributesComparison, setQualityAttributesComparison] = useState<OptimizerQualityAttributes[] | null>(
    initialResult?.qualityAttributesComparison ||
      (initialResult?.multiOptimizerComparison
        ? extractOptimizerQualityAttributes(initialResult.multiOptimizerComparison, summary)
        : null)
  );
  const [ablationStudy, setAblationStudy] = useState<RepoAblationStudyResult>(
    initialResult?.ablationStudy || runRepoAblationStudy(summary, initialOptimizerConfig, initialResult?.multiOptimizerComparison)
  );
  const [isBenchmarkingAllOptimizers, setIsBenchmarkingAllOptimizers] = useState<boolean>(false);
  const [isComputingAblation, setIsComputingAblation] = useState<boolean>(false);
  const [benchmarkAllMode, setBenchmarkAllMode] = usePersistentState<boolean>('metarefactor.benchmarkInPipeline', true);
  const [activeViewMode, setActiveViewMode] = useState<
    'files' | 'knowledge_graph' | 'benchmark' | 'ablation' | 'thesis_plots'
  >(initialResult ? 'thesis_plots' : 'files');
  const [selectedFileForGraph, setSelectedFileForGraph] = useState<string | null>(null);

  // File explorer & Diff viewer state
  const [selectedFileForDiff, setSelectedFileForDiff] = useState<RepoRefactoredFile | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'REFACTORED' | 'CLEAN_PRESERVED'>('all');
  const [isConsoleOpen, setIsConsoleOpen] = useState<boolean>(true);
  const [isDownloadingZip, setIsDownloadingZip] = useState<boolean>(false);
  const [isDownloadingArchive, setIsDownloadingArchive] = useState<boolean>(false);

  const logsEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll logs
  useEffect(() => {
    if (logsEndRef.current && isRunning) {
      logsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, isRunning]);

  // Test local Ollama connection
  const checkOllama = async () => {
    setIsTestingOllama(true);
    setOllamaStatus(null);
    const targetUrl = ollamaConfig.baseUrl || 'http://localhost:11434';

    // 1. Try direct browser connection
    try {
      const cleanTarget = targetUrl.replace(/\/$/, '');
      const clientResp = await fetch(`${cleanTarget}/api/tags`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });
      if (clientResp.ok) {
        const data = await clientResp.json();
        const models = (data.models || []).map((m: any) => m.name || m.model);
        setOllamaStatus({
          connected: true,
          message: `Directly connected to local Ollama! (${models.length} models installed)`,
          models,
        });
        if (models.length > 0) {
          setAvailableModels(models);
          if (!models.includes(ollamaConfig.model)) {
            setOllamaConfig((prev) => ({ ...prev, model: models[0] }));
          }
        }
        setIsTestingOllama(false);
        return;
      }
    } catch {
      // Direct browser connection failed (e.g. CORS/mixed content), fallback to server proxy
    }

    // 2. Try server-side proxy
    try {
      const resp = await fetch('/api/ollama/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: targetUrl }),
      });
      const data = await resp.json();
      if (data.connected) {
        setOllamaStatus({
          connected: true,
          message: `Connected to Ollama via proxy (${data.models?.length || 0} models found)`,
          models: data.models,
        });
        if (data.models && data.models.length > 0) {
          setAvailableModels(data.models);
          if (!data.models.includes(ollamaConfig.model)) {
            setOllamaConfig((prev) => ({ ...prev, model: data.models[0] }));
          }
        }
      } else {
        setOllamaStatus({
          connected: false,
          message: data.error || 'Could not reach Ollama server. Start with: ollama serve',
        });
      }
    } catch (err: any) {
      setOllamaStatus({
        connected: false,
        message: `Network timeout connecting to ${targetUrl}`,
      });
    } finally {
      setIsTestingOllama(false);
    }
  };

  // Trigger whole pipeline
  const handleExecutePipeline = async () => {
    setIsRunning(true);
    setCurrentStage('ast_graph');
    setProgressPct(5);
    setStatusMessage('Initializing repository pipeline...');
    setLogs([]);
    setPipelineResult(null);
    setAutoDownloadNotice(null);
    setSavedResultsNotice(null);

    try {
      // Auto-start runs right after mount, possibly before the server config request has answered.
      const srvSonar = serverSonar ?? (await loadServerSonar());
      const sonarEnabled = !!sonarSettings.url.trim() || !!srvSonar?.configured;
      const preset = RUN_MODES[runMode];
      const pipelineOptions: RepoPipelineRunOptions = {
        summary,
        optimizerConfig: { ...optimizerConfig, learnedRisk },
        selectionStrategy,
        rounds,
        provider: llmProvider,
        geminiModel,
        llmModel: isCloud ? cloudModels[llmProvider as 'openai' | 'anthropic'] || undefined : undefined,
        temperature: ollamaConfig.temperature,
        ollamaConfig,
        runAllOptimizersBenchmarkMode: benchmarkAllMode,
        optimizerSelection,
        maxLlmFiles: RUN_MODES[runMode].maxLlmFiles,
        maxLlmRegionsPerFile: RUN_MODES[runMode].maxLlmRegionsPerFile,
        llmFileOrder: RUN_MODES[runMode].llmFileOrder,
        compileRepairAttempts: RUN_MODES[runMode].compileRepairAttempts,
        ollamaModels: llmProvider === 'ollama' && comparingModels ? llmModels : undefined,
        excludedModels: comparingModels ? excludedModels : undefined,
        verification: {
          ...verification,
          testCommand: verification.testCommand?.trim() || undefined,
          buildCommand: verification.buildCommand?.trim() || undefined,
          githubToken: verification.githubToken?.trim() || undefined,
          sonar: sonarEnabled
            ? {
                url: sonarSettings.url.trim() || undefined,
                token: sonarSettings.token.trim() || undefined,
                projectKeyBase: sonarSettings.projectKeyBase.trim() || `metarefactor-${summary.repoName}`,
                useAsSmellSource: sonarSettings.useAsSmellSource,
              }
            : undefined,
          benchmarkRuns: optimizerConfig.benchmarkRuns,
          defects4j: d4jActive
            ? {
                project: d4jProject!,
                bugId: d4jSettings.bugId,
                version: d4jSettings.version,
                runCoverage: d4jSettings.runCoverage,
                runMutation: d4jSettings.runMutation,
              }
            : undefined,
        },
        onProgress: (stage, pct, msg, logItem) => {
          setCurrentStage(stage);
          setProgressPct(pct);
          setStatusMessage(msg);
          if (logItem) {
            setLogs((prev) => [...prev, logItem]);
          }
        },
      };
      const result = compareBaselines
        ? await runWithBaselines(pipelineOptions, {
            baselines: preset.baselines.length ? preset.baselines : BASELINES,
            seeds: preset.conditionSeeds,
          })
        : await runWholeRepoPipeline(pipelineOptions);

      setPipelineResult(result);
      if (result.multiOptimizerComparison) {
        setMultiOptimizerComparison(result.multiOptimizerComparison);
      }
      if (result.qualityAttributesComparison) {
        setQualityAttributesComparison(result.qualityAttributesComparison);
      }
      if (result.ablationStudy) {
        setAblationStudy(result.ablationStudy);
      }
      setCurrentStage('completed');
      setProgressPct(100);
      setStatusMessage(`Completed in ${(result.durationMs / 1000).toFixed(1)}s!`);

      if (onPipelineCompleted) {
        onPipelineCompleted(result);
      }

      // Versioned results folder on disk (./results/<date>_<repo>_<run type>_vNNN): tables, figures, findings
      saveRunResults(result, runMode)
        .then((saved) => setSavedResultsNotice({ ok: true, text: `Results saved to ${saved.dir} (${saved.files.length} files; open README.md for tables, figures and findings).` }))
        .catch((err) => setSavedResultsNotice({ ok: false, text: `Results could not be saved to ./results: ${err.message}` }));

      // Automatically download full detailed audit record and complete research dataset archive if enabled
      if (autoDownloadReport) {
        try {
          exportRepoPipelineExcel(result);
          // Also automatically download the whole data research archive zip
          setTimeout(async () => {
            try {
              await exportCompleteRepositoryResearchArchive({
                summary,
                pipelineResult: result,
                multiOptimizerComparison: result.multiOptimizerComparison,
                qualityAttributes: result.qualityAttributesComparison,
                ablationStudy: result.ablationStudy,
              });
            } catch (zipErr) {
              console.warn('Auto research archive download failed:', zipErr);
            }
          }, 800);

          setAutoDownloadNotice(
            `Downloaded "${result.repoName}_Pipeline_Report.xlsx" and the research archive ZIP. Files changed by LLM: ${result.filesRefactoredCount}; test verdict: ${result.testVerification?.verdict ?? 'not run'}; not measured: ${result.notMeasured.join('; ') || 'nothing'}.`
          );
          // Automatically switch to the 30-figure Master's Thesis Research Plots panel
          setActiveViewMode('thesis_plots');
        } catch (downloadErr: any) {
          console.warn('Auto-download failed:', downloadErr);
        }
      }

      if (result.testVerification?.verdict === 'NO_REGRESSIONS') {
        try {
          confetti({ particleCount: 80, spread: 85, origin: { y: 0.6 } });
        } catch {
          // no-op
        }
      }
    } catch (err: any) {
      setCurrentStage('failed');
      setStatusMessage(`Pipeline failed: ${err.message || 'Unknown error'}`);
    } finally {
      setIsRunning(false);
    }
  };

  // After a pipeline run, stand-alone benchmarks use the smells the pipeline audited (heuristic + SonarQube) and its
  // knowledge graph, so they optimise the same problem; before any run, only the scan's heuristic smells exist.
  const auditedSummary = (): RepoScanSummary =>
    pipelineResult
      ? {
          ...summary,
          files: summary.files.map((f) => ({ ...f, smells: pipelineResult.refactoredFiles.find((r) => r.path === f.path)?.smells ?? f.smells })),
          knowledgeGraphBefore: pipelineResult.knowledgeGraphBefore ?? summary.knowledgeGraphBefore,
        }
      : summary;

  // Run and compare all 12 metaheuristics, extract quality attributes, and compute ablation study
  const handleRunAllOptimizers = async () => {
    setIsBenchmarkingAllOptimizers(true);
    setStatusMessage('Evaluating 12 Optimizers across repository smells & extracting Quality Attributes + Ablation Study...');
    try {
      const bundle = await runRepoOptimizersAndAblationStudy(auditedSummary(), optimizerConfig);
      setMultiOptimizerComparison(bundle.comparison);
      setQualityAttributesComparison(bundle.qualityAttributes);
      setAblationStudy(bundle.ablationStudy);
      setActiveViewMode('ablation');
      if (pipelineResult) {
        setPipelineResult({
          ...pipelineResult,
          multiOptimizerComparison: bundle.comparison,
          qualityAttributesComparison: bundle.qualityAttributes,
          ablationStudy: bundle.ablationStudy,
        });
      }
      setStatusMessage(`Benchmark + ablation finished. Top median HV: ${bundle.comparison.bestAlgorithm}. ${bundle.comparison.academicTradeoffRecommendation?.statisticalVerdict ?? ''}`);
      try {
        confetti({
          particleCount: 70,
          spread: 75,
          origin: { y: 0.7 },
        });
      } catch {
        // no-op
      }
    } catch (err: any) {
      console.error('Benchmark error:', err);
      setStatusMessage(`Benchmark failed: ${err.message || 'Error executing optimizers'}`);
    } finally {
      setIsBenchmarkingAllOptimizers(false);
    }
  };

  // Recompute ablation study on demand
  const handleRecomputeAblation = async () => {
    setIsComputingAblation(true);
    try {
      const s = auditedSummary();
      const study = await runAblationStudyRemote(collectRepoSmells(s), optimizerConfig, {
        graph: s.knowledgeGraphBefore,
        repoName: summary.repoName,
      });
      setAblationStudy(study);
      setStatusMessage('Ablation study re-run (HQ-CCMO with each component disabled).');
    } catch (err: any) {
      setStatusMessage(`Ablation failed: ${err.message}`);
    } finally {
      setIsComputingAblation(false);
    }
  };

  // Auto-start whole pipeline if requested (ref guard: React StrictMode runs effects twice in dev,
  // which previously launched two full pipeline + benchmark runs and duplicated every download)
  // The run type's non-optimizer settings (ablation, Defects4J coverage) are applied first; auto-start waits for the
  // re-render so the pipeline reads the applied values. Budget and runs arrive via initialOptimizerConfig.
  const [modeAppliedFor, setModeAppliedFor] = useState<PipelineRunMode | null>(null);
  useEffect(() => {
    const preset = RUN_MODES[runMode];
    setVerification((v) => ({ ...v, includeAblation: preset.includeAblation }));
    setD4jSettings((v) => ({ ...v, runCoverage: preset.runCoverage, runMutation: runMode === 'smoke' ? false : v.runMutation }));
    setModeAppliedFor(runMode);
  }, [runMode]);

  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStart && modeAppliedFor === runMode && !autoStartedRef.current && !pipelineResult && !isRunning) {
      autoStartedRef.current = true;
      handleExecutePipeline();
    }
  }, [autoStart, modeAppliedFor]);

  const handleDownloadZip = async () => {
    if (!pipelineResult) return;
    setIsDownloadingZip(true);
    try {
      await exportRepoPipelineZip(pipelineResult);
    } finally {
      setIsDownloadingZip(false);
    }
  };

  const handleDownloadExcel = () => {
    if (!pipelineResult) return;
    exportRepoPipelineExcel(pipelineResult);
  };

  const handleExportComparison = () => {
    if (!multiOptimizerComparison) return;
    exportOptimizerComparisonExcel(multiOptimizerComparison, `${summary.repoName}_Optimizer_Comparison.xlsx`);
  };

  const handleExportQualityAttributesAndAblationExcel = async () => {
    let qa = qualityAttributesComparison;
    let comp = multiOptimizerComparison;
    if (!qa) {
      if (!comp) {
        comp = await runRepoAllOptimizersBenchmark(auditedSummary(), optimizerConfig);
        setMultiOptimizerComparison(comp);
      }
      qa = extractOptimizerQualityAttributes(comp, summary);
      setQualityAttributesComparison(qa);
    }
    exportQualityAttributesAndAblationExcel({
      repoName: summary.repoName,
      repoOwner: summary.repoOwner,
      branch: summary.branch,
      qualityAttributes: qa,
      ablationStudy,
      summary,
      pipelineResult: pipelineResult || undefined,
    });
  };

  const handleExportAblationCSV = () => {
    exportAblationStudyCSV(ablationStudy);
  };

  const handleExportDataJSON = () => {
    const qa =
      qualityAttributesComparison ||
      (multiOptimizerComparison
        ? extractOptimizerQualityAttributes(multiOptimizerComparison, summary)
        : []);

    exportQualityAttributesJSON({
      repoName: summary.repoName,
      repoOwner: summary.repoOwner,
      branch: summary.branch,
      qualityAttributes: qa,
      ablationStudy,
      pipelineResult,
    });
  };

  // Download complete research dossier & data extractions archive (.zip)
  const handleDownloadCompleteResearchArchive = async () => {
    setIsDownloadingArchive(true);
    setStatusMessage('Compiling complete repository research archive (JSON, CSV, Excel, Dossier, AST)...');
    try {
      let comp = multiOptimizerComparison;
      let qa = qualityAttributesComparison;
      let ab = ablationStudy;

      if (!comp || !qa) {
        const bundle = await runRepoOptimizersAndAblationStudy(auditedSummary(), optimizerConfig);
        comp = bundle.comparison;
        qa = bundle.qualityAttributes;
        ab = bundle.ablationStudy;
        setMultiOptimizerComparison(comp);
        setQualityAttributesComparison(qa);
        setAblationStudy(ab);
      }

      await exportCompleteRepositoryResearchArchive({
        summary,
        pipelineResult: pipelineResult || undefined,
        multiOptimizerComparison: comp,
        qualityAttributes: qa,
        ablationStudy: ab,
      });

      setStatusMessage('Complete Research Archive (.zip) generated and downloaded!');
    } catch (err: any) {
      console.error('Failed to export research archive:', err);
      setStatusMessage(`Archive download error: ${err.message || 'Unknown error'}`);
    } finally {
      setIsDownloadingArchive(false);
    }
  };

  // Pipeline Stages metadata
  const STAGES: { key: RepoPipelineStage; label: string; icon: any; desc: string }[] = [
    { key: 'ast_graph', label: 'AST & Knowledge Graph', icon: Layers, desc: 'Multi-file parsing & call graph' },
    { key: 'sonarqube_audit', label: 'Smell Audit', icon: ShieldCheck, desc: 'Heuristic analyzer (+ SonarQube if configured)' },
    { key: 'optuna_nsga2', label: 'Optimizer Service', icon: Cpu, desc: 'Optuna / pymoo / custom (Python)' },
    { key: 'graphrag_refactor', label: 'LLM Refactoring', icon: Sparkles, desc: 'Graph RAG prompt; re-analysed after' },
    { key: 'regression_verification', label: 'Test Verification', icon: Scale, desc: 'Repo tests before vs after (if configured)' },
    { key: 'benchmark_reporting', label: 'Measured Report', icon: BarChart3, desc: 'Only executed measurements' },
  ];

  // Stage active check
  const getStageStatus = (stageKey: RepoPipelineStage) => {
    const order: RepoPipelineStage[] = [
      'idle',
      'ast_graph',
      'sonarqube_audit',
      'optuna_nsga2',
      'graphrag_refactor',
      'regression_verification',
      'benchmark_reporting',
      'completed',
    ];
    const currentIndex = order.indexOf(currentStage);
    const targetIndex = order.indexOf(stageKey);

    if (currentStage === 'completed') return 'completed';
    if (currentStage === 'failed') return currentIndex >= targetIndex ? 'failed' : 'pending';
    if (currentIndex === targetIndex) return 'active';
    if (currentIndex > targetIndex) return 'completed';
    return 'pending';
  };

  // Filter files
  const filteredFiles = (pipelineResult?.refactoredFiles || []).filter((f) => {
    const matchesSearch =
      !searchQuery.trim() ||
      f.fileName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      f.path.toLowerCase().includes(searchQuery.toLowerCase()) ||
      f.language.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === 'all' || f.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <div id="repo-pipeline-runner" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl space-y-0">
      {/* Top Banner & Action Header */}
      <div className="p-5 bg-gradient-to-r from-slate-900 via-indigo-950/40 to-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center space-x-3.5">
          <div className="p-2.5 rounded-xl bg-indigo-600/20 border border-indigo-500/30 text-indigo-400">
            <FolderGit2 className="h-6 w-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-bold text-white tracking-tight">
                Repository End-to-End Pipeline: {summary.repoOwner} / {summary.repoName}
              </h3>
              <span className="text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                {summary.branch}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              AST knowledge graph → smell audit → optimizer service (Optuna / pymoo / custom) → LLM refactoring → re-analysis → repo test verification → SonarQube re-scan (if configured)
            </p>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center flex-wrap gap-2.5">
          <button
            id="btn-run-all-repo-optimizers"
            onClick={handleRunAllOptimizers}
            disabled={isRunning || isBenchmarkingAllOptimizers}
            className="px-3.5 py-2.5 bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-500 hover:to-amber-600 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-2 shadow-lg shadow-amber-600/20"
            title="Benchmark all 12 metaheuristics, extract Quality Attributes, and compute the Component Ablation Study"
          >
            {isBenchmarkingAllOptimizers ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin text-amber-200" />
                <span>Evaluating 12 Optimizers...</span>
              </>
            ) : (
              <>
                <FlaskConical className="h-4 w-4 text-amber-300" />
                <span>Run 12 Optimizers & Ablation</span>
              </>
            )}
          </button>

          <button
            id="btn-download-complete-research-archive-header"
            onClick={handleDownloadCompleteResearchArchive}
            disabled={isDownloadingArchive}
            className="px-3.5 py-2.5 bg-gradient-to-r from-pink-600 via-purple-600 to-indigo-600 hover:from-pink-500 hover:to-indigo-500 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shadow-md shadow-purple-900/30 cursor-pointer border border-pink-400/30"
            title="Download Complete Repository Research Archive (.zip) containing Excel workbook, JSON extractions, CSV audits, Dossier Markdown, and Refactored code"
          >
            {isDownloadingArchive ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Archive className="h-3.5 w-3.5 text-pink-200" />
            )}
            <span>Download All Data (.zip)</span>
          </button>

          <button
            id="btn-download-repo-qa-ablation-header"
            onClick={handleExportQualityAttributesAndAblationExcel}
            className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-750 text-purple-300 border border-purple-500/40 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
            title="Download Comprehensive 4-Sheet Master's Thesis Excel Workbook with Quality Attributes & Ablation Study"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-purple-300" />
            <span>Export Thesis Excel (.xlsx)</span>
          </button>

          <button
            id="btn-run-repo-pipeline"
            onClick={handleExecutePipeline}
            disabled={isRunning || isBenchmarkingAllOptimizers}
            className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-2 shadow-lg shadow-indigo-600/20"
          >
            {isRunning ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                <span>Running Pipeline ({progressPct}%)...</span>
              </>
            ) : (
              <>
                <Play className="h-4 w-4 fill-current" />
                <span>{pipelineResult ? 'Re-Run Whole Pipeline' : 'Run Whole Pipeline on Repository'}</span>
              </>
            )}
          </button>

          {pipelineResult && (
            <>
              <button
                id="btn-download-refactored-zip"
                onClick={handleDownloadZip}
                disabled={isDownloadingZip}
                className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm"
                title="Download all refactored code files with original directory structure"
              >
                {isDownloadingZip ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Archive className="h-3.5 w-3.5 text-cyan-400" />
                )}
                <span>Download Refactored Repo (.zip)</span>
              </button>

              <button
                id="btn-download-pipeline-excel"
                onClick={handleDownloadExcel}
                className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm"
                title="Export complete Microsoft Excel audit spreadsheet"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />
                <span>Export Audit Sheet (.xlsx)</span>
              </button>
            </>
          )}

          {multiOptimizerComparison && (
            <button
              id="btn-download-repo-optimizer-comparison"
              onClick={handleExportComparison}
              className="px-3 py-2.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/40 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm"
              title="Download standalone 12-Optimizer Comparison Workbook (.xlsx) for this repository"
            >
              <Download className="h-3.5 w-3.5 text-amber-400" />
              <span>12-Optimizer Excel</span>
            </button>
          )}
        </div>
      </div>

      {/* Quick Configuration Bar (Optimizers, Ollama LLM, Auto-Download) */}
      <div className="px-5 py-3 bg-slate-950/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Optimizer Pill */}
          <button
            onClick={() => setIsSettingsOpen(!isSettingsOpen)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-850 border border-slate-750 text-slate-200 transition-colors"
            title="Click to configure optimization algorithm and hyperparameters"
          >
            <Zap className="h-3.5 w-3.5 text-indigo-400" />
            <span className="text-slate-400">Optimizer:</span>
            <span className="font-semibold text-indigo-300 font-mono text-[11px]">{optimizerConfig.algorithm}</span>
            <span className="text-[10px] text-slate-500">({optimizerConfig.nTrials} trials)</span>
          </button>

          {/* Run type pill (chosen above the curated repositories before scanning) */}
          <span
            id="pill-run-mode"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 border border-slate-750 text-slate-200"
            title={RUN_MODES[runMode].summary}
          >
            <Zap className="h-3.5 w-3.5 text-emerald-400" />
            <span className="text-slate-400">Run type:</span>
            <span className="font-semibold font-mono text-[11px] text-emerald-300">
              {RUN_MODES[runMode].label}
              {RUN_MODES[runMode].maxLlmFiles != null ? ` · LLM ≤ ${RUN_MODES[runMode].maxLlmFiles} files` : ''}
            </span>
          </span>

          {/* LLM Engine Pill */}
          <button
            onClick={() => setIsSettingsOpen(!isSettingsOpen)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-850 border border-slate-750 text-slate-200 transition-colors"
            title="Click to configure Ollama / Gemini / Heuristic LLM engine"
          >
            <Bot className="h-3.5 w-3.5 text-cyan-400" />
            <span className="text-slate-400">LLM Synthesis:</span>
            <span className="font-semibold text-cyan-300 font-mono text-[11px]">
              {llmProvider === 'ollama'
                ? comparingModels
                  ? `Ollama ALL (${llmModels!.length} models)`
                  : `Ollama (${ollamaConfig.model})`
                : llmProvider === 'gemini'
                  ? `Gemini (${geminiModel})`
                  : isCloud
                    ? `${llmProvider === 'openai' ? 'ChatGPT' : 'Claude'} (${cloudModels[llmProvider as 'openai' | 'anthropic'] || 'server default'})`
                    : 'AST Graph RAG'}
            </span>
          </button>

          {/* SonarQube Pill */}
          <button
            onClick={() => setIsSettingsOpen(!isSettingsOpen)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-850 border border-slate-750 text-slate-200 transition-colors"
            title={serverSonar?.status ? `Server .env SonarQube: ${serverSonar.status}` : 'Configure SonarQube in the pipeline settings'}
          >
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span className="text-slate-400">SonarQube:</span>
            <span className={`font-semibold font-mono text-[11px] ${sonarSettings.url.trim() || serverSonar?.configured ? 'text-emerald-300' : 'text-slate-500'}`}>
              {sonarSettings.url.trim()
                ? `on (${sonarSettings.url.trim()})`
                : serverSonar?.configured
                  ? `on (.env${serverSonar.tokenValid ? '' : ', token not accepted'})`
                  : 'off'}
              {(sonarSettings.url.trim() || serverSonar?.configured) && (sonarSettings.useAsSmellSource ? ' · smells + re-scan' : ' · re-scan only')}
            </span>
          </button>

          {/* Defects4J Pill */}
          <button
            onClick={() => setIsSettingsOpen(!isSettingsOpen)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-850 border border-slate-750 text-slate-200 transition-colors"
            title={`Defects4J ${d4jStatus}`}
          >
            <TestTube className="h-3.5 w-3.5 text-indigo-400" />
            <span className="text-slate-400">Defects4J:</span>
            <span className={`font-semibold font-mono text-[11px] ${d4jActive ? 'text-indigo-300' : 'text-slate-500'}`}>
              {d4jActive
                ? `${d4jProject}-${d4jSettings.bugId}${d4jSettings.version}${d4jSettings.runCoverage ? ' +cov' : ''}${d4jSettings.runMutation ? ' +mut' : ''}`
                : d4jSettings.enabled ? 'n/a for this repo' : 'off'}
            </span>
          </button>

          {/* Optimizer used for the LLM fixes */}
          <button
            onClick={() => setIsSettingsOpen(!isSettingsOpen)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-850 border border-slate-750 text-slate-200 transition-colors"
            title="Whose knee solution decides which smells the LLM refactors"
          >
            <span className="text-slate-400">LLM fixes:</span>
            <span className="font-semibold text-amber-300 font-mono text-[11px]">
              {optimizerSelection === 'benchmark-best' ? 'benchmark winner' : 'selected optimizer'}
            </span>
          </button>

          {/* Benchmark All Optimizers Mode Toggle */}
          <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900/80 border border-amber-500/30 text-slate-300 cursor-pointer select-none hover:bg-slate-850 transition-colors">
            <input
              type="checkbox"
              id="cb-benchmark-all-in-pipeline"
              checked={benchmarkAllMode || optimizerSelection === 'benchmark-best'}
              disabled={optimizerSelection === 'benchmark-best'}
              onChange={(e) => setBenchmarkAllMode(e.target.checked)}
              className="rounded border-slate-700 text-amber-500 focus:ring-amber-500 h-3.5 w-3.5 bg-slate-950"
            />
            <span className="text-[11px] text-amber-200 font-medium">
              Run 12-Optimizer Benchmark in Pipeline
            </span>
          </label>

          {/* Auto-Download Toggle Checkbox */}
          <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900/80 border border-slate-800 text-slate-300 cursor-pointer select-none hover:bg-slate-850 transition-colors">
            <input
              type="checkbox"
              checked={autoDownloadReport}
              onChange={(e) => setAutoDownloadReport(e.target.checked)}
              className="rounded border-slate-700 text-emerald-500 focus:ring-emerald-500 h-3.5 w-3.5 bg-slate-950"
            />
            <span className="text-[11px] text-slate-300">
              Auto-Download Report (.xlsx) on completion
            </span>
          </label>
        </div>

        {/* Configure Toggle Button */}
        <button
          onClick={() => setIsSettingsOpen(!isSettingsOpen)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-all ${
            isSettingsOpen
              ? 'bg-indigo-600 text-white border-indigo-500 shadow-sm'
              : 'bg-slate-900 text-slate-300 border-slate-750 hover:bg-slate-800'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          <span>{isSettingsOpen ? 'Hide Pipeline Settings' : 'Configure Optimizers & Ollama'}</span>
          {isSettingsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Expandable Configuration Drawer: Full Optimizer and Ollama LLM Settings */}
      {isSettingsOpen && (
        <div className="p-5 bg-slate-950 border-b border-slate-800 space-y-4 animate-in fade-in duration-200">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Sliders className="h-4 w-4 text-indigo-400" />
              <h4 className="text-xs font-bold text-slate-200 tracking-wide uppercase">
                Pipeline Execution Engine Configuration
              </h4>
            </div>
            <span className="text-[11px] text-slate-400">
              Matches code snippet optimizer algorithms and Ollama LLM provider controls
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Column 1: Optimizer Algorithm & Hyperparameters */}
            <div className="p-4 bg-slate-900/90 border border-slate-800 rounded-xl space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <div className="p-1 rounded bg-indigo-950 border border-indigo-800 text-indigo-400">
                    <Zap className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-200">Multi-Objective Optimizer Algorithm</span>
                    <p className="text-[10px] text-slate-400">Two minimised objectives: regression risk vs residual debt</p>
                  </div>
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  {optimizerConfig.algorithm}
                </span>
              </div>

              {/* Algorithm Select Dropdown (all 9 choices matching OptimizerStudio) */}
              <div>
                <label className="text-[11px] font-semibold text-slate-300 block mb-1">Select Optimizer</label>
                <select
                  id="pipeline-select-optimizer"
                  value={optimizerConfig.algorithm}
                  onChange={(e) => setOptimizerConfig((prev) => ({ ...prev, algorithm: e.target.value as OptimizerAlgorithm }))}
                  className="w-full bg-slate-950 text-xs text-slate-200 border border-slate-750 rounded-lg px-3 py-2 font-medium focus:ring-1 focus:ring-indigo-500 focus:outline-none"
                >
                  <optgroup label="Proposed hybrid (custom)">
                    <option value="HYBRID_QUANTUM_CIRCULAR_MEMETIC">Hybrid Quantum-Inspired Circular Memetic (HQ-CCMO)</option>
                  </optgroup>
                  <optgroup label="Quantum-inspired (custom)">
                    <option value="QUANTUM_QIEA">Quantum-Inspired Evolutionary Algorithm (QIEA)</option>
                  </optgroup>
                  <optgroup label="Cyclic coordinate (custom)">
                    <option value="CIRCULAR_CYCLIC_COORDINATE">Circular Permutation & Cyclic Coordinate</option>
                  </optgroup>
                  <optgroup label="Hybrids (library + custom)">
                    <option value="HYBRID_NSGA2_LOCAL_SEARCH">🔬 Hybrid Memetic NSGA-II + Local Search</option>
                    <option value="HYBRID_MOTPE_NSGA3">📐 Hybrid Optuna MOTPE + NSGA-III Reference Directions</option>
                    <option value="HYBRID_GA_GREEDY">⚡ Hybrid GA + Graph Blast-Radius Decomposition</option>
                    <option value="HYBRID_CMAES_SIMULATED_ANNEALING">🔥 Hybrid CMA-ES + Metropolis Simulated Annealing</option>
                  </optgroup>
                  <optgroup label="Standard Optimizers">
                    <option value="OPTUNA_MOTPE">Optuna MOTPE (Tree Parzen Estimator)</option>
                    <option value="OPTUNA_NSGA2">Optuna NSGA-II Sampler</option>
                    <option value="OPTUNA_CMAES">Optuna CMA-ES (Tchebycheff decomposition)</option>
                    <option value="PYMOO_NSGA2">PyMoo Classic NSGA-II</option>
                    <option value="GREEDY_BASELINE">Greedy Heuristic Baseline</option>
                  </optgroup>
                </select>
              </div>

              {/* Hyperparameters Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                <div>
                  <label className="text-[10px] text-slate-400 block">Evaluation budget per run</label>
                  <input
                    type="number"
                    min={100}
                    max={20000}
                    step={100}
                    value={optimizerConfig.nTrials}
                    onChange={(e) => setOptimizerConfig((prev) => ({ ...prev, nTrials: Number(e.target.value) || 3000 }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block">Risk Weight (0.5-3)</label>
                  <input
                    type="number"
                    step={0.1}
                    min={0.5}
                    max={3.0}
                    value={optimizerConfig.riskToleranceWeight}
                    onChange={(e) => setOptimizerConfig((prev) => ({ ...prev, riskToleranceWeight: Number(e.target.value) || 1.5 }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block">Debt Weight (0.5-3)</label>
                  <input
                    type="number"
                    step={0.1}
                    min={0.5}
                    max={3.0}
                    value={optimizerConfig.debtPriorityWeight}
                    onChange={(e) => setOptimizerConfig((prev) => ({ ...prev, debtPriorityWeight: Number(e.target.value) || 1.2 }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block">Max Method LOC</label>
                  <input
                    type="number"
                    min={5}
                    max={50}
                    value={optimizerConfig.maxMethodLines}
                    onChange={(e) => setOptimizerConfig((prev) => ({ ...prev, maxMethodLines: Number(e.target.value) || 10 }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block">Max Parameters</label>
                  <input
                    type="number"
                    min={2}
                    max={6}
                    value={optimizerConfig.maxParamsAllowed}
                    onChange={(e) => setOptimizerConfig((prev) => ({ ...prev, maxParamsAllowed: Number(e.target.value) || 3 }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400 block">Max Complexity</label>
                  <input
                    type="number"
                    min={2}
                    max={10}
                    value={optimizerConfig.maxComplexityAllowed}
                    onChange={(e) => setOptimizerConfig((prev) => ({ ...prev, maxComplexityAllowed: Number(e.target.value) || 3 }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200"
                  />
                </div>
              </div>
            </div>

            {/* Column 2: LLM Refactoring Engine & Ollama Configuration */}
            <div className="p-4 bg-slate-900/90 border border-slate-800 rounded-xl space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <div className="p-1 rounded bg-cyan-950 border border-cyan-800 text-cyan-400">
                    <Bot className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-200">LLM Refactoring Provider</span>
                    <p className="text-[10px] text-slate-400">Select local Ollama model, Google Gemini, or AST Graph RAG</p>
                  </div>
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                  {llmProvider.toUpperCase()}
                </span>
              </div>

              {/* Provider Radio Pills */}
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setLlmProvider('ollama')}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                    llmProvider === 'ollama'
                      ? 'bg-cyan-600/20 border-cyan-500 text-cyan-300 shadow-sm'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Bot className="h-3.5 w-3.5" />
                  <span>Ollama (Local)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setLlmProvider('gemini')}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                    llmProvider === 'gemini'
                      ? 'bg-indigo-600/20 border-indigo-500 text-indigo-300 shadow-sm'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Gemini 2.5</span>
                </button>

                {(['openai', 'anthropic'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setLlmProvider(p)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                      llmProvider === p
                        ? 'bg-violet-600/20 border-violet-500 text-violet-300 shadow-sm'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{p === 'openai' ? 'ChatGPT (OpenAI)' : 'Claude (Anthropic)'}</span>
                  </button>
                ))}

                <button
                  type="button"
                  onClick={() => setLlmProvider('heuristic')}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                    llmProvider === 'heuristic'
                      ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300 shadow-sm'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>AST Graph RAG</span>
                </button>
              </div>

              {/* Ollama Options Section */}
              {llmProvider === 'ollama' && (
                <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-lg space-y-3">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="flex-1">
                      <label className="text-[10px] text-slate-400 block mb-1">Ollama Base URL</label>
                      <input
                        type="text"
                        value={ollamaConfig.baseUrl}
                        onChange={(e) => setOllamaConfig((prev) => ({ ...prev, baseUrl: e.target.value }))}
                        placeholder="http://localhost:11434"
                        className="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-200 font-mono"
                      />
                    </div>
                    <div className="flex items-end">
                      <button
                        type="button"
                        onClick={checkOllama}
                        disabled={isTestingOllama}
                        className="px-3 py-1 bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 rounded text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                      >
                        {isTestingOllama ? (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                        ) : (
                          <Globe className="h-3.5 w-3.5 text-cyan-400" />
                        )}
                        <span>Test Connection</span>
                      </button>
                    </div>
                  </div>

                  {/* Ollama Model Selector */}
                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">Ollama Model</label>
                    {comparingModels && (
                      <p className="text-[10px] text-amber-300 mb-1">
                        ALL is selected in the Import GitHub setup: the pipeline compares {llmModels!.join(', ')}; this field is not used.
                      </p>
                    )}
                    <div className="flex gap-2">
                      <select
                        value={availableModels.includes(ollamaConfig.model) ? ollamaConfig.model : 'custom'}
                        onChange={(e) => {
                          if (e.target.value !== 'custom') {
                            setOllamaConfig((prev) => ({ ...prev, model: e.target.value }));
                          }
                        }}
                        className="flex-1 bg-slate-900 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200 font-mono"
                      >
                        {availableModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                        <option value="custom">-- Custom Model Name --</option>
                      </select>

                      <input
                        type="text"
                        value={ollamaConfig.model}
                        onChange={(e) => setOllamaConfig((prev) => ({ ...prev, model: e.target.value }))}
                        placeholder="e.g. qwen2.5-coder:7b"
                        className="w-40 bg-slate-900 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200 font-mono"
                        title="Enter exact model tag as pulled in Ollama"
                      />
                    </div>
                  </div>

                  {/* Ollama Status Feedback */}
                  {ollamaStatus && (
                    <div
                      className={`p-2 rounded text-[11px] flex items-center gap-1.5 ${
                        ollamaStatus.connected
                          ? 'bg-emerald-950/50 border border-emerald-800/60 text-emerald-300'
                          : 'bg-amber-950/50 border border-amber-800/60 text-amber-300'
                      }`}
                    >
                      {ollamaStatus.connected ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertCircle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                      )}
                      <span>{ollamaStatus.message}</span>
                    </div>
                  )}

                  {/* Temperature slider */}
                  <div className="flex items-center justify-between text-[11px] pt-1">
                    <span className="text-slate-400">Temperature: {ollamaConfig.temperature}</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={ollamaConfig.temperature}
                      onChange={(e) => setOllamaConfig((prev) => ({ ...prev, temperature: parseFloat(e.target.value) }))}
                      className="w-32 accent-cyan-500"
                    />
                  </div>
                </div>
              )}

              {/* Gemini Options Section */}
              {llmProvider === 'gemini' && (
                <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-lg space-y-2">
                  <label className="text-[10px] text-slate-400 block">Gemini Model</label>
                  <select
                    value={geminiModel}
                    onChange={(e) => setGeminiModel(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-200 font-mono"
                  >
                    <option value="gemini-2.5-flash">gemini-2.5-flash</option>
                    <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                  </select>
                </div>
              )}

              {/* ChatGPT / Claude Options Section */}
              {isCloud && (
                <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-lg space-y-2">
                  {(() => {
                    const p = llmProvider as 'openai' | 'anthropic';
                    const info = cloudCatalog?.[p];
                    const listId = `cloud-models-${p}`;
                    return (
                      <>
                        <label className="text-[10px] text-slate-400 block">
                          {p === 'openai' ? 'OpenAI' : 'Anthropic'} model id (empty = {p === 'openai' ? 'OPENAI_MODEL' : 'ANTHROPIC_MODEL'} from the server .env)
                        </label>
                        <input
                          list={listId}
                          value={cloudModels[p]}
                          onChange={(e) => setCloudModels({ ...cloudModels, [p]: e.target.value.trim() })}
                          placeholder="server default"
                          className="w-full bg-slate-900 border border-slate-800 rounded px-2.5 py-1 text-xs text-slate-200 font-mono"
                        />
                        <datalist id={listId}>{(info?.models || []).map((m) => <option key={m} value={m} />)}</datalist>
                        <p className="text-[10px] text-slate-500">
                          {!cloudCatalog
                            ? 'Checking the API key...'
                            : !info?.configured
                              ? `${p === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'} is not set in the server .env (keys never reach the browser).`
                              : info.error
                                ? `Key configured, but listing models failed: ${info.error}`
                                : `Key configured; ${info.models?.length ?? 0} models available. Paid API: every refactoring and repair call is billed to your account.`}
                        </p>
                      </>
                    );
                  })()}
                </div>
              )}

              {/* Heuristic Notice */}
              {llmProvider === 'heuristic' && (
                <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-lg text-[11px] text-slate-400">
                  No code is generated with this option (the previous template "refactoring" broke behaviour and was removed). Select Ollama or Gemini to refactor.
                </div>
              )}
            </div>

            {/* Column 3: benchmark + verification settings */}
            <div className="p-4 bg-slate-900/90 border border-amber-900/40 rounded-xl space-y-3 lg:col-span-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-bold text-slate-200">Multi-optimizer benchmark (12 algorithms, Python service)</span>
                  <p className="text-[10px] text-slate-400">
                    Equal evaluation budget ({optimizerConfig.nTrials} per run), independent seeded runs, Mann-Whitney U + A12 with Holm correction.
                    Optuna MOTPE dominates runtime (≈7 min per run at 3000 evaluations on ~150 smells); equal tuning roughly doubles total time.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 text-amber-200">
                    <input type="checkbox" checked={benchmarkAllMode || optimizerSelection === 'benchmark-best'} disabled={optimizerSelection === 'benchmark-best'}
                      onChange={(e) => setBenchmarkAllMode(e.target.checked)} /> run in pipeline
                  </label>
                  <select
                    id="pipeline-select-optimizer-for-llm"
                    value={optimizerSelection}
                    onChange={(e) => setOptimizerSelection(e.target.value as OptimizerSelectionMode)}
                    className="bg-slate-950 border border-slate-800 rounded px-1 py-0.5 text-slate-200"
                    title="Whose knee solution decides which smells the LLM refactors"
                  >
                    <option value="selected">LLM fixes: selected optimizer ({optimizerConfig.algorithm})</option>
                    <option value="benchmark-best">LLM fixes: benchmark winner (highest median HV)</option>
                  </select>
                  <label className="flex items-center gap-1.5 text-amber-200">
                    <input type="checkbox" checked={verification.includeAblation !== false} onChange={(e) => setVerification((v) => ({ ...v, includeAblation: e.target.checked }))} /> + ablation M0–M5
                  </label>
                  <select
                    id="pipeline-select-seeding"
                    value={optimizerConfig.seeding ?? 'extremes'}
                    onChange={(e) => setOptimizerConfig((p) => ({ ...p, seeding: e.target.value as 'extremes' | 'none' }))}
                    className="bg-slate-950 border border-slate-800 rounded px-1 py-0.5 text-slate-200"
                    title="Fair initialisation: give every optimizer the two extreme plans"
                  >
                    <option value="extremes">seed extremes (fair)</option>
                    <option value="none">no seeding</option>
                  </select>
                  <label className="flex items-center gap-1.5 text-amber-200" title="4 configurations per optimizer, separate seeds, best median HV">
                    <input type="checkbox" checked={!!optimizerConfig.tune} onChange={(e) => setOptimizerConfig((p) => ({ ...p, tune: e.target.checked }))} /> equal tuning
                  </label>
                  <label className="flex items-center gap-1.5 text-slate-300">
                    runs
                    <input type="number" min={2} max={50} value={optimizerConfig.benchmarkRuns ?? QUICK_CHECK_RUNS}
                      onChange={(e) => setOptimizerConfig((p) => ({ ...p, benchmarkRuns: Math.max(2, Number(e.target.value) || QUICK_CHECK_RUNS) }))}
                      className="w-14 bg-slate-950 border border-slate-800 rounded px-1 py-0.5" />
                  </label>
                  <span className={`text-[10px] ${(optimizerConfig.benchmarkRuns ?? QUICK_CHECK_RUNS) < 30 ? 'text-amber-400' : 'text-emerald-400'}`}>
                    {(optimizerConfig.benchmarkRuns ?? QUICK_CHECK_RUNS) < 30 ? 'quick check (too few runs for significant statistics; ≥ 30 for thesis)' : 'thesis-grade run count'}
                  </span>
                  <button type="button" onClick={handleRunAllOptimizers} disabled={isRunning || isBenchmarkingAllOptimizers}
                    className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-lg font-bold flex items-center gap-1.5">
                    {isBenchmarkingAllOptimizers ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                    {isBenchmarkingAllOptimizers ? 'Running (can take minutes)…' : 'Run benchmark now'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-800">
                <div className="space-y-1.5">
                  <span className="font-semibold text-slate-200">Behavioural verification (repository's own tests)</span>
                  <input placeholder="test command, e.g. mvn -q test   |   pytest --junitxml=reports/junit.xml   |   npx jest --ci"
                    value={verification.testCommand} onChange={(e) => setVerification((v) => ({ ...v, testCommand: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 font-mono" />
                  <input placeholder="optional build command, e.g. mvn -q -DskipTests compile"
                    value={verification.buildCommand} onChange={(e) => setVerification((v) => ({ ...v, buildCommand: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 font-mono" />
                  <input placeholder="extra JUnit XML paths (comma separated, optional)"
                    value={(verification.junitReportPaths || []).join(',')}
                    onChange={(e) => setVerification((v) => ({ ...v, junitReportPaths: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 font-mono" />
                  <input type="password" placeholder="GitHub token for cloning private repos (optional)"
                    value={verification.githubToken} onChange={(e) => setVerification((v) => ({ ...v, githubToken: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 font-mono" />
                  <p className="text-[10px] text-slate-500">The server clones the repo twice (original / refactored), runs the commands, and compares JUnit results test by test.</p>
                </div>
                <div className="space-y-1.5">
                  <span className="font-semibold text-slate-200">SonarQube smell audit + re-scan before / after (real scanner)</span>
                  <p className={`text-[10px] ${serverSonar?.configured ? (serverSonar.tokenValid ? 'text-emerald-400' : 'text-amber-400') : 'text-slate-500'}`}>
                    {serverSonar?.configured
                      ? `Server .env: ${serverSonar.url} — ${serverSonar.status}; token ${serverSonar.tokenConfigured ? (serverSonar.tokenValid ? 'valid' : 'INVALID / not accepted') : 'missing (set SONAR_TOKEN)'}. Fields below override it.`
                      : 'No SONAR_URL in the server .env: enter the URL and token here (not saved).'}
                  </p>
                  <input placeholder={serverSonar?.configured ? `SonarQube URL (default ${serverSonar.url})` : 'SonarQube URL, e.g. http://localhost:9000'}
                    value={sonarSettings.url} onChange={(e) => setSonarSettings((v) => ({ ...v, url: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 font-mono" />
                  <input type="password" placeholder={serverSonar?.tokenConfigured ? 'SonarQube token (default from .env)' : 'SonarQube token'}
                    value={sonarSettings.token} onChange={(e) => setSonarSettings((v) => ({ ...v, token: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 font-mono" />
                  <label className="flex items-center gap-1.5 text-slate-300">
                    <input type="checkbox" checked={sonarSettings.useAsSmellSource}
                      onChange={(e) => setSonarSettings((v) => ({ ...v, useAsSmellSource: e.target.checked }))} />
                    use SonarQube issues as smells for the optimizers (together with the heuristic analyzer)
                  </label>
                  <input placeholder={`project key base (default metarefactor-${summary.repoName})`}
                    value={sonarSettings.projectKeyBase} onChange={(e) => setSonarSettings((v) => ({ ...v, projectKeyBase: e.target.value }))}
                    className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 font-mono" />
                  <p className="text-[10px] text-slate-500">Requires sonar-scanner on the server (SONAR_SCANNER_BIN). Creates projects &lt;key&gt;-before and &lt;key&gt;-after.</p>
                </div>

                <div id="pipeline-defects4j-settings" className="space-y-1.5 md:col-span-2 pt-2 border-t border-slate-800">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 font-semibold text-slate-200">
                      <input type="checkbox" checked={d4jSettings.enabled} onChange={(e) => setD4jSettings((v) => ({ ...v, enabled: e.target.checked }))} />
                      Defects4J verification (default on)
                    </label>
                    <select
                      value={d4jSettings.projectOverride}
                      onChange={(e) => setD4jSettings((v) => ({ ...v, projectOverride: e.target.value }))}
                      className="bg-slate-950 border border-slate-800 rounded px-1 py-0.5 text-slate-200"
                      title="Defects4J project (auto-detected from the repository URL)"
                    >
                      <option value="">{detectedD4jProject ? `auto: ${detectedD4jProject}` : 'auto: not a Defects4J repo'}</option>
                      {DEFECTS4J_PROJECT_IDS.map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                    <label className="flex items-center gap-1.5 text-slate-300">
                      bug
                      <input type="number" min={1} value={d4jSettings.bugId}
                        onChange={(e) => setD4jSettings((v) => ({ ...v, bugId: Math.max(1, Number(e.target.value) || 1) }))}
                        className="w-14 bg-slate-950 border border-slate-800 rounded px-1 py-0.5" />
                    </label>
                    <select value={d4jSettings.version} onChange={(e) => setD4jSettings((v) => ({ ...v, version: e.target.value as 'b' | 'f' }))}
                      className="bg-slate-950 border border-slate-800 rounded px-1 py-0.5 text-slate-200">
                      <option value="f">fixed (f) — regression check</option>
                      <option value="b">buggy (b)</option>
                    </select>
                    <label className="flex items-center gap-1.5 text-slate-300">
                      <input type="checkbox" checked={d4jSettings.runCoverage} onChange={(e) => setD4jSettings((v) => ({ ...v, runCoverage: e.target.checked }))} /> coverage
                    </label>
                    <label className="flex items-center gap-1.5 text-slate-300">
                      <input type="checkbox" checked={d4jSettings.runMutation} onChange={(e) => setD4jSettings((v) => ({ ...v, runMutation: e.target.checked }))} /> mutation (slow)
                    </label>
                  </div>
                  <p className={`text-[10px] ${d4jActive ? 'text-emerald-400' : 'text-slate-500'}`}>
                    {d4jActive
                      ? `Active: the pipeline refactors the scanned files as they exist in Defects4J ${d4jProject}-${d4jSettings.bugId}${d4jSettings.version} (not GitHub HEAD, which would not compile there) and verifies them with defects4j compile + all developer tests. Defects4J ${d4jStatus}.`
                      : d4jSettings.enabled
                        ? 'Inactive: this repository is not a Defects4J subject (choose a project manually if it is one). The pipeline uses GitHub HEAD and the repository test command above.'
                        : 'Off: the pipeline uses GitHub HEAD and the repository test command above.'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {savedResultsNotice && (
        <div
          id="saved-results-notice"
          className={`p-3 border-b text-xs flex items-center gap-2.5 ${
            savedResultsNotice.ok ? 'bg-cyan-950/40 border-cyan-800/60 text-cyan-200' : 'bg-rose-950/40 border-rose-800/60 text-rose-300'
          }`}
        >
          {savedResultsNotice.ok ? <Archive className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
          <span className="font-mono text-[11px] break-all">{savedResultsNotice.text}</span>
        </div>
      )}

      {pipelineResult && <ClosedLoopResultPanel result={pipelineResult} />}

      {pipelineResult && (
        <LlmModelComparisonPanel comparison={pipelineResult.modelComparison} tokenUsage={pipelineResult.tokenUsage} compileRepair={pipelineResult.compileRepair} />
      )}

      {/* Auto-Download Notice Banner (Shown after pipeline completion) */}
      {autoDownloadNotice && (
        <div className="p-3.5 bg-emerald-950/40 border-b border-emerald-800/60 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center space-x-2.5">
            <div className="p-1 rounded-full bg-emerald-500/20 text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
            </div>
            <div>
              <span className="font-bold text-emerald-300">Detailed Audit Record Automatically Downloaded!</span>
              <p className="text-[11px] text-emerald-400/90 mt-0.5">{autoDownloadNotice}</p>
            </div>
          </div>
          <div className="flex items-center space-x-2">
            <button
              onClick={handleDownloadExcel}
              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-xs font-semibold flex items-center gap-1"
            >
              <Download className="h-3 w-3" />
              <span>Download Excel Again</span>
            </button>
            <button
              onClick={() => setAutoDownloadNotice(null)}
              className="p-1 text-emerald-400 hover:text-emerald-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Pipeline Progress Stepper Bar */}
      <div className="p-4 bg-slate-950/90 border-b border-slate-800 space-y-3">
        <div className="flex items-center justify-between text-xs">
          <div className="flex items-center space-x-2">
            <span className="font-semibold text-slate-300">Pipeline Execution Stages:</span>
            <span className="text-slate-400 font-mono text-[11px] truncate max-w-md">
              {statusMessage}
            </span>
          </div>
          <span className="font-mono font-bold text-cyan-400 text-xs">{progressPct}%</span>
        </div>

        {/* Progress Bar Line */}
        <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${
              currentStage === 'failed'
                ? 'bg-rose-500'
                : currentStage === 'completed'
                ? 'bg-emerald-500'
                : 'bg-gradient-to-r from-indigo-500 via-cyan-400 to-emerald-400'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Stepper Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-1">
          {STAGES.map((s, idx) => {
            const status = getStageStatus(s.key);
            const Icon = s.icon;
            return (
              <div
                key={s.key}
                className={`p-2.5 rounded-lg border transition-all ${
                  status === 'active'
                    ? 'bg-indigo-950/70 border-indigo-500 text-white shadow-md ring-1 ring-indigo-500/50'
                    : status === 'completed'
                    ? 'bg-slate-900/90 border-emerald-500/40 text-slate-200'
                    : 'bg-slate-950/50 border-slate-800/80 text-slate-500'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono text-slate-400">Step {idx + 1}</span>
                  {status === 'active' && <RefreshCw className="h-3 w-3 text-cyan-400 animate-spin" />}
                  {status === 'completed' && <CheckCircle2 className="h-3 w-3 text-emerald-400" />}
                </div>
                <div className="flex items-center space-x-1.5 mt-1.5">
                  <Icon className={`h-3.5 w-3.5 ${status === 'active' ? 'text-indigo-400' : status === 'completed' ? 'text-emerald-400' : 'text-slate-600'}`} />
                  <span className="text-xs font-semibold truncate">{s.label}</span>
                </div>
                <p className="text-[10px] text-slate-400 truncate mt-0.5">{s.desc}</p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Post-Execution Performance Metrics KPI Banner */}
      {pipelineResult && (
        <div className="p-4 bg-slate-900/80 border-b border-slate-800">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg">
              <span className="text-slate-400 text-[10px] block">Heuristic smells no longer detected</span>
              <div className="flex items-baseline space-x-1 mt-0.5">
                <span className="text-lg font-bold text-emerald-400">{pipelineResult.remediatedSmellsCount}</span>
                <span className="text-[10px] text-slate-500">/ {pipelineResult.initialTotalSmells}</span>
              </div>
              <span className="text-[10px] text-emerald-400/90 font-medium">
                {pipelineResult.initialTotalSmells ? Math.round((pipelineResult.remediatedSmellsCount / pipelineResult.initialTotalSmells) * 100) : 0}% (re-analysed)
              </span>
            </div>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg">
              <span className="text-slate-400 text-[10px] block">Est. remediation effort removed</span>
              <div className="text-lg font-bold text-amber-400 mt-0.5">
                {Math.round(pipelineResult.remediatedDebtMinutes / 60)}h {pipelineResult.remediatedDebtMinutes % 60}m
              </div>
              <span className="text-[10px] text-slate-400">
                Reduced from {Math.round(pipelineResult.initialTotalDebtMinutes / 60)}h
              </span>
            </div>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg">
              <span className="text-slate-400 text-[10px] block">Branch complexity change</span>
              <div className="text-lg font-bold text-cyan-400 mt-0.5">
                {pipelineResult.overallComplexityReductionPct > 0 ? '-' : '+'}{Math.abs(pipelineResult.overallComplexityReductionPct)}%
              </div>
              <span className="text-[10px] text-slate-400">
                Avg: {pipelineResult.avgInitialComplexity} → {pipelineResult.avgRefactoredComplexity}
              </span>
            </div>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg">
              <span className="text-slate-400 text-[10px] block">Test-based accuracy / F1</span>
              <div className="text-lg font-bold text-indigo-400 mt-0.5">
                {nmPct(pipelineResult.benchmarkMetrics.accuracy)}
              </div>
              <span className="text-[10px] text-slate-400">
                F1: {nm(pipelineResult.benchmarkMetrics.f1Score, 3)} | P: {nmPct(pipelineResult.benchmarkMetrics.precision, 0)}
              </span>
            </div>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg">
              <span className="text-slate-400 text-[10px] block">Test verification</span>
              <div className={`text-lg font-bold mt-0.5 ${pipelineResult.testVerification?.verdict === 'NO_REGRESSIONS' ? 'text-emerald-400' : pipelineResult.testVerification ? 'text-rose-400' : 'text-slate-500'}`}>
                {pipelineResult.testVerification?.verdict ?? 'not run'}
              </div>
              <span className="text-[10px] text-slate-400">
                {pipelineResult.testVerification ? `${pipelineResult.testVerification.regressions.length} regression(s)` : 'configure a test command'}
              </span>
            </div>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg">
              <span className="text-slate-400 text-[10px] block">Engine & Optimizer</span>
              <div className="text-xs font-bold text-purple-400 mt-1 truncate" title={pipelineResult.optimizerUsed?.algorithm || 'OPTUNA_MOTPE'}>
                {pipelineResult.optimizerUsed?.algorithm?.replace('HYBRID_', '') || 'OPTUNA_MOTPE'}
              </div>
              <span className="text-[10px] text-slate-400 truncate block">
                {pipelineResult.llmProviderUsed === 'ollama'
                  ? `Ollama: ${pipelineResult.ollamaModelUsed || DEFAULT_OLLAMA_MODEL}`
                  : pipelineResult.llmProviderUsed === 'gemini'
                  ? 'Gemini'
                  : pipelineResult.llmModelUsed
                  ? pipelineResult.llmModelUsed
                  : 'no LLM (nothing refactored)'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Main Body: File Breakdown Explorer and Logs Terminal */}
      <div className="p-5 space-y-5">
        {/* Man-in-the-Middle Post-Pareto Verification & Arbitration Gate */}
        {pipelineResult && (
          <div className="space-y-3">
            <ManInTheMiddleReviewGate
              initialBranch={summary.branch}
              onDecisionSubmitted={(approved, candidateId, notes) => {
                setLogs((prev) => [
                  ...prev,
                  {
                    timestamp: new Date().toLocaleTimeString(),
                    stage: 'completed',
                    message: `[Man-in-the-Middle Gate] Human Reviewer Decision: ${approved ? 'APPROVED & MERGED' : 'VETOED'} (Candidate: ${candidateId}, Notes: ${notes || 'None'})`,
                    type: approved ? 'success' : 'warn',
                  },
                ]);
              }}
            />
          </div>
        )}

        {/* View Switcher: Processed Files vs 9-Optimizer Benchmark */}
        <div className="flex flex-wrap items-center justify-between border-b border-slate-800 pb-3 gap-2">
          <div className="flex items-center space-x-2">
            <button
              type="button"
              id="tab-view-repo-files"
              onClick={() => setActiveViewMode('files')}
              className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeViewMode === 'files'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'bg-slate-800/80 text-slate-400 hover:text-slate-200 hover:bg-slate-800 border border-slate-700/50'
              }`}
            >
              <FileCode className="h-3.5 w-3.5" />
              <span>
                {pipelineResult
                  ? `Processed Files (${pipelineResult.refactoredFiles?.length || 0})`
                  : `Scanned Files (${summary?.files?.length || 0})`}
              </span>
            </button>

            <button
              type="button"
              id="tab-view-repo-knowledge-graph"
              onClick={() => {
                setSelectedFileForGraph(null);
                setActiveViewMode('knowledge_graph');
              }}
              className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeViewMode === 'knowledge_graph'
                  ? 'bg-cyan-600 text-white shadow-md shadow-cyan-600/30'
                  : 'bg-slate-800/80 text-cyan-400/90 hover:text-cyan-300 hover:bg-slate-800 border border-cyan-500/30'
              }`}
            >
              <Network className="h-3.5 w-3.5" />
              <span>Knowledge Graph (Before / After)</span>
              <span className="px-1.5 py-0.2 rounded text-[10px] bg-cyan-950 text-cyan-300 font-mono border border-cyan-800">
                Graph RAG
              </span>
            </button>

            <button
              type="button"
              id="tab-view-repo-benchmark"
              onClick={() => setActiveViewMode('benchmark')}
              className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeViewMode === 'benchmark'
                  ? 'bg-amber-600 text-white shadow-md shadow-amber-600/30'
                  : 'bg-slate-800/80 text-amber-400/90 hover:text-amber-300 hover:bg-slate-800 border border-amber-500/30'
              }`}
            >
              <Award className="h-3.5 w-3.5" />
              <span>Optimizer Benchmark</span>
              {multiOptimizerComparison && (
                <span className="px-1.5 py-0.2 rounded text-[10px] bg-amber-950 text-amber-300 font-mono border border-amber-800">
                  {multiOptimizerComparison.entries?.length || 0} Algos
                </span>
              )}
            </button>

            <button
              type="button"
              id="tab-view-repo-ablation"
              onClick={() => setActiveViewMode('ablation')}
              className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeViewMode === 'ablation'
                  ? 'bg-purple-600 text-white shadow-md shadow-purple-600/30'
                  : 'bg-slate-800/80 text-purple-400/90 hover:text-purple-300 hover:bg-slate-800 border border-purple-500/30'
              }`}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              <span>Quality Attributes & Ablation Study</span>
              <span className="px-1.5 py-0.2 rounded text-[10px] bg-purple-950 text-purple-300 font-mono border border-purple-800">
                M0–M5 Ablation
              </span>
            </button>

            <button
              type="button"
              id="tab-view-repo-thesis-plots"
              onClick={() => setActiveViewMode('thesis_plots')}
              className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                activeViewMode === 'thesis_plots'
                  ? 'bg-gradient-to-r from-pink-600 to-purple-600 text-white shadow-md shadow-pink-600/30'
                  : 'bg-slate-800/80 text-pink-400 hover:text-pink-300 hover:bg-slate-800 border border-pink-500/30'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>Thesis Research Plots (30)</span>
              <span className="px-1.5 py-0.2 rounded text-[10px] bg-pink-950 text-pink-300 font-mono border border-pink-800">
                Master's Suite
              </span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {activeViewMode === 'ablation' && (
              <>
                <button
                  type="button"
                  id="btn-download-complete-archive-tab"
                  onClick={handleDownloadCompleteResearchArchive}
                  disabled={isDownloadingArchive}
                  className="flex items-center space-x-1.5 px-3 py-1.5 bg-gradient-to-r from-pink-600 to-purple-600 hover:from-pink-500 hover:to-purple-500 text-white rounded-lg text-xs font-bold transition-all shadow-sm cursor-pointer disabled:opacity-50"
                  title="Download Complete Research Archive (.zip) with all datasets, Excel, CSV, and code"
                >
                  {isDownloadingArchive ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Archive className="h-3.5 w-3.5 text-pink-200" />
                  )}
                  <span>Download All Data (.zip)</span>
                </button>

                <button
                  type="button"
                  id="btn-export-qa-ablation-tab"
                  onClick={handleExportQualityAttributesAndAblationExcel}
                  className="flex items-center space-x-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white rounded-lg text-xs font-bold transition-colors shadow-sm cursor-pointer"
                  title="Download Comprehensive 4-Sheet Master's Thesis Excel Workbook (.xlsx)"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-200" />
                  <span>Export Thesis Excel (.xlsx)</span>
                </button>

                <button
                  type="button"
                  id="btn-export-ablation-csv-tab"
                  onClick={handleExportAblationCSV}
                  className="flex items-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-cyan-300 border border-cyan-500/30 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                  title="Download Ablation Study CSV"
                >
                  <Download className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Ablation CSV</span>
                </button>
              </>
            )}

            {activeViewMode === 'benchmark' && multiOptimizerComparison && (
              <button
                onClick={handleExportComparison}
                className="flex items-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-amber-300 border border-amber-500/40 rounded-lg text-xs font-medium transition-colors shadow-sm cursor-pointer"
                title="Download Optimizer Comparison Workbook (.xlsx)"
              >
                <Download className="h-3.5 w-3.5 text-amber-400" />
                <span>Download Benchmark (.xlsx)</span>
              </button>
            )}
          </div>
        </div>

        {/* View 1: Processed Files Explorer */}
        {activeViewMode === 'files' && (
          pipelineResult ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2">
                    <span>Repository Files Processed ({pipelineResult.refactoredFiles?.length || 0})</span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                      {pipelineResult.filesRefactoredCount} Refactored • {pipelineResult.filesCleanCount} Preserved
                    </span>
                  </h4>
                  <p className="text-[11px] text-slate-400">
                    Inspect diffs, view metrics deltas, or load any individual file directly into the Refactoring Studio
                  </p>
                </div>

                {/* Search and filter controls */}
                <div className="flex items-center space-x-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-500 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      placeholder="Search file name..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="bg-slate-950 border border-slate-800 text-xs pl-8 pr-2.5 py-1 rounded-md text-slate-200 placeholder:text-slate-600 focus:outline-none focus:ring-1 focus:ring-indigo-500 w-48"
                    />
                  </div>

                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as any)}
                    className="bg-slate-950 border border-slate-800 text-xs px-2.5 py-1 rounded-md text-slate-300 focus:outline-none"
                  >
                    <option value="all">All Files</option>
                    <option value="REFACTORED">Refactored Only</option>
                    <option value="CLEAN_PRESERVED">Preserved Only</option>
                  </select>
                </div>
              </div>

              {/* Table */}
              <div className="border border-slate-800 rounded-lg overflow-hidden bg-slate-950/70 divide-y divide-slate-800/70">
                {filteredFiles.map((file, idx) => (
                  <div
                    key={idx}
                    className="p-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-900/60 transition-colors text-xs"
                  >
                    <div className="flex items-center space-x-3 overflow-hidden min-w-[280px] max-w-md">
                      <FileCode className={`h-4 w-4 shrink-0 ${file.status === 'REFACTORED' ? 'text-indigo-400' : 'text-slate-500'}`} />
                      <div className="truncate">
                        <div className="font-mono text-slate-200 font-semibold truncate flex items-center gap-1.5">
                          <span>{file.fileName}</span>
                          <span className="text-[10px] text-slate-500">({file.language})</span>
                        </div>
                        <div className="text-[10px] text-slate-500 truncate font-mono">
                          {file.path}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center space-x-4 font-mono text-[11px] shrink-0">
                      <div className="text-right">
                        <span className="text-[10px] text-slate-500 block">Complexity</span>
                        <span className="text-slate-300">
                          {file.originalComplexity} → {file.refactoredComplexity}
                          {file.cyclomaticReductionPct > 0 && (
                            <span className="text-emerald-400 text-[10px] ml-1">(-{file.cyclomaticReductionPct}%)</span>
                          )}
                        </span>
                      </div>

                      <div className="text-right">
                        <span className="text-[10px] text-slate-500 block">Remediation</span>
                        <span className={file.status === 'REFACTORED' ? 'text-rose-300' : 'text-emerald-400'}>
                          {file.status === 'REFACTORED' ? `${file.smellsFixed?.length || 0} fixed` : '0 smells'}
                        </span>
                      </div>

                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          file.status === 'REFACTORED'
                            ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                            : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                        }`}
                      >
                        {file.status === 'REFACTORED' ? 'REFACTORED' : 'CLEAN'}
                      </span>

                      {/* Button: Inspect Diff */}
                      <button
                        id={`btn-diff-${idx}`}
                        onClick={() => setSelectedFileForDiff(file)}
                        className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded text-xs flex items-center gap-1 transition-all"
                        title="Inspect side-by-side Before/After diff"
                      >
                        <Eye className="h-3 w-3 text-cyan-400" />
                        <span>Diff</span>
                      </button>

                      {/* Button: View in Knowledge Graph */}
                      <button
                        id={`btn-graph-${idx}`}
                        onClick={() => {
                          setSelectedFileForGraph(file.path);
                          setActiveViewMode('knowledge_graph');
                        }}
                        className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/30 rounded text-xs flex items-center gap-1 transition-all"
                        title="View file in Architectural Knowledge Graph"
                      >
                        <Network className="h-3 w-3 text-cyan-400" />
                        <span>Graph</span>
                      </button>

                      {/* Button: Load into Studio */}
                      {onLoadFileToWorkspace && (
                        <button
                          id={`btn-load-studio-${idx}`}
                          onClick={() =>
                            onLoadFileToWorkspace(
                              file.refactoredCode,
                              file.language,
                              `Repository Pipeline: ${file.path} (${file.status === 'REFACTORED' ? 'Refactored' : 'Original'})`
                            )
                          }
                          className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-bold flex items-center gap-1 transition-all"
                          title="Load this code into the main Refactoring Studio"
                        >
                          <ArrowRight className="h-3 w-3" />
                          <span>Load to Studio</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="p-6 bg-slate-950/60 border border-slate-800 rounded-xl text-center space-y-3">
              <div className="p-3 bg-indigo-950/40 rounded-full w-12 h-12 mx-auto flex items-center justify-center text-indigo-400 border border-indigo-800/60">
                <Layers className="h-6 w-6" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-slate-200">
                  Ready to Process {summary?.files?.length || 0} Files from {summary?.repoName || 'Repository'}
                </h4>
                <p className="text-xs text-slate-400 max-w-lg mx-auto mt-1">
                  Click 'Run Whole Pipeline on Repository' to analyse, optimise, refactor (LLM) and verify. Or run the 12-optimizer benchmark first.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  onClick={handleExecutePipeline}
                  disabled={isRunning}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-lg flex items-center gap-2 transition-all shadow-md shadow-indigo-600/20"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>Run Whole Pipeline</span>
                </button>

                <button
                  onClick={handleRunAllOptimizers}
                  disabled={isBenchmarkingAllOptimizers}
                  className="px-4 py-2 bg-amber-600/90 hover:bg-amber-600 text-white text-xs font-bold rounded-lg flex items-center gap-2 transition-all shadow-md shadow-amber-600/20"
                >
                  <Award className="h-3.5 w-3.5" />
                  <span>Run & Compare All 12 Optimizers</span>
                </button>
              </div>
            </div>
          )
        )}

        {/* View: Architectural Knowledge Graph (Before / After Code Cleaning) */}
        {activeViewMode === 'knowledge_graph' && (
          <div className="space-y-4">
            <RepoKnowledgeGraphViewer
              summary={summary}
              pipelineResult={pipelineResult}
              initialSelectedFile={selectedFileForGraph}
            />
          </div>
        )}

        {/* View 2: 9-Optimizer Comparative Benchmark View */}
        {activeViewMode === 'benchmark' && (
          <div className="space-y-4">
            {isBenchmarkingAllOptimizers ? (
              <div className="p-8 bg-slate-950 border border-amber-500/30 rounded-xl text-center space-y-4 shadow-xl">
                <RefreshCw className="h-8 w-8 text-amber-400 animate-spin mx-auto" />
                <div className="space-y-1">
                  <h4 className="text-sm font-bold text-slate-200">
                    Running 12 optimizers × independent seeded runs (Python service)...
                  </h4>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Optuna (MOTPE, NSGA-II, CMA-ES), pymoo (NSGA-II, NSGA-III), QIEA, CCMO, HQ-CCMO, four hybrids and the greedy baseline, with equal evaluation budgets. This can take several minutes.
                  </p>
                </div>
              </div>
            ) : !multiOptimizerComparison ? (
              <div className="p-8 bg-slate-950/80 border border-slate-800 rounded-xl text-center space-y-4">
                <div className="p-3 bg-amber-950/40 rounded-full w-12 h-12 mx-auto flex items-center justify-center text-amber-400 border border-amber-800/60">
                  <Award className="h-6 w-6" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-200">
                    Run & compare all 12 optimizers on this repository
                  </h4>
                  <p className="text-xs text-slate-400 max-w-xl mx-auto mt-1">
                    Median hypervolume / IGD+ over independent seeded runs, Mann-Whitney U + A12 with Holm correction, plus the M0–M5 ablation of HQ-CCMO.
                  </p>
                </div>
                <div>
                  <button
                    onClick={handleRunAllOptimizers}
                    className="px-5 py-2.5 bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-500 hover:to-amber-600 text-white text-xs font-bold rounded-lg flex items-center gap-2 mx-auto transition-all shadow-lg shadow-amber-600/20"
                  >
                    <Award className="h-4 w-4" />
                    <span>Run 12-optimizer benchmark + ablation</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Executive Badges & KPI Highlights */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 bg-slate-950 border border-amber-500/40 rounded-xl relative overflow-hidden">
                    <div className="flex items-center space-x-2 text-amber-400 text-xs font-bold mb-1">
                      <Trophy className="h-4 w-4" />
                      <span>Top median HV</span>
                    </div>
                    <div className="text-base font-bold text-white font-mono truncate" title={multiOptimizerComparison.bestAlgorithm}>
                      {multiOptimizerComparison.bestAlgorithm}
                    </div>
                    <span className="text-[10px] text-slate-400 mt-1 block">
                      Rank 1 by median hypervolume; see the statistical verdict below
                    </span>
                  </div>

                  <div className="p-3.5 bg-slate-950 border border-indigo-500/40 rounded-xl">
                    <div className="flex items-center space-x-2 text-indigo-400 text-xs font-bold mb-1">
                      <TrendingUp className="h-4 w-4" />
                      <span>Hypervolume Leader</span>
                    </div>
                    <div className="text-base font-bold text-white font-mono truncate" title={multiOptimizerComparison.hypervolumeLeader}>
                      {multiOptimizerComparison.hypervolumeLeader}
                    </div>
                    <span className="text-[10px] text-slate-400 mt-1 block">
                      Highest median hypervolume
                    </span>
                  </div>

                  <div className="p-3.5 bg-slate-950 border border-emerald-500/40 rounded-xl">
                    <div className="flex items-center space-x-2 text-emerald-400 text-xs font-bold mb-1">
                      <Zap className="h-4 w-4" />
                      <span>Fastest Algorithm</span>
                    </div>
                    <div className="text-base font-bold text-white font-mono truncate" title={multiOptimizerComparison.fastestAlgorithm}>
                      {multiOptimizerComparison.fastestAlgorithm}
                    </div>
                    <span className="text-[10px] text-slate-400 mt-1 block">
                      Lowest median runtime per run
                    </span>
                  </div>
                </div>

                {/* Summary narrative */}
                <div className="p-3.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 leading-relaxed">
                  <span className="font-bold text-amber-300 mr-1.5">Summary:</span>
                  {multiOptimizerComparison.summary}
                  {multiOptimizerComparison.academicTradeoffRecommendation?.statisticalVerdict && (
                    <span className="block mt-1 text-slate-400">{multiOptimizerComparison.academicTradeoffRecommendation.statisticalVerdict}</span>
                  )}
                  {multiOptimizerComparison.experiment && (
                    <span className="block mt-1 text-slate-500 font-mono text-[10px]">
                      seeding: {multiOptimizerComparison.experiment.seeding ?? 'n/a'} · tuning:{' '}
                      {multiOptimizerComparison.experiment.tuning?.protocol ?? 'none (default parameters)'}
                    </span>
                  )}
                </div>

                {/* Visual Bar Chart: Hypervolume (HV) & Spacing across all 9 optimizers */}
                <div className="p-4 bg-slate-950 border border-slate-800 rounded-xl space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-200 flex items-center gap-1.5">
                      <BarChart3 className="h-4 w-4 text-indigo-400" />
                      <span>Hypervolume (HV) Comparison Across All 12 Optimizers</span>
                    </span>
                    <span className="text-[10px] text-slate-400">Median over runs; higher is better (max 1.21 with reference point 1.1, 1.1)</span>
                  </div>

                  <div className="space-y-2 pt-1">
                    {multiOptimizerComparison.entries.map((entry, idx) => {
                      const hvWidth = Math.min(100, Math.max(2, Math.round(((entry.hypervolume || 0) / 1.21) * 100)));
                      const isBest = entry.algorithm === multiOptimizerComparison.bestAlgorithm;
                      return (
                        <div key={idx} className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] font-mono">
                            <span className={`font-semibold ${isBest ? 'text-amber-300' : 'text-slate-300'}`}>
                              #{idx + 1} {entry.algorithm}
                              {isBest && <span className="ml-1.5 text-[10px] text-amber-400 font-sans font-bold">★ BEST</span>}
                            </span>
                            <span className="text-slate-400 text-[10px]">
                              HV: <strong className="text-white">{entry.hypervolume.toFixed(4)}</strong> | planned TDR: <strong className="text-emerald-400">{entry.tdrReductionPct}%</strong> | {entry.executionTimeMs}ms
                            </span>
                          </div>
                          <div className="h-2 bg-slate-900 rounded-full overflow-hidden flex">
                            <div
                              className={`h-full rounded-full transition-all ${
                                isBest
                                   ? 'bg-gradient-to-r from-amber-500 to-amber-400'
                                   : 'bg-gradient-to-r from-indigo-500 to-cyan-400'
                              }`}
                              style={{ width: `${hvWidth}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Comparison Table */}
                <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs font-mono">
                      <thead className="bg-slate-900/90 border-b border-slate-800 text-[11px] text-slate-400 uppercase tracking-wider">
                        <tr>
                          <th className="py-2.5 px-3">Rank</th>
                          <th className="py-2.5 px-3 font-sans">Algorithm</th>
                          <th className="py-2.5 px-3">Category</th>
                          <th className="py-2.5 px-3 text-right">HV</th>
                          <th className="py-2.5 px-3 text-right">IGD+</th>
                          <th className="py-2.5 px-3 text-right">Spacing</th>
                          <th className="py-2.5 px-3 text-right">Planned TDR %</th>
                          <th className="py-2.5 px-3 text-right">p vs greedy (Holm)</th>
                          <th className="py-2.5 px-3 text-right">A12 vs greedy</th>
                          <th className="py-2.5 px-3 text-right">Pareto</th>
                          <th className="py-2.5 px-3 text-right">Time</th>
                          <th className="py-2.5 px-3 text-center font-sans">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {multiOptimizerComparison.entries.map((entry, idx) => {
                          const isBest = entry.algorithm === multiOptimizerComparison.bestAlgorithm;
                          const isSelected = optimizerConfig.algorithm === entry.algorithm;
                          return (
                            <tr
                              key={idx}
                              className={`hover:bg-slate-900/50 transition-colors ${
                                isBest ? 'bg-amber-950/20' : ''
                              }`}
                            >
                              <td className="py-2.5 px-3 text-slate-400 font-bold">
                                {idx === 0 ? '🥇 #1' : idx === 1 ? '🥈 #2' : idx === 2 ? '🥉 #3' : `#${idx + 1}`}
                              </td>
                              <td className="py-2.5 px-3 font-semibold text-slate-200">
                                <div className="flex items-center gap-1.5">
                                  <span>{entry.algorithm}</span>
                                  {isBest && (
                                    <span className="px-1.5 py-0.2 rounded text-[9px] bg-amber-500/20 text-amber-300 font-sans font-bold border border-amber-500/30">
                                      RECOMMENDED
                                    </span>
                                  )}
                                  {isSelected && (
                                    <span className="px-1.5 py-0.2 rounded text-[9px] bg-indigo-500/20 text-indigo-300 font-sans font-bold border border-indigo-500/30">
                                      ACTIVE
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-slate-400 text-[10px]">
                                {entry.category}
                              </td>
                              <td className="py-2.5 px-3 text-right font-bold text-cyan-300">
                                {entry.hypervolume.toFixed(4)}
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-300">
                                {entry.igdPlus.toFixed(4)}
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-300">
                                {entry.spacingMetric.toFixed(4)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-bold text-emerald-400">
                                {entry.tdrReductionPct}%
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-300">{nm(entry.wilcoxonPValue, 4)}</td>
                              <td className="py-2.5 px-3 text-right text-slate-300">{nm(entry.a12EffectSize, 3)}</td>
                              <td className="py-2.5 px-3 text-right text-slate-300">
                                {entry.paretoSize ?? 0}
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-400 text-[10px]">
                                {entry.executionTimeMs}ms
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOptimizerConfig((prev) => ({
                                      ...prev,
                                      algorithm: entry.algorithm as OptimizerAlgorithm,
                                    }));
                                    setStatusMessage(`Selected ${entry.algorithm} as active pipeline optimizer`);
                                  }}
                                  disabled={isSelected}
                                  className={`px-2.5 py-1 rounded text-[11px] font-sans font-semibold transition-all ${
                                    isSelected
                                      ? 'bg-indigo-900/60 text-indigo-300 border border-indigo-700/60 cursor-default'
                                      : 'bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700'
                                  }`}
                                >
                                  {isSelected ? 'Active' : 'Use in Pipeline'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* View 3: Quality Attributes Extraction & Component Ablation Study (M0-M5) */}
        {activeViewMode === 'ablation' && (
          <RepoQualityAttributesAblationPanel
            summary={summary}
            qualityAttributes={
              qualityAttributesComparison ||
              extractOptimizerQualityAttributes(multiOptimizerComparison, summary)
            }
            ablationStudy={ablationStudy}
            pipelineResult={pipelineResult || undefined}
            onExportExcel={handleExportQualityAttributesAndAblationExcel}
            onExportCSV={handleExportAblationCSV}
            onExportJSON={handleExportDataJSON}
            onRecomputeAblation={handleRecomputeAblation}
            isComputing={isComputingAblation}
          />
        )}

        {/* View 4: Master's Thesis Research Plots (30 Visualizations RQ1–RQ6) */}
        {activeViewMode === 'thesis_plots' && (
          <ThesisResearchPlotsPanel
            summary={summary}
            pipelineResult={pipelineResult}
            multiOptimizerComparison={multiOptimizerComparison}
            qualityAttributes={
              qualityAttributesComparison ||
              (multiOptimizerComparison ? extractOptimizerQualityAttributes(multiOptimizerComparison, summary) : null)
            }
            ablationStudy={ablationStudy}
          />
        )}

        {/* Section 2: Live Execution Log Terminal */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <button
              onClick={() => setIsConsoleOpen(!isConsoleOpen)}
              className="flex items-center space-x-1.5 font-bold text-slate-300 hover:text-white"
            >
              <Terminal className="h-3.5 w-3.5 text-cyan-400" />
              <span>Pipeline Execution Trace & Logs ({logs.length})</span>
              <ChevronRight className={`h-3 w-3 text-slate-500 transition-transform ${isConsoleOpen ? 'rotate-90' : ''}`} />
            </button>
            {logs.length > 0 && (
              <button
                onClick={() => setLogs([])}
                className="text-[10px] text-slate-500 hover:text-slate-400"
              >
                Clear logs
              </button>
            )}
          </div>

          {isConsoleOpen && (
            <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg font-mono text-[11px] max-h-56 overflow-y-auto space-y-1">
              {logs.length === 0 ? (
                <div className="text-slate-600 py-3 text-center">
                  Click 'Run Whole Pipeline on Repository' to begin analysis and optimisation.
                </div>
              ) : (
                logs.map((log, idx) => (
                  <div key={idx} className="flex items-start space-x-2 leading-relaxed">
                    <span className="text-slate-600 select-none text-[10px]">{log.timestamp}</span>
                    <span
                      className={`text-[10px] px-1 py-0.2 rounded font-bold uppercase select-none ${
                        log.stage === 'ast_graph'
                          ? 'bg-blue-950 text-blue-400'
                          : log.stage === 'sonarqube_audit'
                          ? 'bg-amber-950 text-amber-400'
                          : log.stage === 'optuna_nsga2'
                          ? 'bg-purple-950 text-purple-400'
                          : log.stage === 'graphrag_refactor'
                          ? 'bg-cyan-950 text-cyan-400'
                          : log.stage === 'regression_verification'
                          ? 'bg-indigo-950 text-indigo-400'
                          : 'bg-emerald-950 text-emerald-400'
                      }`}
                    >
                      {log.stage.replace('_', ' ')}
                    </span>
                    <span
                      className={
                        log.type === 'error'
                          ? 'text-rose-400'
                          : log.type === 'warn'
                          ? 'text-amber-300'
                          : log.type === 'success'
                          ? 'text-emerald-300'
                          : 'text-slate-300'
                      }
                    >
                      {log.message}
                    </span>
                  </div>
                ))
              )}
              <div ref={logsEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* Modal: Side-by-Side Diff Viewer for Selected File */}
      {selectedFileForDiff && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl w-full max-w-5xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="p-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <FileCode className="h-5 w-5 text-indigo-400" />
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <span>{selectedFileForDiff.fileName}</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded font-bold ${
                        selectedFileForDiff.status === 'REFACTORED'
                          ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      {selectedFileForDiff.status}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 font-mono">{selectedFileForDiff.path}</p>
                </div>
              </div>

              <div className="flex items-center space-x-2">
                <button
                  onClick={() => {
                    setSelectedFileForGraph(selectedFileForDiff.path);
                    setSelectedFileForDiff(null);
                    setActiveViewMode('knowledge_graph');
                  }}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/30 rounded text-xs font-semibold flex items-center gap-1.5 transition-all"
                  title="View this file in Architectural Knowledge Graph"
                >
                  <Network className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Knowledge Graph</span>
                </button>

                {onLoadFileToWorkspace && (
                  <button
                    onClick={() => {
                      onLoadFileToWorkspace(
                        selectedFileForDiff.refactoredCode,
                        selectedFileForDiff.language,
                        `Repository Pipeline: ${selectedFileForDiff.path}`
                      );
                      setSelectedFileForDiff(null);
                    }}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-bold flex items-center gap-1.5 transition-all"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                    <span>Load into Studio</span>
                  </button>
                )}
                <button
                  onClick={() => setSelectedFileForDiff(null)}
                  className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Modal Metrics Bar */}
            <div className="px-4 py-2.5 bg-slate-950/60 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4 text-xs font-mono">
              <div className="flex items-center space-x-4">
                <span>
                  Complexity: <strong className="text-rose-400">{selectedFileForDiff.originalComplexity}</strong> →{' '}
                  <strong className="text-emerald-400">{selectedFileForDiff.refactoredComplexity}</strong>{' '}
                  {selectedFileForDiff.cyclomaticReductionPct > 0 && (
                    <span className="text-cyan-400">(-{selectedFileForDiff.cyclomaticReductionPct}%)</span>
                  )}
                </span>
                <span>
                  Remediated Smells:{' '}
                  <strong className="text-amber-400">{selectedFileForDiff.smellsFixed?.length || 0}</strong>
                </span>
                <span>
                  Debt Saved:{' '}
                  <strong className="text-emerald-400">{selectedFileForDiff.debtMinutesSaved}m</strong>
                </span>
              </div>
            </div>

            {/* Side-by-Side Code Diff */}
            <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-800 flex-1 overflow-hidden">
              {/* Original Code */}
              <div className="flex flex-col h-full overflow-hidden bg-slate-950/40">
                <div className="px-3 py-2 bg-slate-950/90 border-b border-slate-800 text-[11px] font-bold text-rose-300 flex items-center justify-between">
                  <span>Original Code (Pre-Refactor)</span>
                  <span className="text-slate-500 font-mono text-[10px]">{selectedFileForDiff.originalCode.split('\n').length} LOC</span>
                </div>
                <pre className="p-3 font-mono text-xs text-slate-300 overflow-auto flex-1 leading-relaxed whitespace-pre">
                  {selectedFileForDiff.originalCode}
                </pre>
              </div>

              {/* Refactored Code */}
              <div className="flex flex-col h-full overflow-hidden bg-slate-950/40">
                <div className="px-3 py-2 bg-slate-950/90 border-b border-slate-800 text-[11px] font-bold text-emerald-300 flex items-center justify-between">
                  <span>Refactored Code (re-analysed; behaviour verified only if tests ran)</span>
                  <span className="text-slate-500 font-mono text-[10px]">{selectedFileForDiff.refactoredCode.split('\n').length} LOC</span>
                </div>
                <pre className="p-3 font-mono text-xs text-emerald-200 overflow-auto flex-1 leading-relaxed whitespace-pre bg-emerald-950/10">
                  {selectedFileForDiff.refactoredCode}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
