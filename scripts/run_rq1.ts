/*
 * RQ1: optimizer benchmark (12 algorithms) + HQ-CCMO ablation (M0–M5) on the round-1 problem of each subject, run
 * offline with N independent runs. Optionally waits until a closed-loop experiment has finished first.
 *   npx tsx scripts/run_rq1.ts [--after experiments/<name>.json] [--runs 30] [--budget 3000] [--workers 16] [Lang-1f Lang-5f]
 * Problems: experiments_out/rq1/<subject>_problem.json (scripts/export_problem.ts). Output: experiments_out/rq1/<subject>/.
 * Finished optimizer runs are checkpointed (experiments_out/rq1/checkpoints), so a crash / reboot resumes on restart.
 */
import fs from 'fs';
import path from 'path';
import { spawn, execSync } from 'child_process';
import { barChart, boxPlot, xyChart } from '../server/svgCharts';
import { acquireKeepAwake } from '../server/keepAwake';

const argv = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv.splice(i, 2)[1] : def;
};
const after = opt('after', '');
const runs = Number(opt('runs', '30'));
const budget = Number(opt('budget', '3000'));
const workers = Number(opt('workers', '16'));
const root = opt('root', path.join('experiments_out', 'rq1')); // --root: problems + output folder (default = the study's RQ1)
const subjects = argv.length ? argv : ['Lang-1f', 'Lang-5f'];
const ROOT = root;
const CKPT = path.resolve(ROOT, 'checkpoints');
const PYTHON = process.env.PYTHON_BIN && fs.existsSync(process.env.PYTHON_BIN) ? process.env.PYTHON_BIN : path.resolve('.venv', 'Scripts', 'python.exe');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toLocaleString('sv-SE');
const log = (m: string) => console.log(`[${stamp()}] ${m}`);
const cell = (v: unknown) => {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
const f4 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(4) : 'n/a');

/** Waits until every cell of the experiment is done, or its runner process is gone. */
async function waitForExperiment(cfgFile: string) {
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const expected = cfg.subjects.reduce((a: number, s: any) => a + (s.defects4j?.bugs.length ?? 1), 0) * cfg.runs * cfg.conditions.length * cfg.models.length;
  const ledger = path.join('experiments_out', cfg.name, 'ledger.jsonl');
  const runnerAlive = () => {
    try {
      const out = execSync(
        `powershell -NoProfile -Command "@(Get-CimInstance Win32_Process -Filter \\"Name='node.exe'\\" | Where-Object { $_.CommandLine -match 'run_experiments' -and $_.CommandLine -match '${path.basename(cfgFile)}' -and $_.CommandLine -notmatch 'summarize' }).Count"`,
        { encoding: 'utf8' }
      );
      return Number(out.trim()) > 0;
    } catch {
      return true;
    }
  };
  for (let i = 0; ; i++) {
    const last = new Map<string, string>();
    if (fs.existsSync(ledger)) for (const l of fs.readFileSync(ledger, 'utf8').split(/\r?\n/)) {
      try {
        const e = JSON.parse(l.replace(/^\uFEFF/, ''));
        last.set(e.cellId, e.status);
      } catch {
        // partial line
      }
    }
    const done = [...last.values()].filter((s) => s === 'done').length;
    if (done >= expected) return log(`experiment ${cfg.name}: all ${expected} cells done`);
    if (!runnerAlive()) return log(`experiment ${cfg.name}: runner not running (${done}/${expected} done) - starting RQ1 anyway`);
    if (i % 6 === 0) log(`waiting for experiment ${cfg.name}: ${done}/${expected} cells done`);
    await sleep(5 * 60_000);
  }
}

function run(cmd: string, args: string[], cwd: string, logFile: string): Promise<number> {
  return new Promise((resolve) => {
    const out = fs.openSync(logFile, 'a');
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', out, out], windowsHide: true, shell: cmd.endsWith('.cmd') });
    p.on('close', (code) => resolve(code ?? 1));
  });
}

