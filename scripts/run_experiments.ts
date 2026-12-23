/*
 * Unattended thesis experiments: subjects × Defects4J bugs × conditions (method vs baselines) × LLMs × seeded runs.
 *   npx tsx scripts/run_experiments.ts experiments/<name>.json            run all cells not finished yet (resumable)
 *   npx tsx scripts/run_experiments.ts experiments/<name>.json --dry-run  list the cells
 *   npx tsx scripts/run_experiments.ts experiments/<name>.json --summarize  only rebuild the summary
 * Needs the server (npm run dev), Ollama, Docker (Defects4J) and SonarQube (optional) running. Every cell is the same
 * pipeline code as Import GitHub; each finished cell is saved to experiments_out/<name>/runs/<cell>/ and appended to
 * ledger.jsonl, so an interrupted run (crash, reboot, Ctrl+C) continues with the next unfinished cell.
 */
import fs from 'fs';
import path from 'path';
import type { OptimizerAlgorithm, RepoPipelineResult, SelectionStrategy } from '../src/types';
import { DEFAULT_OLLAMA_MODEL, DEFAULT_OPTIMIZER_CONFIG, runWholeRepoPipeline } from '../src/lib/repoPipelineEngine';
import { buildRepoKnowledgeGraphFromFiles } from '../src/lib/graphEngine';
import { RUN_METRICS, invalidRunReason, runMetrics } from '../src/lib/conditionComparison';
import { PipelineRunMode, RUN_MODES, applyRunMode, saveRunResults } from '../src/lib/runModes';
import { runOptimizerService } from '../server/pythonBridge';
import { boxPlot, xyChart } from '../server/svgCharts';
import { installLocalFetch } from './localApi';
import { FEATURE_NAMES, findFiles, outcomeRecords, parseCsv } from './outcomes';

installLocalFetch();

interface ExperimentConfig {
  name: string;
  runMode: PipelineRunMode;
  subjects: { repoUrl: string; branch?: string; defects4j?: { project: string; bugs: number[]; version?: 'b' | 'f' } }[];
  /** graphRag: false = LLM prompts without Graph RAG context (ablation); languageLevel = target level stated to the LLM. */
  /** selection "matched": planAlgorithm's Pareto-front member closest to algorithm's knee size k. */
  /** promptLabel: constant text of the prompt's OPTIMIZER line (default: the selector's name). */
  conditions: { id: string; selection: SelectionStrategy; algorithm?: OptimizerAlgorithm; planAlgorithm?: OptimizerAlgorithm; promptLabel?: string; graphRag?: boolean; languageLevel?: string }[];
  /** Ollama model names, or "openai:<model id>" / "anthropic:<model id>" / "gemini:<model id>" for cloud models. */
  models: string[];
  runs: number;
  /** Results root (default "experiments_out"); results go to <outDir>/<name>/. Must be inside the project. */
  outDir?: string;
  /**
   * Name of an earlier experiment (in experiments_out/) whose start state is reused READ-ONLY: its SonarQube
   * before-analyses (same issue keys -> same smells and optimizer decisions per seed) and its cached repository scan.
   * Nothing of that experiment is written. After-scans go to this experiment's own SonarQube projects.
   */
  sameStartAs?: string;
  firstSeed?: number;
  rounds?: number;
  /** Condition id the others are compared against (default: the first). */
  reference?: string;
  useLearnedRisk?: boolean;
  ollamaUrl?: string;
  overrides?: {
    nTrials?: number;
    scanMaxFiles?: number;
    maxLlmFiles?: number | null;
    maxLlmRegionsPerFile?: number | null;
    llmFileOrder?: 'priority' | 'smallest';
    compileRepairAttempts?: number;
    runCoverage?: boolean;
    sonar?: boolean;
    benchmark?: boolean;
    /** Ablation M0–M5 of HQ-CCMO inside the round-1 benchmark (needs `benchmark`; runs are checkpointed per bug + seed). */
    ablation?: boolean;
    roundPatience?: number;
    maxAttemptsPerSmell?: number;
    /** Repaired graph inputs for the optimizer problem (run the server and runner WITHOUT MORPH_STUDY_COMPAT). */
    activeInputs?: boolean;
  };
}

interface Cell {
  id: string;
  subject: string;
  repoUrl: string;
  branch?: string;
  d4j?: { project: string; bugId: number; version: 'b' | 'f' };
  condition: ExperimentConfig['conditions'][number];
  model: string;
  seed: number;
}

