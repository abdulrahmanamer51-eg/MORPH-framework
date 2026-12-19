import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import {
  SonarQubeIssue,
  OptimizationResult,
  OptimizationTrial,
  CodeSmell,
  Defects4JVerification,
  RefactoringResponse,
  SonarQubeInvestigationReport,
  QualityAttributesBenchmark,
  MultiOptimizerComparison,
  OptimizerBenchmarkEntry,
  OptimizerQualityAttributes,
  AblationModelVariant,
  RepoAblationStudyResult,
  RepoScanSummary,
  RepoPipelineResult,
} from '../types';

/** Formats possibly-unmeasured values; never substitutes a default number. */
const nm = (v: number | string | null | undefined, suffix = '') =>
  v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? 'not measured' : `${v}${suffix}`;
const nmPct = (v: number | null | undefined, digits = 2) => (v === null || v === undefined ? 'not measured' : `${(v * 100).toFixed(digits)}%`);
const nmFix = (v: number | null | undefined, digits = 4) => (v === null || v === undefined ? 'n/a' : v < 0.001 ? '< 0.001' : v.toFixed(digits));

/**
 * Utility to trigger browser file download.
 */
function downloadFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Utility to trigger binary Blob download.
 */
function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Export Comprehensive Audit Report to Microsoft Excel (.xlsx) with all quality attributes,
 * SonarQube smell matrices, Defects4J benchmark executions, and Pareto optimization trials.
 */
