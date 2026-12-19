/*
 * Rebuilds the round-1 optimizer problem of a finished pipeline run (smells + coupling edges + weights), so the
 * optimizer benchmark / ablation (RQ1) can run offline on exactly the instance the closed loop started from.
 *   npx tsx scripts/export_problem.ts <run folder with data/> <out.json>
 */
import fs from 'fs';
import path from 'path';
import type { CodeSmell } from '../src/types';
import { buildOptimizerPayload } from '../src/lib/optimizerProblem';
import { DEFAULT_OPTIMIZER_CONFIG } from '../src/lib/repoPipelineEngine';

const [dir, out] = process.argv.slice(2);
if (!dir || !out) throw new Error('usage: export_problem.ts <run folder> <out.json>');
const raw = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'pipeline_result.json'), 'utf8'));
const result = raw.result ?? raw;
const graph = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'knowledge_graph_before.json'), 'utf8'));
// refactoredFiles[].smells = the round-1 audited smells (heuristic + SonarQube) in pipeline file order.
const smells: CodeSmell[] = result.refactoredFiles.flatMap((f: { smells?: CodeSmell[] }) => f.smells || []);
const payload = buildOptimizerPayload(smells, DEFAULT_OPTIMIZER_CONFIG, graph.graph ?? graph);
const source = { runFolder: dir, sourceOrigin: result.sourceOrigin, startedAt: result.startedAt, provenance: result.provenance ?? null };
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ ...payload, source }));
console.log(`${out}: ${payload.smells.length} smells, ${payload.edges.length} coupling edges (from ${result.sourceOrigin})`);
