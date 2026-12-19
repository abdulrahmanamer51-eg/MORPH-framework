/*
 * Cross-model comparison of finished closed-loop experiments that share the same design and start state (same bugs,
 * conditions, seeds; started with "sameStartAs"). READ-ONLY on every input; writes only to the output folder.
 *   npx tsx scripts/compare_models.ts [--out experiments_compare/model_comparison] [--reference <model>]
 *        [--price "<model>=<USD per 1M input tokens>,<USD per 1M output tokens>" ...] [<experiment dir> ...]
 * Efficiency: wall-clock minutes and LLM tokens (providers' own counts, data/pipeline_result.json) per cell and per
 * removed smell; with --price also the API cost.
 * Default inputs: experiments_out/lang-thesis-gpu (qwen2.5-coder) + experiments_compare/lang-thesis-{gemma4,anthropic,openai}.
 * Statistics per condition: Wilcoxon signed-rank on runs paired by bug + seed (Mann-Whitney U otherwise), Holm over the
 * models, A12 vs the reference model; plus all conditions pooled (paired by bug + seed + condition).
 */
import fs from 'fs';
import path from 'path';
import { RUN_METRICS } from '../src/lib/conditionComparison';
import { runOptimizerService } from '../server/pythonBridge';
import { boxPlot } from '../server/svgCharts';

const argv = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv.splice(i, 2)[1] : def;
};
const outDir = path.resolve(opt('out', path.join('experiments_compare', 'model_comparison')));
const referenceArg = opt('reference', '');
const prices = new Map<string, { input: number; output: number }>();
for (let i = argv.indexOf('--price'); i >= 0; i = argv.indexOf('--price')) {
  const [model, v] = argv.splice(i, 2)[1].split('=');
  const [input, output] = (v || '').split(',').map(Number);
  if (!model || !Number.isFinite(input) || !Number.isFinite(output)) throw new Error('--price expects "<model>=<input USD/1M>,<output USD/1M>"');
  prices.set(model, { input, output });
}
const inputs = argv.length
  ? argv
  : ['experiments_out/lang-thesis-gpu', 'experiments_compare/lang-thesis-gemma4', 'experiments_compare/lang-thesis-anthropic', 'experiments_compare/lang-thesis-openai'];
const ORIGINALS = ['experiments_out', 'results'].map((d) => path.resolve(d) + path.sep);
if (ORIGINALS.some((d) => (outDir + path.sep).startsWith(d))) throw new Error(`refusing to write into an original results folder: ${outDir}`);

const cellCsv = (v: unknown) => {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '';
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(cellCsv).join(',')).join('\n') + '\n';
const f3 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(3)) : 'n/a');
const slug = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '-');

interface Done {
  experiment: string;
  model: string;
  subject: string;
  condition: string;
  seed: number;
  metrics: Record<string, any>;
  provenance: any;
  resultDir: string;
}

function readExperiment(dir: string) {
  const cfgFile = path.join(dir, 'config.json');
  const ledgerFile = path.join(dir, 'ledger.jsonl');
  if (!fs.existsSync(cfgFile) || !fs.existsSync(ledgerFile)) return null;
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, ''));
  const last = new Map<string, any>();
  for (const line of fs.readFileSync(ledgerFile, 'utf8').split(/\r?\n/)) {
    try {
      const e = JSON.parse(line.replace(/^\uFEFF/, ''));
      last.set(e.cellId, e);
    } catch {
      // partial line
    }
  }
  const done: Done[] = [...last.values()]
    .filter((e) => e.status === 'done' && e.cell)
    .map((e) => ({
      experiment: cfg.name,
      model: e.cell.model,
      subject: e.cell.subject,
      condition: e.cell.condition.id,
      seed: e.cell.seed,
      metrics: e.metrics || {},
      provenance: e.provenance,
      resultDir: e.resultDir,
    }));
  const expected = cfg.subjects.reduce((a: number, s: any) => a + (s.defects4j?.bugs.length ?? 1), 0) * cfg.runs * cfg.conditions.length * cfg.models.length;
  return { cfg, done, expected };
}

