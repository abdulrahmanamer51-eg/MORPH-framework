/*
 * Why do LLM refactorings fail? Classifies every file sent to the LLM (per round) in finished experiment cells, from the
 * pipeline's own log of each cell (data/pipeline_result.json). READ-ONLY on all inputs.
 *   npx tsx scripts/failure_taxonomy.ts [--out experiments_compare/failure_taxonomy] [<experiment dir> ...]
 * Default inputs: experiments_out/lang-thesis-gpu + every experiment folder in experiments_compare/ with a ledger.
 * Stages: (1) LLM answer -> applied or rejected (reason); (2) compile -> kept, repaired, or reverted (javac reason);
 * (3) tests -> round kept or rejected (regressions). javac messages are grouped into categories (e.g. Java-level
 * features the project's -source 6 does not allow).
 */
import fs from 'fs';
import path from 'path';
import { barChart } from '../server/svgCharts';

const argv = process.argv.slice(2);
const oi = argv.indexOf('--out');
const outDir = path.resolve(oi >= 0 ? argv.splice(oi, 2)[1] : path.join('experiments_compare', 'failure_taxonomy'));
if (['experiments_out', 'results'].some((d) => (outDir + path.sep).startsWith(path.resolve(d) + path.sep))) throw new Error(`refusing to write into an original results folder: ${outDir}`);
const inputs = argv.length
  ? argv
  : [
      'experiments_out/lang-thesis-gpu',
      ...(fs.existsSync('experiments_compare')
        ? fs.readdirSync('experiments_compare').map((d) => path.join('experiments_compare', d)).filter((d) => fs.existsSync(path.join(d, 'ledger.jsonl')))
        : []),
    ];

/** javac message -> category. Order matters (first match wins). */
const JAVAC: [string, RegExp][] = [
  ['Java language level (feature not in -source 6/7)', /not supported in -source|diamond operator|lambda expressions?|try-with-resources|multi-catch|strings in switch|default methods|method references|static interface method/i],
  ['Unknown symbol / missing import or member', /cannot find symbol|does not exist|cannot be resolved/i],
  ['Syntax error', /illegal start|expected|unclosed|not a statement|reached end of file|class, interface, (or )?enum|orphaned|else without if|illegal character/i],
  ['Type / signature error', /incompatible types|cannot be applied|no suitable (method|constructor)|unreported exception|does not override|already defined|non-static|cannot be referenced|is not abstract|bad operand|possible loss|cannot return a value|missing return/i],
  ['Definite assignment / flow error', /might not have been initialized|might already have been assigned|unreachable statement|variable .* is already/i],
];
const javacCategory = (msg: string) => JAVAC.find(([, re]) => re.test(msg))?.[0] ?? 'Other javac error';

