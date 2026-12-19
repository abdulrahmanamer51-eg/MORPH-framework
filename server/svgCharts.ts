/**
 * Dependency-free SVG charts for the per-run results folder (previewable in VS Code / GitHub markdown).
 * Every chart is drawn only from the values passed in; missing values (null) are skipped, never filled.
 */

const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#db2777', '#4f46e5', '#65a30d', '#0d9488', '#64748b'];
const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmtNum = (v: number, digits = 3) =>
  Number.isInteger(v) || Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(digits).replace(/\.?0+$/, '') || '0';
/** Left margin wide enough for the longest label (≈6.6 px per character at 12 px). */
const labelMargin = (labels: string[], extra = 0) => Math.min(460, Math.max(120, Math.max(...labels.map((l) => l.length + extra)) * 6.6 + 16));
const PLOT_W = 600;

function svg(w: number, h: number, title: string, body: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Segoe UI, Arial, sans-serif" font-size="12">` +
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    `<text x="${w / 2}" y="22" text-anchor="middle" font-size="15" font-weight="bold" fill="#0f172a">${esc(title)}</text>${body}</svg>`
  );
}

function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) return [min];
  const step0 = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? step0;
  const ticks: number[] = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) ticks.push(Number(t.toPrecision(12)));
  return ticks;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export interface Bar { label: string; value: number | null | undefined; highlight?: boolean }

/** Horizontal bars; `log` uses a log10 axis (runtimes spanning orders of magnitude). */
export function barChart(title: string, bars: Bar[], opts: { unit?: string; log?: boolean; xLabel?: string } = {}): string | null {
  const rows = bars.filter((b) => finite(b.value) && (!opts.log || (b.value as number) > 0));
  if (!rows.length) return null;
  const L = labelMargin(rows.map((b) => b.label)), R = 90, W = L + PLOT_W + R, T = 40, rowH = 22, H = T + rows.length * rowH + 44;
  const tf = (v: number) => (opts.log ? Math.log10(v) : v);
  const vals = rows.map((b) => tf(b.value as number));
  const lo = opts.log ? Math.floor(Math.min(...vals)) : Math.min(0, ...vals);
  const hi = opts.log ? Math.ceil(Math.max(...vals)) : Math.max(...vals);
  const span = hi - lo || 1;
  const x = (v: number) => L + ((tf(v) - lo) / span) * (W - L - R);
  let body = '';
  const ticks = opts.log ? Array.from({ length: hi - lo + 1 }, (_, i) => 10 ** (lo + i)) : niceTicks(lo, hi);
  for (const t of ticks) {
    const tx = opts.log ? L + ((Math.log10(t) - lo) / span) * (W - L - R) : x(t);
    body += `<line x1="${tx}" y1="${T - 4}" x2="${tx}" y2="${H - 38}" stroke="#e2e8f0"/><text x="${tx}" y="${H - 24}" text-anchor="middle" fill="#475569" font-size="10">${esc(fmtNum(t))}</text>`;
  }
  rows.forEach((b, i) => {
    const y = T + i * rowH;
    const x0 = opts.log ? L : x(0);
    const x1 = x(b.value as number);
    body +=
      `<text x="${L - 8}" y="${y + 15}" text-anchor="end" fill="#0f172a">${esc(b.label)}</text>` +
      `<rect x="${Math.min(x0, x1)}" y="${y + 3}" width="${Math.max(1, Math.abs(x1 - x0))}" height="${rowH - 7}" fill="${b.highlight ? '#16a34a' : '#3b82f6'}" rx="2"/>` +
      `<text x="${Math.max(x0, x1) + 5}" y="${y + 15}" fill="#334155" font-size="11">${esc(fmtNum(b.value as number))}${esc(opts.unit ?? '')}</text>`;
  });
  if (opts.xLabel) body += `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle" fill="#334155">${esc(opts.xLabel)}${opts.log ? ' (log scale)' : ''}</text>`;
  return svg(W, H, title, body);
}

