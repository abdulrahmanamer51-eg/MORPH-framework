/*
 * Risk-model calibration over measured fix outcomes (no server needed).
 *   npx tsx scripts/calibrate_risk.ts [folder ...]      (default: results experiments_out)
 * Pools every tables/smell_outcomes.csv below the folders, checks whether the predicted risk predicts "broke the
 * build/tests" (Spearman, ROC AUC, Brier, reliability/ECE), fits a cross-validated logistic model on the risk features
 * and writes calibration/report.{md,json}. If the model could be fitted, it is written to risk_model.json, which the
 * Import GitHub setup can then use as the risk input ("Calibrated risk model").
 */
import fs from 'fs';
import path from 'path';
import { runOptimizerService } from '../server/pythonBridge';
import { FEATURE_NAMES, findFiles, outcomeRecords } from './outcomes';

const f3 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(3) : 'not measured');

(async () => {
  const roots = process.argv.slice(2).length ? process.argv.slice(2) : ['results', 'experiments_out'];
  const files = findFiles(roots, 'smell_outcomes.csv');
  const records = outcomeRecords(files);
  console.log(`${records.length} outcomes from ${files.length} run(s) in ${roots.join(', ')}`);
  if (!records.length) {
    console.log('No measured outcomes yet: run the pipeline (Import GitHub or scripts/run_experiments.ts) first.');
    return;
  }
  const res = await runOptimizerService('calibrate', { records, features: FEATURE_NAMES, folds: 5, seed: 1, modelTarget: 'broke', excludeSharedBlame: true });
  fs.mkdirSync('calibration', { recursive: true });
  const stamp = new Date().toISOString();
  fs.writeFileSync(path.join('calibration', 'report.json'), JSON.stringify({ createdAt: stamp, sources: files, ...res }, null, 2));

  const md: string[] = [`# Risk-model calibration\n\nCreated ${stamp} from ${res.records} measured fix outcomes in ${files.length} run(s) ` +
    `(${res.droppedSharedBlame} regression outcomes with shared blame across several files excluded).\n`];
  for (const t of ['broke', 'failed'] as const) {
    const r = res.targets[t];
    const pr = r.predictedRisk;
    md.push(
      `\n## Target "${t}" (${t === 'broke' ? 'compile revert or test regression' : 'smell not removed for any reason'})\n\n`,
      `${r.n} outcomes, ${r.positives} positive (${f3(r.positiveRate)}).\n\n`,
      '| Predicted risk (as given to the optimizer) | Value |\n| :-- | :-- |\n',
      `| Spearman rho (p) | ${f3(pr.spearmanRho)} (${f3(pr.spearmanP)}) |\n| ROC AUC | ${f3(pr.auc)} |\n| Brier score | ${f3(pr.brier)} |\n| ECE (5 bins) | ${f3(pr.ece)} |\n`,
      '\nReliability (mean predicted vs observed rate):\n\n| Bin | n | Mean predicted | Observed |\n| :-- | :-- | :-- | :-- |\n',
      ...(pr.reliability as any[]).map((b) => `| ${b.low.toFixed(1)}–${b.high.toFixed(1)} | ${b.n} | ${f3(b.meanPredicted)} | ${f3(b.observedRate)} |\n`),
      r.model
        ? `\nLogistic model (L2 ${r.model.l2}, ${r.model.cvFolds}-fold stratified CV): **CV AUC ${f3(r.model.cvAuc)}**, CV Brier ${f3(r.model.cvBrier)}.\n\n| Feature | Odds ratio per SD |\n| :-- | :-- |\n` +
          Object.entries(r.model.oddsRatioPerSd).map(([k, v]) => `| ${k} | ${f3(v)} |`).join('\n') + '\n'
        : `\nNo logistic model: ${r.modelReason}.\n`
    );
  }
  if (res.model) {
    fs.writeFileSync('risk_model.json', JSON.stringify({ ...res.model, source: `${files.length} runs, ${res.records} outcomes (scripts/calibrate_risk.ts ${stamp})` }, null, 2));
    md.push(`\n**risk_model.json written** (target "${res.model.target}"); enable "Calibrated risk model" in Import GitHub to use it as the optimizer's risk input.\n`);
  } else {
    md.push('\nrisk_model.json was **not** written (too few outcomes of each class for target "broke"); the documented risk formula stays in use.\n');
  }
  fs.writeFileSync(path.join('calibration', 'report.md'), md.join(''));
  console.log(md.join(''));
})().catch((e) => {
  console.error('CALIBRATION FAILED', e);
  process.exit(1);
});