function report(subject: string, dir: string, problem: any, res: any) {
  const ex = res.experiment;
  const entries: any[] = res.entries;
  const abl: any[] = res.ablation?.models ?? [];
  const tables = path.join(dir, 'tables');
  const figs = path.join(dir, 'figures');
  fs.mkdirSync(tables, { recursive: true });
  fs.mkdirSync(figs, { recursive: true });
  fs.writeFileSync(path.join(tables, 'optimizers.csv'), csv(
    ['rank', 'algorithm', 'name', 'implementation', 'runs', 'hv_median', 'hv_q1', 'hv_q3', 'igd_plus_median', 'spacing_median', 'front_size_median',
      'runtime_ms_median', 'cpu_ms_median', 'convergence_eval_median', 'p_holm_vs_greedy', 'a12_vs_greedy', 'p_holm_vs_best', 'a12_vs_best'],
    entries.map((e) => [e.rank, e.algorithm, e.algorithmName, e.implementation, e.hv.n, e.hv.median, e.hv.q1, e.hv.q3, e.igdPlus.median, e.spacing.median,
      e.frontSize.median, e.runtimeMs.median, e.cpuMs.median, e.convergenceEval.median, e.stats?.pVsBaselineHolm, e.stats?.a12VsBaseline,
      e.stats?.pVsBestHolm, e.stats?.a12VsBest])
  ));
  fs.writeFileSync(path.join(tables, 'optimizer_runs.csv'), csv(
    ['algorithm', 'seed', 'hv', 'igd_plus', 'spacing', 'front_size', 'runtime_ms', 'cpu_ms', 'evaluations', 'convergence_eval'],
    entries.flatMap((e) => e.perRun.map((r: any) => [e.algorithm, r.seed, r.hv, r.igdPlus, r.spacing, r.frontSize, r.runtimeMs, r.cpuMs, r.evaluations, r.convergenceEval]))
  ));
  if (abl.length) {
    fs.writeFileSync(path.join(tables, 'ablation.csv'), csv(
      ['model', 'variant', 'runs', 'hv_median', 'hv_q1', 'hv_q3', 'delta_hv_pct_vs_m0', 'p_holm_vs_m0', 'a12_vs_m0', 'verdict'],
      abl.map((m) => [m.algorithm, m.algorithmName, m.hv.n, m.hv.median, m.hv.q1, m.hv.q3, m.deltaHvPct, m.stats?.pVsFullHolm, m.stats?.a12VsFull, m.verdict])
    ));
    fs.writeFileSync(path.join(tables, 'ablation_runs.csv'), csv(
      ['model', 'seed', 'hv', 'igd_plus', 'spacing', 'runtime_ms', 'cpu_ms'],
      abl.flatMap((m) => m.perRun.map((r: any) => [m.algorithm, r.seed, r.hv, r.igdPlus, r.spacing, r.runtimeMs, r.cpuMs]))
    ));
  }
  const best = entries[0]?.algorithm;
  const figures: [string, string | null, string][] = [
    ['optimizer_hv.svg', boxPlot(`${subject}: hypervolume over ${runs} runs (higher is better)`, entries.map((e) => ({ label: e.algorithmName, stats: e.hv, highlight: e.algorithm === best })), 'hypervolume'), 'Hypervolume per optimizer'],
    ['optimizer_cpu_time.svg', barChart(`${subject}: median CPU time per run`, entries.map((e) => ({ label: e.algorithmName, value: e.cpuMs.median, highlight: e.algorithm === best })), { unit: 'ms', log: true, xLabel: 'CPU ms (log)' }), 'Median CPU time per run (log scale)'],
    ['optimizer_convergence.svg', xyChart(`${subject}: median hypervolume vs evaluations`, entries.map((e) => ({ name: e.algorithmName, points: (e.convergence || []).map((c: any) => [c.evals, c.hvMedian] as [number, number]), highlight: e.algorithm === best })), { xLabel: 'evaluations', yLabel: 'median HV', mode: 'line' }), 'Convergence'],
    ['ablation_hv.svg', abl.length ? boxPlot(`${subject}: HQ-CCMO ablation, hypervolume over ${runs} runs`, abl.map((m) => ({ label: m.algorithmName, stats: m.hv, highlight: m.algorithm === 'M0' })), 'hypervolume') : null, 'Ablation M0–M5'],
  ];
  for (const [f, svg] of figures) if (svg) fs.writeFileSync(path.join(figs, f), svg);
  const md = [
    `# RQ1 — optimizer benchmark and HQ-CCMO ablation — ${subject}\n`,
    `Problem: round-1 smells of the closed-loop experiment (${problem.source?.sourceOrigin ?? 'n/a'}; exported from ${problem.source?.runFolder ?? 'n/a'}).\n`,
    `| Field | Value |\n| :-- | :-- |`,
    `| Smells (decision variables) | ${ex.nSmells} |`,
    `| Coupling edges | ${ex.nCouplingEdges} |`,
    `| Independent runs per optimizer / variant | ${ex.runs} (seeds ${ex.seeds[0]}–${ex.seeds[ex.seeds.length - 1]}) |`,
    `| Evaluations per run | ${ex.budget} |`,
    `| Seeding | ${ex.seeding} |`,
    `| Statistics | ${ex.statisticalTests} |`,
    `| Kruskal-Wallis p (HV, all optimizers) | ${f4(ex.kruskalWallisP)} |`,
    `| Libraries | ${Object.entries(ex.libraries || {}).map(([k, v]) => `${k} ${v}`).join(', ')} |`,
    `| Parallel workers | ${workers} (wall-clock runtime is affected by parallel load and P/E cores; compare CPU time) |`,
    `| CMA-ES variant | sep-CMA-ES (Optuna CmaEsSampler use_separable_cma=True) in Optuna CMA-ES and Hybrid CMA-ES + SA: full CMA-ES did not finish one 3000-evaluation run in 38 h on 16 cores at ~680 dimensions |`,
    `\n## Optimizers\n`,
    `| Rank | Optimizer | HV median [Q1, Q3] | IGD+ | Spacing | CPU ms (median) | Holm p vs greedy | A12 vs greedy |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |`,
    ...entries.map((e) => `| ${e.rank} | ${e.algorithmName} | ${f4(e.hv.median)} [${f4(e.hv.q1)}, ${f4(e.hv.q3)}] | ${f4(e.igdPlus.median)} | ${f4(e.spacing.median)} | ${Math.round(e.cpuMs.median)} | ${f4(e.stats?.pVsBaselineHolm)} | ${f4(e.stats?.a12VsBaseline)} |`),
    `\n${res.recommendation?.reasoning ?? ''}\n\n${res.recommendation?.statisticalVerdict ?? ''}\n`,
    abl.length ? `## Ablation (HQ-CCMO, one component removed at a time)\n\n| Model | Variant | HV median [Q1, Q3] | ΔHV vs M0 | Holm p vs M0 | A12 vs M0 | Verdict |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- |` : '',
    ...abl.map((m) => `| ${m.algorithm} | ${m.algorithmName} | ${f4(m.hv.median)} [${f4(m.hv.q1)}, ${f4(m.hv.q3)}] | ${typeof m.deltaHvPct === 'number' ? m.deltaHvPct.toFixed(2) + '%' : 'n/a'} | ${f4(m.stats?.pVsFullHolm)} | ${f4(m.stats?.a12VsFull)} | ${m.verdict} |`),
    `\n## Figures\n`,
    ...figures.filter(([, s]) => s).map(([f, , t]) => `![${t}](figures/${f})\n`),
    `\nFiles: \`results.json\` (raw service output), \`payload.json\` (exact input), \`tables/*.csv\` (blank = not measured).\n`,
  ];
  fs.writeFileSync(path.join(dir, 'README.md'), md.join('\n'));
}