/** Two or more values per label (e.g. before / after). */
export function groupedBarChart(title: string, labels: string[], series: { name: string; values: (number | null | undefined)[] }[], xLabel = ''): string | null {
  const idx = labels.map((_, i) => i).filter((i) => series.some((s) => finite(s.values[i])));
  if (!idx.length) return null;
  const L = labelMargin(idx.map((i) => labels[i])), R = 90, W = L + PLOT_W + R, T = 58, groupH = 10 + series.length * 14, H = T + idx.length * groupH + 44;
  const all = idx.flatMap((i) => series.map((s) => s.values[i]).filter(finite));
  const lo = Math.min(0, ...all), hi = Math.max(...all) || 1;
  const x = (v: number) => L + ((v - lo) / (hi - lo || 1)) * (W - L - R);
  let body = series
    .map((s, k) => `<rect x="${L + k * 130}" y="34" width="12" height="12" fill="${PALETTE[k % PALETTE.length]}"/><text x="${L + k * 130 + 17}" y="44" fill="#0f172a">${esc(s.name)}</text>`)
    .join('');
  for (const t of niceTicks(lo, hi)) body += `<line x1="${x(t)}" y1="${T - 4}" x2="${x(t)}" y2="${H - 38}" stroke="#e2e8f0"/><text x="${x(t)}" y="${H - 24}" text-anchor="middle" fill="#475569" font-size="10">${esc(fmtNum(t))}</text>`;
  idx.forEach((i, row) => {
    const y = T + row * groupH;
    body += `<text x="${L - 8}" y="${y + groupH / 2 + 3}" text-anchor="end" fill="#0f172a">${esc(labels[i])}</text>`;
    series.forEach((s, k) => {
      const v = s.values[i];
      if (!finite(v)) return;
      const by = y + 4 + k * 14;
      body += `<rect x="${Math.min(x(0), x(v))}" y="${by}" width="${Math.max(1, Math.abs(x(v) - x(0)))}" height="11" fill="${PALETTE[k % PALETTE.length]}" rx="2"/>` +
        `<text x="${Math.max(x(0), x(v)) + 4}" y="${by + 10}" fill="#334155" font-size="10">${esc(fmtNum(v))}</text>`;
    });
  });
  if (xLabel) body += `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle" fill="#334155">${esc(xLabel)}</text>`;
  return svg(W, H, title, body);
}

export interface BoxStats { min?: number | null; q1?: number | null; median?: number | null; q3?: number | null; max?: number | null; n?: number }

/** Horizontal box plots (min–max whiskers, IQR box, median line) over independent runs. */
export function boxPlot(title: string, rows: { label: string; stats?: BoxStats | null; highlight?: boolean }[], xLabel = ''): string | null {
  const ok = rows.filter((r) => r.stats && finite(r.stats.median) && finite(r.stats.q1) && finite(r.stats.q3));
  if (!ok.length) return null;
  const L = labelMargin(ok.map((r) => `${r.label} (n=${r.stats!.n ?? ''})`)), R = 70, W = L + PLOT_W + R, T = 40, rowH = 24, H = T + ok.length * rowH + 44;
  const vals = ok.flatMap((r) => [r.stats!.min, r.stats!.q1, r.stats!.q3, r.stats!.max].filter(finite));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.05 || Math.abs(hi) * 0.05 || 0.01;
  lo -= pad; hi += pad;
  const x = (v: number) => L + ((v - lo) / (hi - lo)) * (W - L - R);
  let body = '';
  for (const t of niceTicks(lo, hi)) body += `<line x1="${x(t)}" y1="${T - 4}" x2="${x(t)}" y2="${H - 38}" stroke="#e2e8f0"/><text x="${x(t)}" y="${H - 24}" text-anchor="middle" fill="#475569" font-size="10">${esc(fmtNum(t, 4))}</text>`;
  ok.forEach((r, i) => {
    const s = r.stats!, cy = T + i * rowH + rowH / 2, color = r.highlight ? '#16a34a' : '#2563eb';
    const mn = finite(s.min) ? s.min : s.q1!, mx = finite(s.max) ? s.max : s.q3!;
    body +=
      `<text x="${L - 8}" y="${cy + 4}" text-anchor="end" fill="#0f172a">${esc(r.label)}${s.n ? ` (n=${s.n})` : ''}</text>` +
      `<line x1="${x(mn)}" y1="${cy}" x2="${x(mx)}" y2="${cy}" stroke="${color}"/>` +
      `<line x1="${x(mn)}" y1="${cy - 5}" x2="${x(mn)}" y2="${cy + 5}" stroke="${color}"/><line x1="${x(mx)}" y1="${cy - 5}" x2="${x(mx)}" y2="${cy + 5}" stroke="${color}"/>` +
      `<rect x="${x(s.q1!)}" y="${cy - 8}" width="${Math.max(1.5, x(s.q3!) - x(s.q1!))}" height="16" fill="${color}" fill-opacity="0.25" stroke="${color}"/>` +
      `<line x1="${x(s.median!)}" y1="${cy - 8}" x2="${x(s.median!)}" y2="${cy + 8}" stroke="#0f172a" stroke-width="2"/>` +
      `<text x="${x(mx) + 6}" y="${cy + 4}" fill="#334155" font-size="10">${esc(fmtNum(s.median!, 4))}</text>`;
  });
  if (xLabel) body += `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle" fill="#334155">${esc(xLabel)}</text>`;
  return svg(W, H, title, body);
}