const METRICS = RUN_METRICS;

/** Results folder of the k-th cell (1-based, stable because a changed config under the same name is refused). */
const cellFolder = (k: number) => `c${String(k).padStart(3, '0')}`;
const slugFull = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
const slug = (s: string) => slugFull(s).slice(0, 60);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const csvCell = (v: unknown) => {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
const f3 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(3)) : 'n/a');

function cellsOf(cfg: ExperimentConfig): Cell[] {
  const cells: Cell[] = [];
  const first = cfg.firstSeed ?? 1;
  for (const s of cfg.subjects) {
    const repo = s.repoUrl.replace(/\/+$/, '').split('/').slice(-2).join('/');
    const bugs = s.defects4j ? s.defects4j.bugs.map((b) => ({ project: s.defects4j!.project, bugId: b, version: s.defects4j!.version ?? 'f' })) : [undefined];
    for (const d4j of bugs) {
      const subject = d4j ? `${d4j.project}-${d4j.bugId}${d4j.version}` : repo;
      // Seed-major order: every condition gets run k before any gets run k+1 (balanced partial results).
      for (let seed = first; seed < first + cfg.runs; seed++) {
        for (const condition of cfg.conditions) {
          for (const model of cfg.models) {
            // not truncated: the 60-character slug cut the seed off long ids (Codec-14f__hybrid-ga-matched__...__s1 -> ...__s),
            // so cells of different seeds shared one ledger id and were skipped as done (2026-12-20)
            cells.push({ id: slugFull(`${subject}__${condition.id}__${model}__s${seed}`), subject, repoUrl: s.repoUrl, branch: s.branch, d4j, condition, model, seed });
          }
        }
      }
    }
  }
  return cells;
}

/** Waits (up to 20 min) until the API server and Ollama answer, so a restart / reboot does not fail the queue. */
async function waitForServices(ollamaUrl: string, needsOllama = true) {
  for (let i = 0; ; i++) {
    const api = await fetch('/api/health').then((r: any) => r.ok, () => false);
    const oll = !needsOllama || (await fetch(`${ollamaUrl}/api/tags`).then((r) => r.ok, () => false));
    if (api && oll) return;
    if (i >= 40) throw new Error(`services not reachable for 20 min (API server ${api ? 'up' : 'down'}, Ollama ${oll ? 'up' : 'down'})`);
    console.log(`[wait] API server ${api ? 'up' : 'down'}, Ollama ${oll ? 'up' : 'down'}; retrying in 30 s...`);
    await sleep(30_000);
  }
}

const metricsOf = runMetrics;

/**
 * A run whose measurement infrastructure failed is not a data point: SonarQube after-scans that all failed (the
 * metric would silently be missing), or an LLM that was unreachable for every file (network / API outage, not a
 * property of the model). Such cells are recorded as failed and retried on the next start.
 */
function infrastructureProblem(r: RepoPipelineResult, sonarConfigured: boolean): string | null {
  const msgs = r.logs.map((l) => l.message);
  const sonarTried = msgs.filter((m) => /Running sonar-scanner on the refactored checkout/.test(m)).length;
  const sonarFailed = msgs.filter((m) => /SonarQube comparison failed/.test(m)).length;
  if (sonarConfigured && sonarTried > 0 && sonarFailed >= sonarTried) return `all ${sonarTried} SonarQube after-scan(s) failed (${msgs.find((m) => /SonarQube comparison failed/.test(m))?.slice(0, 160)})`;
  // the before-analysis is the smell source: without it the optimizer input is a different (heuristic-only) problem
  const auditFailed = msgs.find((m) => /SonarQube audit failed/.test(m));
  if (sonarConfigured && auditFailed) return `SonarQube before-analysis unavailable (${auditFailed.slice(0, 160)})`;
  // partial network outage: any LLM request that failed for a network reason invalidates the run (2026-12-02 incident)
  const netFail = msgs.find((m) => /failed \((fetch failed|ECONN\w*|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up)/i.test(m));
  if (netFail) return `LLM request(s) failed for a network reason (${netFail.slice(0, 160)})`;
  const sent = r.refactoredFiles.filter((f) => f.status === 'REFACTORED' || (f.status === 'SKIPPED' && f.refactorError));
  const outage = /fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|HTTP 5\d\d|HTTP 429|timed out|unreachable/i;
  if (sent.length && sent.every((f) => f.status !== 'REFACTORED' && outage.test(f.refactorError || ''))) return `the LLM was unreachable for all ${sent.length} file(s) (${sent[0].refactorError?.slice(0, 160)})`;
  return null;
}

function readLedger(file: string): Map<string, any> {
  const last = new Map<string, any>();
  if (!fs.existsSync(file)) return last;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      last.set(e.cellId, e);
    } catch {
      // a line cut by a crash: ignored, the cell is simply run again
    }
  }
  return last;
}

