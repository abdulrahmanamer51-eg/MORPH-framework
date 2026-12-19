// ============================================================================
// QUALITY ATTRIBUTES & ABLATION (mapping of measured optimizer results only)
// Every value is either measured by the Python optimizer service (HV, IGD+, spacing,
// runtime, statistics) or derived from the optimizer's own model (planned TDR / risk of the
// knee solution). Attributes that would require running each optimizer's refactoring through
// tests or SonarQube are `null` (not measured) — they are never estimated from formulas.
// ============================================================================

import {
  CodeSmell,
  MultiOptimizerComparison,
  OptimizerConfig,
  OptimizerQualityAttributes,
  RepoAblationStudyResult,
  RepoScanSummary,
} from '../types';

/** All smells actually detected in the scanned files (no synthetic placeholders). */
export function collectRepoSmells(summary: RepoScanSummary): CodeSmell[] {
  const out: CodeSmell[] = [];
  const seen = new Set<string>();
  (summary.files || []).forEach((f) =>
    (f.smells || []).forEach((s) => {
      const id = s.id.startsWith(`${f.path}::`) ? s.id : `${f.path}::${s.id}`;
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ ...s, id, filePath: f.path });
    })
  );
  return out;
}

export function statisticalVerdict(p: number | null | undefined, a12: number | null | undefined): string {
  if (p === null || p === undefined || a12 === null || a12 === undefined) return 'Not tested (baseline itself or < 2 runs)';
  if (p >= 0.05) return `No significant HV difference vs greedy baseline (Holm p = ${p.toFixed(4)})`;
  const mag = Math.abs(a12 - 0.5) >= 0.21 ? 'large' : Math.abs(a12 - 0.5) >= 0.14 ? 'medium' : Math.abs(a12 - 0.5) >= 0.06 ? 'small' : 'negligible';
  return `${a12 > 0.5 ? 'Significantly higher' : 'Significantly lower'} HV than greedy baseline (Holm p = ${p.toFixed(4)}, A12 = ${a12.toFixed(3)}, ${mag})`;
}

export function extractOptimizerQualityAttributes(
  comparison: MultiOptimizerComparison | undefined | null,
  summary: RepoScanSummary
): OptimizerQualityAttributes[] {
  if (!comparison?.entries?.length) return [];
  const smells = collectRepoSmells(summary);
  const minutes = new Map(smells.map((s) => [s.id, s.metrics?.debtMinutes ?? 15]));
  const totalMinutes = smells.reduce((a, s) => a + (s.metrics?.debtMinutes ?? 15), 0);
  const riskBound = comparison.experiment?.normalization?.riskBound || 1;

  return comparison.entries.map((entry, idx) => {
    const saved = entry.result.approvedSmells.reduce((a, s) => a + (minutes.get(s.id) ?? s.metrics?.debtMinutes ?? 15), 0);
    return {
      algorithm: entry.algorithm,
      algorithmName: entry.algorithmName,
      category: entry.category,
      isRecommended: entry.isRecommended,
      rank: entry.rank ?? idx + 1,
      tdrReductionPct: entry.tdrReductionPct,
      debtMinutesSaved: saved,
      residualDebtMinutes: Math.max(0, totalMinutes - saved),
      maintainabilityIndexBefore: null,
      maintainabilityIndexAfter: null,
      cognitiveComplexityReductionPct: null,
      cyclomaticComplexityReductionPct: null,
      sonarQubeRating: null,
      invariantAccuracyPct: null,
      defectFixRatePct: null,
      mutationScorePct: null,
      precisionPct: null,
      recallPct: null,
      f1Score: null,
      regressionRatePct: null,
      circularLoopsResolved: null,
      cboReductionPct: null,
      lcomImprovementPct: null,
      blastRadiusRiskScore: Number(((entry.bestRiskScore / riskBound) * 100).toFixed(1)),
      securityHotspotsCleared: null,
      effortScore: entry.bestEffortScore,
      hypervolume: entry.hypervolume,
      igdPlus: entry.igdPlus,
      spacingMetric: entry.spacingMetric,
      paretoSolutions: entry.paretoSize,
      executionTimeMs: entry.executionTimeMs,
      convergenceGen: entry.convergenceGen ?? 0,
      wilcoxonPValue: entry.wilcoxonPValue ?? null,
      a12EffectSize: entry.a12EffectSize ?? null,
      statisticalVerdict: statisticalVerdict(entry.wilcoxonPValue, entry.a12EffectSize),
      hvStats: entry.hvStats,
      runtimeStats: entry.runtimeStats,
      runs: entry.runs,
    };
  });
}

/**
 * Returns the ablation study computed by the Python service (HQ-CCMO re-run with each component
 * disabled). If it has not been run, an explicit "not run" result is returned — nothing is derived
 * from other optimizers any more.
 */
export function runRepoAblationStudy(
  summary: RepoScanSummary,
  _baseConfig?: OptimizerConfig,
  comparison?: MultiOptimizerComparison | null
): RepoAblationStudyResult {
  if (comparison?.ablation) return comparison.ablation;
  return {
    timestamp: new Date().toISOString(),
    repoName: summary.repoName,
    totalSmells: collectRepoSmells(summary).length,
    models: [],
    fullModelWinner: 'n/a',
    keyFindings: ['Ablation study has not been run yet (run the benchmark with "Include ablation" enabled).'],
    theoreticalConclusion: 'Not available.',
  };
}
