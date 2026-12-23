import { CodeKnowledgeGraph, CodeSmell, LearnedRiskModel, OptimizerConfig, RiskFeatures } from '../types';

/**
 * Builds the optimisation problem sent to the Python optimizer service.
 *
 * Risk model (documented so it can be justified / changed in the thesis):
 *   risk_i = 0.5 * analyzerRisk_i + 0.3 * fanIn_i / max(fanIn) + 0.2 * min(1, complexity_i / 15)
 *   where fanIn_i = number of CALLS edges in the knowledge graph that target the affected node.
 *   With a calibrated model (OptimizerConfig.learnedRisk) risk_i = sigmoid(b + w·z_i) on the same features instead.
 *   Closed loop: smells attempted in earlier rounds use their Beta posterior (CodeSmell.feedback) as risk and scale
 *   their debt by the measured removal rate (see SmellFeedback).
 * Coupling edges between smells (weight k_ij used by the pairwise objective terms):
 *   same affected node 0.8 | caller/callee relation 0.6 | same file 0.4 | files linked by DEPENDS_ON 0.2
 */
export interface OptimizerProblemPayload {
  smells: {
    id: string;
    riskScore: number;
    debtScore: number;
    complexity: number;
    severity: string;
    debtMinutes: number;
  }[];
  edges: { source: string; target: string; weight: number }[];
  weights: { risk: number; debt: number };
  riskModel: string;
}

const MAX_EDGES = 6000;
const SEVERITY_ORDINAL: Record<string, number> = { INFO: 0, MINOR: 1, MAJOR: 2, CRITICAL: 3, BLOCKER: 4 };
export const RISK_FORMULA = '0.5*analyzerRisk + 0.3*normalisedFanIn + 0.2*min(1,complexity/15)';
const clampRisk = (v: number) => Math.min(0.95, Math.max(0.05, v));

function graphIndex(graph?: CodeKnowledgeGraph | null) {
  const nodeName = new Map<string, string>();
  const nodeFile = new Map<string, string>();
  graph?.nodes.forEach((n) => {
    nodeName.set(n.id, n.name);
    if (n.filePath) nodeFile.set(n.id, n.filePath);
  });
  const fanIn = new Map<string, number>();
  const callPairs = new Set<string>();
  const fileDeps = new Set<string>();
  const methodComplexity = new Map<string, number>(); // "<file>::<method name>" -> complexity of its first declaration
  graph?.nodes.forEach((n) => {
    const key = `${n.filePath}::${n.name}`;
    if ((n.type === 'Method' || n.type === 'Function') && n.filePath && n.complexity && !methodComplexity.has(key)) methodComplexity.set(key, n.complexity);
  });
  graph?.edges.forEach((e) => {
    if (e.relation === 'CALLS') {
      const t = nodeName.get(e.target) || e.target;
      const s = nodeName.get(e.source) || e.source;
      fanIn.set(t, (fanIn.get(t) || 0) + 1);
      callPairs.add(`${s}->${t}`);
    } else if (e.relation === 'DEPENDS_ON') {
      const a = nodeFile.get(e.source);
      const b = nodeFile.get(e.target);
      if (a && b) fileDeps.add(`${a}->${b}`);
    }
  });
  return { fanIn, callPairs, fileDeps, methodComplexity, maxFanIn: Math.max(1, ...Array.from(fanIn.values())) };
}

/**
 * activeInputs (offline re-analysis, default off = the problem as executed in the study): complexity of smells without
 * their own complexity metric is taken from the affected method in the graph, and the coupling-edge cap keeps the
 * strongest edges (0.8 > 0.6 > 0.4 > 0.2, then smell order) instead of the first edges in smell order.
 */
export interface ProblemOptions { activeInputs?: boolean }

/** Risk-model features of every smell (same values the formula uses, plus severity / source / level / effort). */
export function riskFeatures(smells: CodeSmell[], graph?: CodeKnowledgeGraph | null, opts: ProblemOptions = {}): Map<string, RiskFeatures> {
  const { fanIn, maxFanIn, methodComplexity } = graphIndex(graph);
  const complexity = (s: CodeSmell) =>
    s.metrics?.complexity ?? (opts.activeInputs ? methodComplexity.get(`${s.filePath}::${s.affectedNode}`) : undefined) ?? 1;
  return new Map(
    smells.map((s) => [
      s.id,
      {
        analyzerRisk: s.riskScore ?? 0.35,
        fanInNorm: (fanIn.get(s.affectedNode) || 0) / maxFanIn,
        complexityNorm: Math.min(1, complexity(s) / 15),
        severityOrdinal: SEVERITY_ORDINAL[s.severity] ?? 2,
        isSonar: s.category === 'SonarQube' ? 1 : 0,
        isClassLevel: s.nodeType === 'Class' || s.category === 'ClassLevel' ? 1 : 0,
        debtMinutesLog: Math.log1p(s.metrics?.debtMinutes ?? 15),
      },
    ])
  );
}