export function exportFullAuditExcelReport({
  sourceCode,
  language,
  originInfo = 'Custom Code Input',
  smells = [],
  optResult = null,
  sqReport = null,
  defects4jSummary = null,
  qualityBenchmark = null,
  refactoringPlan = null,
  multiOptimizerComparison = null,
  filename = 'MetaRefactor_Quality_Attributes_Audit_Report.xlsx',
}: {
  sourceCode: string;
  language: string;
  originInfo?: string;
  smells?: CodeSmell[];
  optResult?: OptimizationResult | null;
  sqReport?: SonarQubeInvestigationReport | null;
  defects4jSummary?: Defects4JVerification | null;
  qualityBenchmark?: QualityAttributesBenchmark | null;
  refactoringPlan?: RefactoringResponse | null;
  multiOptimizerComparison?: MultiOptimizerComparison | null;
  filename?: string;
}) {
  const wb = XLSX.utils.book_new();
  const timestamp = new Date().toISOString();

  // -------------------------------------------------------------
  // Sheet 1: Executive Summary & Quality Attributes
  // -------------------------------------------------------------
  const approvedIds = new Set(optResult?.approvedSmells.map((s) => s.id) || []);
  const rejectedIds = new Set(optResult?.rejectedSmells.map((s) => s.id) || []);

  const summaryData: any[] = [
    ['METAREFACTOR QUALITY & REFACTORING AUDIT REPORT', ''],
    ['Generated Timestamp', timestamp],
    ['Source Code Origin', originInfo],
    ['Programming Language', language],
    ['Total Lines of Code (Original)', sourceCode ? sourceCode.split('\n').length : 0],
    ['Total Code Smells Identified', smells?.length || 0],
    ['Optimizer Approved Remediations', optResult?.approvedSmells?.length || 0],
    ['Optimizer Rejected (High Risk)', optResult?.rejectedSmells?.length || 0],
    ['SonarQube Quality Gate Status', nm(sqReport?.qualityGateStatus)],
    ['Maintainability Rating (Before -> After)', sqReport ? `${sqReport.maintainabilityRatingBefore} -> ${sqReport.maintainabilityRatingAfter}` : 'not measured'],
    ['Cognitive Complexity (Before -> After)', sqReport ? `${sqReport.cognitiveComplexityBefore} -> ${sqReport.cognitiveComplexityAfter}` : 'not measured'],
    ['Branch Complexity (Before -> After, heuristic, measured)', refactoringPlan?.metrics ? `${refactoringPlan.metrics.originalComplexity} -> ${refactoringPlan.metrics.refactoredComplexity}` : 'not measured'],
    ['Estimated Remediation Minutes Removed', nm(qualityBenchmark?.technicalDebtMinutesSaved ?? refactoringPlan?.metrics?.technicalDebtMinutesSaved ?? sqReport?.debtReducedMinutes)],
    ['Active Selected Optimizer', optResult?.algorithm || 'None'],
    ...(multiOptimizerComparison
      ? [
          ['', ''],
          ['MULTI-OPTIMIZER BENCHMARK COMPARISON OVERVIEW', ''],
          ['Total Optimizers Benchmarked', multiOptimizerComparison.entries?.length || 0],
          ['Best Overall Optimizer', multiOptimizerComparison.bestAlgorithm || 'N/A'],
          ['Hypervolume (HV) Leader', multiOptimizerComparison.hypervolumeLeader || 'N/A'],
          ['Fastest Execution Optimizer', multiOptimizerComparison.fastestAlgorithm || 'N/A'],
          ['Benchmark Summary', multiOptimizerComparison.summary || ''],
        ]
      : []),
    ['', ''],
    ['TEST-BASED QUALITY ATTRIBUTES (only from executed tests)', ''],
    ['Measure', 'Value', 'Formula'],
    ['Accuracy', nmPct(qualityBenchmark?.accuracy), '(TP + TN) / total'],
    ['Precision', nmPct(qualityBenchmark?.precision), 'TP / (TP + FP)'],
    ['Recall', nmPct(qualityBenchmark?.recall), 'TP / (TP + FN)'],
    ['Specificity', nmPct(qualityBenchmark?.specificity), 'TN / (TN + FP)'],
    ['F1-Score', nm(qualityBenchmark?.f1Score), '2PR / (P + R)'],
    ['Mutation Score', nm(qualityBenchmark?.mutationScorePct, '%'), 'defects4j mutation'],
    ['Line Coverage', nm(qualityBenchmark?.coveragePct, '%'), 'defects4j coverage'],
    ['Behavioural Equivalence', nm(qualityBenchmark?.behavioralEquivalenceScore, '%'), 'TN / (TN + FP)'],
    ['True Positives (fail -> pass)', nm(qualityBenchmark?.truePositives), ''],
    ['True Negatives (pass -> pass)', nm(qualityBenchmark?.trueNegatives), ''],
    ['False Positives (pass -> fail, regression)', nm(qualityBenchmark?.falsePositives), ''],
    ['False Negatives (fail -> fail)', nm(qualityBenchmark?.falseNegatives), ''],
    ['Provenance', (qualityBenchmark?.provenance || ['no test run']).join(' | '), ''],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryData);
  // Auto-fit column widths
  wsSummary['!cols'] = [{ wch: 40 }, { wch: 25 }, { wch: 20 }, { wch: 50 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary & Quality');

  // -------------------------------------------------------------
  // Sheet 2: SonarQube Smells & AST Analysis Matrix
  // -------------------------------------------------------------
  const smellsData = smells.map((smell, idx) => {
    const isApproved = approvedIds.has(smell.id);
    const isRejected = rejectedIds.has(smell.id);
    const remaining = refactoringPlan?.remainingSmells;
    const stillThere = remaining ? remaining.some((r) => r.ruleId === smell.metrics?.ruleId && r.affectedNode === smell.affectedNode) : null;
    const status = stillThere === null ? 'NOT RE-ANALYSED' : stillThere ? 'STILL DETECTED' : 'NO LONGER DETECTED';
    const action = isApproved ? 'APPROVED_BY_OPTIMIZER' : isRejected ? 'REJECTED_BY_OPTIMIZER' : 'NOT_OPTIMISED';

    return {
      'Index': idx + 1,
      'Smell ID': smell.id,
      'Rule ID': smell.metrics?.ruleId || '',
      'Rule Name': smell.name,
      'Severity': smell.severity,
      'Category': smell.category,
      'Affected Component / Node': smell.affectedNode,
      'Start Line': smell.lineStart,
      'End Line': smell.lineEnd,
      'Modification Risk Score': smell.riskScore,
      'Residual Debt Score': smell.debtScore,
      'Technical Debt (Minutes)': smell.metrics?.debtMinutes || 15,
      'Remediation Status': status,
      'Optimizer Action': action,
      'Description': smell.description,
    };
  });

  const wsSmells = XLSX.utils.json_to_sheet(smellsData);
  wsSmells['!cols'] = [
    { wch: 8 }, { wch: 18 }, { wch: 20 }, { wch: 24 }, { wch: 12 },
    { wch: 16 }, { wch: 26 }, { wch: 10 }, { wch: 10 }, { wch: 14 },
    { wch: 14 }, { wch: 16 }, { wch: 18 }, { wch: 26 }, { wch: 45 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSmells, 'Detected Smells');

  // -------------------------------------------------------------
  // Sheet 3: Defects4J Benchmark Test Suite
  // -------------------------------------------------------------
  if (defects4jSummary) {
    const d = defects4jSummary;
    const rows: (string | number)[][] = [
      ['Project', `${d.project}-${d.bugId}${d.version}`],
      ['Executed', d.executedAt],
      ['Verdict', d.verdict],
      ['Compiled before / after', `${d.compiledBefore} / ${d.compiledAfter}`],
      ['Line coverage after', nm(d.coverageAfter?.lineCoveragePct, '%')],
      ['Mutation score after', nm(d.mutationAfter?.mutationScorePct, '%')],
      [''],
      ['Test', 'Failing before', 'Failing after', 'Classification'],
      ...Array.from(new Set([...d.failingBefore, ...d.failingAfter])).map((t) => {
        const b = d.failingBefore.includes(t);
        const a = d.failingAfter.includes(t);
        return [t, String(b), String(a), b && !a ? 'TP (fixed)' : !b && a ? 'FP (regression)' : 'FN (still failing)'];
      }),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Defects4J Run');
  }


  // -------------------------------------------------------------
  // Sheet 4: Optimizer Pareto Frontier Trials
  // -------------------------------------------------------------
  if (optResult && optResult.trials && optResult.trials.length > 0) {
    const trialsData = optResult.trials.map((trial) => {
      const isBest = trial.trialNumber === optResult.bestTrial.trialNumber;
      return {
        'Trial #': trial.trialNumber,
        'Algorithm': optResult.algorithm,
        'Decisions Vector': trial.decisions.join(''),
        'Risk Score (Objective 1)': trial.riskScore,
        'Residual Debt (Objective 2)': trial.debtScore,
        'Effort Score (Objective 3)': trial.effortScore,
        'Is Pareto Optimal': trial.isParetoOptimal ? 'TRUE' : 'FALSE',
        'Selection Verdict': isBest ? 'SELECTED KNEE-POINT' : trial.isParetoOptimal ? 'PARETO CANDIDATE' : 'SUB-OPTIMAL',
      };
    });

    const wsTrials = XLSX.utils.json_to_sheet(trialsData);
    wsTrials['!cols'] = [
      { wch: 10 }, { wch: 25 }, { wch: 18 }, { wch: 22 }, { wch: 22 },
      { wch: 22 }, { wch: 16 }, { wch: 25 },
    ];
    XLSX.utils.book_append_sheet(wb, wsTrials, 'Optimizer Pareto Trials');
  }

  // -------------------------------------------------------------
  // Sheet 4b: Multi-Optimizer Head-to-Head Comparison
  // -------------------------------------------------------------
  if (multiOptimizerComparison && multiOptimizerComparison.entries && multiOptimizerComparison.entries.length > 0) {
    const compData = multiOptimizerComparison.entries.map((entry, idx) => ({
      'Rank': idx + 1,
      'Algorithm Name': entry.algorithmName,
      'Algorithm Code': entry.algorithm,
      'Category': entry.category,
      'Hypervolume (HV)': entry.hypervolume,
      'IGD+ Metric': entry.igdPlus,
      'Spacing Diversity (S)': entry.spacingMetric,
      'Pareto Frontier Size': entry.paretoSize,
      'Execution Time (ms)': entry.executionTimeMs,
      'Total Trials': entry.totalEvaluated,
      'Approved Fixes': entry.approvedFixes,
      'Rejected Fixes': entry.rejectedFixes,
      'Residual Debt': entry.bestDebtScore,
      'Risk Score': entry.bestRiskScore,
      'Effort Score': entry.bestEffortScore,
      'TDR Reduction %': `${entry.tdrReductionPct}%`,
      'Verdict': entry.isRecommended ? '🌟 RECOMMENDED (BEST COMPROMISE)' : 'BENCHMARKED CANDIDATE',
    }));

    const wsComp = XLSX.utils.json_to_sheet(compData);
    wsComp['!cols'] = [
      { wch: 6 }, { wch: 40 }, { wch: 32 }, { wch: 22 }, { wch: 18 },
      { wch: 14 }, { wch: 20 }, { wch: 20 }, { wch: 18 }, { wch: 12 },
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 12 },
      { wch: 16 }, { wch: 35 },
    ];
    XLSX.utils.book_append_sheet(wb, wsComp, 'Optimizer Comparison');
  }

  // -------------------------------------------------------------
  // Sheet 5: Refactored Code & Transformation Guide
  // -------------------------------------------------------------
  const refactorData = [
    ['METAREFACTOR CODE TRANSFORMATION OUTPUT', ''],
    ['Refactoring Engine / Model', nm(refactoringPlan?.modelUsed)],
    ['Provider Used', nm(refactoringPlan?.providerUsed)],
    ['LLM call succeeded', refactoringPlan ? String(refactoringPlan.success !== false) : 'not run'],
    ['Summary', refactoringPlan?.refactoringSummary || ''],
    ['', ''],
    ['STEP-BY-STEP TRANSFORMATION GUIDE', ''],
    ...(refactoringPlan?.stepByStepGuide || []).map((step, i) => [`Step ${i + 1}`, step]),
    ['', ''],
    ['REFACTORED SOURCE CODE', ''],
    ['Code', refactoringPlan?.refactoredCode || '// No code output'],
  ];

  const wsRefactor = XLSX.utils.aoa_to_sheet(refactorData);
  wsRefactor['!cols'] = [{ wch: 25 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(wb, wsRefactor, 'Refactored Output');

  // Trigger Excel file download
  XLSX.writeFile(wb, filename);
}


/**
 * 1. Export SonarQube Issues Before and After as CSV
 */
export function exportSonarQubeIssuesCsv(
  beforeIssues: SonarQubeIssue[],
  approvedSmells: CodeSmell[],
  rejectedSmells: CodeSmell[],
  filename: string = 'sonarqube_issues_before_and_after.csv'
) {
  const headers = [
    'Issue Key',
    'Rule ID',
    'Severity',
    'Issue Type',
    'Line Number',
    'Description',
    'Status Before Refactor',
    'Status After Refactor',
    'Optimizer Decision',
    'Technical Debt (min)',
  ];

  const approvedIds = new Set(approvedSmells.map((s) => s.id));
  const rejectedIds = new Set(rejectedSmells.map((s) => s.id));

  const rows = beforeIssues.map((issue) => {
    const smellId = `SQ_${issue.key}`;
    const isApproved = approvedIds.has(smellId) || approvedSmells.some((s) => s.id.startsWith(`SQ_${issue.key}`) || (s.lineStart <= issue.line && issue.line <= s.lineEnd));
    const isRejected = rejectedIds.has(smellId) || rejectedSmells.some((s) => s.id.startsWith(`SQ_${issue.key}`));

    const statusAfter = 'UNKNOWN (re-scan with SonarQube to measure)';
    const action = isApproved ? 'APPROVED_BY_OPTIMIZER' : isRejected ? 'REJECTED_BY_OPTIMIZER' : 'NOT_OPTIMISED';
    const debtSaved = (issue.debt || issue.effort || '').replace('min', '');

    return [
      `"${issue.key}"`,
      `"${issue.rule}"`,
      `"${issue.severity}"`,
      `"${issue.type}"`,
      issue.line,
      `"${(issue.message || '').replace(/"/g, '""')}"`,
      '"OPEN"',
      `"${statusAfter}"`,
      `"${action}"`,
      debtSaved,
    ].join(',');
  });

  // Also include AST detected smells not in raw SonarQube list
  approvedSmells.forEach((smell) => {
    if (!smell.id.startsWith('SQ_')) {
      rows.push([
        `"AST_${smell.id}"`,
        `"${smell.metrics?.ruleId || smell.name}"`,
        `"${smell.severity}"`,
        `"${smell.category}"`,
        smell.lineStart,
        `"${(smell.description || '').replace(/"/g, '""')}"`,
        '"OPEN"',
        '"UNKNOWN (re-analyse refactored code)"',
        '"APPROVED_BY_OPTIMIZER"',
        `${smell.metrics?.debtMinutes || 20}`,
      ].join(','));
    }
  });

  const csvContent = [headers.join(','), ...rows].join('\n');
  downloadFile(csvContent, filename, 'text/csv;charset=utf-8;');
}

/**
 * 2. Export Optimizer Pareto Trials as CSV
 */
export function exportOptimizerTrialsCsv(
  optimizationResult: OptimizationResult,
  filename: string = 'optimizer_pareto_trials.csv'
) {
  const headers = [
    'Trial Number',
    'Algorithm',
    'Decisions Bitmask',
    'Modification Risk Score',
    'Residual Technical Debt',
    'Implementation Effort Score',
    'Is Pareto Optimal Frontier',
    'Selection Verdict',
  ];

  const rows = optimizationResult.trials.map((trial) => {
    const isBest = trial.trialNumber === optimizationResult.bestTrial.trialNumber;
    return [
      trial.trialNumber,
      `"${optimizationResult.algorithm}"`,
      `"${trial.decisions.join('')}"`,
      trial.riskScore,
      trial.debtScore,
      trial.effortScore,
      trial.isParetoOptimal ? 'TRUE' : 'FALSE',
      isBest ? '"SELECTED KNEE-POINT"' : trial.isParetoOptimal ? '"PARETO CANDIDATE"' : '"SUB-OPTIMAL"',
    ].join(',');
  });

  const csvContent = [headers.join(','), ...rows].join('\n');
  downloadFile(csvContent, filename, 'text/csv;charset=utf-8;');
}

/**
 * 3. Export Defects4J Benchmark Results as CSV
 */
export function exportDefects4JCsv(v: Defects4JVerification, filename: string = 'defects4j_verification.csv') {
  const tests = Array.from(new Set([...v.failingBefore, ...v.failingAfter]));
  const rows = tests.map((t) => [`"${v.project}-${v.bugId}${v.version}"`, `"${t}"`, v.failingBefore.includes(t), v.failingAfter.includes(t)].join(','));
  downloadFile(['Project,Test,Failing_Before,Failing_After', ...rows].join('\n'), filename, 'text/csv;charset=utf-8;');
}

/**
 * 4. Export Complete Full Refactoring Audit Trail as CSV
 */
export function exportFullAuditTrailCsv(
  smells: CodeSmell[],
  optResult: OptimizationResult | null,
  sqReport: SonarQubeInvestigationReport | null,
  defects4jSummary: Defects4JVerification | null,
  refactoringPlan: RefactoringResponse | null,
  filename: string = 'full_refactoring_audit_trail.csv'
) {
  const headers = [
    'Timestamp ISO',
    'Pipeline Phase',
    'Element / Smell Name',
    'Category / Rule',
    'Severity',
    'Initial Metric',
    'Optimizer Decision',
    'Post-Refactor Metric',
    'Defects4J Verdict',
    'Notes',
  ];

  const now = new Date().toISOString();
  const rows: string[] = [];

  smells.forEach((smell) => {
    const isApproved = optResult?.approvedSmells.some((s) => s.id === smell.id);
    const decision = isApproved ? 'FIX_APPROVED' : 'RETAINED_HIGH_RISK';
    const remaining = refactoringPlan?.remainingSmells;
    const postMetric = remaining ? (remaining.some((r) => r.ruleId === smell.metrics?.ruleId && r.affectedNode === smell.affectedNode) ? 'STILL DETECTED' : 'NO LONGER DETECTED') : 'NOT RE-ANALYSED';
    const testStatus = defects4jSummary ? defects4jSummary.verdict : 'NOT RUN';

    rows.push([
      `"${now}"`,
      '"Phase 1 & 2 (AST & Optuna)"',
      `"${smell.name}"`,
      `"${smell.category}"`,
      `"${smell.severity}"`,
      `"${smell.metrics?.complexity ? 'Complexity ' + smell.metrics.complexity : 'Debt ' + smell.debtScore}"`,
      `"${decision}"`,
      `"${postMetric}"`,
      `"${testStatus}"`,
      `"${(smell.description || '').replace(/"/g, '""')}"`,
    ].join(','));
  });

  const csvContent = [headers.join(','), ...rows].join('\n');
  downloadFile(csvContent, filename, 'text/csv;charset=utf-8;');
}

/**
 * 5. Export Pareto Frontier Chart as PNG
 */
export function exportElementAsPng(elementId: string, filename: string = 'pareto_frontier_chart.png') {
  const element = document.getElementById(elementId);
  if (!element) {
    alert(`Element #${elementId} not found for PNG capture.`);
    return;
  }

  // Use HTML5 Canvas drawing of the SVG / element
  const svgElement = element.querySelector('svg');
  if (svgElement) {
    const svgString = new XMLSerializer().serializeToString(svgElement);
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const blobURL = URL.createObjectURL(svgBlob);
    const image = new Image();

    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = (svgElement.clientWidth || 800) * 2;
      canvas.height = (svgElement.clientHeight || 450) * 2;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(2, 2);
        ctx.fillStyle = '#0f172a'; // slate-900
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0);

        canvas.toBlob((blob) => {
          if (blob) {
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            URL.revokeObjectURL(url);
          }
        }, 'image/png');
      }
    };
    image.src = blobURL;
  } else {
    // Fallback notification
    alert('SVG element not found inside targeted container.');
  }
}

/**
 * 6. Export Comprehensive Markdown Research / Engineering Audit Report
 */
export function exportAuditReportMarkdown(
  sourceCode: string,
  language: string,
  smells: CodeSmell[],
  optResult: OptimizationResult | null,
  sqReport: SonarQubeInvestigationReport | null,
  defects4jSummary: Defects4JVerification | null,
  refactoringPlan: RefactoringResponse | null,
  filename: string = 'refactoring_methodology_audit_report.md'
) {
  const timestamp = new Date().toUTCString();
  const md = `# 📊 Automated Multi-Objective Code Refactoring Audit Report
**Generated on:** ${timestamp}  
**Target Language:** ${language}  
**Optimizer Engine:** ${optResult?.algorithm || 'not run'} (${optResult?.engine || ''})  
**Verification Harness:** ${defects4jSummary ? `Defects4J ${defects4jSummary.project}-${defects4jSummary.bugId}${defects4jSummary.version}` : 'not run'}  

---

## 1. Executive Summary & Quality Gate
- **Total Code Smells Identified:** ${smells?.length || 0}
- **Approved Refactoring Actions:** ${optResult?.approvedSmells?.length || 0}
- **High-Risk Retained Modifications:** ${optResult?.rejectedSmells?.length || 0}
- **Estimated remediation minutes removed (re-analysed):** ${nm(refactoringPlan?.metrics?.technicalDebtMinutesSaved ?? sqReport?.debtReducedMinutes)}
- **Defects4J Regression Verdict:** **${defects4jSummary?.verdict || 'not run'}**
- **SonarQube Quality Gate:** ${sqReport ? `${sqReport.qualityGateStatus} (Maintainability ${sqReport.maintainabilityRatingAfter})` : 'not measured'}

---

## 2. Detected Smells and Optimizer Decisions
| Rule ID | Severity | Affected Component | Line | Optimizer Decision | Est. Debt |
|---|---|---|---|---|---|
${(smells || []).map((s) => {
  const isFixed = optResult?.approvedSmells ? optResult.approvedSmells.some((a) => a.id === s.id) : false;
  return `| \`${s.metrics?.ruleId || s.name}\` | ${s.severity} | \`${s.affectedNode}\` | L${s.lineStart} | ${isFixed ? 'APPROVED' : 'NOT APPROVED'} | ${s.metrics?.debtMinutes || 15}m |`;
}).join('\n')}