/** "openai:gpt-x" -> cloud provider + model id; anything else is an Ollama model name. */
const providerOf = (model: string): { provider: 'ollama' | 'openai' | 'anthropic' | 'gemini'; model: string } => {
  const m = model.match(/^(openai|anthropic|gemini):(.+)$/);
  return m ? { provider: m[1] as 'openai' | 'anthropic' | 'gemini', model: m[2] } : { provider: 'ollama', model };
};

async function runCells(cfg: ExperimentConfig, root: string) {
  const ledgerFile = path.join(root, 'ledger.jsonl');
  const cells = cellsOf(cfg);
  const needsOllama = cfg.models.some((m) => providerOf(m).provider === 'ollama');
  const scans = new Map<string, any>();
  const ollamaUrl = (cfg.ollamaUrl || 'http://localhost:11434').replace(/\/$/, '');
  const o = cfg.overrides || {};
  const preset = RUN_MODES[cfg.runMode];
  const learnedRisk = cfg.useLearnedRisk && fs.existsSync('risk_model.json') ? JSON.parse(fs.readFileSync('risk_model.json', 'utf8')) : null;
  if (cfg.useLearnedRisk && !learnedRisk) throw new Error('useLearnedRisk is set but risk_model.json does not exist (run scripts/calibrate_risk.ts first)');
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  let k = 0;
  for (const cell of cells) {
    k++;
    const prev = readLedger(ledgerFile).get(cell.id);
    if (prev?.status === 'done') continue;
    await waitForServices(ollamaUrl, needsOllama);
    const logFile = path.join(root, 'logs', `${cell.id}.log`);
    const t0 = Date.now();
    console.log(`\n[${k}/${cells.length}] ${cell.id}${prev ? ` (previous attempt: ${prev.status})` : ''}`);
    fs.appendFileSync(ledgerFile, JSON.stringify({ cellId: cell.id, status: 'started', at: new Date().toISOString() }) + '\n');
    try {
      const optimizerConfig = {
        ...applyRunMode(DEFAULT_OPTIMIZER_CONFIG, cfg.runMode),
        ...(cell.condition.algorithm ? { algorithm: cell.condition.algorithm } : {}),
        ...(o.nTrials ? { nTrials: o.nTrials } : {}),
        ...(o.activeInputs ? { activeInputs: true } : {}),
        seed: cell.seed,
        learnedRisk,
      };
      const scanKey = `${cell.repoUrl}@${cell.branch || ''}`;
      if (!scans.has(scanKey)) {
        const cacheFile = path.join(root, `scan_${slug(scanKey)}.json`);
        let summary = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : null;
        if (!summary) {
          const scan = await fetch('/api/github/scan-repo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              repoUrl: cell.repoUrl,
              branch: cell.branch,
              maxFiles: o.scanMaxFiles ?? preset.scanMaxFiles,
              thresholds: { maxMethodLines: optimizerConfig.maxMethodLines, maxParams: optimizerConfig.maxParamsAllowed, maxComplexity: optimizerConfig.maxComplexityAllowed },
            }),
          });
          const data = await scan.json();
          summary = data?.summary || data;
          if (!summary?.files) throw new Error(`scan failed: ${JSON.stringify(data).slice(0, 300)}`);
          fs.writeFileSync(cacheFile, JSON.stringify(summary));
        }
        summary.knowledgeGraphBefore = buildRepoKnowledgeGraphFromFiles(summary.files, false);
        scans.set(scanKey, summary);
      }
      const summary = scans.get(scanKey);
      const llm = providerOf(cell.model);
      const result = await runWholeRepoPipeline({
        summary,
        optimizerConfig,
        provider: llm.provider,
        llmModel: llm.provider === 'ollama' ? undefined : llm.model,
        geminiModel: llm.provider === 'gemini' ? llm.model : undefined,
        // Temperature and seed are also used by the cloud providers (Anthropic has no seed parameter).
        ollamaConfig: { baseUrl: ollamaUrl, model: llm.provider === 'ollama' ? llm.model : DEFAULT_OLLAMA_MODEL, temperature: 0.2, seed: cell.seed },
        runAllOptimizersBenchmarkMode: !!o.benchmark,
        optimizerSelection: 'selected',
        selectionStrategy: cell.condition.selection,
        planAlgorithm: cell.condition.planAlgorithm,
        promptSelectorLabel: cell.condition.promptLabel,
        graphRagContext: cell.condition.graphRag !== false,
        languageLevel: cell.condition.languageLevel,
        rounds: cfg.rounds ?? preset.rounds,
        roundPatience: o.roundPatience ?? 1,
        maxAttemptsPerSmell: o.maxAttemptsPerSmell ?? 2,
        maxLlmFiles: o.maxLlmFiles !== undefined ? o.maxLlmFiles : preset.maxLlmFiles,
        maxLlmRegionsPerFile: o.maxLlmRegionsPerFile !== undefined ? o.maxLlmRegionsPerFile : preset.maxLlmRegionsPerFile,
        // Comparisons need the selection to decide which files the cap keeps (smallest-first would give every condition the same files).
        llmFileOrder: o.llmFileOrder ?? 'priority',
        compileRepairAttempts: o.compileRepairAttempts ?? preset.compileRepairAttempts,
        verification: {
          includeAblation: !!o.benchmark && !!o.ablation,
          benchmarkRuns: optimizerConfig.benchmarkRuns,
          sonar:
            o.sonar === false
              ? undefined
              : {
                  projectKeyBase: `exp-${slug(cfg.name)}-${summary.repoName}`,
                  useAsSmellSource: true,
                  ...(cfg.sameStartAs ? { beforeFrom: `exp-${slug(cfg.sameStartAs)}-${summary.repoName}` } : {}),
                },
          defects4j: cell.d4j ? { ...cell.d4j, runCoverage: o.runCoverage ?? preset.runCoverage, runMutation: false } : undefined,
        },
        onProgress: (_s, pct, _m, l) => {
          if (!l) return;
          const line = `[${((Date.now() - t0) / 1000).toFixed(0)}s ${pct}%] ${l.stage} ${l.type}: ${l.message}`;
          fs.appendFileSync(logFile, line + '\n');
          console.log(line.slice(0, 240));
        },
      });
      // Short folder (c001 ...): the project path is long and Windows/git fail above 260 characters; the cell id is in
      // the ledger, cells.csv and the folder's manifest.
      // A run that lost the server or analysed other source "completes" with zeros: record it as failed (retried next time).
      const invalid = invalidRunReason(result) ?? infrastructureProblem(result, o.sonar !== false);
      if (invalid) throw new Error(`run not usable: ${invalid}`);
      const saved = await saveRunResults(result, cfg.runMode, path.join(root, 'runs'), cellFolder(k));
      const m = metricsOf(result);
      fs.appendFileSync(ledgerFile, JSON.stringify({ cellId: cell.id, status: 'done', at: new Date().toISOString(), cell, resultDir: saved.dir, metrics: m, provenance: result.provenance }) + '\n');
      console.log(`[${k}/${cells.length}] done in ${((Date.now() - t0) / 60000).toFixed(1)} min: ${m.smellsRemoved} smells removed, verdict ${m.finalVerdict ?? 'n/a'} -> ${saved.dir}`);
    } catch (err: any) {
      fs.appendFileSync(ledgerFile, JSON.stringify({ cellId: cell.id, status: 'failed', at: new Date().toISOString(), cell, error: String(err?.message || err) }) + '\n');
      console.error(`[${k}/${cells.length}] FAILED: ${err?.message || err}`);
    }
  }
}

