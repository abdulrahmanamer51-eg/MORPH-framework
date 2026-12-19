import fs from 'fs';
import { collectRepoSmells } from '../src/lib/ablationStudyEngine';
import { buildOptimizerPayload } from '../src/lib/optimizerProblem';
import { buildRepoKnowledgeGraphFromFiles } from '../src/lib/graphEngine';
import { DEFAULT_OPTIMIZER_CONFIG } from '../src/lib/repoPipelineEngine';

(async () => {
  const r = await fetch('http://localhost:3000/api/github/scan-repo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoUrl: process.argv[2], maxFiles: 20, languageFilter: process.argv[3] }),
  });
  const summary = (await r.json()).summary;
  const graph = buildRepoKnowledgeGraphFromFiles(summary.files, false);
  const payload = buildOptimizerPayload(collectRepoSmells(summary), DEFAULT_OPTIMIZER_CONFIG, graph);
  fs.writeFileSync(process.argv[4], JSON.stringify(payload));
  console.log(process.argv[2], 'smells', payload.smells.length, 'edges', payload.edges.length);
})();