---

## 3. Multi-Objective Pareto Optimization (Risk vs. Debt)
- **Algorithm:** \`${optResult?.algorithm || 'N/A'}\`
- **Total Evaluations:** ${optResult?.totalEvaluated || 0} trials
- **Pareto-Optimal Frontier Size:** ${optResult?.paretoFront?.length || 0} compromise points
- **Selected Knee-Point Trial:** Trial #${optResult?.bestTrial?.trialNumber || 1}
  - **Modification Risk Score:** \`${optResult?.bestTrial?.riskScore ?? 'N/A'}\`
  - **Residual Technical Debt:** \`${optResult?.bestTrial?.debtScore ?? 'N/A'}\`
  - **Implementation Effort:** \`${optResult?.bestTrial?.effortScore ?? 'N/A'}\`

---

## 4. Defects4J Regression Testing & Invariant Validation
${defects4jSummary ? `- **Project:** ${defects4jSummary.project}-${defects4jSummary.bugId}${defects4jSummary.version} (${defects4jSummary.executedAt})
- **Failing tests before / after:** ${defects4jSummary.failingBefore.length} / ${defects4jSummary.failingAfter.length}
- **Regressions:** ${defects4jSummary.regressions.length}
- **Mutation score after:** ${nm(defects4jSummary.mutationAfter?.mutationScorePct, '%')}
- **Line coverage after:** ${nm(defects4jSummary.coverageAfter?.lineCoveragePct, '%')}` : '- Not run.'}

---

## 5. Refactored Source Code & Architectural Output
\`\`\`${language.toLowerCase()}
${refactoringPlan?.refactoredCode || '// No refactored code generated'}
\`\`\`

---
*Values marked "not measured" were not produced in this session.*
`;

  downloadFile(md, filename, 'text/markdown;charset=utf-8;');
}