/** Reason an LLM answer was not applied -> category. */
const LLM: [string, RegExp][] = [
  ['Only class-level smells in a file too large to send whole (not sent)', /no method-scoped smell|class-level smells need the whole file/i],
  ['Unbalanced braces in the answer (rejected)', /unbalanced braces/i],
  ['Answer dropped declarations of the original (rejected)', /removed \d+ declaration/i],
  ['Answer cut at the output/token limit', /token limit|output limit|answer cut|filled the .*context/i],
  ['Prompt did not fit the model context (skipped)', /does not fit|not fit|context window/i],
  ['Invalid / missing JSON or code in the answer', /not valid JSON|did not contain|no refactored code/i],
  ['Timeout / connection / API error', /timed out|timeout|fetch failed|ECONN|HTTP \d{3}|unreachable|failed \(/i],
];
const llmCategory = (msg: string) => LLM.find(([, re]) => re.test(msg))?.[0] ?? 'Other LLM failure';

type Counter = Map<string, number>;
const inc = (c: Counter, k: string, n = 1) => c.set(k, (c.get(k) || 0) + n);

interface ModelStats {
  model: string;
  experiments: Set<string>;
  cells: number;
  sent: number;
  applied: number;
  llmFailed: Counter;
  regionsAttempted: number;
  regionsApplied: number;
  regionErrors: Counter;
  compileReverted: number;
  revertReasons: Counter;
  firstCompileErrors: Counter;
  repairsOk: number;
  repairsFailed: number;
  roundsRejected: Counter;
  roundsKept: number;
}

const stats = new Map<string, ModelStats>();
const get = (model: string): ModelStats => {
  if (!stats.has(model))
    stats.set(model, { model, experiments: new Set(), cells: 0, sent: 0, applied: 0, llmFailed: new Map(), regionsAttempted: 0, regionsApplied: 0, regionErrors: new Map(), compileReverted: 0, revertReasons: new Map(), firstCompileErrors: new Map(), repairsOk: 0, repairsFailed: 0, roundsRejected: new Map(), roundsKept: 0 });
  return stats.get(model)!;
};

function lastDone(dir: string) {
  const last = new Map<string, any>();
  for (const line of fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').split(/\r?\n/)) {
    try {
      const e = JSON.parse(line.replace(/^\uFEFF/, ''));
      last.set(e.cellId, e);
    } catch {
      // partial line
    }
  }
  return [...last.values()].filter((e) => e.status === 'done' && e.resultDir);
}

let missing = 0;
for (const dir of inputs) {
  if (!fs.existsSync(path.join(dir, 'ledger.jsonl'))) continue;
  for (const e of lastDone(dir)) {
    const file = path.join(e.resultDir, 'data', 'pipeline_result.json');
    if (!fs.existsSync(file)) {
      missing++;
      continue;
    }
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const r = raw.result ?? raw;
    const s = get(e.cell.model);
    s.experiments.add(path.basename(dir));
    s.cells++;
    for (const l of r.logs || []) {
      const m: string = l.message || '';
      if (l.stage === 'graphrag_refactor') {
        const regions = m.match(/\[method regions (\d+)\/(\d+) applied/);
        if (regions) {
          s.regionsApplied += Number(regions[1]);
          s.regionsAttempted += Number(regions[2]);
          const firstErr = m.match(/first error: lines \d+-\d+: (.*?)(\]|$)/);
          if (firstErr && Number(regions[1]) < Number(regions[2])) inc(s.regionErrors, llmCategory(firstErr[1]), Number(regions[2]) - Number(regions[1]));
        }
        if (/^(\[round \d+\] )?(\[[^\]]+\] )?\[(Ollama|OpenAI|Anthropic|gemini)[^\]]*\] \S+\.java: /i.test(m) && l.type === 'success') {
          s.sent++;
          s.applied++;
        } else if (/\.java: not refactored \(/.test(m)) {
          s.sent++;
          inc(s.llmFailed, llmCategory(m.replace(/^.*?not refactored \(/, '')));
        } else if (/\.java: reverted to the original \(did not compile/.test(m)) {
          s.compileReverted++;
          inc(s.revertReasons, javacCategory(m.replace(/^.*?repair attempt\(s\): /, '')));
        } else if (/Repair attempt \d+: \S+ corrected by/.test(m)) s.repairsOk++;
        else if (/Repair attempt \d+: \S+ not corrected/.test(m)) s.repairsFailed++;
      } else if (l.stage === 'regression_verification' && /Compile check 1 \(/.test(m)) {
        const eg = m.split(/e\.g\. /)[1];
        if (eg) for (const one of eg.split(' | ')) inc(s.firstCompileErrors, javacCategory(one));
      } else if (l.stage === 'benchmark_reporting') {
        const rej = m.match(/change rejected \(([A-Z_]+)\)/);
        if (rej) inc(s.roundsRejected, rej[1]);
        else if (/\] kept \d+ changed files/.test(m)) s.roundsKept++;
      }
    }
  }
}

if (!stats.size) throw new Error('no finished cells with data/pipeline_result.json found');
fs.mkdirSync(path.join(outDir, 'figures'), { recursive: true });
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
const cellCsv = (v: unknown) => (v === null || v === undefined ? '' : /[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const rows: unknown[][] = [];
const md: string[] = [
  '# Failure taxonomy of the LLM refactorings\n\n',
  `Built ${new Date().toISOString()} from the logs of every finished cell (data/pipeline_result.json) in: ${inputs.map((d) => `\`${d}\``).join(', ')}. ` +
    `Inputs are read only.${missing ? ` ${missing} finished cell(s) had no data/pipeline_result.json and were skipped.` : ''}\n\n` +
    'A file sent to the LLM in a round either gets an answer that is applied, or the answer is rejected (reason below). Applied files are then compiled ' +
    '(full Defects4J rebuild); javac errors go back to the model up to 3 times, and a file that still does not compile is reverted. The round\'s ' +
    'cumulative patch is then tested; a round with regressions or a compilation failure is rejected and rolled back. javac reasons are grouped by message; ' +
    '"Java language level" = constructs the subject\'s `-source 6` build does not accept (diamond `<>`, lambdas, try-with-resources, ...).\n',
];
for (const s of [...stats.values()].sort((a, b) => a.model.localeCompare(b.model))) {
  const llmFailedTotal = [...s.llmFailed.values()].reduce((a, b) => a + b, 0);
  md.push(
    `\n## ${s.model}\n\n${s.cells} cells (${[...s.experiments].join(', ')}).\n\n| Stage | Count | Share |\n| :-- | :-- | :-- |\n`,
    `| Files sent to the LLM (file × round) | ${s.sent} | |\n`,
    `| Answer applied | ${s.applied} | ${pct(s.applied, s.sent)} of sent |\n`,
    `| Answer rejected / no usable answer | ${llmFailedTotal} | ${pct(llmFailedTotal, s.sent)} of sent |\n`,
    `| Method regions applied / attempted | ${s.regionsApplied} / ${s.regionsAttempted} | ${pct(s.regionsApplied, s.regionsAttempted)} |\n`,
    `| Files reverted after compile repair | ${s.compileReverted} | ${pct(s.compileReverted, s.applied)} of applied |\n`,
    `| Repair attempts that produced a corrected file / not corrected | ${s.repairsOk} / ${s.repairsFailed} | |\n`,
    `| Rounds kept / rejected (${[...s.roundsRejected.entries()].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}) | ${s.roundsKept} / ${[...s.roundsRejected.values()].reduce((a, b) => a + b, 0)} | |\n`
  );
  const table = (title: string, c: Counter, total: number, group: string) => {
    if (!c.size) return;
    const entries = [...c.entries()].sort((a, b) => b[1] - a[1]);
    md.push(`\n**${title}**\n\n| Reason | Count | Share |\n| :-- | :-- | :-- |\n`, ...entries.map(([k, v]) => `| ${k} | ${v} | ${pct(v, total)} |\n`));
    entries.forEach(([k, v]) => rows.push([s.model, group, k, v, total ? v / total : null]));
    const svg = barChart(`${s.model}: ${title}`, entries.map(([k, v]) => ({ label: k, value: v })), { xLabel: 'count' });
    if (svg) {
      const name = `${s.model.replace(/[^A-Za-z0-9._-]+/g, '-')}_${group}.svg`;
      fs.writeFileSync(path.join(outDir, 'figures', name), svg);
      md.push(`\n![${title}](figures/${name})\n`);
    }
  };
  table('Why answers were not applied (files)', s.llmFailed, llmFailedTotal, 'llm_rejections');
  table('Why method regions failed', s.regionErrors, [...s.regionErrors.values()].reduce((a, b) => a + b, 0), 'region_failures');
  table('Why files were reverted (javac error that remained after the last repair)', s.revertReasons, s.compileReverted, 'revert_reasons');
  table('javac errors in the first compile check of each round (up to 2 examples per check)', s.firstCompileErrors, [...s.firstCompileErrors.values()].reduce((a, b) => a + b, 0), 'first_compile_errors');
  rows.push([s.model, 'totals', 'sent', s.sent, null], [s.model, 'totals', 'applied', s.applied, null], [s.model, 'totals', 'compile_reverted', s.compileReverted, null], [s.model, 'totals', 'rounds_kept', s.roundsKept, null]);
}
fs.writeFileSync(path.join(outDir, 'taxonomy.csv'), [['model', 'group', 'category', 'count', 'share'], ...rows].map((r) => r.map(cellCsv).join(',')).join('\n') + '\n');
fs.writeFileSync(path.join(outDir, 'README.md'), md.join(''));
console.log(`failure taxonomy for ${stats.size} model(s) -> ${path.relative('.', outDir)}`);
