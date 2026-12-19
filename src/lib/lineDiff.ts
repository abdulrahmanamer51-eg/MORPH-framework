/** Line diff (common prefix/suffix + LCS) used for changed-line coverage and the readability review pack. */

export interface DiffOp {
  type: 'eq' | 'del' | 'add';
  /** 1-based line in the original (eq/del). */
  a?: number;
  /** 1-based line in the new version (eq/add). */
  b?: number;
  text: string;
}

/** Above this many LCS cells the changed middle block is reported as fully replaced (still exact, just coarser). */
const MAX_CELLS = 9_000_000;

export function diffLines(original: string, revised: string): DiffOp[] {
  const A = original.split(/\r?\n/);
  const B = revised.split(/\r?\n/);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a = A.slice(pre, A.length - suf);
  const b = B.slice(pre, B.length - suf);
  const n = a.length;
  const m = b.length;
  const ops: DiffOp[] = [];
  for (let i = 0; i < pre; i++) ops.push({ type: 'eq', a: i + 1, b: i + 1, text: A[i] });
  const del = (i: number) => ops.push({ type: 'del', a: pre + i + 1, text: a[i] });
  const add = (j: number) => ops.push({ type: 'add', b: pre + j + 1, text: b[j] });
  if (n * m > MAX_CELLS) {
    for (let i = 0; i < n; i++) del(i);
    for (let j = 0; j < m; j++) add(j);
  } else {
    const w = m + 1;
    const L = new Int32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        L[i * w + j] = a[i] === b[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push({ type: 'eq', a: pre + i + 1, b: pre + j + 1, text: a[i] });
        i++;
        j++;
      } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) del(i++);
      else add(j++);
    }
    while (i < n) del(i++);
    while (j < m) add(j++);
  }
  for (let k = 0; k < suf; k++) {
    const ai = A.length - suf + k;
    const bi = B.length - suf + k;
    ops.push({ type: 'eq', a: ai + 1, b: bi + 1, text: A[ai] });
  }
  return ops;
}

/** Lines of the new version that were added or modified (1-based), and how many original lines were removed. */
export function changedLines(original: string, revised: string): { added: number[]; deleted: number } {
  const ops = diffLines(original, revised);
  return { added: ops.filter((o) => o.type === 'add').map((o) => o.b!), deleted: ops.filter((o) => o.type === 'del').length };
}

/** Standard unified diff (git-style headers, `context` lines around each change). */
export function unifiedDiff(original: string, revised: string, filePath: string, context = 3): string {
  const ops = diffLines(original, revised);
  const changed = ops.map((o, k) => (o.type !== 'eq' ? k : -1)).filter((k) => k >= 0);
  if (!changed.length) return '';
  const hunks: [number, number][] = [];
  for (const k of changed) {
    const lo = Math.max(0, k - context);
    const hi = Math.min(ops.length - 1, k + context);
    const last = hunks[hunks.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else hunks.push([lo, hi]);
  }
  const out = [`--- a/${filePath}`, `+++ b/${filePath}`];
  for (const [lo, hi] of hunks) {
    const seg = ops.slice(lo, hi + 1);
    const aLines = seg.filter((o) => o.type !== 'add');
    const bLines = seg.filter((o) => o.type !== 'del');
    // Start line of an empty side is the line before the hunk (unified diff convention).
    const aStart = aLines[0]?.a ?? (ops.slice(0, lo).reverse().find((o) => o.a)?.a ?? 0);
    const bStart = bLines[0]?.b ?? (ops.slice(0, lo).reverse().find((o) => o.b)?.b ?? 0);
    out.push(`@@ -${aStart},${aLines.length} +${bStart},${bLines.length} @@`);
    seg.forEach((o) => out.push(`${o.type === 'eq' ? ' ' : o.type === 'del' ? '-' : '+'}${o.text}`));
  }
  return out.join('\n') + '\n';
}
