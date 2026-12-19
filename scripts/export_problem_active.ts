/*
 * Review M6: rebuilds the round-1 optimizer problem of a finished run with ACTIVE graph inputs. The recorded round-1
 * smells are kept unchanged; the knowledge graph is rebuilt from the Defects4J checkout with the repaired Java parser
 * (CALLS edges -> fan-in and call coupling), complexity is taken from the affected method, and the 6,000-edge cap
 * keeps the strongest couplings (buildOptimizerPayload activeInputs). Also writes the per-smell risk features.
 *   npx tsx scripts/export_problem_active.ts <run folder with data/> <checkout root containing src/main/java> <out.json>
 */
import fs from 'fs';
import path from 'path';
import type { CodeSmell } from '../src/types';
import { buildOptimizerPayload, riskFeatures, formulaRisk } from '../src/lib/optimizerProblem';
import { buildRepoKnowledgeGraphFromFiles } from '../src/lib/graphEngine';
import { DEFAULT_OPTIMIZER_CONFIG } from '../src/lib/repoPipelineEngine';

const [dir, srcRoot, out] = process.argv.slice(2);
if (!dir || !srcRoot || !out) throw new Error('usage: export_problem_active.ts <run folder> <checkout root> <out.json>');
const raw = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'pipeline_result.json'), 'utf8'));
const result = raw.result ?? raw;
const smells: CodeSmell[] = result.refactoredFiles.flatMap((f: { smells?: CodeSmell[] }) => f.smells || []);

const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(path.join(srcRoot, 'src/main/java'))
  .filter((f) => f.endsWith('.java'))
  .map((f) => {
    const rel = path.relative(srcRoot, f).split(path.sep).join('/');
    return { path: rel, fileName: path.basename(f), language: 'Java' as const, code: fs.readFileSync(f, 'utf8') };
  });
const graph = buildRepoKnowledgeGraphFromFiles(files, false);
const asRun = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'knowledge_graph_before.json'), 'utf8'));
const asRunGraph = asRun.graph ?? asRun;

const payload = buildOptimizerPayload(smells, DEFAULT_OPTIMIZER_CONFIG, graph, { activeInputs: true });
const feats = riskFeatures(smells, graph, { activeInputs: true });
const featsAsRun = riskFeatures(smells, asRunGraph);
const count = (g: any, rel: string) => g.edges.filter((e: any) => e.relation === rel).length;
const w = (v: number) => payload.edges.filter((e) => e.weight === v).length;
const coupled = new Set(payload.edges.flatMap((e) => [e.source, e.target]));
const summary = {
  runFolder: dir,
  smells: smells.length,
  smellFilesMissingInCheckout: [...new Set(smells.map((s) => s.filePath))].filter((p) => !files.some((f) => f.path === p)).length,
  graph: { nodes: graph.nodes.length, edges: graph.edges.length, CALLS: count(graph, 'CALLS'), DEPENDS_ON: count(graph, 'DEPENDS_ON'), CONTAINS: count(graph, 'CONTAINS') },
  asRunGraph: { edges: asRunGraph.edges.length, CALLS: count(asRunGraph, 'CALLS') },
  smellsWithFanIn: [...feats.values()].filter((f) => f.fanInNorm > 0).length,
  smellsWithComplexityAboveDefault: smells.filter((s) => (feats.get(s.id)!.complexityNorm * 15) > 1.0001).length,
  smellsWithComplexityAboveDefaultAsRun: smells.filter((s) => (featsAsRun.get(s.id)!.complexityNorm * 15) > 1.0001).length,
  distinctRisk: new Set(smells.map((s) => formulaRisk(feats.get(s.id)!).toFixed(4))).size,
  distinctRiskAsRun: new Set(smells.map((s) => formulaRisk(featsAsRun.get(s.id)!).toFixed(4))).size,
  couplingEdges: payload.edges.length,
  edgesByWeight: { '0.8': w(0.8), '0.6': w(0.6), '0.4': w(0.4), '0.2': w(0.2) },
  smellsWithCoupling: coupled.size,
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ ...payload, source: { runFolder: dir, variant: 'active graph inputs (review M6)', summary } }));
const rows = smells.map((s) => {
  const f = feats.get(s.id)!, g = featsAsRun.get(s.id)!;
  return [s.id, s.filePath, s.affectedNode, f.fanInNorm, f.complexityNorm, formulaRisk(f), g.fanInNorm, g.complexityNorm, formulaRisk(g)].map((v) => (typeof v === 'string' && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',');
});
fs.writeFileSync(out.replace(/\.json$/, '_features.csv'), 'smell_id,file,affected_node,fanin_norm,complexity_norm,risk,fanin_norm_asrun,complexity_norm_asrun,risk_asrun\n' + rows.join('\n') + '\n');
console.log(JSON.stringify(summary, null, 1));