/** Un-blinds review/readability_ratings_<rater>.csv with review/key.csv in every finished cell. */
function readabilityRatings(dirs: string[]) {
  const out: { rater: string; original: number; refactored: number; preferred: string; cell: string }[] = [];
  for (const dir of dirs) {
    const rev = path.join(dir, 'review');
    if (!fs.existsSync(path.join(rev, 'key.csv'))) continue;
    const key = new Map(parseCsv(fs.readFileSync(path.join(rev, 'key.csv'), 'utf8')).map((r) => [r.pair_id, r]));
    for (const f of fs.readdirSync(rev).filter((x) => /^readability_ratings_.+\.csv$/.test(x))) {
      for (const r of parseCsv(fs.readFileSync(path.join(rev, f), 'utf8'))) {
        const k = key.get(r.pair_id);
        const a = Number(r.readability_A_1to5);
        const b = Number(r.readability_B_1to5);
        if (!k || !a || !b) continue;
        const aIsOrig = k.A === 'original';
        const pref = r.preferred_A_B_same?.trim().toUpperCase();
        out.push({
          rater: r.rater || f.replace(/^readability_ratings_|\.csv$/g, ''),
          original: aIsOrig ? a : b,
          refactored: aIsOrig ? b : a,
          preferred: pref === 'A' ? k.A : pref === 'B' ? k.B : 'same',
          cell: dir,
        });
      }
    }
  }
  return out;
}

