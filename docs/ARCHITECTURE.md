# MetaRefactor: architecture, pipeline and project status

Status as of 2026-11-14. Sources: `AGENTS.md`, the code in `server/`, `src/`, `optimizer_service/`, `scripts/`, and
the experiment ledgers and summaries in `experiments_out/` and `experiments_compare/`. The latest finished results
(GPT-5.5, Claude + Hybrid GA, 4-model comparison, failure taxonomies, readability packet) are in the sibling folder
`../resultsexp/experiments_compare/`; this copy's `experiments_compare/` still has the 2026-11-03 state.
Open `docs/architecture.html` in a browser to see these diagrams rendered as images.

## 1. What has been implemented (feature map)

```mermaid
mindmap
  root((MetaRefactor))
    Analysis
      AST smell detection astParser.ts
      Knowledge graph graphEngine.ts
      Graph RAG context for LLM prompts
      SonarQube before/after scans
    Optimization - Python
      12 optimizers: Optuna MOTPE / NSGA-II / sep-CMA-ES
      pymoo NSGA-II / NSGA-III
      Custom QIEA, CCMO, HQ-CCMO + hybrids
      HV, IGD+, spacing
      Mann-Whitney, Wilcoxon, A12, Holm
      Ablation M0-M5, tuning, checkpoints
    LLM refactoring
      Ollama local: qwen2.5-coder, gemma4, ...
      Cloud: OpenAI, Anthropic (optional HTTP proxy for OpenAI)
      Token budgeting, region splitting
      Declaration guard, retries
      Compile repair loop
      Graph RAG / Java-6 prompt ablations
    Verification
      Defects4J compile/test/coverage/mutation
      Generic repo test runner, JUnit XML
      Changed-line coverage
    Closed loop
      Multi-round, patience, attempts per smell
      Beta-posterior feedback on risk
      Baselines all / random / greedy
      Calibrated risk model
    Reporting and research
      results/ writer: README, CSV, SVG
      Provenance
      Experiment runner + ledger + queue
      RQ1 benchmark, model comparison
      Failure taxonomy, readability packet
      Originals checksum guard
```

## 2. System architecture

```mermaid
flowchart LR
  subgraph Browser["Browser - React + Vite (src/)"]
    UI["App.tsx tabs:<br/>Import GitHub / Optimizer Studio /<br/>SonarQube / Defects4J / Thesis panels"]
    ENG["repoPipelineEngine.ts<br/>closed-loop orchestration"]
    LIB["astParser, graphEngine,<br/>optimizerProblem, conditionComparison,<br/>optunaEngine (client only)"]
    UI --> ENG --> LIB
  end

  subgraph Scripts["Unattended scripts (scripts/)"]
    RUNX["run_experiments.ts<br/>cells + ledger.jsonl"]
    QUEUE["run_queue.ts"]
    RQ1["run_rq1.ts / export_problem.ts"]
    ANA["compare_models / failure_taxonomy /<br/>readability_packet / calibrate_risk /<br/>check_originals"]
  end

  subgraph Server["Node API - server.ts (Express)"]
    API["/api/llm/refactor, /api/optimizer/*,<br/>/api/sonarqube/*, /api/defects4j/*,<br/>/api/results/save, /api/provenance"]
    PB["pythonBridge.ts"]
    SQ["sonarScanner.ts"]
    D4J["defects4j.ts"]
    TR["testRunner.ts"]
    CL["cloudLlm.ts"]
    OM["ollamaModels.ts"]
    RW["resultsWriter.ts + svgCharts.ts"]
    KA["keepAwake.ts"]
    API --> PB & SQ & D4J & TR & CL & OM & RW
  end

  subgraph Py["optimizer_service/ (Python 3.12 .venv)"]
    CLI["metarefactor_opt.cli"]
    ALG["algorithms.py / benchmark.py /<br/>metrics.py / stats.py / tuning.py"]
    CLI --> ALG
  end

  subgraph Ext["External tools"]
    OLL["Ollama on GPU<br/>RTX 5070 Ti"]
    OAI["OpenAI API<br/>via optional proxy"]
    ANT["Anthropic API"]
    SONAR["SonarQube :9000<br/>+ SonarScanner CLI"]
    DOCK["Docker container 'defects4j'"]
    GH["GitHub repos<br/>e.g. apache/commons-lang"]
  end

  subgraph Store["Results (frozen originals + new)"]
    R1["results/"]
    R2["experiments_out/ (FROZEN)"]
    R3["experiments_compare/"]
  end

  ENG -- HTTP --> API
  RUNX -- HTTP --> API
  QUEUE --> RUNX
  RQ1 --> CLI
  PB -- "stdin/stdout JSON" --> CLI
  API --> OLL
  CL --> OAI & ANT
  SQ --> SONAR
  D4J -- "docker exec -i defects4j bash -s" --> DOCK
  TR --> GH
  RW --> R1
  RUNX --> R2 & R3
  ANA --> R3
```

## 3. Pipeline flowchart (one run or experiment cell)