(async () => {
  const exps = inputs.map((d) => ({ dir: d, data: readExperiment(d) })).filter((x) => {
    if (!x.data) console.log(`skipped ${x.dir} (no config.json / ledger.jsonl yet)`);
    return !!x.data;
  });
  if (!exps.length) throw new Error('no experiment with results found');
  const all = exps.flatMap((x) => x.data!.done);
  const models = [...new Set(all.map((d) => d.model))];
  const reference = referenceArg || models[0];
  if (!models.includes(reference)) throw new Error(`reference model ${reference} has no finished cells`);
  const conditions = [...new Set(all.map((d) => d.condition))];
  const metrics = RUN_METRICS.map((m) => m.key);
  fs.mkdirSync(path.join(outDir, 'figures'), { recursive: true });

  fs.writeFileSync(path.join(outDir, 'cells.csv'), csv(
    ['experiment', 'model', 'subject', 'condition', 'seed', 'final_verdict', 'rounds_run', 'attempted', ...metrics, 'ollama_version', 'llm_temperature', 'llm_seed', 'result_dir'],
    all.map((d) => [d.experiment, d.model, d.subject, d.condition, d.seed, d.metrics.finalVerdict, d.metrics.roundsRun, d.metrics.attempted, ...metrics.map((k) => d.metrics[k]),
      d.provenance?.ollamaVersion, d.provenance?.llmTemperature, d.provenance?.llmSeed, d.resultDir])
  ));

  const md: string[] = [
    `# Cross-model comparison\n\n`,
    `Built ${new Date().toISOString()} from the ledgers of: ${exps.map((x) => `\`${x.dir}\` (${x.data!.done.length}/${x.data!.expected} cells)`).join(', ')}. Inputs are read only.\n\n`,
    `Reference model: **${reference}**. Every experiment ran the same 2 Defects4J bugs × seeds × conditions from the same start state ` +
      `(identical SonarQube issues and optimizer input per seed), so the LLM is the only planned difference. Statistics: Wilcoxon signed-rank on runs ` +
      `paired by bug + seed (Mann-Whitney U when fewer than 5 pairs), Holm-adjusted over the models, A12 = P(model > reference).\n\n`,
    `## Sampling and versions (differences to report as threats to validity)\n\n| Model | Cells | Ollama version | Temperature | Seed |\n| :-- | :-- | :-- | :-- | :-- |\n`,
    ...models.map((m) => {
      const ds = all.filter((d) => d.model === m);
      const uniq = (f: (d: Done) => unknown) => [...new Set(ds.map(f).map((v) => (v === null || v === undefined ? 'n/a' : String(v))))].join(', ');
      return `| ${m} | ${ds.length} | ${uniq((d) => d.provenance?.ollamaVersion)} | ${uniq((d) => d.provenance?.llmTemperature)} | ${uniq((d) => (d.provenance?.llmSeed == null ? null : 'run seed'))} |\n`;
    }),
    `\nCloud models whose API rejects \`temperature\` (e.g. claude-sonnet-5-5, gpt-5.5) ran with the provider's default sampling; Anthropic has no seed parameter.\n`,
  ];

  const sections: { title: string; tag: string; cells: { condition: string; subject: string; seed: number; values: Record<string, any> }[] }[] = [
    ...conditions.map((c) => ({
      title: `Condition \`${c}\``,
      tag: slug(c),
      cells: all.filter((d) => d.condition === c).map((d) => ({ condition: d.model, subject: d.subject, seed: d.seed, values: d.metrics })),
    })),
    {
      title: 'All conditions pooled (paired by bug + seed + condition)',
      tag: 'pooled',
      cells: all.map((d) => ({ condition: d.model, subject: `${d.subject}|${d.condition}`, seed: d.seed, values: d.metrics })),
    },
  ];
  for (const s of sections) {
    if (!s.cells.some((c) => c.condition === reference)) continue;
    const stats = await runOptimizerService('experiment-stats', { cells: s.cells, metrics, reference });
    fs.writeFileSync(path.join(outDir, `stats_${s.tag}.csv`), csv(
      ['metric', 'model', 'n', 'median', 'q1', 'q3', 'mean', 'p_vs_reference', 'p_holm', 'a12_vs_reference', 'test'],
      stats.rows.map((r: any) => [r.metric, r.condition, r.stats.n, r.stats.median, r.stats.q1, r.stats.q3, r.stats.mean, r.pVsReference, r.pHolm, r.a12VsReference, r.test])
    ));
    md.push(`\n## ${s.title}\n`);
    for (const m of RUN_METRICS) {
      const rows = stats.rows.filter((r: any) => r.metric === m.key && r.stats.n);
      if (!rows.length) continue;
      md.push(
        `\n### ${m.label} (${m.higherIsBetter ? 'higher' : 'lower'} is better)\n\n| Model | n | Median [Q1, Q3] | Holm p | A12 | Test |\n| :-- | :-- | :-- | :-- | :-- | :-- |\n`,
        ...rows.map((r: any) => `| ${r.condition}${r.isReference ? ' (reference)' : ''} | ${r.stats.n} | ${f3(r.stats.median)} [${f3(r.stats.q1)}, ${f3(r.stats.q3)}] | ${r.isReference ? '' : f3(r.pHolm)} | ${r.isReference ? '' : f3(r.a12VsReference)} | ${r.test ?? ''} |\n`)
      );
      const svg = boxPlot(`${m.label} — ${s.title.replace(/`/g, '')}`, rows.map((r: any) => ({ label: r.condition, stats: r.stats, highlight: r.isReference })), m.label);
      if (svg) {
        const name = `${s.tag}_${m.key}.svg`;
        fs.writeFileSync(path.join(outDir, 'figures', name), svg);
        md.push(`\n![${m.label}](figures/${name})\n`);
      }
    }
  }
  // Efficiency per model (all conditions): minutes, LLM calls and tokens per cell and per removed smell.
  const tokensOf = (d: Done) => {
    const f = d.resultDir && path.join(d.resultDir, 'data', 'pipeline_result.json');
    if (!f || !fs.existsSync(f)) return null;
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    const u = (raw.result ?? raw).tokenUsage;
    return u ? { calls: u.calls ?? 0, input: u.promptTokens ?? 0, output: u.outputTokens ?? 0 } : null;
  };
  const eff = models.map((m) => {
    const ds = all.filter((d) => d.model === m);
    const tok = ds.map(tokensOf);
    const withTok = tok.filter(Boolean) as { calls: number; input: number; output: number }[];
    const sum = (f: (x: { calls: number; input: number; output: number }) => number) => withTok.reduce((a, x) => a + f(x), 0);
    const smells = ds.reduce((a, d) => a + (Number(d.metrics.smellsRemoved) || 0), 0);
    const minutes = ds.reduce((a, d) => a + (Number(d.metrics.durationMin) || 0), 0);
    const p = prices.get(m);
    const cost = p ? (sum((x) => x.input) * p.input + sum((x) => x.output) * p.output) / 1e6 : null;
    return { model: m, cells: ds.length, cellsWithTokens: withTok.length, smells, minutes, calls: sum((x) => x.calls), input: sum((x) => x.input), output: sum((x) => x.output), cost };
  });
  fs.writeFileSync(path.join(outDir, 'efficiency.csv'), csv(
    ['model', 'cells', 'cells_with_token_counts', 'smells_removed_total', 'minutes_total', 'minutes_per_cell', 'minutes_per_removed_smell', 'llm_calls', 'input_tokens', 'output_tokens', 'tokens_per_removed_smell', 'usd_total', 'usd_per_removed_smell'],
    eff.map((x) => [x.model, x.cells, x.cellsWithTokens, x.smells, x.minutes, x.cells ? x.minutes / x.cells : null, x.smells ? x.minutes / x.smells : null, x.calls, x.input, x.output,
      x.smells ? (x.input + x.output) / x.smells : null, x.cost, x.cost !== null && x.smells ? x.cost / x.smells : null])
  ));
  md.push(
    `\n## Efficiency (all conditions)\n\nWall-clock minutes include the optimizer, Defects4J and SonarQube stages (identical work for every model) plus the LLM. ` +
      `Tokens are the providers' own counts.${prices.size ? ' Cost = tokens × the prices given with --price (USD per 1M tokens).' : ' Run with --price "<model>=<in>,<out>" to add the API cost.'}\n\n` +
      '| Model | Cells | Smells removed | Minutes / cell | Minutes / removed smell | LLM calls | Input / output tokens | Tokens / removed smell | Cost (USD) | USD / removed smell |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |\n',
    ...eff.map((x) =>
      `| ${x.model} | ${x.cells} | ${x.smells} | ${f3(x.cells ? x.minutes / x.cells : null)} | ${f3(x.smells ? x.minutes / x.smells : null)} | ${x.calls} | ${x.input} / ${x.output} | ` +
        `${f3(x.smells ? (x.input + x.output) / x.smells : null)} | ${x.cost === null ? 'n/a' : x.cost.toFixed(2)} | ${x.cost !== null && x.smells ? (x.cost / x.smells).toFixed(3) : 'n/a'} |\n`
    )
  );
  fs.writeFileSync(path.join(outDir, 'README.md'), md.join(''));
  console.log(`comparison of ${models.length} model(s), ${all.length} cells -> ${path.relative('.', outDir)}`);
})().catch((e) => {
  console.error('COMPARISON FAILED', e);
  process.exit(1);
});
