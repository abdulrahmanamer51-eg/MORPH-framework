/*
 * Blinded human readability rating across models, on the CHANGED code only (whole files are too long to rate).
 *   npx tsx scripts/readability_packet.ts build [--per-model 10] [--condition hq-ccmo] [--seed 1] [<experiment dir> ...]
 *   npx tsx scripts/readability_packet.ts score
 * build: samples up to N kept refactorings per model (seeded) from finished cells (review/diffs of each run), turns each
 *   unified diff into a before/after snippet pair (changed hunks + context), shows them as A/B in random order and writes
 *   experiments_compare/readability_packet/ (pairs/, ratings_TEMPLATE.csv, README.md) plus key.csv (keep from raters).
 * score: reads ratings_<rater>.csv, un-blinds with key.csv and reports per model (Python `readability`: medians, paired
 *   difference refactored - original, Wilcoxon) -> results.md / results.csv.
 * Inputs are read only. Default inputs: experiments_out/lang-thesis-gpu + experiments_compare/lang-thesis-* .
 */
import fs from 'fs';
import path from 'path';
import { runOptimizerService } from '../server/pythonBridge';

const argv = process.argv.slice(2);
const mode = argv.shift();
const opt = (name: string, def: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv.splice(i, 2)[1] : def;
};
const OUT = path.join('experiments_compare', 'readability_packet');
const MAX_HUNKS = 4;
const MAX_LINES = 120;

/** Deterministic PRNG (mulberry32). */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const parseCsv = (text: string) => {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const split = (l: string) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).slice(0, -1).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
  const head = split(lines[0]);
  return lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [head[i], v])));
};
const cell = (v: unknown) => (v === null || v === undefined ? '' : /[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';

/** Unified diff -> before/after snippets of the first changed hunks (context kept, "// ..." between hunks). */
function snippets(diff: string): { before: string; after: string; hunks: number } | null {
  const hunks: { before: string[]; after: string[] }[] = [];
  let cur: { before: string[]; after: string[] } | null = null;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('@@')) {
      cur = { before: [], after: [] };
      hunks.push(cur);
    } else if (!cur || line.startsWith('---') || line.startsWith('+++')) continue;
    else if (line.startsWith('-')) cur.before.push(line.slice(1));
    else if (line.startsWith('+')) cur.after.push(line.slice(1));
    else {
      cur.before.push(line.slice(1));
      cur.after.push(line.slice(1));
    }
  }
  const usable = hunks.filter((h) => h.before.join('\n') !== h.after.join('\n')).slice(0, MAX_HUNKS);
  if (!usable.length) return null;
  const join = (k: 'before' | 'after') => usable.map((h) => h[k].join('\n')).join('\n\n    // ...\n\n');
  const before = join('before');
  const after = join('after');
  if (before.split('\n').length > MAX_LINES * 2 || after.split('\n').length > MAX_LINES * 2) return null;
  return { before, after, hunks: usable.length };
}

function finishedRuns(dir: string, condition: string) {
  const last = new Map<string, any>();
  for (const line of fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').split(/\r?\n/)) {
    try {
      const e = JSON.parse(line.replace(/^\uFEFF/, ''));
      last.set(e.cellId, e);
    } catch {
      // partial line
    }
  }
  return [...last.values()].filter((e) => e.status === 'done' && e.resultDir && (condition === 'all' || e.cell.condition.id === condition));
}