(async () => {
  // The optimizer runs outside the API server, so its keep-awake does not cover them (a sleep on 2026-10-27 stopped Lang-5f).
  const releaseAwake = acquireKeepAwake();
  log(`RQ1: ${subjects.join(', ')}; ${runs} runs x ${budget} evaluations; ${workers} workers; checkpoints ${CKPT}`);
  if (after) {
    await waitForExperiment(after);
    log(`summarising ${after}...`);
    const code = await run('npx.cmd', ['tsx', 'scripts/run_experiments.ts', after, '--summarize'], process.cwd(), path.join(ROOT, 'experiment_summary.log'));
    log(`experiment summary exit code ${code} (log ${path.join(ROOT, 'experiment_summary.log')})`);
  }
  for (const subject of subjects) {
    const problemFile = path.join(ROOT, `${subject}_problem.json`);
    const dir = path.join(ROOT, subject);
    const outFile = path.resolve(dir, 'results.json');
    fs.mkdirSync(dir, { recursive: true });
    const problem = JSON.parse(fs.readFileSync(problemFile, 'utf8'));
    if (!fs.existsSync(outFile)) {
      const payload = { ...problem, runs, budget, seed: 1, seeding: 'extremes', includeAblation: true, params: { nStartupTrials: 10, workers, checkpointDir: CKPT } };
      fs.writeFileSync(path.join(dir, 'payload.json'), JSON.stringify(payload));
      log(`${subject}: benchmark (12 optimizers) + ablation (M0–M5), ${runs} runs each, ${problem.smells.length} smells...`);
      const t0 = Date.now();
      const code = await run(PYTHON, ['-m', 'metarefactor_opt.cli', 'benchmark', '--in', path.resolve(dir, 'payload.json'), '--out', outFile], path.resolve('optimizer_service'), path.join(dir, 'service.log'));
      const res = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : null;
      if (code !== 0 || !res || res.error) {
        log(`${subject}: FAILED (exit ${code}) ${res?.error ?? ''} - see ${path.join(dir, 'service.log')}; re-run resumes from checkpoints`);
        if (fs.existsSync(outFile)) fs.renameSync(outFile, outFile.replace(/\.json$/, `_failed_${Date.now()}.json`));
        continue;
      }
      log(`${subject}: finished in ${((Date.now() - t0) / 3600_000).toFixed(2)} h`);
    }
    report(subject, dir, problem, JSON.parse(fs.readFileSync(outFile, 'utf8')));
    log(`${subject}: report written to ${path.join(dir, 'README.md')}`);
  }
  log('RQ1 done');
  releaseAwake();
  process.exit(0);
})().catch((e) => {
  log(`RQ1 FAILED: ${e?.stack || e}`);
  process.exit(1);
});
