/*
 * Copies ONLY the public results (tables + figures of the completed thesis experiments) into a separate folder
 * that is pushed to the public repo github.com/abdulrahmanamer51-eg/MORPH-results. Code, prompts, raw run data,
 * logs and superseded runs are never copied.
 *   npx.cmd tsx scripts/export_public_results.ts [..\MORPH-results]
 * Files in the target folder are replaced; .git, README.md, LICENSE and CITATION.cff there are left untouched.
 */
import fs from 'fs';
import path from 'path';

const target = path.resolve(process.argv[2] || path.join('..', 'MORPH-results'));
const experiments = [
  'experiments_out/lang-thesis-gpu',
  'experiments_compare/lang-thesis-gemma4',
  'experiments_compare/lang-thesis-anthropic',
  'experiments_compare/lang-thesis-prompt-ablation',
];
const allowed = [
  ...experiments.flatMap((e) => [
    new RegExp(`^${e}/summary/[^/]+\\.(csv|md)$`),
    new RegExp(`^${e}/summary/figures/[^/]+\\.svg$`),
    new RegExp(`^${e}/runs/c\\d+/tables/[^/]+\\.csv$`),
    new RegExp(`^${e}/runs/c\\d+/figures/[^/]+\\.svg$`),
  ]),
  /^experiments_out\/rq1\/Lang-(1|5)f\/(README\.md|tables\/[^/]+\.(csv|md)|figures\/[^/]+\.svg)$/,
  /^experiments_compare\/model_comparison\/([^/]+\.(csv|md)|figures\/[^/]+\.svg)$/,
];
const excluded = [/superseded/i, /\/logs\.csv$/];
const keep = new Set(['.git', 'README.md', 'LICENSE', 'CITATION.cff']);

const walk = (d: string): string[] =>
  fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : [];
const files = ['experiments_out', 'experiments_compare']
  .flatMap(walk)
  .map((f) => f.split(path.sep).join('/'))
  .filter((f) => allowed.some((r) => r.test(f)) && !excluded.some((r) => r.test(f)));

fs.mkdirSync(target, { recursive: true });
for (const e of fs.readdirSync(target)) if (!keep.has(e)) fs.rmSync(path.join(target, e), { recursive: true, force: true });
for (const f of files) {
  const out = path.join(target, f);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(f, out);
}
console.log(`copied ${files.length} files to ${target}`);