async function build() {
  const perModel = Number(opt('per-model', '10'));
  const condition = opt('condition', 'hq-ccmo');
  const random = rng(Number(opt('seed', '1')));
  const inputs = argv.length
    ? argv
    : ['experiments_out/lang-thesis-gpu', ...fs.readdirSync('experiments_compare').filter((d) => d.startsWith('lang-thesis-')).map((d) => path.join('experiments_compare', d))];
  if (fs.existsSync(path.join(OUT, 'key.csv'))) throw new Error(`${OUT} already has a packet; delete it first to build a new one (filled ratings would no longer match)`);
  const byModel = new Map<string, { model: string; cell: string; experiment: string; file: string; before: string; after: string; hunks: number }[]>();
  for (const dir of inputs.filter((d) => fs.existsSync(path.join(d, 'ledger.jsonl')))) {
    for (const e of finishedRuns(dir, condition)) {
      const review = path.join(e.resultDir, 'review');
      if (!fs.existsSync(path.join(review, 'key.csv'))) continue;
      for (const k of parseCsv(fs.readFileSync(path.join(review, 'key.csv'), 'utf8'))) {
        const diffFile = path.join(review, 'diffs', `${k.pair_id}.diff`);
        if (!fs.existsSync(diffFile)) continue;
        const s = snippets(fs.readFileSync(diffFile, 'utf8'));
        if (!s) continue;
        const list = byModel.get(e.cell.model) || [];
        list.push({ model: e.cell.model, cell: e.cellId, experiment: path.basename(dir), file: k.path, ...s });
        byModel.set(e.cell.model, list);
      }
    }
  }
  if (!byModel.size) throw new Error('no kept refactorings with review/diffs found');
  const chosen = [...byModel.values()].flatMap((list) => {
    const shuffled = [...list].sort(() => random() - 0.5);
    return shuffled.slice(0, perModel);
  });
  chosen.sort(() => random() - 0.5);
  fs.mkdirSync(path.join(OUT, 'pairs'), { recursive: true });
  const keyRows: unknown[][] = [];
  chosen.forEach((c, i) => {
    const id = `R${String(i + 1).padStart(3, '0')}`;
    const originalIsA = random() < 0.5;
    const ext = path.extname(c.file) || '.txt';
    fs.writeFileSync(path.join(OUT, 'pairs', `${id}_A${ext}`), originalIsA ? c.before : c.after);
    fs.writeFileSync(path.join(OUT, 'pairs', `${id}_B${ext}`), originalIsA ? c.after : c.before);
    keyRows.push([id, originalIsA ? 'original' : 'refactored', originalIsA ? 'refactored' : 'original', c.model, c.experiment, c.cell, c.file, c.hunks]);
  });
  fs.writeFileSync(path.join(OUT, 'key.csv'), csv(['pair_id', 'A', 'B', 'model', 'experiment', 'cell', 'file', 'hunks'], keyRows));
  fs.writeFileSync(
    path.join(OUT, 'ratings_TEMPLATE.csv'),
    csv(['pair_id', 'rater', 'readability_A_1to5', 'readability_B_1to5', 'preferred_A_B_same', 'behaviour_preserved_yes_no_unsure', 'comment'], chosen.map((_, i) => [`R${String(i + 1).padStart(3, '0')}`, '', '', '', '', '', '']))
  );
  fs.writeFileSync(
    path.join(OUT, 'README.md'),
    `# Readability rating packet (blinded)\n\n${chosen.length} pairs: up to ${perModel} kept refactorings per model (condition \`${condition}\`), ` +
      `sampled with seed ${opt('seed', '1')} from: ${inputs.join(', ')}. Each pair shows only the changed parts of one file (up to ${MAX_HUNKS} changed hunks with context, ` +
      `"// ..." between hunks): one side is the original code, the other the LLM's refactoring, in random order. The model is not shown.\n\n` +
      `## For raters\n\n1. Use only the folder \`pairs/\` and a copy of \`ratings_TEMPLATE.csv\` saved as \`ratings_<your name>.csv\`.\n` +
      `2. For every pair rate A and B: 1 = very hard ... 5 = very easy to read and understand. Fill \`preferred_A_B_same\` (A, B or same) and ` +
      `\`behaviour_preserved_yes_no_unsure\` (does the other side look like it does the same thing?).\n3. Do not open \`key.csv\`, and do not discuss pairs with other raters before finishing.\n\n` +
      `## For the researcher\n\nKeep \`key.csv\` away from raters. Put the filled \`ratings_<rater>.csv\` files in this folder and run ` +
      `\`npx tsx scripts/readability_packet.ts score\` -> results.md (per model: median ratings, paired difference refactored - original, Wilcoxon, preferences).\n`
  );
  console.log(`${chosen.length} pairs (${[...byModel.keys()].map((m) => `${m}: ${Math.min(perModel, byModel.get(m)!.length)}`).join(', ')}) -> ${OUT}`);
}