async function summarize(cfg: ExperimentConfig, root: string) {
  const ledger = readLedger(path.join(root, 'ledger.jsonl'));
  const cells = cellsOf(cfg);
  const done = cells.map((c) => ledger.get(c.id)).filter((e) => e?.status === 'done');
  const out = path.join(root, 'summary');
  fs.mkdirSync(path.join(out, 'figures'), { recursive: true });
  const reference = cfg.reference ?? cfg.conditions[0].id;
  const md: string[] = [
    `# Experiment "${cfg.name}" — summary\n\n`,
    `Rebuilt ${new Date().toISOString()}. ${done.length} of ${cells.length} cells finished ` +
      `(${cells.filter((c) => ledger.get(c.id)?.status === 'failed').length} failed, ${cells.filter((c) => !ledger.get(c.id)).length} not started). ` +
      `Run type ${cfg.runMode}, ${cfg.rounds ?? RUN_MODES[cfg.runMode].rounds} closed-loop round(s), ${cfg.runs} seeded run(s) per cell, reference condition "${reference}".\n\n`,
    'Conditions: ' + cfg.conditions.map((c) => `\`${c.id}\` = ${c.selection}${c.algorithm ? ` (${c.algorithm})` : ''}${c.graphRag === false ? ', no Graph RAG context in the LLM prompts' : ''}${c.languageLevel ? `, target level "${c.languageLevel}" stated to the LLM` : ''}`).join('; ') + '.\n',
  ];
  fs.writeFileSync(path.join(out, 'cells.csv'), csv(
    ['cell', 'subject', 'condition', 'model', 'seed', 'status', 'result_dir', 'final_verdict', 'rounds_run', 'attempted', ...METRICS.map((m) => m.key)],
    cells.map((c) => {
      const e = ledger.get(c.id);
      const m = e?.metrics || {};
      return [c.id, c.subject, c.condition.id, c.model, c.seed, e?.status ?? 'not started', e?.resultDir, m.finalVerdict, m.roundsRun, m.attempted, ...METRICS.map((x) => m[x.key])];
    })
  ));

  for (const model of cfg.models) {
    const mine = done.filter((e) => e.cell.model === model);
    if (!mine.length) continue;
    const stats = await runOptimizerService('experiment-stats', {
      cells: mine.map((e) => ({ condition: e.cell.condition.id, subject: e.cell.subject, seed: e.cell.seed, values: e.metrics })),
      metrics: METRICS.map((m) => m.key),
      reference,
    });
    const tag = cfg.models.length > 1 ? `_${slug(model)}` : '';
    fs.writeFileSync(path.join(out, `stats${tag}.csv`), csv(
      ['metric', 'condition', 'n', 'median', 'q1', 'q3', 'mean', 'p_vs_reference', 'p_holm', 'a12_vs_reference', 'test'],
      stats.rows.map((r: any) => [r.metric, r.condition, r.stats.n, r.stats.median, r.stats.q1, r.stats.q3, r.stats.mean, r.pVsReference, r.pHolm, r.a12VsReference, r.test])
    ));
    md.push(`\n## Conditions compared (${model})\n\nMedian [Q1, Q3] over finished runs; p = Holm-adjusted vs "${reference}" (Wilcoxon signed-rank on runs paired by subject + seed, Mann-Whitney U otherwise); A12 = P(condition > reference).\n`);
    for (const m of METRICS) {
      const rows = stats.rows.filter((r: any) => r.metric === m.key);
      if (!rows.some((r: any) => r.stats.n)) continue;
      md.push(
        `\n### ${m.label} (${m.higherIsBetter ? 'higher' : 'lower'} is better)\n\n| Condition | n | Median [Q1, Q3] | Holm p | A12 | Test |\n| :-- | :-- | :-- | :-- | :-- | :-- |\n`,
        ...rows.map((r: any) => `| ${r.condition}${r.isReference ? ' (reference)' : ''} | ${r.stats.n} | ${f3(r.stats.median)} [${f3(r.stats.q1)}, ${f3(r.stats.q3)}] | ${r.isReference ? '' : f3(r.pHolm)} | ${r.isReference ? '' : f3(r.a12VsReference)} | ${r.test ?? ''} |\n`)
      );
      const svg = boxPlot(`${m.label} (${model})`, rows.filter((r: any) => r.stats.n).map((r: any) => ({ label: r.condition, stats: r.stats, highlight: r.isReference })), m.label);
      if (svg) {
        const name = `${m.key}${tag}.svg`;
        fs.writeFileSync(path.join(out, 'figures', name), svg);
        md.push(`\n![${m.label}](figures/${name})\n`);
      }
    }
    // Convergence: median original smells removed per round; a cell that stopped early keeps its final value.
    const maxR = Math.max(1, ...mine.map((e) => e.metrics.removedPerRound.length));
    const series = cfg.conditions.map((c) => {
      const runs = mine.filter((e) => e.cell.condition.id === c.id).map((e) => e.metrics.removedPerRound as number[]);
      const pts: [number, number][] = [[0, 0]];
      for (let r = 0; r < maxR && runs.length; r++) {
        const vals = runs.map((x) => x[Math.min(r, x.length - 1)]).sort((a, b) => a - b);
        pts.push([r + 1, vals[Math.floor((vals.length - 1) / 2)]]);
      }
      return { name: c.id, points: pts, highlight: c.id === reference };
    });
    fs.writeFileSync(path.join(out, `convergence${tag}.csv`), csv(['condition', 'round', 'median_original_smells_removed'], series.flatMap((s) => s.points.map(([r, v]) => [s.name, r, v]))));
    const conv = xyChart(`Closed-loop convergence (${model})`, series, { xLabel: 'round', yLabel: 'median original smells removed', mode: 'step-points' });
    if (conv) {
      fs.writeFileSync(path.join(out, 'figures', `convergence${tag}.svg`), conv);
      md.push(`\n### Convergence over rounds\n\n![convergence](figures/convergence${tag}.svg)\n`);
    }
  }

  const dirs = done.map((e) => path.resolve(e.resultDir));
  const records = outcomeRecords(findFiles(dirs, 'smell_outcomes.csv'));
  if (records.length) {
    const cal = await runOptimizerService('calibrate', { records, features: FEATURE_NAMES, folds: 5, seed: 1, modelTarget: 'broke' });
    fs.writeFileSync(path.join(out, 'calibration.json'), JSON.stringify(cal, null, 2));
    const b = cal.targets.broke;
    md.push(
      '\n## Risk calibration (pooled fix outcomes of this experiment)\n\n',
      `${b.n} outcomes, ${b.positives} broke the build/tests. Predicted risk: Spearman rho ${f3(b.predictedRisk.spearmanRho)} (p ${f3(b.predictedRisk.spearmanP)}), ` +
        `ROC AUC ${f3(b.predictedRisk.auc)}, Brier ${f3(b.predictedRisk.brier)}, ECE ${f3(b.predictedRisk.ece)}. ` +
        (b.model ? `Logistic model on the risk features: CV AUC ${f3(b.model.cvAuc)}.` : `No logistic model: ${b.modelReason}.`) +
        ' Details: calibration.json; to use a model run `npx tsx scripts/calibrate_risk.ts experiments_out`.\n'
    );
  }
  const ratings = readabilityRatings(dirs);
  if (ratings.length) {
    const rd = await runOptimizerService('readability', { ratings });
    fs.writeFileSync(path.join(out, 'readability.json'), JSON.stringify({ ...rd, ratings }, null, 2));
    md.push(
      '\n## Human readability rating (blinded pairs)\n\n',
      `${rd.n} ratings by ${rd.raters} rater(s): original median ${f3(rd.original.median)}, refactored median ${f3(rd.refactored.median)}, ` +
        `paired difference median ${f3(rd.difference.median)} (Wilcoxon p ${f3(rd.wilcoxonP)}); preferred refactored ${rd.preferRefactored}, original ${rd.preferOriginal}.\n`
    );
  } else {
    md.push('\n## Human readability rating\n\nNo filled rating forms yet (see review/README.md in each run folder).\n');
  }
  const provs = done.map((e) => e.provenance).filter(Boolean);
  const digests = [
    ...new Set([...provs.flatMap((p: any) => p.models.map((m: any) => `${m.name} ${String(m.digest).slice(0, 12)}`)), ...provs.map((p: any) => p.llmModel).filter(Boolean)]),
  ];
  md.push(
    '\n## Provenance\n\n',
    `Ollama ${[...new Set(provs.map((p: any) => p.ollamaVersion))].join(', ') || 'n/a'}; models ${digests.join(', ') || 'n/a'}; ` +
      `git ${[...new Set(provs.map((p: any) => (p.gitCommit ? `${p.gitCommit.slice(0, 12)}${p.gitDirty ? '+dirty' : ''}` : 'n/a')))].join(', ')}; ` +
      `LLM seed = run seed, temperature ${[...new Set(provs.map((p: any) => p.llmTemperature))].join(', ')}.\n`
  );
  fs.writeFileSync(path.join(out, 'README.md'), md.join(''));
  console.log(`Summary written to ${path.join(out, 'README.md')}`);
}