/** Lines (convergence) or points (Pareto fronts) for several series. */
export function xyChart(
  title: string,
  series: { name: string; points: [number, number][]; highlight?: boolean }[],
  opts: { xLabel: string; yLabel: string; mode: 'line' | 'step-points' }
): string | null {
  const ss = series.map((s) => ({ ...s, points: s.points.filter(([a, b]) => finite(a) && finite(b)) })).filter((s) => s.points.length);
  if (!ss.length) return null;
  const L = 70, R = Math.min(420, Math.max(...ss.map((s) => s.name.length)) * 6.2 + 40), W = L + 640 + R, T = 40, B = 50, H = 470;
  const xs = ss.flatMap((s) => s.points.map((p) => p[0])), ys = ss.flatMap((s) => s.points.map((p) => p[1]));
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (x1 === x0) { x0 -= 1; x1 += 1; }
  if (y1 === y0) { y0 -= Math.abs(y0) * 0.1 || 1; y1 += Math.abs(y1) * 0.1 || 1; }
  const px = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
  const py = (v: number) => H - B - ((v - y0) / (y1 - y0)) * (H - T - B);
  let body = `<rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="none" stroke="#cbd5e1"/>`;
  for (const t of niceTicks(x0, x1)) body += `<line x1="${px(t)}" y1="${T}" x2="${px(t)}" y2="${H - B}" stroke="#f1f5f9"/><text x="${px(t)}" y="${H - B + 15}" text-anchor="middle" fill="#475569" font-size="10">${esc(fmtNum(t))}</text>`;
  for (const t of niceTicks(y0, y1)) body += `<line x1="${L}" y1="${py(t)}" x2="${W - R}" y2="${py(t)}" stroke="#f1f5f9"/><text x="${L - 6}" y="${py(t) + 3}" text-anchor="end" fill="#475569" font-size="10">${esc(fmtNum(t, 4))}</text>`;
  ss.forEach((s, k) => {
    const c = s.highlight ? '#16a34a' : PALETTE[k % PALETTE.length];
    const pts = [...s.points].sort((a, b) => a[0] - b[0]);
    const width = s.highlight ? 2.5 : 1.4;
    body += `<polyline fill="none" stroke="${c}" stroke-width="${width}" stroke-opacity="${opts.mode === 'line' ? 1 : 0.5}" points="${pts.map(([a, b]) => `${px(a).toFixed(1)},${py(b).toFixed(1)}`).join(' ')}"/>`;
    if (opts.mode === 'step-points') body += pts.map(([a, b]) => `<circle cx="${px(a).toFixed(1)}" cy="${py(b).toFixed(1)}" r="2.6" fill="${c}"/>`).join('');
    body += `<rect x="${W - R + 12}" y="${T + k * 17}" width="11" height="11" fill="${c}"/><text x="${W - R + 28}" y="${T + k * 17 + 10}" fill="#0f172a" font-size="11">${esc(s.name)}</text>`;
  });
  body += `<text x="${(L + W - R) / 2}" y="${H - 12}" text-anchor="middle" fill="#334155">${esc(opts.xLabel)}</text>` +
    `<text transform="translate(16 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle" fill="#334155">${esc(opts.yLabel)}</text>`;
  return svg(W, H, title, body);
}