```mermaid
flowchart TD
  A(["Start: repo URL + run type smoke/quick/full<br/>+ model + condition + seed"]) --> B{Repo maps to a<br/>Defects4J project?}
  B -- yes --> B1["Stage 1: read sources from the<br/>Defects4J checkout, e.g. Lang-1f"]
  B -- no --> B2["Stage 1: scan GitHub HEAD"]
  B1 & B2 --> C["Stage 2: AST heuristic smells +<br/>SonarQube before-scan, merged and deduplicated"]
  C --> D["Stage 3: knowledge graph<br/>coupling edges = blast radius"]
  D --> E{Fix selection}
  E -- optimizer --> E1["Multi-objective optimization<br/>e.g. HQ-CCMO, MOTPE<br/>Pareto front, knee = approved fixes"]
  E -- baseline --> E2["all / random-k / greedy-k"]
  E1 & E2 --> F{Any approved fix?}
  F -- no --> Z
  F -- yes --> G["Stage 4: LLM refactoring per file<br/>whole file if 300 lines or fewer, else method regions<br/>+ Graph RAG context, token budget, declaration guard"]
  G --> H["Compile repair: defects4j compile,<br/>javac errors sent back to the LLM, up to N attempts,<br/>then revert files that still fail"]
  H --> I["Stage 5: Defects4J test + coverage<br/>cumulative patch vs pristine checkout"]
  I --> J["Stage 5b: SonarQube after-scan<br/>per file + rule counts"]
  J --> K{Verdict REGRESSIONS /<br/>COMPILATION_FAILED?}
  K -- yes --> K1["Reject round, keep previous code"]
  K -- no --> K2["Keep round"]
  K1 & K2 --> L["Smell outcomes - Beta-posterior feedback:<br/>risk and debt for the next round"]
  L --> M{More rounds?<br/>max rounds / patience / candidates}
  M -- yes --> C
  M -- no --> Z["Save results: README, CSV tables, SVG figures,<br/>code, review/, provenance, ledger entry"]
  Z --> FIN(["End"])
```

## 4. Experiment flow and status

```mermaid
flowchart LR
  subgraph Design["Design: 2 bugs Lang-1f, Lang-5f x 6 seeds x conditions"]
    C1["hq-ccmo / optuna-motpe /<br/>all / random / greedy"]
  end

  Q["qwen2.5-coder:7b GPU<br/>lang-thesis-gpu<br/>60/60 DONE, FROZEN"]
  RQ["RQ1 offline benchmark +<br/>ablation, 30 runs x 3000 evals<br/>Lang-1f + Lang-5f DONE, FROZEN"]
  G4["gemma4:26b<br/>60/60 DONE"]
  PA["Prompt ablation, qwen:<br/>hq-ccmo vs no-graphrag vs java6<br/>36/36 DONE"]
  AN["Claude sonnet-5-5<br/>60/60 DONE"]
  OA["GPT-5.5<br/>60/60 DONE 2026-11-07<br/>22 retried proxy failures"]
  HG["Claude + Hybrid GA optimizer<br/>12/12 DONE"]
  MC["compare_models.ts<br/>model_comparison/ BUILT, 4 models"]
  FT["failure_taxonomy.ts<br/>4 models + hybridga + prompt ablation DONE"]
  RP["readability_packet: 40 blinded pairs BUILT<br/>human ratings PENDING"]

  Design --> Q --> RQ
  Q -- sameStartAs --> G4 & PA & AN & OA & HG
  Q & G4 & AN & OA --> MC
  Q & G4 & AN & OA --> FT
  MC --> RP

  classDef done fill:#d4f7d4,stroke:#2a7a2a;
  classDef pending fill:#eeeeee,stroke:#777;
  class Q,RQ,G4,PA,AN,OA,HG,MC,FT done;
  class RP pending;
```

## 5. Key measured results so far

| Item | Result |
| :-- | :-- |
| RQ1 Lang-1f, 12 optimizers, 30 runs x 3000 evals | Best HV: Hybrid GA + Graph Blast-Radius (1.0908), then pymoo NSGA-II (1.0748). HQ-CCMO is 6th (0.9973). 9 of 11 beat greedy (Holm) |
| HQ-CCMO ablation | Removing circular coordinate descent: -14.2 % HV. Removing quantum exploration: -1.4 % HV (both significant) |
| Models, hq-ccmo, smells removed (median) | qwen 10.5, gemma4 27.5, Claude 45.5, GPT-5.5 53.5 (Holm p = 0.001 each vs qwen) |
| Models, hq-ccmo, remediation minutes removed | qwen 7.5, gemma4 -5, Claude 183, GPT-5.5 223 |
| Models, break rate of attempted fixes | qwen 0.54, gemma4 0.17, Claude 0.00, GPT-5.5 0.07 |
| GPT-5.5 conditions, smells removed | hq-ccmo 53.5 beats optuna-motpe 50.5 (p = 0.016), all 45.5 (p = 0.006), greedy-k 46 (p = 0.015); random-k 51 n.s. |
| Claude conditions, smells removed | hq-ccmo 45.5 beats Hybrid GA 39 (p = 0.016), MOTPE 38, all 35.5, greedy-k 32.5; random-k 43 n.s. |
| Failure taxonomy, cloud models | GPT-5.5: 99.1 % answers applied, 9.6 % reverted after compile repair. Claude: 96.9 % applied, 6.0 % reverted |
| Prompt ablation (qwen) | Without Graph RAG the break rate rises 0.50 to 0.61 (Holm p = 0.014). The Java 6 rule shows no significant change |
| Failure taxonomy (qwen) | 97 % of answers applied, 60 % of applied files reverted after compile repair. First-compile errors: 45 % syntax, 35 % Java language level |
