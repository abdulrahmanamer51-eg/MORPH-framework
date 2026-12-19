/* Shared helpers for the thesis scripts: RFC 4180 CSV reading and pooling of measured smell outcomes. */
import fs from 'fs';
import path from 'path';

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  const [head, ...body] = rows.filter((r) => r.some((x) => x !== ''));
  return head ? body.map((r) => Object.fromEntries(head.map((h, k) => [h, r[k] ?? '']))) : [];
}

/** Every file with this name below the given folders (skips node_modules / .git). */
export function findFiles(roots: string[], name: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === name) out.push(p);
    }
  };
  roots.forEach(walk);
  return out;
}

const FEATURE_COLUMNS: Record<string, string> = {
  analyzer_risk: 'analyzerRisk',
  fan_in_norm: 'fanInNorm',
  complexity_norm: 'complexityNorm',
  severity_ordinal: 'severityOrdinal',
  is_sonar: 'isSonar',
  is_class_level: 'isClassLevel',
  debt_minutes_log: 'debtMinutesLog',
};
export const FEATURE_NAMES = Object.values(FEATURE_COLUMNS);

/** tables/smell_outcomes.csv rows -> calibration records (Python `calibrate` payload). */
export function outcomeRecords(csvFiles: string[]) {
  return csvFiles.flatMap((file) =>
    parseCsv(fs.readFileSync(file, 'utf8')).map((r) => ({
      source: file,
      subject: r.subject,
      condition: r.condition,
      round: Number(r.round),
      outcome: r.outcome,
      features: Object.fromEntries(Object.entries(FEATURE_COLUMNS).map(([col, key]) => [key, Number(r[col])])),
      predictedRisk: Number(r.predicted_risk),
      broke: r.broke === '1',
      removed: r.removed === '1',
      sharedBlame: r.shared_blame === '1',
    }))
  );
}
