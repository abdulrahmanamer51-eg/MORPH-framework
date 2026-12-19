/* Smoke run (no browser): a real run of the Import-GitHub pipeline (same code + settings the UI uses), then save to ./results. */
import { runWholeRepoPipeline, DEFAULT_OPTIMIZER_CONFIG, DEFAULT_OLLAMA_MODEL } from '../src/lib/repoPipelineEngine';
import { buildRepoKnowledgeGraphFromFiles } from '../src/lib/graphEngine';
import { defects4jProjectForRepo } from '../src/lib/defects4jEngine';
import { RUN_MODES, applyRunMode, saveRunResults } from '../src/lib/runModes';
import { installLocalFetch } from './localApi';
import { BASELINES, runWithBaselines } from '../src/lib/conditionComparison';

installLocalFetch();

(async () => {
  const mode = 'smoke' as const;
  const preset = RUN_MODES[mode];
  const repoUrl = process.argv[2] || 'https://github.com/apache/commons-lang';
  const cfg = applyRunMode(DEFAULT_OPTIMIZER_CONFIG, mode);
  const t0 = Date.now();
  const scan = await fetch('/api/github/scan-repo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoUrl, maxFiles: preset.scanMaxFiles, thresholds: { maxMethodLines: cfg.maxMethodLines, maxParams: cfg.maxParamsAllowed, maxComplexity: cfg.maxComplexityAllowed } }),
  });
  const data = await scan.json();
  const summary = data?.summary || data;
  if (!summary?.files) throw new Error(`scan failed: ${JSON.stringify(data).slice(0, 300)}`);
  summary.knowledgeGraphBefore = buildRepoKnowledgeGraphFromFiles(summary.files, false);
  const d4jProject = defects4jProjectForRepo(summary.repoOwner, summary.repoName);
  console.log(`scan: ${summary.files.length} files, D4J project ${d4jProject}`);

  // MODELS=ALL (every distinct model that fits the memory budget, as the UI's ALL option) or MODELS=a,b,c
  let ollamaModels: string[] | undefined;
  let excludedModels: { model: string; reason: string }[] = [];
  if (process.env.MODELS === 'ALL') {
    const list = (await (await fetch('/api/ollama/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()).models as any[];
    ollamaModels = list.filter((m) => m.fitsInMemory && !m.duplicateOf).map((m) => m.name);
    excludedModels = list.filter((m) => !m.fitsInMemory || m.duplicateOf).map((m) => ({ model: m.name, reason: m.duplicateOf ? `same weights as ${m.duplicateOf}` : m.memoryNote }));
  } else if (process.env.MODELS) ollamaModels = process.env.MODELS.split(',');
  if (ollamaModels) console.log(`models: ${ollamaModels.join(', ')}${excludedModels.length ? `; excluded ${excludedModels.map((e) => e.model).join(', ')}` : ''}`);

  // COMPARE=1: method + baselines all/random/greedy (as Quick/Full do); SEEDS=n seeds per condition (default 1)
  const run = (o: Parameters<typeof runWholeRepoPipeline>[0]) =>
    process.env.COMPARE ? runWithBaselines(o, { baselines: BASELINES, seeds: Number(process.env.SEEDS) || 1 }) : runWholeRepoPipeline(o);
  const result = await run({
    summary,
    optimizerConfig: cfg,
    provider: 'ollama',
    ollamaConfig: { baseUrl: 'http://localhost:11434', model: DEFAULT_OLLAMA_MODEL, temperature: 0.2 },
    runAllOptimizersBenchmarkMode: true,
    optimizerSelection: 'selected',
    maxLlmFiles: preset.maxLlmFiles,
    maxLlmRegionsPerFile: preset.maxLlmRegionsPerFile,
    // ORDER=priority to cap files by approved remediation minutes (as Quick/Full) instead of smallest first
    llmFileOrder: (process.env.ORDER as any) || preset.llmFileOrder,
    ollamaModels,
    excludedModels,
    compileRepairAttempts: preset.compileRepairAttempts,
    // ROUNDS=1 for a single pass; SELECTION=all|random|greedy for a baseline run
    rounds: Number(process.env.ROUNDS) || preset.rounds,
    selectionStrategy: (process.env.SELECTION as any) || 'optimizer',
    verification: {
      includeAblation: preset.includeAblation,
      benchmarkRuns: cfg.benchmarkRuns,
      sonar: { projectKeyBase: `metarefactor-${summary.repoName}`, useAsSmellSource: true },
      defects4j: d4jProject ? { project: d4jProject, bugId: 1, version: 'f', runCoverage: preset.runCoverage, runMutation: false } : undefined,
    },
    onProgress: (_s, pct, _m, log) => log && console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s ${pct}%] ${log.stage} ${log.type}: ${log.message.slice(0, 260)}`),
  });
  const saved = await saveRunResults(result, mode);
  console.log(`\nSAVED ${saved.dir} v${saved.version} (${saved.files.length} files) total ${((Date.now() - t0) / 60000).toFixed(1)} min`);
})().catch((e) => {
  console.error('SMOKE FAILED', e);
  process.exit(1);
});
