/*
 * Verifies that the original thesis results are unchanged since they were fingerprinted (SHA-256 per file).
 *   npx tsx scripts/check_originals.ts [experiments_compare/originals_checksums_2026-10-29.csv]
 * Exit code 1 if any original file changed or is missing; new files inside the original folders are listed too.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const baseline = process.argv[2] || path.join('experiments_compare', 'originals_checksums_2026-10-29.csv');
const rows = fs.readFileSync(baseline, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).filter(Boolean).map((l) => {
  const cells = l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
  return { path: cells[0], sha256: cells[3] };
});
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
let changed = 0;
let missing = 0;
for (const r of rows) {
  if (!fs.existsSync(r.path)) {
    missing++;
    console.log(`MISSING: ${r.path}`);
  } else if (sha(r.path) !== r.sha256) {
    changed++;
    console.log(`CHANGED: ${r.path}`);
  }
}
const roots = [...new Set(rows.map((r) => (r.path.startsWith('results\\') ? 'results' : r.path.split('\\').slice(0, 2).join('\\'))))];
const known = new Set(rows.map((r) => r.path));
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const added = roots.filter((d) => fs.existsSync(d)).flatMap(walk).filter((f) => !known.has(f));
console.log(`checked ${rows.length} original files: changed ${changed}, missing ${missing}, new files in original folders ${added.length}`);
added.slice(0, 10).forEach((f) => console.log(`NEW: ${f}`));
process.exit(changed || missing ? 1 : 0);
