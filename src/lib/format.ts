/** Display helpers that never substitute a default for a value that was not measured. */
export const NOT_MEASURED = 'not measured';

export function nm(v: number | string | null | undefined, digits?: number, suffix = ''): string {
  if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return NOT_MEASURED;
  return typeof v === 'number' && digits !== undefined ? `${v.toFixed(digits)}${suffix}` : `${v}${suffix}`;
}

export function nmPct(ratio: number | null | undefined, digits = 1): string {
  return ratio === null || ratio === undefined ? NOT_MEASURED : `${(ratio * 100).toFixed(digits)}%`;
}

export function pValue(p: number | null | undefined): string {
  if (p === null || p === undefined) return 'n/a';
  return p < 0.001 ? '< 0.001' : p.toFixed(4);
}

/** Sort helper: unmeasured values sort last. */
export const byNullableDesc = (a: number | null | undefined, b: number | null | undefined) =>
  (b ?? Number.NEGATIVE_INFINITY) - (a ?? Number.NEGATIVE_INFINITY);