/**
 * Exports standalone Multi-Optimizer Benchmark Comparison Report to Excel (.xlsx)
 */
export function exportOptimizerComparisonExcel(
  comparison: MultiOptimizerComparison,
  filename: string = 'MetaRefactor_Multi_Optimizer_Benchmark_Comparison.xlsx'
) {
  const wb = XLSX.utils.book_new();

  // Sheet 1: Executive Summary
  const summaryData = [
    ['METAREFACTOR MULTI-OPTIMIZER BENCHMARK COMPARISON', ''],
    ['Generated At', comparison.timestamp],
    ['Total Smells Evaluated', comparison?.totalSmells || 0],
    ['Total Algorithms Benchmarked', comparison?.entries?.length || 0],
    ['Recommended Algorithm (Best Compromise)', comparison?.bestAlgorithm || 'N/A'],
    ['Hypervolume (HV) Leader', comparison?.hypervolumeLeader || 'N/A'],
    ['Fastest Algorithm', comparison?.fastestAlgorithm || 'N/A'],
    ['Overall Summary', comparison?.summary || ''],
    ['', ''],
    ['EXPERIMENT', ''],
    ['Runs per algorithm', comparison.experiment?.runs ?? ''],
    ['Evaluation budget per run', comparison.experiment?.budget ?? ''],
    ['Seeds', (comparison.experiment?.seeds || []).join(' ')],
    ['Libraries', JSON.stringify(comparison.experiment?.libraries || {})],
    ['Statistical tests', comparison.experiment?.statisticalTests || ''],
    ['Initialisation (seeding)', comparison.experiment?.seeding || ''],
    ['Parameter tuning', comparison.experiment?.tuning?.protocol || 'none (default parameters for every optimizer)'],
    ['Ablation parameters (all variants)', JSON.stringify(comparison.ablation?.experiment?.hqParams ?? {})],
    ['', ''],
    ['DATA-DRIVEN RESULTS (generated from the runs)', ''],
    ['Top-ranked by median HV', comparison.academicTradeoffRecommendation?.recommendedAlgorithm || comparison.bestAlgorithm],
    ['Ranking justification', comparison.academicTradeoffRecommendation?.reasoning || ''],
    ['Hybrid vs components', comparison.academicTradeoffRecommendation?.hybridizationAdvantage || ''],
    ['Cyclic coordinate optimizer', comparison.academicTradeoffRecommendation?.circularOptimizerRole || ''],
    ['QIEA comparisons', comparison.academicTradeoffRecommendation?.quantumAdvantage || ''],
    ['Statistical verdict', comparison.academicTradeoffRecommendation?.statisticalVerdict || ''],
    ['', ''],
    ['EVALUATION CRITERIA & METRICS DEFINITION', ''],
    ['Hypervolume (HV)', 'Area dominated by the front in problem-normalised space, reference point (1.1, 1.1). Higher is better (max 1.21).'],
    ['Inverted Generational Distance (IGD+)', 'Mean dominance-aware distance from the union reference front (all algorithms, all runs). Lower is better.'],
    ['Spacing Metric (S)', "Schott's spacing (std of nearest-neighbour L1 distances). Lower is more uniform."],
    ['Wilcoxon rank-sum / Mann-Whitney U p (Holm)', 'Two-sided test of HV over independent runs vs the greedy baseline, Holm-Bonferroni adjusted.'],
    ['Vargha-Delaney A12', 'P(HV of algorithm > HV of baseline); 0.5 = no difference; |A12-0.5| >= 0.21 large.'],
    ['Pareto Solutions', 'Number of non-dominated compromise solutions found.'],
    ['TDR Reduction %', 'Percentage reduction of technical debt achieved by the knee-point solution.'],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryData);
  wsSummary['!cols'] = [{ wch: 38 }, { wch: 75 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Academic Benchmark Summary');
  const params = (comparison.entries || []).map((e) => ({ Algorithm: e.algorithm, Parameters: JSON.stringify(e.params ?? {}) }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(params), 'Parameters Used');
  if (comparison.experiment?.tuning) {
    const rows = comparison.experiment.tuning.table.map((r) => ({
      Algorithm: r.algorithm, Config: r.configIndex, Default: r.isDefault ? 'yes' : '', Parameters: JSON.stringify(r.config),
      'Median HV': r.hv?.median ?? null, Q1: r.hv?.q1 ?? null, Q3: r.hv?.q3 ?? null, Chosen: r.chosen ? 'yes' : '',
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Equal-Effort Tuning');
  }

  // Sheet 2: Comparison Matrix Table
  const tableData = (comparison?.entries || []).map((entry, idx) => ({
    'Rank': idx + 1,
    'Algorithm Name': entry.algorithmName,
    'Algorithm Code': entry.algorithm,
    'Category': entry.category,
    'Hypervolume (HV)': entry.hypervolume,
    'IGD+ Metric': entry.igdPlus,
    'Spacing (Diversity)': entry.spacingMetric,
    'Runs': entry.runs ?? '',
    'HV Q1': entry.hvStats?.q1 ?? '',
    'HV Q3': entry.hvStats?.q3 ?? '',
    'Mann-Whitney p vs greedy (Holm)': nm(entry.wilcoxonPValue),
    'A12 vs greedy': nm(entry.a12EffectSize),
    'Evals to 95% of final HV (median)': entry.convergenceGen ?? '',
    'Q-bit NOT-gate mutations (median)': entry.quantumTunnelingEvents ?? '',
    'Pareto Solutions': entry.paretoSize,
    'Execution Time (ms)': entry.executionTimeMs,
    'Total Trials': entry.totalEvaluated,
    'Approved Fixes': entry.approvedFixes,
    'Rejected Fixes': entry.rejectedFixes,
    'Residual Debt': entry.bestDebtScore,
    'Blast Risk Score': entry.bestRiskScore,
    'Effort Score': entry.bestEffortScore,
    'TDR Reduction %': `${entry.tdrReductionPct}%`,
    'Verdict': entry.isRecommended ? 'TOP MEDIAN HV' : '',
  }));

  const wsTable = XLSX.utils.json_to_sheet(tableData);
  wsTable['!cols'] = [
    { wch: 6 }, { wch: 42 }, { wch: 32 }, { wch: 24 }, { wch: 18 },
    { wch: 14 }, { wch: 18 }, { wch: 16 }, { wch: 16 }, { wch: 20 },
    { wch: 16 }, { wch: 20 }, { wch: 20 }, { wch: 16 }, { wch: 18 },
    { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 },
    { wch: 14 }, { wch: 16 }, { wch: 35 },
  ];
  XLSX.utils.book_append_sheet(wb, wsTable, 'Algorithm Comparison Matrix');

  // Sheet 3: per-run raw HV values (for independent re-analysis in R / Python)
  const perRun = (comparison?.entries || []).flatMap((e) => (e.perRunHv || []).map((hv, i) => ({ Algorithm: e.algorithm, Seed: comparison.experiment?.seeds?.[i] ?? i, HV: hv })));
  const wsAcademic = XLSX.utils.json_to_sheet(perRun);
  XLSX.utils.book_append_sheet(wb, wsAcademic, 'Per-Run HV');

  XLSX.writeFile(wb, filename);
}

/**
 * Builds the comprehensive 4-sheet Master's Thesis Excel Workbook
 */
export function buildFullThesisEvaluationWorkbook({
  repoName,
  repoOwner,
  branch,
  qualityAttributes,
  ablationStudy,
  summary,
  pipelineResult,
}: {
  repoName: string;
  repoOwner: string;
  branch: string;
  qualityAttributes: OptimizerQualityAttributes[];
  ablationStudy?: RepoAblationStudyResult;
  summary?: RepoScanSummary;
  pipelineResult?: RepoPipelineResult;
}): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();

  // =========================================================================
  // SHEET 1: Quality Attributes by Optimizer (All 12 Benchmarked Algorithms)
  // =========================================================================
  const qaHeaders = [
    'Rank',
    'Algorithm Name',
    'Algorithm Code',
    'Category',
    'Verdict',
    // Maintainability
    'TDR Reduction %',
    'Debt Minutes Saved',
    'Residual Debt (min)',
    'Maintainability Index (Before)',
    'Maintainability Index (After)',
    'Cognitive Complexity Reduction %',
    'Cyclomatic Complexity Reduction %',
    'SonarQube Clean Code Rating',
    // Reliability & Correctness
    'Invariant Accuracy %',
    'Defect Fix Rate %',
    'PIT Mutation Score %',
    'Precision %',
    'Recall %',
    'F1-Score',
    'Regression Rate %',
    // Modularity & Architecture
    'Circular Loops Resolved',
    'Coupling Reduction (CBO) %',
    'Cohesion Improvement (LCOM) %',
    // Safety & Risk
    'Blast-Radius Risk Score',
    'Security Hotspots Cleared',
    'Implementation Effort Score',
    // Algorithmic Performance
    'Hypervolume (HV)',
    'IGD+ Metric',
    'Spacing Metric (S)',
    'Pareto Solutions Count',
    'Execution Time (ms)',
    'Evals to 95% of final HV',
    // Statistical Rigor
    'Mann-Whitney p vs greedy (Holm)',
    'Vargha-Delaney A12 Effect Size',
    'Statistical Significance Verdict',
  ];

  const qaRows = (qualityAttributes || []).map((qa) => [
    qa.rank,
    qa.algorithmName,
    qa.algorithm,
    qa.category,
    qa.isRecommended ? 'TOP MEDIAN HV' : '',
    `${qa.tdrReductionPct}% (planned)`,
    qa.debtMinutesSaved,
    qa.residualDebtMinutes,
    nm(qa.maintainabilityIndexBefore),
    nm(qa.maintainabilityIndexAfter),
    nm(qa.cognitiveComplexityReductionPct, '%'),
    nm(qa.cyclomaticComplexityReductionPct, '%'),
    nm(qa.sonarQubeRating),
    nm(qa.invariantAccuracyPct, '%'),
    nm(qa.defectFixRatePct, '%'),
    nm(qa.mutationScorePct, '%'),
    nm(qa.precisionPct, '%'),
    nm(qa.recallPct, '%'),
    nm(qa.f1Score),
    nm(qa.regressionRatePct, '%'),
    nm(qa.circularLoopsResolved),
    nm(qa.cboReductionPct, '%'),
    nm(qa.lcomImprovementPct, '%'),
    qa.blastRadiusRiskScore,
    nm(qa.securityHotspotsCleared),
    qa.effortScore,
    qa.hypervolume,
    qa.igdPlus,
    qa.spacingMetric,
    qa.paretoSolutions,
    qa.executionTimeMs,
    qa.convergenceGen,
    nm(qa.wilcoxonPValue),
    nm(qa.a12EffectSize),
    qa.statisticalVerdict,
  ]);

  const wsQA = XLSX.utils.aoa_to_sheet([qaHeaders, ...qaRows]);
  wsQA['!cols'] = [
    { wch: 6 }, { wch: 42 }, { wch: 32 }, { wch: 24 }, { wch: 30 },
    { wch: 16 }, { wch: 18 }, { wch: 18 }, { wch: 22 }, { wch: 22 },
    { wch: 26 }, { wch: 26 }, { wch: 20 },
    { wch: 20 }, { wch: 18 }, { wch: 18 }, { wch: 14 }, { wch: 14 },
    { wch: 12 }, { wch: 16 },
    { wch: 20 }, { wch: 22 }, { wch: 24 },
    { wch: 20 }, { wch: 22 }, { wch: 20 },
    { wch: 18 }, { wch: 14 }, { wch: 18 }, { wch: 20 }, { wch: 18 }, { wch: 18 },
    { wch: 22 }, { wch: 22 }, { wch: 35 },
  ];
  XLSX.utils.book_append_sheet(wb, wsQA, 'Quality Attributes Matrix');

  // =========================================================================
  // SHEET 2: Component Ablation Study (M0 through M5)
  // =========================================================================
  if (ablationStudy) {
    const ablationHeaders = [
      'Model ID',
      'Model Name',
      'Component Description',
      'QIEA exploration',
      'Cyclic coordinate descent',
      'Memetic Local Search',
      'Graph Blast-Radius Guidance',
      'Multi-Objective Fitness Balance',
      'Hypervolume (HV)',
      'Delta HV % (vs M0)',
      'IGD+ Metric',
      'Invariant Accuracy %',
      'Delta Accuracy % (vs M0)',
      'Blast-Radius Risk Score',
      'Delta Risk Surge % (vs M0)',
      'TDR Reduction %',
      'Circular Loops Resolved',
      'PIT Mutation Score %',
      'Cyclomatic Reduction %',
      'Execution Time (ms)',
      'Mann-Whitney p vs M0 (Holm)',
      'Vargha-Delaney A12 Effect Size',
      'Empirical Ablation Verdict',
      'Architectural Implication',
    ];

    const ablationRows = (ablationStudy.models || []).map((m) => [
      m.modelId,
      m.name,
      m.description,
      m.hasQuantumExploration ? '✓ ACTIVE' : '✗ ABLATED',
      m.hasCircularDecoupling ? '✓ ACTIVE' : '✗ ABLATED',
      m.hasMemeticLocalSearch ? '✓ ACTIVE' : '✗ ABLATED',
      m.hasGraphBlastRadius ? '✓ ACTIVE' : '✗ ABLATED',
      m.hasMultiObjectiveWeights ? '✓ ACTIVE' : '✗ ABLATED',
      m.hypervolume,
      `${m.deltaHvPct > 0 ? '+' : ''}${m.deltaHvPct}%`,
      m.igdPlus,
      nm(m.invariantAccuracyPct, '%'),
      nm(m.deltaAccuracyPct, '%'),
      m.blastRadiusRisk,
      `${m.deltaRiskSurgePct > 0 ? '+' : ''}${m.deltaRiskSurgePct}%`,
      `${m.tdrReductionPct}%`,
      nm(m.circularLoopsResolved),
      nm(m.mutationScorePct, '%'),
      nm(m.cyclomaticReductionPct, '%'),
      m.executionTimeMs,
      nm(m.wilcoxonPValue),
      nm(m.a12EffectSize),
      m.empiricalVerdict,
      m.architecturalImplication,
    ]);

    const wsAblation = XLSX.utils.aoa_to_sheet([ablationHeaders, ...ablationRows]);
    wsAblation['!cols'] = [
      { wch: 10 }, { wch: 45 }, { wch: 60 },
      { wch: 28 }, { wch: 24 }, { wch: 22 }, { wch: 26 }, { wch: 26 },
      { wch: 18 }, { wch: 18 }, { wch: 14 }, { wch: 20 }, { wch: 20 },
      { wch: 20 }, { wch: 20 }, { wch: 18 }, { wch: 20 }, { wch: 18 },
      { wch: 22 }, { wch: 18 }, { wch: 20 }, { wch: 22 },
      { wch: 55 }, { wch: 65 },
    ];
    XLSX.utils.book_append_sheet(wb, wsAblation, 'Component Ablation Study');
  }

  // =========================================================================
  // SHEET 3: Whole-Repository Source & Smell Audit
  // =========================================================================
  const repoOverview = [
    ['WHOLE-REPOSITORY STATIC AUDIT & QUALITY METRICS EXTRACTION', ''],
    ['Repository Name', `${repoOwner}/${repoName}`],
    ['Target Branch', branch],
    ['Export Timestamp', new Date().toISOString()],
    ['Total Files Analyzed', summary?.files?.length || 0],
    ['Total Lines of Code (LOC)', summary?.totalLinesOfCode || 0],
    ['Pre-scan heuristic smells', summary?.totalSmells || 0],
    ['Initial Technical Debt (min)', summary?.totalDebtMinutes || 0],
    ['Initial Technical Debt (hours)', Math.round((summary?.totalDebtMinutes || 0) / 60)],
    ['Average Cyclomatic Complexity', summary?.avgComplexity || 0],
    ['', ''],
    ['REFACTORING EXECUTION RESULTS (IF PIPELINE RUN)', ''],
    ['Files Refactored', pipelineResult?.filesRefactoredCount ?? 'N/A'],
    ['Files Preserved Clean', pipelineResult?.filesCleanCount ?? 'N/A'],
    ['Smells Remediated', pipelineResult?.remediatedSmellsCount ?? 'N/A'],
    ['Debt Remediated (hours)', pipelineResult ? Math.round(pipelineResult.remediatedDebtMinutes / 60) : 'N/A'],
    ['Overall Complexity Reduction', pipelineResult ? `${pipelineResult.overallComplexityReductionPct}%` : 'N/A'],
    ['Behavioural equivalence (tests)', nm(pipelineResult?.benchmarkMetrics.behavioralEquivalenceScore, '%')],
    ['Regressions detected (tests)', nm(pipelineResult?.benchmarkMetrics.falsePositives)],
    ['Not measured in pipeline', (pipelineResult?.notMeasured || []).join('; ')],
  ];

  const wsRepo = XLSX.utils.aoa_to_sheet(repoOverview);
  wsRepo['!cols'] = [{ wch: 35 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, wsRepo, 'Whole-Repo Quality Audit');

  // =========================================================================
  // SHEET 4: Academic Master's Thesis Statistical Dossier
  // =========================================================================
  const thesisDossier = [
    ['MASTER\'S THESIS METHODOLOGY & STATISTICAL FRAMEWORK', ''],
    ['Research Focus', 'Multi-Objective Metaheuristic Optimization for Automated Software Refactoring'],
    ['Author / Candidate Scope', 'Empirical Algorithm Comparison & Ablation Analysis across Whole Repositories'],
    ['', ''],
    ['ABLATION FINDINGS (generated from the ablation runs)', ''],
    ...((ablationStudy?.keyFindings || ['Ablation not run']).map((k, i) => [`Finding ${i + 1}`, k])),
    ['Conclusion', ablationStudy?.theoreticalConclusion || 'n/a'],
    ['', ''],
    ['STATISTICAL PROTOCOL', ''],
    ['Test', 'Two-sided Wilcoxon rank-sum (Mann-Whitney U) on per-run HV of independent seeded runs; Holm-Bonferroni correction; alpha = 0.05.'],
    ['Effect size', 'Vargha-Delaney A12 (0.5 = no difference; negligible < 0.06, small < 0.14, medium < 0.21, large otherwise, on |A12 - 0.5|).'],
  ];

  const wsDossier = XLSX.utils.aoa_to_sheet(thesisDossier);
  wsDossier['!cols'] = [{ wch: 38 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(wb, wsDossier, 'Academic Thesis Dossier');

  return wb;
}

/**
 * Exports comprehensive Quality Attributes by Optimizer and Ablation Study to Excel (.xlsx)
 * Designed for Master's Thesis empirical validation and GitHub whole repository audit.
 */
export function exportQualityAttributesAndAblationExcel(params: {
  repoName: string;
  repoOwner: string;
  branch: string;
  qualityAttributes: OptimizerQualityAttributes[];
  ablationStudy?: RepoAblationStudyResult;
  summary?: RepoScanSummary;
  pipelineResult?: RepoPipelineResult;
  filename?: string;
}) {
  const safeFilename = params.filename || `MetaRefactor_${params.repoName}_Quality_Attributes_Ablation_Study.xlsx`;
  const wb = buildFullThesisEvaluationWorkbook(params);
  XLSX.writeFile(wb, safeFilename);
}

/**
 * Formats a comprehensive Markdown research dossier summary
 */
function generateResearchDossierMarkdown({
  summary,
  pipelineResult,
  multiOptimizerComparison,
  qualityAttributes,
  ablationStudy,
}: {
  summary: RepoScanSummary;
  pipelineResult?: RepoPipelineResult | null;
  multiOptimizerComparison?: MultiOptimizerComparison | null;
  qualityAttributes?: OptimizerQualityAttributes[] | null;
  ablationStudy?: RepoAblationStudyResult | null;
}): string {
  const repoName = summary.repoName || 'repository';
  const repoOwner = summary.repoOwner || 'owner';
  const branch = summary.branch || 'main';
  const timestamp = new Date().toISOString();

  let md = `# Comprehensive Repository Research Dossier & Empirical Evaluation
**Repository:** \`${repoOwner}/${repoName}\`  
**Target Branch:** \`${branch}\`  
**Generated At:** ${timestamp}  
**Framework:** MetaRefactor Multi-Objective Metaheuristic Refactoring Engine  
**Standard Compliance:** ISO/IEC 25010 Software Product Quality Model  

---

## 1. Executive Summary & Repository Scope
- **Total Files Analyzed:** ${summary.files?.length || 0}
- **Total Lines of Code (LOC):** ${summary.totalLinesOfCode?.toLocaleString() || 0}
- **Heuristic smells detected (scan):** ${summary.totalSmells || 0}
- **Initial Technical Debt:** ${summary.totalDebtMinutes || 0} minutes (~${Math.round((summary.totalDebtMinutes || 0) / 60)} hours)
- **Average Cyclomatic Complexity:** ${summary.avgComplexity || 0}
- **Pipeline Execution Status:** ${pipelineResult ? 'COMPLETED (Refactored)' : 'Static Extraction & Benchmark Only'}
`;

  if (pipelineResult) {
    md += `
### Pipeline Refactoring Execution Metrics
- **Files Refactored:** ${pipelineResult.filesRefactoredCount}
- **Clean Files Preserved:** ${pipelineResult.filesCleanCount}
- **Smells Remediated:** ${pipelineResult.remediatedSmellsCount}
- **Technical Debt Remediated:** ${pipelineResult.remediatedDebtMinutes} minutes (~${Math.round(pipelineResult.remediatedDebtMinutes / 60)} hours)
- **Overall Complexity Reduction:** ${pipelineResult.overallComplexityReductionPct}%
- **Behavioural equivalence (tests):** ${nm(pipelineResult.benchmarkMetrics.behavioralEquivalenceScore, '%')}
- **Regressions detected (tests):** ${nm(pipelineResult.benchmarkMetrics.falsePositives)}
- **Not measured:** ${pipelineResult.notMeasured.join('; ') || 'nothing'}
`;
  }

  if (multiOptimizerComparison && multiOptimizerComparison.entries?.length > 0) {
    md += `
---

## 2. Multi-Objective Metaheuristic Benchmark Comparison (12 Algorithms)
Comparison of candidate algorithms evaluated over the repository's architectural smells and complexity landscape:

| Rank | Algorithm | Category | Median HV | IGD+ | Spacing (S) | Planned TDR % | Exec Time (ms) | Mann-Whitney p vs greedy (Holm) | A12 vs greedy |
|------|-----------|----------|------------------|------|-------------|------------|----------------|------------------|-----------------|
`;
    multiOptimizerComparison.entries.forEach((e, i) => {
      md += `| ${i + 1} | **${e.algorithmName}** | ${e.category} | ${e.hypervolume.toFixed(3)} | ${e.igdPlus.toFixed(3)} | ${e.spacingMetric.toFixed(3)} | ${e.tdrReductionPct.toFixed(1)}% | ${e.executionTimeMs} ms | ${nmFix(e.wilcoxonPValue)} | ${nmFix(e.a12EffectSize, 3)} |\n`;
    });
  }

  if (qualityAttributes && qualityAttributes.length > 0) {
    md += `
---

## 3. Optimizer Attributes (unmeasured columns are "not measured")

| Algorithm | Planned TDR % | MI (Before → After) | Invariant Accuracy % | Mutation Score % | Circular Loops Resolved | Knee risk (norm. %) | Rank |
|-----------|------------|---------------------|----------------------|------------------|-------------------------|-------------------|----------------|
`;
    qualityAttributes.forEach((qa) => {
      md += `| **${qa.algorithmName}** | ${qa.tdrReductionPct}% | ${nm(qa.maintainabilityIndexBefore)} → ${nm(qa.maintainabilityIndexAfter)} | ${nm(qa.invariantAccuracyPct)} | ${nm(qa.mutationScorePct)} | ${nm(qa.circularLoopsResolved)} | ${qa.blastRadiusRiskScore.toFixed(2)} | ${qa.rank} |\n`;
    });
  }

  if (ablationStudy) {
    md += `
---

## 4. Component Ablation Study (M0 through M5)
Systematic ablation of core algorithmic components from the full architecture (M0):

| Model | Component Description | Hypervolume | Δ HV % | Invariant Accuracy % | Δ Accuracy % | Blast Risk | Δ Risk % | Verdict |
|-------|-----------------------|-------------|--------|----------------------|--------------|------------|----------|---------|
`;
    ablationStudy.models.forEach((m) => {
      const deltaHv = m.deltaHvPct > 0 ? `+${m.deltaHvPct}%` : `${m.deltaHvPct}%`;
      const deltaAcc = nm(m.deltaAccuracyPct, '%');
      const deltaRisk = m.deltaRiskSurgePct > 0 ? `+${m.deltaRiskSurgePct}%` : `${m.deltaRiskSurgePct}%`;
      md += `| **${m.modelId}** | ${m.name} | ${m.hypervolume.toFixed(3)} | ${deltaHv} | ${nm(m.invariantAccuracyPct)} | ${deltaAcc} | ${m.blastRadiusRisk.toFixed(2)} | ${deltaRisk} | ${m.empiricalVerdict} |\n`;
    });

    if (ablationStudy.keyFindings && ablationStudy.keyFindings.length > 0) {
      md += `
### Key Empirical Findings
`;
      ablationStudy.keyFindings.forEach((finding, idx) => {
        md += `${idx + 1}. ${finding}\n\n`;
      });
    }

    if (ablationStudy.theoreticalConclusion) {
      md += `
### Theoretical Conclusion
> ${ablationStudy.theoreticalConclusion}
`;
    }
  }

  md += `
---

## 5. Statistical Rigor Protocol
1. **Wilcoxon rank-sum / Mann-Whitney U (two-sided):** HV of independent seeded runs; Holm-Bonferroni correction; alpha = 0.05.
2. **Vargha-Delaney A12:** effect size on the same per-run HV values.
3. **Reproducibility:** runs, budget, seeds and library versions are stored in 04_*_benchmark_comparison.json (experiment field).
`;

  return md;
}

/**
 * Downloads a complete research archive package (.zip) containing all repository extractions,
 * 12-optimizer benchmarks, ISO/IEC 25010 quality matrix, ablation study, Excel workbook, and refactored code.
 */
export async function exportCompleteRepositoryResearchArchive({
  summary,
  pipelineResult,
  multiOptimizerComparison,
  qualityAttributes,
  ablationStudy,
  filename,
}: {
  summary: RepoScanSummary;
  pipelineResult?: RepoPipelineResult | null;
  multiOptimizerComparison?: MultiOptimizerComparison | null;
  qualityAttributes?: OptimizerQualityAttributes[] | null;
  ablationStudy?: RepoAblationStudyResult | null;
  filename?: string;
}): Promise<void> {
  const zip = new JSZip();
  const repoName = summary.repoName || 'repository';
  const repoOwner = summary.repoOwner || 'owner';
  const branch = summary.branch || 'main';
  const safeFilename = filename || `${repoName.replace(/[/\\?%*:|"<>]/g, '_')}_Complete_Data_Extractions_Research_Archive.zip`;

  // 1. Executive Summary Markdown Dossier
  const summaryMd = generateResearchDossierMarkdown({
    summary,
    pipelineResult,
    multiOptimizerComparison,
    qualityAttributes,
    ablationStudy,
  });
  zip.file('00_RESEARCH_DOSSIER_EXECUTIVE_SUMMARY.md', summaryMd);

  // 2. Repo Scan Summary JSON
  zip.file('01_repo_scan_summary.json', JSON.stringify(summary, null, 2));

  // 3. AST Knowledge Graph JSON
  if (pipelineResult?.knowledgeGraphBefore) {
    zip.file('02_ast_knowledge_graph.json', JSON.stringify({ before: pipelineResult.knowledgeGraphBefore, after: pipelineResult.knowledgeGraphAfter }, null, 2));
  } else {
    const nodes = (summary.files || []).map((f, i) => ({
      id: `file_${i + 1}`,
      name: f.fileName,
      path: f.path,
      complexity: f.complexity,
      lines: f.lines,
      language: f.language,
      smellsCount: f.smells?.length || 0,
    }));
    zip.file('02_ast_knowledge_graph.json', JSON.stringify({ repository: `${repoOwner}/${repoName}`, branch, nodes }, null, 2));
  }

  // 4. Code Smells Audit (CSV + JSON)
  const allSmells: any[] = [];
  (summary.files || []).forEach((f) => {
    (f.smells || []).forEach((s) => {
      allSmells.push({
        file: f.path,
        fileName: f.fileName,
        id: s.id,
        name: s.name,
        category: s.category,
        severity: s.severity,
        lineStart: s.lineStart,
        lineEnd: s.lineEnd,
        debtMinutes: s.metrics?.debtMinutes || (s.debtScore ? s.debtScore * 10 : 15),
      });
    });
  });
  zip.file('03_all_code_smells_audit.json', JSON.stringify(allSmells, null, 2));
  const smellsCsvHeaders = ['File', 'FileName', 'Smell_ID', 'Smell_Name', 'Category', 'Severity', 'Line_Start', 'Line_End', 'Debt_Minutes'];
  const smellsCsvRows = allSmells.map((s) => [
    `"${s.file}"`, `"${s.fileName}"`, `"${s.id}"`, `"${(s.name || '').replace(/"/g, '""')}"`, s.category, s.severity, s.lineStart, s.lineEnd, s.debtMinutes,
  ]);
  zip.file('03_all_code_smells_audit.csv', [smellsCsvHeaders.join(','), ...smellsCsvRows.map((r) => r.join(','))].join('\n'));

  // 5. 12-Optimizers Benchmark Comparison (CSV + JSON)
  if (multiOptimizerComparison) {
    zip.file('04_12_optimizers_benchmark_comparison.json', JSON.stringify(multiOptimizerComparison, null, 2));
    const optCsvHeaders = ['Algorithm', 'Name', 'Category', 'Hypervolume', 'IGD_Plus', 'Spacing', 'TDR_Reduction_Pct', 'Approved_Fixes', 'Time_ms', 'Wilcoxon_p', 'A12_Effect_Size'];
    const optCsvRows = (multiOptimizerComparison.entries || []).map((e) => [
      e.algorithm, `"${e.algorithmName}"`, `"${e.category}"`, e.hypervolume, e.igdPlus, e.spacingMetric, e.tdrReductionPct, e.approvedFixes, e.executionTimeMs, e.wilcoxonPValue, e.a12EffectSize,
    ]);
    zip.file('04_12_optimizers_benchmark_comparison.csv', [optCsvHeaders.join(','), ...optCsvRows.map((r) => r.join(','))].join('\n'));
  }

  // 6. ISO/IEC 25010 Quality Attributes Matrix (CSV + JSON)
  if (qualityAttributes && qualityAttributes.length > 0) {
    zip.file('05_iso_iec_25010_quality_attributes_matrix.json', JSON.stringify(qualityAttributes, null, 2));
    const qaHeaders = [
      'Rank', 'Algorithm', 'Category', 'TDR_Reduction_Pct', 'Debt_Saved_Min', 'Residual_Debt_Min',
      'MI_Before', 'MI_After', 'Cognitive_Red_Pct', 'Cyclomatic_Red_Pct', 'Clean_Code_Rating',
      'Invariant_Accuracy_Pct', 'Defect_Fix_Rate_Pct', 'Mutation_Score_Pct', 'Precision_Pct', 'Recall_Pct', 'F1_Score', 'Regression_Rate_Pct',
      'Circular_Loops_Resolved', 'CBO_Red_Pct', 'LCOM_Imp_Pct', 'Blast_Risk_Score', 'Security_Hotspots', 'Effort_Score',
      'Hypervolume', 'IGD_Plus', 'Spacing', 'Pareto_Solutions', 'Time_ms', 'Convergence_Gen', 'Wilcoxon_p', 'A12_Effect',
    ];
    const qaRows = qualityAttributes.map((qa) => [
      qa.rank, `"${qa.algorithmName}"`, `"${qa.category}"`, qa.tdrReductionPct, qa.debtMinutesSaved, qa.residualDebtMinutes,
      qa.maintainabilityIndexBefore, qa.maintainabilityIndexAfter, qa.cognitiveComplexityReductionPct, qa.cyclomaticComplexityReductionPct, qa.sonarQubeRating,
      qa.invariantAccuracyPct, qa.defectFixRatePct, qa.mutationScorePct, qa.precisionPct, qa.recallPct, qa.f1Score, qa.regressionRatePct,
      qa.circularLoopsResolved, qa.cboReductionPct, qa.lcomImprovementPct, qa.blastRadiusRiskScore, qa.securityHotspotsCleared, qa.effortScore,
      qa.hypervolume, qa.igdPlus, qa.spacingMetric, qa.paretoSolutions, qa.executionTimeMs, qa.convergenceGen, qa.wilcoxonPValue, qa.a12EffectSize,
    ]);
    zip.file('05_iso_iec_25010_quality_attributes_matrix.csv', [qaHeaders.join(','), ...qaRows.map((r) => r.join(','))].join('\n'));
  }

  // 7. Component Ablation Study M0 to M5 (CSV + JSON)
  if (ablationStudy) {
    zip.file('06_ablation_study_m0_to_m5.json', JSON.stringify(ablationStudy, null, 2));
    const abHeaders = [
      'Model_ID', 'Model_Name', 'Quantum', 'Circular', 'Memetic', 'Graph_Blast', 'Multi_Obj',
      'Hypervolume', 'Delta_HV_Pct', 'IGD_Plus', 'Invariant_Accuracy_Pct', 'Delta_Acc_Pct',
      'Blast_Risk', 'Delta_Risk_Surge_Pct', 'TDR_Pct', 'Loops_Resolved', 'Mutation_Score_Pct', 'Cyclomatic_Red_Pct',
      'Time_ms', 'Wilcoxon_p', 'A12_Effect', 'Verdict',
    ];
    const abRows = (ablationStudy.models || []).map((m) => [
      m.modelId, `"${m.name}"`, m.hasQuantumExploration ? 1 : 0, m.hasCircularDecoupling ? 1 : 0, m.hasMemeticLocalSearch ? 1 : 0, m.hasGraphBlastRadius ? 1 : 0, m.hasMultiObjectiveWeights ? 1 : 0,
      m.hypervolume, m.deltaHvPct, m.igdPlus, m.invariantAccuracyPct, m.deltaAccuracyPct,
      m.blastRadiusRisk, m.deltaRiskSurgePct, m.tdrReductionPct, m.circularLoopsResolved, m.mutationScorePct, m.cyclomaticReductionPct,
      m.executionTimeMs, m.wilcoxonPValue, m.a12EffectSize, `"${(m.empiricalVerdict || '').replace(/"/g, '""')}"`,
    ]);
    zip.file('06_ablation_study_m0_to_m5.csv', [abHeaders.join(','), ...abRows.map((r) => r.join(','))].join('\n'));
  }

  // 8. Master Thesis Evaluation Excel Workbook
  if (qualityAttributes && qualityAttributes.length > 0) {
    const wb = buildFullThesisEvaluationWorkbook({
      repoName,
      repoOwner,
      branch,
      qualityAttributes,
      ablationStudy: ablationStudy || undefined,
      summary,
      pipelineResult: pipelineResult || undefined,
    });
    const xlsxArray = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    zip.file('07_master_thesis_evaluation_workbook.xlsx', xlsxArray);
  }

  // 9. Pipeline Logs
  if (pipelineResult?.logs && pipelineResult.logs.length > 0) {
    const logText = pipelineResult.logs.map((l) => `[${l.timestamp}] [${(l.type || 'info').toUpperCase()}] [${l.stage}] ${l.message}`).join('\n');
    zip.file('08_pipeline_execution_logs.txt', logText);
  }

  // 10. Refactored source code files
  if (pipelineResult?.refactoredFiles && pipelineResult.refactoredFiles.length > 0) {
    const srcFolder = zip.folder('refactored_source_code');
    pipelineResult.refactoredFiles.forEach((rf) => {
      srcFolder?.file(rf.path, rf.refactoredCode);
    });
  }

  // 11. Scanned source code files (if available in summary)
  if (summary.files && summary.files.length > 0) {
    const origFolder = zip.folder('original_scanned_files');
    summary.files.forEach((f) => {
      if ((f as any).content) {
        origFolder?.file(f.path, (f as any).content);
      }
    });
  }

  // Generate and download zip
  const blob = await zip.generateAsync({ type: 'blob' });
  downloadBlob(blob, safeFilename);
}

/**
 * Exports Ablation Study Matrix to clean CSV format for external analysis (R, Python, LaTeX)
 */
export function exportAblationStudyCSV(ablationStudy: RepoAblationStudyResult, filename?: string) {
  const safeFilename = filename || `${ablationStudy.repoName.replace('/', '_')}_Ablation_Study.csv`;
  const headers = [
    'Model_ID',
    'Model_Name',
    'Quantum_Exploration',
    'Circular_Decoupling',
    'Memetic_Local_Search',
    'Graph_Blast_Radius',
    'Multi_Objective_Weights',
    'Hypervolume_HV',
    'Delta_HV_Pct',
    'IGD_Plus',
    'Invariant_Accuracy_Pct',
    'Delta_Accuracy_Pct',
    'Blast_Radius_Risk',
    'Delta_Risk_Surge_Pct',
    'TDR_Reduction_Pct',
    'Circular_Loops_Resolved',
    'Mutation_Score_Pct',
    'Cyclomatic_Reduction_Pct',
    'Execution_Time_Ms',
    'Wilcoxon_P_Value',
    'A12_Effect_Size',
    'Verdict',
  ];

  const rows = (ablationStudy.models || []).map((m) => [
    m.modelId,
    `"${m.name.replace(/"/g, '""')}"`,
    m.hasQuantumExploration ? 1 : 0,
    m.hasCircularDecoupling ? 1 : 0,
    m.hasMemeticLocalSearch ? 1 : 0,
    m.hasGraphBlastRadius ? 1 : 0,
    m.hasMultiObjectiveWeights ? 1 : 0,
    m.hypervolume,
    m.deltaHvPct,
    m.igdPlus,
    m.invariantAccuracyPct,
    m.deltaAccuracyPct,
    m.blastRadiusRisk,
    m.deltaRiskSurgePct,
    m.tdrReductionPct,
    m.circularLoopsResolved,
    m.mutationScorePct,
    m.cyclomaticReductionPct,
    m.executionTimeMs,
    m.wilcoxonPValue,
    m.a12EffectSize,
    `"${m.empiricalVerdict.replace(/"/g, '""')}"`,
  ]);

  const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  downloadFile(csvContent, safeFilename, 'text/csv;charset=utf-8;');
}

/**
 * Exports complete Quality Attributes & Ablation Study as structured JSON
 */
export function exportQualityAttributesJSON(data: any, filename?: string) {
  const safeFilename = filename || 'MetaRefactor_Quality_Attributes_Ablation_Data.json';
  const jsonContent = JSON.stringify(data, null, 2);
  downloadFile(jsonContent, safeFilename, 'application/json;charset=utf-8;');
}

