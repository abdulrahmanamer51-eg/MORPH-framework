# MORPH (MetaRefactor)

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25570839.svg)](https://doi.org/10.5281/zenodo.25570839)


Closed-loop pipeline for LLM-based code-smell refactoring with multi-objective fix selection and real verification:
AST code knowledge graph, heuristic + SonarQube smells, twelve multi-objective optimizers (Optuna, pymoo and custom
QIEA / CCMO / HQ-CCMO / hybrids), LLM refactoring with graph-derived context (Ollama, OpenAI, Anthropic, Gemini), and
Defects4J compile / test / coverage plus a SonarQube re-scan after every round.

This repository contains the framework used in the article *"Does the optimizer still matter when a large language model
writes the fix? An empirical study of search-based fix selection, graph-derived context and language models for verified
code-smell refactoring"*. All measured results of the study are in the separate repository
[MORPH-results](https://github.com/abdulrahmanamer51-eg/MORPH-results).

## Versions

| Tag / branch | Content |
| :-- | :-- |
| `v1.0-study` | The code as executed in the study (experiments E1–E8). In this version the Java parser emits no `CALLS` edges, so fan-in and call coupling are zero (as reported in the article). |
| `main` | `v1.0-study` + the fixes made in response to the review: Java `CALLS` edges (unqualified, `this.` and `ClassName.` calls), Graph RAG lookup by node id, and `scripts/export_problem_active.ts` (round-1 problem with active graph inputs). New runs on `main` therefore use a non-zero fan-in. Set `MORPH_STUDY_COMPAT=1` (for the API server and the runner) to reproduce the graph and Graph RAG context of the study exactly; the neutral-label follow-up E9 (`experiments/lang-thesis-anthropic-neutral.json`, condition field `promptLabel`) and the replications on Commons Codec and Commons Compress were run this way; E10 (`experiments/lang-thesis-anthropic-active.json`) ran on `main` WITHOUT `MORPH_STUDY_COMPAT`, with the runner override `activeInputs: true` (repaired graph inputs in the optimizer problem). |

## Requirements

- Node.js 22+, Python 3.12 (`optimizer_service/requirements.txt`)
- Docker with a Defects4J image (`https://github.com/rjust/defects4j`), container started as
  `docker run -d --name defects4j --restart unless-stopped defects4j sleep infinity`
- SonarQube server 26.8 + SonarScanner CLI 8.1 (optional but used in the study)
- An LLM: Ollama locally and/or an OpenAI / Anthropic API key

## Setup

```
npm install
py -3.12 -m venv .venv
.venv/Scripts/python -m pip install -r optimizer_service/requirements.txt
copy .env.example .env      # then fill in keys, SONAR_URL / SONAR_TOKEN / SONAR_SCANNER_BIN, DEFECTS4J_SHELL
npm run dev                 # API + UI on http://localhost:3000
```

Keys stay in `.env` (git-ignored) on the server and are never sent to the browser. Check them with
`npx tsx scripts/check_cloud_keys.ts anthropic=<model id>`.

## Reproducing the experiments

- Closed-loop experiments: `npx tsx scripts/run_experiments.ts experiments/<config>.json` (configs of the study in
  `experiments/`; the runner is resumable and writes a ledger per run; `--summarize` rebuilds the statistics).
- Offline optimizer benchmark + ablation (RQ1): `npx tsx scripts/export_problem.ts <run folder> <problem.json>`, then
  `npx tsx scripts/run_rq1.ts --root <folder> --runs 30 Lang-1f Lang-5f`.
- Failure taxonomy: `npx tsx scripts/failure_taxonomy.ts`; risk calibration: `npx tsx scripts/calibrate_risk.ts`.
- Optimizer unit tests: `.venv/Scripts/python -m pytest optimizer_service/tests`.

LLM outputs are not deterministic (the cloud models used default sampling), so re-runs reproduce the distribution of the
results, not the exact runs.

## Citation and licence

See `CITATION.cff` and `LICENSE`.