async function score() {
  const key = new Map(parseCsv(fs.readFileSync(path.join(OUT, 'key.csv'), 'utf8')).map((r) => [r.pair_id, r]));
  const files = fs.readdirSync(OUT).filter((f) => /^ratings_.+\.csv$/.test(f) && f !== 'ratings_TEMPLATE.csv');
  if (!files.length) throw new Error(`no filled ratings_<rater>.csv in ${OUT}`);
  const ratings: { model: string; rater: string; original: number; refactored: number; preferred: string; preserved: string }[] = [];
  for (const f of files) {
    for (const r of parseCsv(fs.readFileSync(path.join(OUT, f), 'utf8'))) {
      const k = key.get(r.pair_id);
      const a = Number(r.readability_A_1to5);
      const b = Number(r.readability_B_1to5);
      if (!k || !a || !b) continue;
      const aIsOrig = k.A === 'original';
      const pref = (r.preferred_A_B_same || '').trim().toUpperCase();
      ratings.push({
        model: k.model,
        rater: r.rater || f.replace(/^ratings_|\.csv$/g, ''),
        original: aIsOrig ? a : b,
        refactored: aIsOrig ? b : a,
        preferred: pref === 'A' ? k.A : pref === 'B' ? k.B : 'same',
        preserved: (r.behaviour_preserved_yes_no_unsure || '').trim().toLowerCase(),
      });
    }
  }
  const groups = [...new Set(ratings.map((r) => r.model))].map((m) => [m, ratings.filter((r) => r.model === m)] as const);
  groups.push(['all models', ratings]);
  const rows: unknown[][] = [];
  const md = [`# Readability ratings (un-blinded)\n\n${ratings.length} ratings from ${new Set(ratings.map((r) => r.rater)).size} rater(s): ${files.join(', ')}.\n\n`,
    '| Model | Ratings | Original median | Refactored median | Difference median (ref - orig) | Wilcoxon p | Prefer refactored / original | Behaviour preserved: yes / no / unsure |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |\n'];
  for (const [model, rs] of groups) {
    const s = await runOptimizerService('readability', { ratings: rs });
    const yes = rs.filter((r) => r.preserved === 'yes').length;
    const no = rs.filter((r) => r.preserved === 'no').length;
    const unsure = rs.length - yes - no;
    rows.push([model, s.n, s.raters, s.original.median, s.refactored.median, s.difference.median, s.wilcoxonP, s.preferRefactored, s.preferOriginal, yes, no, unsure]);
    md.push(`| ${model} | ${s.n} | ${s.original.median ?? 'n/a'} | ${s.refactored.median ?? 'n/a'} | ${s.difference.median ?? 'n/a'} | ${s.wilcoxonP == null ? 'n/a' : s.wilcoxonP.toFixed(4)} | ${s.preferRefactored} / ${s.preferOriginal} | ${yes} / ${no} / ${unsure} |\n`);
  }
  fs.writeFileSync(path.join(OUT, 'results.csv'), csv(['model', 'ratings', 'raters', 'original_median', 'refactored_median', 'difference_median', 'wilcoxon_p', 'prefer_refactored', 'prefer_original', 'preserved_yes', 'preserved_no', 'preserved_unsure'], rows));
  fs.writeFileSync(path.join(OUT, 'results.md'), md.join(''));
  console.log(`scored ${ratings.length} ratings -> ${path.join(OUT, 'results.md')}`);
}

(mode === 'build' ? build() : mode === 'score' ? score() : Promise.reject(new Error('usage: readability_packet.ts build|score'))).catch((e) => {
  console.error('READABILITY PACKET FAILED', e?.message || e);
  process.exit(1);
});