export const formulaRisk = (f: RiskFeatures) => clampRisk(0.5 * f.analyzerRisk + 0.3 * f.fanInNorm + 0.2 * f.complexityNorm);

export function learnedRisk(model: LearnedRiskModel, f: RiskFeatures): number {
  const z = model.features.reduce((acc, name, k) => acc + model.coef[k] * ((f[name] - model.mean[k]) / (model.std[k] || 1)), model.intercept);
  return clampRisk(1 / (1 + Math.exp(-z)));
}

/** Risk before closed-loop feedback: learned model when configured, otherwise the documented formula. */
export const predictedRisk = (f: RiskFeatures, model?: LearnedRiskModel | null) => (model ? learnedRisk(model, f) : formulaRisk(f));

export const riskModelLabel = (model?: LearnedRiskModel | null) =>
  model
    ? `learned logistic model (target ${model.target}, ${model.nSamples} outcomes, CV AUC ${model.cvAuc?.toFixed(3) ?? 'n/a'}, fitted ${model.fittedAt})`
    : `formula ${RISK_FORMULA}`;

export function buildOptimizerPayload(
  smells: CodeSmell[],
  config: Pick<OptimizerConfig, 'riskToleranceWeight' | 'debtPriorityWeight' | 'learnedRisk' | 'activeInputs'>,
  graph?: CodeKnowledgeGraph | null,
  options: ProblemOptions = {}
): OptimizerProblemPayload {
  const opts: ProblemOptions = { activeInputs: options.activeInputs ?? config.activeInputs };
  const { callPairs, fileDeps, methodComplexity } = graphIndex(graph);
  const feats = riskFeatures(smells, graph, opts);
  const payloadSmells = smells.map((s) => {
    const prior = predictedRisk(feats.get(s.id)!, config.learnedRisk);
    return {
      id: s.id,
      riskScore: s.feedback ? clampRisk(s.feedback.risk) : prior,
      debtScore: (s.debtScore ?? 4) * (s.feedback ? s.feedback.debtFactor : 1),
      complexity: s.metrics?.complexity ?? (opts.activeInputs ? methodComplexity.get(`${s.filePath}::${s.affectedNode}`) : undefined) ?? 1,
      severity: s.severity,
      debtMinutes: s.metrics?.debtMinutes ?? 15,
    };
  });

  let edges: OptimizerProblemPayload['edges'] = [];
  const cap = opts.activeInputs ? Infinity : MAX_EDGES;
  for (let i = 0; i < smells.length && edges.length < cap; i++) {
    for (let j = i + 1; j < smells.length && edges.length < cap; j++) {
      const a = smells[i];
      const b = smells[j];
      const sameFile = !!a.filePath && a.filePath === b.filePath;
      let w = 0;
      if (sameFile && a.affectedNode === b.affectedNode) w = 0.8;
      else if (callPairs.has(`${a.affectedNode}->${b.affectedNode}`) || callPairs.has(`${b.affectedNode}->${a.affectedNode}`)) w = 0.6;
      else if (sameFile) w = 0.4;
      else if (a.filePath && b.filePath && (fileDeps.has(`${a.filePath}->${b.filePath}`) || fileDeps.has(`${b.filePath}->${a.filePath}`))) w = 0.2;
      if (w > 0) edges.push({ source: a.id, target: b.id, weight: w });
    }
  }
  if (opts.activeInputs) edges = edges.map((e, k) => ({ e, k })).sort((x, y) => y.e.weight - x.e.weight || x.k - y.k).slice(0, MAX_EDGES).map((x) => x.e);

  return {
    smells: payloadSmells,
    edges,
    weights: { risk: config.riskToleranceWeight, debt: config.debtPriorityWeight },
    riskModel: `${riskModelLabel(config.learnedRisk)}; closed-loop Beta posterior for attempted smells; coupling 0.8/0.6/0.4/0.2`,
  };
}

/** Ensures smell ids are unique (the optimizer indexes decisions by id). */
export function dedupeSmells(smells: CodeSmell[]): CodeSmell[] {
  const seen = new Set<string>();
  return smells.filter((s) => {
    const key = `${s.filePath || ''}::${s.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((s) => (s.filePath && !s.id.startsWith(`${s.filePath}::`) ? { ...s, id: `${s.filePath}::${s.id}` } : s));
}