(async () => {
  const file = process.argv[2];
  if (!file) throw new Error('usage: npx tsx scripts/run_experiments.ts experiments/<name>.json [--dry-run | --summarize]');
  const cfg: ExperimentConfig = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!cfg.name || !cfg.subjects?.length || !cfg.conditions?.length || !cfg.models?.length || !(cfg.runs > 0)) throw new Error('config needs name, subjects, conditions, models and runs');
  if (!(cfg.runMode in RUN_MODES)) throw new Error(`runMode must be one of ${Object.keys(RUN_MODES).join(', ')}`);
  if (cfg.overrides?.activeInputs && process.env.MORPH_STUDY_COMPAT === '1') throw new Error('activeInputs needs the repaired graph: unset MORPH_STUDY_COMPAT');
  const outBase = path.resolve(cfg.outDir || 'experiments_out');
  if (!outBase.startsWith(path.resolve('.') + path.sep)) throw new Error('outDir must be inside the project folder');
  const root = path.relative('.', path.join(outBase, slug(cfg.name)));
  const startFrom = cfg.sameStartAs
    ? ['experiments_out', 'experiments_compare'].map((d) => path.join(d, slug(cfg.sameStartAs!))).find((p) => fs.existsSync(p)) ?? path.join('experiments_out', slug(cfg.sameStartAs))
    : null;
  if (startFrom && path.resolve(startFrom) === path.resolve(root)) throw new Error('sameStartAs must name a different experiment than this one');
  if (startFrom && !fs.existsSync(startFrom)) throw new Error(`sameStartAs: ${startFrom} does not exist`);
  const cells = cellsOf(cfg);
  if (process.argv.includes('--dry-run')) {
    cells.forEach((c, i) => console.log(`${i + 1}. ${c.id}`));
    console.log(`${cells.length} cells -> ${root}${startFrom ? ` (start state read-only from ${startFrom})` : ''}`);
    return;
  }
  fs.mkdirSync(root, { recursive: true });
  // Same repository scan as the reference experiment (copied, never modified there).
  if (startFrom) {
    for (const f of fs.readdirSync(startFrom).filter((x) => /^scan_.*\.json$/.test(x))) {
      if (!fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(startFrom, f), path.join(root, f));
    }
  }
  const cfgFile = path.join(root, 'config.json');
  if (fs.existsSync(cfgFile) && fs.readFileSync(cfgFile, 'utf8') !== JSON.stringify(cfg, null, 2) && !process.argv.includes('--force')) {
    throw new Error(`${cfgFile} differs from ${file}: finished cells would mix two set-ups. Use a new "name", or --force to continue anyway.`);
  }
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
  if (!process.argv.includes('--summarize')) await runCells(cfg, root);
  await summarize(cfg, root);
})().catch((e) => {
  console.error('EXPERIMENTS FAILED', e);
  process.exit(1);
});
