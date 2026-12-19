import express from "express";
import fs from "fs";
import path from "path";
import http from "node:http";
import https from "node:https";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import { parseSourceCode } from "./src/lib/astParser";
import type { SupportedLanguage } from "./src/types";
import { runOptimizerService, OptimizerCommand, OPTIMIZER_CHECKPOINT_DIR } from "./server/pythonBridge";
import { runCommand } from "./server/workspace";
import { compareSonarBeforeAfter, fetchProjectResults, readSonarProject, runSonarAnalysis } from "./server/sonarScanner";
import { verifyRepoWithTests } from "./server/testRunner";
import { DEFECTS4J_PROJECTS, defects4jCompile, defects4jInfo, defects4jSource, defects4jVerify } from "./server/defects4j";
import { saveRunResults } from "./server/resultsWriter";
import { acquireKeepAwake } from "./server/keepAwake";
import { calibrateTokenizer, contextFor, estimateTokens, listOllamaModels, modelProfile, outputTokensFor, recordSpeed, recordTokenCount, timeoutFor, unloadOllamaModel } from "./server/ollamaModels";
import { CloudOutputLimitError, CloudProvider, callCloudLlm, cloudKeyConfigured, cloudLabel, cloudModelFor, cloudSetupError, droppedParams, isCloudProvider, listCloudModels, openAiProxy } from "./server/cloudLlm";

dotenv.config();

const app = express();
const PORT = 3000;

// Whole-repo pipeline results (code + knowledge graphs + per-run optimizer data) can exceed 50 MB.
const RESULTS_ROUTE = "/api/results/save";
const jsonDefault = express.json({ limit: "50mb" });
app.use((req, res, next) => (req.path === RESULTS_ROUTE ? next() : jsonDefault(req, res, next)));
// Long-running work keeps Windows awake (a sleep attempt mid-run aborts it or crashes the machine with Docker active)
const LONG_JOB = /^\/api\/(llm|gemini|optimizer|defects4j|sonarqube|verify|github\/scan-repo)\b/;
app.use((req, res, next) => {
  if (req.method !== "POST" || !LONG_JOB.test(req.path)) return next();
  const release = acquireKeepAwake();
  res.on("finish", release);
  res.on("close", release);
  next();
});

// Lazy initialization of Gemini client
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

// Health check endpoint
app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    hasApiKey: !!process.env.GEMINI_API_KEY,
    timestamp: new Date().toISOString(),
  });
});

const asyncRoute =
  (fn: (req: express.Request) => Promise<unknown>) => async (req: express.Request, res: express.Response) => {
    try {
      res.json(await fn(req));
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  };

// Which external tools are reachable (so the UI can say exactly what is / is not measured)
app.get(
  "/api/tooling/status",
  asyncRoute(async () => {
    const probe = async (cmd: string) => {
      const r = await runCommand(cmd, { timeoutMs: 20_000 });
      return { ok: r.exitCode === 0, output: (r.stdoutTail || r.stderrTail).trim().split("\n").slice(-2).join(" ") };
    };
    const python = await runOptimizerService("health", null, 60_000).then(
      (r) => ({ ok: true, output: JSON.stringify(r.libraries) }),
      (e) => ({ ok: false, output: e.message })
    );
    const d4jShell = process.env.DEFECTS4J_SHELL || (process.platform === "win32" ? "wsl bash -s" : "bash -s");
    const d4j = await runCommand(d4jShell, { stdin: "command -v defects4j && defects4j info -p Lang | head -3\n", timeoutMs: 30_000 });
    return {
      python,
      git: await probe("git --version"),
      sonarScanner: await probe(`"${process.env.SONAR_SCANNER_BIN || "sonar-scanner"}" --version`),
      sonarServer: process.env.SONAR_URL
        ? await fetch(`${process.env.SONAR_URL.replace(/\/$/, "")}/api/system/status`, { signal: AbortSignal.timeout(5000) })
            .then((r) => r.json())
            .then((d) => ({ ok: d.status === "UP", output: `${d.status} ${d.version}`, tokenConfigured: !!process.env.SONAR_TOKEN }),
              (e) => ({ ok: false, output: e.message, tokenConfigured: !!process.env.SONAR_TOKEN }))
        : { ok: false, output: "SONAR_URL not set in .env", tokenConfigured: !!process.env.SONAR_TOKEN },
      defects4j: { ok: d4j.exitCode === 0 && /defects4j/.test(d4j.stdoutTail), output: (d4j.stdoutTail || d4j.stderrTail).trim().slice(0, 300), shell: d4jShell },
      geminiKey: !!process.env.GEMINI_API_KEY,
      openaiKey: cloudKeyConfigured("openai"),
      openaiModel: cloudModelFor("openai"),
      openaiProxy: openAiProxy(),
      anthropicKey: cloudKeyConfigured("anthropic"),
      anthropicModel: cloudModelFor("anthropic"),
      cloudParamsRejected: [...droppedParams],
    };
  })
);

// Model ids usable with the configured OpenAI / Anthropic keys (to choose OPENAI_MODEL / ANTHROPIC_MODEL).
app.get("/api/llm/cloud-models", asyncRoute(() => listCloudModels()));
// Sampling parameters a cloud model rejected since the server started ("<provider>:<model>:temperature|seed").
app.get("/api/llm/cloud-params", (_req, res) => res.json({ rejected: [...droppedParams] }));

// Python optimizer service (real Optuna / pymoo + custom metaheuristics)
app.post(
  "/api/optimizer/:command",
  asyncRoute(async (req) => {
    const command = req.params.command as OptimizerCommand;
    if (["calibrate", "experiment-stats", "readability"].includes(command)) return runOptimizerService(command, req.body);
    if (!["benchmark", "ablation", "optimize", "sensitivity", "tune"].includes(command)) {
      throw new Error(`Unknown optimizer command ${command}`);
    }
    // Multi-run commands checkpoint every finished run, so a timeout / restart resumes instead of recomputing.
    // OPTIMIZER_WORKERS caps parallel worker processes (service default: cpu_count - 1). A request's own
    // params.workers always wins; 16 GB machines should set ~4 to avoid the workers exhausting commit.
    const workers = Number(process.env.OPTIMIZER_WORKERS) || 0;
    const body = command === "optimize"
      ? req.body
      : {
          ...req.body,
          params: {
            ...(workers ? { workers } : {}),
            checkpointDir: OPTIMIZER_CHECKPOINT_DIR,
            ...(req.body?.params || {}),
          },
        };
    return runOptimizerService(command, body);
  })
);

// Finished pipeline run -> ./results/<date>_<repo>_<run type>_vNNN (README with tables/figures/findings, CSV, SVG).
// `outDir` (experiment runner) must stay inside the project folder.
app.post(
  RESULTS_ROUTE,
  express.json({ limit: "500mb" }),
  asyncRoute(async (req) => {
    const outDir = req.body?.outDir ? path.resolve(process.cwd(), String(req.body.outDir)) : undefined;
    if (outDir && !outDir.startsWith(path.resolve(process.cwd()) + path.sep)) throw new Error("outDir must be inside the project folder");
    return saveRunResults(req.body, outDir);
  })
);

// What produced a run: Ollama version + model digests, git commit, Node, optimizer libraries, SonarQube version.
app.post(
  "/api/provenance",
  asyncRoute(async (req) => {
    const ollamaUrl = String(req.body?.baseUrl || "http://localhost:11434").replace(/\/$/, "");
    const getJson = (url: string) => fetch(url, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [version, tags, head, status, health, sonar] = await Promise.all([
      getJson(`${ollamaUrl}/api/version`),
      getJson(`${ollamaUrl}/api/tags`),
      runCommand("git rev-parse HEAD", { timeoutMs: 10_000 }).catch(() => null),
      runCommand("git status --porcelain --untracked-files=no", { timeoutMs: 10_000 }).catch(() => null),
      runOptimizerService("health", null, 60_000).catch(() => null),
      process.env.SONAR_URL ? getJson(`${process.env.SONAR_URL.replace(/\/$/, "")}/api/system/status`) : Promise.resolve(null),
    ]);
    const wanted: string[] = Array.isArray(req.body?.models) ? req.body.models : [];
    return {
      capturedAt: new Date().toISOString(),
      ollamaVersion: version?.version ?? null,
      models: ((tags?.models || []) as any[])
        .filter((m) => !wanted.length || wanted.includes(m.name || m.model))
        .map((m) => ({ name: m.name || m.model, digest: m.digest || "", sizeBytes: Number(m.size) || 0, parameterSize: m.details?.parameter_size ?? null, quantization: m.details?.quantization_level ?? null })),
      gitCommit: head?.exitCode === 0 ? head.stdoutTail.trim() || null : null,
      gitDirty: status?.exitCode === 0 ? status.stdoutTail.trim().length > 0 : null,
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      optimizerLibraries: health?.libraries ?? null,
      sonarVersion: sonar?.version ?? null,
    };
  })
);

// Calibrated risk model written by scripts/calibrate_risk.ts (null until outcomes have been calibrated).
const RISK_MODEL_FILE = process.env.RISK_MODEL_FILE || path.join(process.cwd(), "risk_model.json");
app.get(
  "/api/risk-model",
  asyncRoute(async () => (fs.existsSync(RISK_MODEL_FILE) ? { model: JSON.parse(fs.readFileSync(RISK_MODEL_FILE, "utf8")), file: path.basename(RISK_MODEL_FILE) } : { model: null }))
);

// SonarQube connection: values from the request win; otherwise SONAR_URL / SONAR_TOKEN from .env (token stays server-side)
const sonarConn = (body: any) => ({
  sqUrl: String(body.sqUrl || body.serverUrl || process.env.SONAR_URL || "").replace(/\/$/, ""),
  sqToken: (body.sqToken || body.token || process.env.SONAR_TOKEN || undefined) as string | undefined,
});

app.get(
  "/api/sonarqube/config",
  asyncRoute(async () => {
    const { sqUrl, sqToken } = sonarConn({});
    if (!sqUrl) return { configured: false, url: null, tokenConfigured: false, status: null, tokenValid: null };
    const auth: Record<string, string> = sqToken ? { Authorization: `Basic ${Buffer.from(`${sqToken}:`).toString("base64")}` } : {};
    const get = (p: string) => fetch(`${sqUrl}${p}`, { headers: auth, signal: AbortSignal.timeout(5000) }).then((r) => r.json());
    const status = await get("/api/system/status").then((d) => `${d.status} (SonarQube ${d.version})`, (e) => `unreachable: ${e.message}`);
    const tokenValid = await get("/api/authentication/validate").then((d) => !!d.valid, () => null);
    return { configured: true, url: sqUrl, tokenConfigured: !!sqToken, status, tokenValid };
  })
);

// SonarQube: read issues of an already-analysed project (real server only, never simulated)
const mapSqIssue = (i: any) => ({
  key: i.key,
  rule: i.rule,
  severity: i.severity,
  message: i.message,
  line: i.line ?? 0,
  type: i.type,
  debt: i.debt,
  effort: i.effort,
  component: i.component,
});
app.post(
  ["/api/sonarqube/fetch", "/api/sonarqube/fetch-smells"],
  asyncRoute(async (req) => {
    const { sqUrl, sqToken } = sonarConn(req.body);
    const sqProjectKey = req.body.sqProjectKey || req.body.projectKey;
    const filePath: string | undefined = req.body.filePath;
    if (!sqUrl || !sqProjectKey) throw new Error("Missing required SonarQube parameters (url, projectKey)");
    const results = await fetchProjectResults(sqUrl, sqToken, sqProjectKey);
    const issues = results.issues.filter((i) => !filePath || i.component === filePath).map(mapSqIssue);
    return { issues, total: issues.length, measures: results.measures, source: "sonarqube-server" };
  })
);

// SonarQube: clone + run sonar-scanner + read results (single analysis)
app.post(
  "/api/sonarqube/analyze",
  asyncRoute(async (req) => {
    const { projectKey, repoUrl, branch, githubToken, files, baseFiles, label = "single", readOnly } = req.body;
    const { sqUrl, sqToken } = sonarConn(req.body);
    if (readOnly) {
      if (!sqUrl || !projectKey) throw new Error("sqUrl (or SONAR_URL in .env) and projectKey are required");
      return readSonarProject(sqUrl, sqToken, projectKey);
    }
    if (!sqUrl || !projectKey || !repoUrl) throw new Error("sqUrl (or SONAR_URL in .env), projectKey and repoUrl are required");
    return runSonarAnalysis({ sqUrl, sqToken, projectKey, repoUrl, branch, githubToken, files, baseFiles, label });
  })
);

// SonarQube: analyse original and refactored checkout, return measured deltas
app.post(
  "/api/sonarqube/compare",
  asyncRoute(async (req) => {
    const { projectKeyBase, afterProjectKeyBase, repoUrl, branch, githubToken, files, baseFiles, reuseBefore, afterKeySuffix } = req.body;
    const { sqUrl, sqToken } = sonarConn(req.body);
    if (!sqUrl || !projectKeyBase || !repoUrl) throw new Error("sqUrl (or SONAR_URL in .env), projectKeyBase and repoUrl are required");
    return compareSonarBeforeAfter({ sqUrl, sqToken, projectKeyBase, afterProjectKeyBase, repoUrl, branch, githubToken, files: files || [], baseFiles, reuseBefore: reuseBefore?.analyzedAt ? reuseBefore : null, afterKeySuffix });
  })
);

// Behavioural verification: run the repository's own build/tests before and after the patch
app.post(
  "/api/verify/repo-tests",
  asyncRoute(async (req) => {
    const { repoUrl, branch, githubToken, files, buildCommand, testCommand, junitReportPaths } = req.body;
    if (!repoUrl || !testCommand) throw new Error("repoUrl and testCommand are required");
    return verifyRepoWithTests({ repoUrl, branch, githubToken, files: files || [], buildCommand, testCommand, junitReportPaths });
  })
);

// Defects4J (real execution through native bash / WSL / docker, see server/defects4j.ts)
app.get("/api/defects4j/projects", (_req, res) => res.json({ projects: DEFECTS4J_PROJECTS }));
app.post(
  "/api/defects4j/info",
  asyncRoute(async (req) => defects4jInfo(req.body.project, Number(req.body.bugId), req.body.version || "f"))
);
app.post(
  "/api/defects4j/source",
  asyncRoute(async (req) =>
    defects4jSource(req.body.project, Number(req.body.bugId), req.body.version || "f", Array.isArray(req.body.paths) ? req.body.paths : [], req.body.allSources === true)
  )
);
app.post(
  "/api/defects4j/compile",
  asyncRoute(async (req) =>
    defects4jCompile({ project: req.body.project, bugId: Number(req.body.bugId), version: req.body.version || "f", files: req.body.files || [] })
  )
);
app.post(
  "/api/defects4j/verify",
  asyncRoute(async (req) =>
    defects4jVerify({
      project: req.body.project,
      bugId: Number(req.body.bugId),
      version: req.body.version || "f",
      files: req.body.files || [],
      runCoverage: !!req.body.runCoverage,
      runMutation: !!req.body.runMutation,
    })
  )
);

// GitHub Code Importer Endpoint (Imports from GitHub URL or Raw URL)
app.post("/api/github/import", async (req, res) => {
  try {
    const { url, githubToken } = req.body;
    if (!url || typeof url !== "string") {
      return res.status(400).json({ error: "Missing GitHub URL" });
    }

    const trimmedUrl = url.trim();

    // Check if user provided a repo-level URL instead of a single file
    const repoOnlyMatch = trimmedUrl.match(/^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)\/?(?:tree\/([a-zA-Z0-9_.-]+))?$/);
    if (repoOnlyMatch && !trimmedUrl.includes("/blob/") && !trimmedUrl.includes("/raw/")) {
      return res.json({
        isRepoUrl: true,
        repoOwner: repoOnlyMatch[1],
        repoName: repoOnlyMatch[2].replace(/\.git$/, ""),
        branch: repoOnlyMatch[3] || "main",
        message: "This is a repository URL. Please use Whole Repository Scan mode or select a specific file from the repository.",
      });
    }

    let rawUrl = "";
    let fileName = "imported_code";
    let inferredLanguage = "Python";

    // 1. Direct raw.githubusercontent.com URL
    if (trimmedUrl.includes("raw.githubusercontent.com")) {
      rawUrl = trimmedUrl;
      const parts = trimmedUrl.split("/");
      fileName = parts[parts.length - 1] || fileName;
    }
    // 2. Standard github.com/:owner/:repo/blob/:branch/:filepath
    else if (trimmedUrl.includes("github.com") && trimmedUrl.includes("/blob/")) {
      const match = trimmedUrl.match(/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)/);
      if (match) {
        const [, owner, repo, branch, filePath] = match;
        rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
        const parts = filePath.split("/");
        fileName = parts[parts.length - 1] || fileName;
      }
    }
    // 3. github.com/:owner/:repo/raw/:branch/:filepath
    else if (trimmedUrl.includes("github.com") && trimmedUrl.includes("/raw/")) {
      const match = trimmedUrl.match(/github\.com\/([^/]+)\/([^/]+)\/raw\/([^/]+)\/(.+)/);
      if (match) {
        const [, owner, repo, branch, filePath] = match;
        rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
        const parts = filePath.split("/");
        fileName = parts[parts.length - 1] || fileName;
      }
    }
    // 4. Gist URL
    else if (trimmedUrl.includes("gist.githubusercontent.com")) {
      rawUrl = trimmedUrl;
    } else if (trimmedUrl.includes("gist.github.com")) {
      const match = trimmedUrl.match(/gist\.github\.com\/([^/]+)\/([a-zA-Z0-9]+)/);
      if (match) {
        const [, , gistId] = match;
        rawUrl = `https://api.github.com/gists/${gistId}`;
      }
    } else {
      rawUrl = trimmedUrl;
    }

    if (!rawUrl) {
      return res.status(400).json({ error: "Invalid GitHub URL format. Please provide a link to a file on GitHub or raw file." });
    }

    const headers: Record<string, string> = {
      "User-Agent": "MetaRefactor-Code-Importer",
    };
    if (githubToken) {
      headers["Authorization"] = `Bearer ${githubToken}`;
    }

    const response = await fetch(rawUrl, { headers });
    if (!response.ok) {
      throw new Error(`GitHub responded with HTTP ${response.status}: ${response.statusText}`);
    }

    let codeContent = "";
    if (rawUrl.includes("api.github.com/gists")) {
      const gistData = await response.json();
      const firstFile = Object.values(gistData.files || {})[0] as any;
      if (firstFile && firstFile.content) {
        codeContent = firstFile.content;
        fileName = firstFile.filename || fileName;
      } else {
        throw new Error("No files found in GitHub Gist");
      }
    } else {
      codeContent = await response.text();
    }

    // Infer language from filename extension
    const cleanFileName = fileName.split("?")[0].split("#")[0];
    const lowerName = cleanFileName.toLowerCase();
    if (lowerName.endsWith(".py")) {
      inferredLanguage = "Python";
    } else if (lowerName.endsWith(".java")) {
      inferredLanguage = "Java";
    } else if (lowerName.endsWith(".ts") || lowerName.endsWith(".tsx")) {
      inferredLanguage = "TypeScript";
    } else if (lowerName.endsWith(".js") || lowerName.endsWith(".jsx") || lowerName.endsWith(".mjs")) {
      inferredLanguage = "JavaScript";
    }

    return res.json({
      success: true,
      code: codeContent,
      fileName: cleanFileName,
      language: inferredLanguage,
      rawUrl,
      linesCount: codeContent.split("\n").length,
      bytes: codeContent.length,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to import code from GitHub" });
  }
});

// GitHub Whole Repository Scanner Endpoint
app.post("/api/github/scan-repo", async (req, res) => {
  try {
    const {
      repoUrl,
      githubToken,
      maxFiles = 20,
      branch: customBranch,
      languageFilter = 'all',
      pathPrefix,
      thresholds,
    } = req.body;
    const scanThresholds = {
      maxMethodLines: Number(thresholds?.maxMethodLines) || 30,
      maxParams: Number(thresholds?.maxParams) || 4,
      maxComplexity: Number(thresholds?.maxComplexity) || 8,
      maxClassMethods: Number(thresholds?.maxClassMethods) || 15,
    };
    if (!repoUrl || typeof repoUrl !== "string") {
      return res.status(400).json({ error: "Missing repository URL" });
    }

    const trimmedUrl = repoUrl.trim().replace(/\.git$/, "").replace(/\/$/, "");
    let owner = "";
    let repo = "";
    let specifiedBranch = customBranch && typeof customBranch === 'string' && customBranch.trim() ? customBranch.trim() : "";

    // Support multiple GitHub URL patterns (repo root, tree, blob, raw, or owner/repo shorthand)
    if (trimmedUrl.includes("raw.githubusercontent.com/")) {
      const parts = trimmedUrl.split("raw.githubusercontent.com/")[1].split("/");
      owner = parts[0];
      repo = parts[1];
      if (!specifiedBranch) specifiedBranch = parts[2];
    } else if (trimmedUrl.includes("github.com/")) {
      const cleanPath = trimmedUrl.split("github.com/")[1].replace(/\.git$/, "");
      const parts = cleanPath.split("/");
      owner = parts[0];
      repo = parts[1];
      if (!specifiedBranch && (parts[2] === "tree" || parts[2] === "blob")) {
        specifiedBranch = parts[3];
      }
    } else if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+/.test(trimmedUrl)) {
      const parts = trimmedUrl.split("/");
      owner = parts[0];
      repo = parts[1].replace(/\.git$/, "");
    }

    if (!owner || !repo) {
      return res.status(400).json({ error: "Invalid GitHub repository URL format. Expected: https://github.com/owner/repository" });
    }

    const headers: Record<string, string> = {
      "User-Agent": "MetaRefactor-Repo-Scanner",
      "Accept": "application/vnd.github.v3+json",
    };
    if (githubToken) {
      headers["Authorization"] = `Bearer ${githubToken}`;
    }

    // 1. Resolve branch if not specified (dynamically fetch default branch from GitHub)
    let branch = specifiedBranch || "";
    if (!branch) {
      try {
        const repoInfoResp = await fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers });
        if (repoInfoResp.ok) {
          const repoData = await repoInfoResp.json();
          branch = repoData.default_branch || "main";
        } else {
          branch = "main";
        }
      } catch {
        branch = "main";
      }
    }

    // 2. Fetch Git Tree recursively from GitHub API (fully dynamic, no static data)
    let treeData: any = null;
    let allBlobs: { path: string; size?: number; url?: string }[] = [];

    const treeResp = await fetch(`https://api.github.com/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`, { headers });
    
    if (treeResp.status === 403) {
      const limitMsg = await treeResp.text();
      return res.status(403).json({
        error: `GitHub API rate limit exceeded. Please provide a GitHub Personal Access Token or try again shortly. (${limitMsg})`,
      });
    } else if (!treeResp.ok) {
      // Dynamic fallback: if default branch was 'main' and failed, try 'master'
      if (branch === "main") {
        const fallbackResp = await fetch(`https://api.github.com/repos/${owner}/${repo}/git/trees/master?recursive=1`, { headers });
        if (fallbackResp.ok) {
          branch = "master";
          treeData = await fallbackResp.json();
          allBlobs = (treeData.tree || []).filter((item: any) => item.type === "blob");
        } else {
          return res.status(treeResp.status).json({
            error: `Failed to load repository tree from GitHub for ${owner}/${repo} on branches '${branch}' and 'master' (HTTP ${treeResp.status}).`,
          });
        }
      } else {
        return res.status(treeResp.status).json({
          error: `Failed to load repository tree from GitHub for ${owner}/${repo} on branch '${branch}' (HTTP ${treeResp.status}).`,
        });
      }
    } else {
      treeData = await treeResp.json();
      allBlobs = (treeData.tree || []).filter((item: any) => item.type === "blob");
    }

    // 3. Filter for supported code files, excluding build artifacts, vendor, tests, minified
    let validExtensions = [".java", ".py", ".ts", ".tsx", ".js", ".jsx"];
    if (languageFilter === 'java') {
      validExtensions = [".java"];
    } else if (languageFilter === 'python') {
      validExtensions = [".py"];
    } else if (languageFilter === 'typescript') {
      validExtensions = [".ts", ".tsx"];
    } else if (languageFilter === 'javascript') {
      validExtensions = [".js", ".jsx"];
    }

    const cleanPathPrefix = pathPrefix && typeof pathPrefix === 'string' ? pathPrefix.trim().replace(/^\//, '') : '';

    const codeFiles = allBlobs.filter((blob) => {
      if (cleanPathPrefix && !blob.path.startsWith(cleanPathPrefix)) {
        return false;
      }

      const lower = blob.path.toLowerCase();
      const hasValidExt = validExtensions.some((ext) => lower.endsWith(ext));
      if (!hasValidExt) return false;

      // Exclude build outputs, dependencies, vendor, lockfiles, minified
      const isExcluded =
        lower.includes("/node_modules/") ||
        lower.includes("/dist/") ||
        lower.includes("/build/") ||
        lower.includes("/target/") ||
        lower.includes("/vendor/") ||
        lower.includes("/.git/") ||
        lower.includes(".min.js") ||
        lower.includes(".bundle.js") ||
        lower.includes("/tests/") ||
        lower.includes("/test/") ||
        lower.endsWith("test.java") ||
        lower.endsWith("tests.java") ||
        lower.endsWith("test.py");

      return !isExcluded;
    });

    if (codeFiles.length === 0) {
      return res.status(404).json({
        error: `No supported source code files (.java, .py, .ts, .js) found in repository ${owner}/${repo} on branch ${branch}`,
      });
    }

    // Sort files by size descending (prioritize meaningful core modules)
    // maxFiles = 0 scans every source file (raw.githubusercontent.com downloads do not count against the GitHub API limit)
    codeFiles.sort((a, b) => (b.size || 0) - (a.size || 0));
    const effectiveLimit = Number(maxFiles) > 0 ? Math.min(codeFiles.length, Number(maxFiles)) : codeFiles.length;
    const targetFiles = codeFiles.slice(0, effectiveLimit);

    // 4. Download content of representative files in parallel batches
    const scannedFilesResults: any[] = [];
    const languageCounts: Record<string, { count: number; lines: number }> = {};
    const smellCounts: Record<string, { name: string; count: number }> = {};

    let totalLoc = 0;
    let totalSmells = 0;
    let totalDebtMinutes = 0;
    let sumComplexity = 0;

    const BATCH_SIZE = 8;
    for (let i = 0; i < targetFiles.length; i += BATCH_SIZE) {
      const batch = targetFiles.slice(i, i + BATCH_SIZE);
      const batchPromises = batch.map(async (file) => {
        const rawFileUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${file.path}`;
        try {
          const rawResp = await fetch(rawFileUrl, {
            headers: { "User-Agent": "MetaRefactor-Scanner" },
          });
          if (!rawResp.ok) return null;
          const text = await rawResp.text();

          const lower = file.path.toLowerCase();
          let lang: SupportedLanguage = "Python";
          if (lower.endsWith(".java")) lang = "Java";
          else if (lower.endsWith(".ts") || lower.endsWith(".tsx")) lang = "TypeScript";
          else if (lower.endsWith(".js") || lower.endsWith(".jsx")) lang = "JavaScript";

          const loc = text.split("\n").length;

          // Same regex/AST heuristic analyzer as the client (labelled 'Heuristic', not SonarQube).
          const { graph, smells } = parseSourceCode(text, lang, [], scanThresholds);
          smells.forEach((s) => {
            const rule = s.metrics?.ruleId || s.name;
            smellCounts[rule] = smellCounts[rule] || { name: s.name, count: 0 };
            smellCounts[rule].count++;
          });
          const fileComplexity = graph.nodes
            .filter((n) => n.type === "Method" || n.type === "Function")
            .reduce((acc, n) => acc + (n.complexity || 0), 0);
          const fileDebt = smells.reduce((acc, s) => acc + (s.metrics?.debtMinutes || 15), 0);
          const parts = file.path.split("/");
          const fileName = parts[parts.length - 1];

          return {
            path: file.path,
            fileName,
            language: lang,
            lines: loc,
            bytes: file.size || text.length,
            smellsCount: smells.length,
            smells,
            complexity: fileComplexity,
            debtMinutes: fileDebt,
            rawUrl: rawFileUrl,
          };
        } catch {
          return null;
        }
      });

      const batchResults = await Promise.all(batchPromises);
      batchResults.forEach((res) => {
        if (res) {
          scannedFilesResults.push(res);
          totalLoc += res.lines;
          totalSmells += res.smellsCount;
          totalDebtMinutes += res.debtMinutes;
          sumComplexity += res.complexity;

          if (!languageCounts[res.language]) {
            languageCounts[res.language] = { count: 0, lines: 0 };
          }
          languageCounts[res.language].count++;
          languageCounts[res.language].lines += res.lines;
        }
      });
    }

    // Top smelly files
    const topSmellyFiles = [...scannedFilesResults]
      .sort((a, b) => b.smellsCount - a.smellsCount || b.debtMinutes - a.debtMinutes)
      .slice(0, 10)
      .map((f) => ({
        fileName: f.fileName,
        path: f.path,
        smellsCount: f.smellsCount,
        debtMinutes: f.debtMinutes,
        complexity: f.complexity,
      }));

    // Format distributions
    const languageDistribution = Object.entries(languageCounts).map(([language, data]) => ({
      language,
      count: data.count,
      lines: data.lines,
    }));

    const smellDistribution = Object.entries(smellCounts).map(([rule, data]) => ({
      rule,
      name: data.name,
      count: data.count,
    }));

    const avgComplexity = scannedFilesResults.length > 0 ? Number((sumComplexity / scannedFilesResults.length).toFixed(1)) : 0;

    return res.json({
      success: true,
      summary: {
        repoOwner: owner,
        repoName: repo,
        branch,
        repoUrl: `https://github.com/${owner}/${repo}`,
        totalFilesFound: allBlobs.length,
        totalSourceFiles: codeFiles.length,
        totalFilesScanned: scannedFilesResults.length,
        scanMaxFiles: Number(maxFiles) > 0 ? Number(maxFiles) : 0,
        totalLinesOfCode: totalLoc,
        totalSmells,
        totalDebtMinutes,
        avgComplexity,
        languageDistribution,
        smellDistribution,
        topSmellyFiles,
        files: scannedFilesResults,
        smellSource: "heuristic-ast",
        thresholds: scanThresholds,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || "Failed to scan GitHub repository" });
  }
});


// Ollama Connectivity & Model Check
app.post("/api/ollama/check", async (req, res) => {
  const { baseUrl = "http://localhost:11434" } = req.body;
  const cleanUrl = baseUrl.replace(/\/$/, "");

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const response = await fetch(`${cleanUrl}/api/tags`, {
      method: "GET",
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      return res.json({
        connected: false,
        error: `Ollama returned status ${response.status}`,
        models: [],
      });
    }

    const data = await response.json();
    const models = (data.models || []).map((m: any) => m.name || m.model);

    return res.json({
      connected: true,
      url: cleanUrl,
      models,
    });
  } catch (err: any) {
    clearTimeout(timeoutId);
    return res.json({
      connected: false,
      error: `Could not connect to Ollama at ${cleanUrl} (${err.message}). If running locally, ensure 'ollama serve' is running.`,
      models: [],
    });
  }
});

// Installed models with their trained context, usable context (memory budget) and duplicate tags
app.post(
  "/api/ollama/models",
  asyncRoute(async (req) => {
    try {
      return await listOllamaModels(req.body?.baseUrl);
    } catch (err: any) {
      return { connected: false, error: `Could not reach Ollama (${err.message}). Start it with: ollama serve`, models: [] };
    }
  })
);
app.post("/api/ollama/unload", asyncRoute(async (req) => unloadOllamaModel(req.body?.baseUrl, String(req.body?.model || ""))));

/** Measures heuristic smells / branch complexity on real code (same analyzer for before and after). */
function measureCode(code: string, language: SupportedLanguage, thresholds?: any) {
  const { graph, smells } = parseSourceCode(code, language, [], thresholds);
  const fns = graph.nodes.filter((n) => n.type === "Method" || n.type === "Function");
  const totalComplexity = fns.reduce((acc, n) => acc + (n.complexity || 0), 0);
  return {
    loc: code.split("\n").length,
    functions: fns.length,
    totalBranchComplexity: totalComplexity,
    maxBranchComplexity: fns.reduce((m, n) => Math.max(m, n.complexity || 0), 0),
    smells: smells.map((s) => ({ id: s.id, ruleId: s.metrics?.ruleId, name: s.name, affectedNode: s.affectedNode })),
    smellCount: smells.length,
    debtMinutes: smells.reduce((acc, s) => acc + (s.metrics?.debtMinutes || 15), 0),
  };
}

/** Type and method/function names declared in the code (AST nodes + class/interface/enum/record/def declarations). */
function declaredNames(code: string, language: SupportedLanguage, thresholds?: any): Set<string> {
  const names = new Set(
    parseSourceCode(code, language, [], thresholds)
      .graph.nodes.filter((n) => n.type === "Class" || n.type === "Method" || n.type === "Function")
      .map((n) => n.name)
  );
  const decl = /^[ \t]*(?:(?:public|protected|private|abstract|final|static|sealed|export|default|async)\s+)*(?:class|interface|enum|record|def)\s+([A-Za-z_]\w*)/gm;
  for (const m of code.matchAll(decl)) names.add(m[1]);
  return names;
}

function measuredRefactoringMetrics(before: ReturnType<typeof measureCode>, after: ReturnType<typeof measureCode>) {
  const pct = (a: number, b: number) => (a > 0 ? Math.round(((a - b) / a) * 1000) / 10 : 0);
  return {
    source: "measured: heuristic AST analyzer on original vs refactored code",
    originalComplexity: before.totalBranchComplexity,
    refactoredComplexity: after.totalBranchComplexity,
    cyclomaticReductionPct: pct(before.totalBranchComplexity, after.totalBranchComplexity),
    smellsBefore: before.smellCount,
    smellsAfter: after.smellCount,
    technicalDebtMinutesSaved: before.debtMinutes - after.debtMinutes,
    locBefore: before.loc,
    locAfter: after.loc,
  };
}

// Unified LLM Refactoring (Ollama or Gemini). There is NO template fallback: if no LLM produces code,
// the original code is returned unchanged and success=false so nothing downstream counts it as refactored.
app.post(["/api/llm/refactor", "/api/gemini/refactor"], async (req, res) => {
  const {
    sourceCode,
    language = "Python",
    graphContext = [],
    optimizerSummary = "",
    optimizerType = "",
    selectedSmells = [],
    provider = "ollama",
    ollamaConfig = { baseUrl: "http://localhost:11434", model: DEFAULT_OLLAMA_MODEL },
    geminiModel,
    llmModel,
    thresholds,
    maxRegions,
    repair,
    noGraphContext = false,
    languageLevel,
  } = req.body;
  // Optional condition: tell the model the subject's language level (e.g. Defects4J Lang builds with -source 6, and
  // newer syntax is the main compile failure). Empty = prompts unchanged byte for byte.
  const level = typeof languageLevel === "string" ? languageLevel.trim() : "";
  const levelExamples = /\bjava\s*(1\.)?6\b/i.test(level)
    ? " (for Java 6: no diamond operator <>, no lambdas or method references, no try-with-resources, no multi-catch, no switch on String, no java.util.function / streams / java.util.Objects)"
    : /\bjava\s*(1\.)?7\b/i.test(level)
      ? " (for Java 7: no lambdas or method references, no default or static interface methods, no java.util.function / streams)"
      : "";
  const levelRule = level
    ? `\nTARGET LANGUAGE LEVEL: ${level}. Every line you write must compile at exactly this level; do not use language features or library APIs introduced later${levelExamples}.`
    : "";
  // Per-request cap (run type smoke/quick) on top of LLM_MAX_REGIONS_PER_FILE from .env.
  const regionCap = Math.min(LLM_MAX_REGIONS_PER_FILE, Number(maxRegions) > 0 ? Number(maxRegions) : Infinity);

  const systemInstruction = `You are an automated code refactoring assistant.
Refactor ONLY to remove the listed code smells while preserving observable behaviour exactly
(same public signatures, same return values, same side effects, same exceptions). Do not invent logic,
do not stub out bodies, do not drop functionality. Respond strictly as JSON with:
"refactoringSummary" (string), "stepByStepGuide" (string[]), "refactoredCode" (complete file, no placeholders),
"diffHighlights" ({smellFixed,beforeDesc,afterDesc}[]), "unitTestCode" (string, optional).` + levelRule;

  // Graph RAG context lines are the only part of a prompt that can be shortened without losing the task
  // (most relevant first, so the tail is dropped first when a prompt does not fit the model's context).
  const graphLines: string[] = noGraphContext ? [] : (Array.isArray(graphContext) ? graphContext.map(String) : String(graphContext || "").split("\n")).filter(Boolean);
  // Ablation "no Graph RAG context": the section is left out entirely (otherwise the prompt is unchanged byte for byte).
  const graphBlock = (ctxLines: string[]) =>
    noGraphContext ? "" : `GRAPH RAG CONTEXT:\n${ctxLines.join("\n") || "(omitted to fit the model's context window)"}\n\n`;
  const wholePrompt = (ctxLines: string[], minimal: boolean) => `LANGUAGE: ${language}
OPTIMIZER: ${optimizerType}
${minimal ? "" : `OPTIMIZER SUMMARY:\n${optimizerSummary}\n`}
${graphBlock(ctxLines)}SMELLS SELECTED BY THE OPTIMIZER:
${smellsJson(selectedSmells)}

ORIGINAL SOURCE CODE:
\`\`\`${String(language).toLowerCase()}
${sourceCode}
\`\`\``;

  const before = measureCode(sourceCode || "", language, thresholds);
  // Measured token use of this request (Ollama only): context sizes requested, Ollama's own token counts, skips.
  let usage: LlmTokenUsage | null = null;
  const unchanged = (reason: string, modelUsed: string, providerUsed: string, extra: Record<string, unknown> = {}) =>
    res.json({
      success: false,
      error: reason,
      refactoringSummary: `No refactoring applied: ${reason}`,
      stepByStepGuide: [],
      refactoredCode: sourceCode,
      diffHighlights: [],
      metrics: measuredRefactoringMetrics(before, before),
      modelUsed,
      providerUsed,
      ...(usage ? { tokenUsage: usage } : {}),
      ...extra,
    });

  const finish = (parsed: any, modelUsed: string, providerUsed: string, extra: Record<string, unknown> = {}) => {
    const code = typeof parsed?.refactoredCode === "string" ? stripCodeFence(parsed.refactoredCode).trim() : "";
    if (!code) return unchanged("LLM response did not contain refactored code", modelUsed, providerUsed, extra);
    // Behaviour must be preserved with the same signatures: output that drops a type or method of the original
    // (e.g. a file reduced to its package line) is rejected instead of being counted as "smells fixed".
    const kept = declaredNames(code, language, thresholds);
    const dropped = [...declaredNames(String(sourceCode || ""), language, thresholds)].filter((n) => !kept.has(n));
    if (dropped.length) {
      return unchanged(
        `LLM output removed ${dropped.length} declaration(s) of the original (${dropped.slice(0, 6).join(", ")}${dropped.length > 6 ? ", …" : ""}); rejected`,
        modelUsed, providerUsed, extra
      );
    }
    const after = measureCode(code, language, thresholds);
    return res.json({
      success: true,
      refactoringSummary: parsed.refactoringSummary || "",
      stepByStepGuide: Array.isArray(parsed.stepByStepGuide) ? parsed.stepByStepGuide : [],
      refactoredCode: code,
      diffHighlights: Array.isArray(parsed.diffHighlights) ? parsed.diffHighlights : [],
      unitTestCode: parsed.unitTestCode || undefined,
      unitTestProvenance: parsed.unitTestCode ? "LLM-generated, not executed" : undefined,
      metrics: measuredRefactoringMetrics(before, after),
      llmClaimedMetrics: parsed.metrics || null,
      remainingSmells: after.smells,
      modelUsed,
      providerUsed,
      ...(usage ? { tokenUsage: usage } : {}),
      ...extra,
    });
  };

  if (provider === "heuristic") {
    return unchanged("the 'heuristic' provider does not generate code; select Ollama, Gemini, OpenAI or Anthropic", "none", "heuristic");
  }
  const cloudModel = isCloudProvider(provider) ? cloudModelFor(provider, llmModel) : null;
  const llm: { label: string; provider: "ollama" | "gemini" | CloudProvider } =
    provider === "ollama"
      ? { label: `Ollama (${ollamaConfig.model || DEFAULT_OLLAMA_MODEL})`, provider: "ollama" }
      : isCloudProvider(provider)
        ? { label: cloudLabel(provider, cloudModel || "?"), provider }
        : { label: geminiModel || llmModel || process.env.GEMINI_MODEL || "gemini-2.5-flash", provider: "gemini" };
  if (llm.provider === "gemini" && !getGeminiClient()) return unchanged("GEMINI_API_KEY is not configured", llm.label, "gemini");
  if (isCloudProvider(llm.provider)) {
    const err = cloudSetupError(llm.provider, cloudModel);
    if (err) return unchanged(err, llm.label, llm.provider);
    // Cloud models have far larger context windows than these prompts; only the provider's own token counts are recorded.
    usage = { model: `${llm.provider}:${cloudModel}`, trainedContext: null, maxUsableContext: 0, calls: 0, retries: 0, promptTokens: 0, outputTokens: 0, maxPromptTokens: 0, maxNumCtx: 0, graphContextLinesDropped: 0, contextSkips: [] };
  }

  // Token budget per model (Ollama): every prompt is sized against the model's own usable context
  // (trained context ∩ OLLAMA_NUM_CTX cap ∩ memory budget) with room reserved for the full JSON answer.
  const model = ollamaConfig.model || DEFAULT_OLLAMA_MODEL;
  let profile: Awaited<ReturnType<typeof modelProfile>> | null = null;
  if (llm.provider === "ollama") {
    try {
      profile = await modelProfile(ollamaConfig.baseUrl, model);
    } catch (err: any) {
      return unchanged(err.message, llm.label, llm.provider);
    }
    usage = {
      model,
      trainedContext: profile.trainedContext,
      maxUsableContext: profile.maxUsableContext,
      calls: 0,
      retries: 0,
      promptTokens: 0,
      outputTokens: 0,
      maxPromptTokens: 0,
      maxNumCtx: 0,
      graphContextLinesDropped: 0,
      contextSkips: [],
    };
    if (!profile.fitsInMemory) return unchanged(`${model}: ${profile.memoryNote}`, llm.label, llm.provider);
    try {
      await calibrateTokenizer(ollamaConfig.baseUrl, profile, String(sourceCode || ""));
    } catch {
      // keep the conservative default ratio; budgets stay safe, only smaller
    }
  }
  type Fitted = { prompt: string; numCtx?: number; promptTokens?: number; outputTokens?: number };
  let lastNeed = "";
  /** Shrinks the Graph RAG context (then drops optional header text) until the prompt + answer fit; null if impossible. */
  const fit = (build: (ctx: string[], minimal: boolean) => string, system: string, codeChars: number): Fitted | null => {
    if (!profile) return { prompt: build(graphLines, false) };
    const outputTokens = outputTokensFor(model, codeChars);
    let ctx = graphLines;
    for (let minimal = false; ; ) {
      const prompt = build(ctx, minimal);
      const promptTokens = estimateTokens(model, `${system}\n\n${prompt}`);
      const numCtx = contextFor(profile, promptTokens, outputTokens);
      if (numCtx) {
        usage!.graphContextLinesDropped += graphLines.length - ctx.length;
        return { prompt, numCtx, promptTokens, outputTokens };
      }
      if (ctx.length) ctx = ctx.slice(0, Math.floor(ctx.length / 2));
      else if (!minimal) minimal = true;
      else {
        lastNeed = `≈${promptTokens} prompt + ≈${outputTokens} answer tokens`;
        return null;
      }
    }
  };
  const ask = async (system: string, f: Fitted) => {
    const r = await callLlm({
      provider: llm.provider,
      system,
      prompt: f.prompt,
      ollamaConfig,
      geminiModel: llm.label,
      cloudModel: cloudModel ?? undefined,
      numCtx: f.numCtx,
      promptTokens: f.promptTokens,
      outputTokens: f.outputTokens,
      maxUsableContext: profile?.maxUsableContext,
      think: profile?.capabilities.includes("thinking") ? false : undefined,
    });
    if (usage) {
      usage.calls++;
      usage.retries += r.retries;
      usage.promptTokens += r.promptTokens ?? 0;
      usage.outputTokens += r.outputTokens ?? 0;
      usage.maxPromptTokens = Math.max(usage.maxPromptTokens, r.promptTokens ?? 0);
      usage.maxNumCtx = Math.max(usage.maxNumCtx, r.numCtx ?? 0);
    }
    return r.parsed;
  };

  // Compile repair: `sourceCode` is the ORIGINAL file, `repair.refactoredCode` the model's earlier output that javac
  // rejected. The model fixes the reported errors; the result goes through the same checks (declaration guard,
  // re-measurement against the original) as a normal refactoring.
  if (repair && typeof repair.refactoredCode === "string") {
    const fence = String(language).toLowerCase();
    const current = String(repair.refactoredCode);
    const curLines = current.split(/\r?\n/);
    const errs: { line?: number; message: string; detail?: string[] }[] = Array.isArray(repair.errors) ? repair.errors : [];
    const deps: { path: string; line?: number; message: string; detail?: string[] }[] = Array.isArray(repair.dependentErrors) ? repair.dependentErrors : [];
    const detail = (d?: string[]) => (d?.length ? `\n    ${d.slice(0, 4).join("\n    ")}` : "");
    const keep = [...declaredNames(String(sourceCode || ""), language, thresholds)].join(", ");
    const repairSystem = `You are fixing a ${language} refactoring that does not compile.
Fix ONLY what the compiler reports. Keep the refactoring's improvements, keep every class, interface and method of the
ORIGINAL with exactly the same signatures (other files depend on them), do not remove functionality, no placeholders.
Respond strictly as JSON with: "refactoredCode" (the complete corrected code, no placeholders), "refactoringSummary" (what you fixed).` + levelRule;
    const depBlock = deps.length
      ? `\nCOMPILER ERRORS IN OTHER FILES THAT USE THIS FILE (caused by changes here):\n${deps.map((e) => `${e.path}:${e.line ?? "?"}: ${e.message}${detail(e.detail)}`).join("\n")}\n`
      : "";
    const wholeRepairPrompt = (_ctx: string[], minimal: boolean) => `DECLARATIONS THAT MUST STAY (from the original): ${keep || "(none)"}

COMPILER ERRORS IN THIS FILE:
${errs.map((e) => `line ${e.line ?? "?"}: ${e.message}${detail(e.detail)}`).join("\n") || "(none)"}
${depBlock}
${minimal ? "" : `ORIGINAL FILE (compiled before the refactoring):\n\`\`\`${fence}\n${sourceCode}\n\`\`\`\n\n`}REFACTORED FILE THAT DOES NOT COMPILE (return the corrected version of this file):
\`\`\`${fence}
${current}
\`\`\``;
    if (curLines.length <= LLM_WHOLE_FILE_MAX_LINES) {
      const f = fit(wholeRepairPrompt, repairSystem, current.length);
      if (f) {
        try {
          return finish(await ask(repairSystem, f), llm.label, llm.provider, { refactorMode: "repair-whole-file" });
        } catch (err: any) {
          if (!(err instanceof ContextLimitError)) return unchanged(err.message, llm.label, llm.provider, { refactorMode: "repair-whole-file" });
        }
      }
    }
    // Large file (or the whole file did not fit the model): repair only the methods that contain the error lines.
    const methods = parseSourceCode(current, language, [], thresholds).graph.nodes.filter(
      (n) => (n.type === "Method" || n.type === "Function") && n.lineStart >= 1 && n.lineEnd >= n.lineStart && n.lineEnd <= curLines.length
    );
    const spans: { start: number; end: number; errors: typeof errs }[] = [];
    const outside: string[] = [];
    for (const e of errs) {
      const owner = methods
        .filter((m) => e.line && m.lineStart <= e.line && e.line <= m.lineEnd)
        .sort((a, b) => a.lineEnd - a.lineStart - (b.lineEnd - b.lineStart))[0];
      if (!owner) {
        outside.push(`line ${e.line ?? "?"}: ${e.message}`);
        continue;
      }
      const hit = spans.find((s) => owner.lineStart <= s.end && owner.lineEnd >= s.start);
      if (hit) {
        hit.start = Math.min(hit.start, owner.lineStart);
        hit.end = Math.max(hit.end, owner.lineEnd);
        hit.errors.push(e);
      } else spans.push({ start: owner.lineStart, end: owner.lineEnd, errors: [e] });
    }
    if (!spans.length) {
      return unchanged(
        `compile errors cannot be repaired method by method (${outside.length ? `outside any method: ${outside.slice(0, 3).join("; ")}` : "errors only in dependent files"}) ` +
          `and the whole file (${curLines.length} lines) does not fit ${model}'s limits`,
        llm.label, llm.provider, { refactorMode: "repair-method-regions", regionsAttempted: 0, regionsApplied: 0, regionErrors: outside }
      );
    }
    const curEol = current.includes("\r\n") ? "\r\n" : "\n";
    const imports = curLines.filter((l) => /^\s*(import|package|from|using)\b/.test(l)).slice(0, 80).join("\n");
    const applied: { start: number; end: number; code: string[]; summary: string }[] = [];
    const regionErrors: string[] = [...outside.map((o) => `not repairable per method: ${o}`)];
    for (const s of spans.sort((a, b) => a.start - b.start)) {
      const snippet = curLines.slice(s.start - 1, s.end).join("\n");
      const build = (_ctx: string[], minimal: boolean) => `${minimal ? "" : `IMPORTS OF THE FILE (read-only):\n${imports || "(none)"}\n\n`}DECLARATIONS OF THE ORIGINAL FILE THAT MUST STAY: ${keep || "(none)"}

COMPILER ERRORS IN THIS SNIPPET (line numbers relative to the snippet):
${s.errors.map((e) => `line ${(e.line ?? s.start) - s.start + 1}: ${e.message}${detail(e.detail)}`).join("\n")}
${depBlock}
SNIPPET THAT DOES NOT COMPILE (lines ${s.start}-${s.end} of the refactored file; return the corrected snippet only, no class declaration):
\`\`\`${fence}
${snippet}
\`\`\``;
      const f = fit(build, repairSystem, snippet.length);
      if (!f) {
        regionErrors.push(`lines ${s.start}-${s.end}: snippet (${lastNeed}) exceeds ${model}'s usable context of ${profile?.maxUsableContext} tokens`);
        continue;
      }
      try {
        const parsed = await ask(repairSystem, f);
        const code = typeof parsed?.refactoredCode === "string" ? stripCodeFence(parsed.refactoredCode).replace(/\s+$/, "") : "";
        if (!code.trim()) throw new Error("response did not contain code");
        if (language !== "Python" && braceBalance(code) !== braceBalance(snippet)) throw new Error("unbalanced braces in the repaired snippet");
        applied.push({ start: s.start, end: s.end, code: code.split(/\r?\n/), summary: parsed.refactoringSummary || "" });
      } catch (err: any) {
        regionErrors.push(`lines ${s.start}-${s.end}: ${err.message}`);
      }
    }
    const extra = { refactorMode: "repair-method-regions", regionsAttempted: spans.length, regionsApplied: applied.length, regionErrors };
    if (!applied.length) return unchanged(`no method could be repaired (${regionErrors[0] ?? "no answer"})`, llm.label, llm.provider, extra);
    const out = [...curLines];
    for (const a of [...applied].sort((x, y) => y.start - x.start)) out.splice(a.start - 1, a.end - a.start + 1, ...a.code);
    return finish(
      { refactoredCode: out.join(curEol), refactoringSummary: applied.map((a) => `L${a.start}-${a.end}: ${a.summary}`).join("\n") },
      llm.label, llm.provider, extra
    );
  }

  // Whole file when it is short enough for the model to re-emit and fits its context; otherwise (or if the model
  // still runs out of tokens) only the methods containing the selected smells are sent and spliced back.
  const lines = String(sourceCode || "").split(/\r?\n/);
  let wholeFileReason = `file has ${lines.length} lines (> ${LLM_WHOLE_FILE_MAX_LINES}), too large to send whole`;
  if (lines.length <= LLM_WHOLE_FILE_MAX_LINES) {
    const whole = fit(wholePrompt, systemInstruction, String(sourceCode || "").length);
    if (whole) {
      try {
        return finish(await ask(systemInstruction, whole), llm.label, llm.provider, { refactorMode: "whole-file" });
      } catch (err: any) {
        if (!(err instanceof ContextLimitError)) return unchanged(err.message, llm.label, llm.provider, { refactorMode: "whole-file" });
        wholeFileReason = `whole file ran out of ${model}'s context (${err.message})`;
      }
    } else {
      wholeFileReason = `whole file (${lastNeed}) exceeds ${model}'s usable context of ${profile?.maxUsableContext} tokens`;
    }
    usage?.contextSkips.push(`${wholeFileReason}; method regions used instead`);
  }

  const { regions, classLevel } = methodRegions(sourceCode, language, selectedSmells, thresholds);
  const skippedSmells = classLevel.map((s: any) => ({ id: s.id, name: s.name, reason: `class-level smell; ${wholeFileReason}` }));
  const attempted = regions.slice(0, regionCap);
  regions.slice(regionCap).forEach((r) =>
    r.smells.forEach((s: any) => skippedSmells.push({ id: s.id, name: s.name, reason: `limit of ${regionCap} method regions per file reached` }))
  );
  const regionInfo = { refactorMode: "method-regions", regionsAttempted: attempted.length, skippedSmells };
  if (!attempted.length) {
    return unchanged(
      `no method-scoped smell to refactor (${classLevel.length} class-level smells need the whole file: ${wholeFileReason})`,
      llm.label, llm.provider, { ...regionInfo, regionsApplied: 0, regionErrors: [] }
    );
  }

  const eol = String(sourceCode).includes("\r\n") ? "\r\n" : "\n";
  const header = lines.filter((l) => /^\s*(import|package|from|using)\b/.test(l)).slice(0, 80).join("\n");
  const regionSystem = `You are an automated code refactoring assistant.
You receive ONE snippet (a method/function) cut out of a larger ${language} file. Refactor ONLY that snippet to remove
the listed code smells while preserving observable behaviour exactly (same signature, return values, side effects,
exceptions). You may add new private helper methods directly after the original method inside the snippet.
Keep annotations, comments and indentation style. Do not output class declarations, imports or any code outside the snippet.
Respond strictly as JSON with: "refactoredCode" (the complete replacement for the snippet, no placeholders),
"refactoringSummary" (string), "diffHighlights" ({smellFixed,beforeDesc,afterDesc}[]).` + levelRule;

  const applied: { region: (typeof attempted)[number]; code: string[]; parsed: any }[] = [];
  const regionErrors: string[] = [];
  for (const r of attempted) {
    const snippet = lines.slice(r.start - 1, r.end).join("\n");
    const regionPrompt = (ctxLines: string[], minimal: boolean) => `LANGUAGE: ${language}
OPTIMIZER: ${optimizerType}
FILE CONTEXT: snippet is lines ${r.start}-${r.end} of a ${lines.length}-line file.${minimal ? "" : ` Imports of the file (read-only):\n${header || "(none)"}`}

${graphBlock(ctxLines)}SMELLS TO FIX IN THIS SNIPPET:
${smellsJson(r.smells)}

SNIPPET (lines ${r.start}-${r.end}):
\`\`\`${String(language).toLowerCase()}
${snippet}
\`\`\``;
    const fitted = fit(regionPrompt, regionSystem, snippet.length);
    if (!fitted) {
      const msg = `lines ${r.start}-${r.end}: method of ${r.end - r.start + 1} lines (${lastNeed}) exceeds ${model}'s usable context of ${profile?.maxUsableContext} tokens`;
      regionErrors.push(msg);
      usage?.contextSkips.push(msg);
      continue;
    }
    try {
      const parsed = await ask(regionSystem, fitted);
      const code = typeof parsed?.refactoredCode === "string" ? stripCodeFence(parsed.refactoredCode).replace(/\s+$/, "") : "";
      if (!code.trim()) throw new Error("response did not contain refactored code");
      if (language !== "Python" && braceBalance(code) !== braceBalance(snippet)) {
        throw new Error("unbalanced braces in the returned snippet (rejected to keep the file compilable)");
      }
      applied.push({ region: r, code: code.split(/\r?\n/), parsed });
    } catch (err: any) {
      regionErrors.push(`lines ${r.start}-${r.end}: ${err.message}`);
    }
  }
  const extra = { ...regionInfo, regionsApplied: applied.length, regionErrors };
  if (!applied.length) {
    return unchanged(`all ${attempted.length} method regions failed (${regionErrors[0]})`, llm.label, llm.provider, extra);
  }
  const out = [...lines];
  for (const a of [...applied].sort((x, y) => y.region.start - x.region.start)) {
    out.splice(a.region.start - 1, a.region.end - a.region.start + 1, ...a.code);
  }
  return finish(
    {
      refactoredCode: out.join(eol),
      refactoringSummary: applied.map((a) => `L${a.region.start}-${a.region.end}: ${a.parsed.refactoringSummary || ""}`).join("\n"),
      stepByStepGuide: applied.map((a) => `Refactored lines ${a.region.start}-${a.region.end} (${a.region.smells.map((s: any) => s.name).join(", ")})`),
      diffHighlights: applied.flatMap((a) => (Array.isArray(a.parsed.diffHighlights) ? a.parsed.diffHighlights : [])),
    },
    llm.label, llm.provider, extra
  );
});

// Code model; override with OLLAMA_MODEL in .env
const DEFAULT_OLLAMA_MODEL = process.env.OLLAMA_MODEL || "qwen2.5-coder:7b";
const LLM_WHOLE_FILE_MAX_LINES = Number(process.env.LLM_WHOLE_FILE_MAX_LINES) || 300;
const LLM_MAX_REGIONS_PER_FILE = Number(process.env.LLM_MAX_REGIONS_PER_FILE) || Infinity;
// Ollama's default context (2k-4k tokens) silently truncates long prompts: num_ctx is sized per request and per model
// in server/ollamaModels.ts (OLLAMA_NUM_CTX is the upper cap there).
// Layers offloaded to the GPU (0 = CPU only, for GPUs whose Ollama backend crashes or lacks VRAM). Unset = Ollama decides.
const OLLAMA_NUM_GPU = process.env.OLLAMA_NUM_GPU === undefined || process.env.OLLAMA_NUM_GPU === "" ? undefined : Number(process.env.OLLAMA_NUM_GPU);

function parseJson(raw: string) {
  try {
    return JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
}

const stripCodeFence = (code: string) => code.replace(/^\s*```[\w-]*\s*\n/, "").replace(/\n\s*```\s*$/, "");

/** Net `{` minus `}` outside strings and comments. */
function braceBalance(code: string) {
  const stripped = code.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
  let b = 0;
  for (const ch of stripped) b += ch === "{" ? 1 : ch === "}" ? -1 : 0;
  return b;
}

/** Groups the selected smells by their innermost enclosing method/function (merging overlaps). */
function methodRegions(sourceCode: string, language: SupportedLanguage, selectedSmells: any[], thresholds?: any) {
  const lineCount = sourceCode.split(/\r?\n/).length;
  const methods = parseSourceCode(sourceCode, language, [], thresholds).graph.nodes.filter(
    (n) => (n.type === "Method" || n.type === "Function") && n.lineStart >= 1 && n.lineEnd >= n.lineStart && n.lineEnd <= lineCount
  );
  const classLevel: any[] = [];
  const located: { start: number; end: number; smell: any }[] = [];
  for (const s of selectedSmells) {
    const owner = s.nodeType === "Class" || s.nodeType === "Module"
      ? undefined
      : methods
          .filter((m) => m.lineStart <= s.lineStart && (s.lineEnd ?? s.lineStart) <= m.lineEnd)
          .sort((a, b) => a.lineEnd - a.lineStart - (b.lineEnd - b.lineStart))[0];
    if (owner) located.push({ start: owner.lineStart, end: owner.lineEnd, smell: s });
    else classLevel.push(s);
  }
  const regions: { start: number; end: number; smells: any[] }[] = [];
  for (const l of located.sort((a, b) => a.start - b.start)) {
    const last = regions[regions.length - 1];
    if (last && l.start <= last.end) {
      last.end = Math.max(last.end, l.end);
      last.smells.push(l.smell);
    } else regions.push({ start: l.start, end: l.end, smells: [l.smell] });
  }
  return { regions, classLevel };
}

/** The prompt or the answer did not fit the context window (detected from Ollama's own token counts). */
class ContextLimitError extends Error {}

interface LlmTokenUsage {
  model: string;
  trainedContext: number | null;
  maxUsableContext: number;
  calls: number;
  retries: number;
  promptTokens: number;
  outputTokens: number;
  maxPromptTokens: number;
  maxNumCtx: number;
  graphContextLinesDropped: number;
  contextSkips: string[];
}

/** Only the fields the model needs (pretty-printed full smell objects cost hundreds of tokens each). */
const smellsJson = (list: any[]) =>
  JSON.stringify(
    list.map((s) => ({
      name: s.name,
      rule: s.metrics?.ruleId,
      node: s.affectedNode,
      lines: s.lineEnd && s.lineEnd !== s.lineStart ? `${s.lineStart}-${s.lineEnd}` : s.lineStart,
      detail: String(s.description || "").slice(0, 240) || undefined,
    }))
  );

/**
 * POST /api/generate (stream: true) over node:http and collect the NDJSON stream: concatenated `response` text plus the
 * final chunk's counters (done_reason, prompt_eval_count, eval_count). Node's fetch aborts after 300 s without response
 * headers, and Ollama sends none until a CPU-bound prompt evaluation is finished; node:http has no such limit, so the
 * only limit is `timeoutMs`.
 */
function ollamaGenerate(baseUrl: string, body: unknown, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const u = new URL(`${baseUrl}/api/generate`);
    let settled = false;
    const settle = (err: Error | null, value?: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      err ? reject(err) : resolve(value);
    };
    const req = (u.protocol === "https:" ? https : http).request(
      { hostname: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: { "Content-Type": "application/json" } },
      (res) => {
        let buf = "";
        let response = "";
        let last: any = {};
        const take = (line: string) => {
          if (!line.trim()) return;
          const chunk = JSON.parse(line);
          if (chunk.error) throw new Error(chunk.error);
          response += chunk.response || "";
          if (chunk.done) last = chunk;
        };
        res.setEncoding("utf8");
        res.on("data", (d: string) => {
          buf += d;
          if (res.statusCode !== 200) return;
          try {
            let nl: number;
            while ((nl = buf.indexOf("\n")) >= 0) {
              take(buf.slice(0, nl));
              buf = buf.slice(nl + 1);
            }
          } catch (err: any) {
            settle(err);
            req.destroy();
          }
        });
        res.on("end", () => {
          if (res.statusCode !== 200) return settle(new Error(`Ollama returned HTTP ${res.statusCode}: ${buf.slice(0, 300)}`));
          try {
            take(buf);
            settle(null, { ...last, response });
          } catch (err: any) {
            settle(err);
          }
        });
        res.on("error", (err) => settle(err));
      }
    );
    const timer = setTimeout(() => {
      settle(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s (OLLAMA_TIMEOUT_MS)`));
      req.destroy();
    }, timeoutMs);
    req.on("error", (err) => settle(err));
    req.end(JSON.stringify(body));
  });
}

/** Transient model failures worth one retry at a higher temperature (Ollama's repeat guard, broken JSON). */
const RETRYABLE = /repeat limit|not valid JSON|did not contain/i;

/**
 * One LLM call returning the parsed JSON plus Ollama's token counts. Ollama calls request exactly `numCtx` tokens of
 * context and leave the rest of it for the answer (num_predict); a filled context or an answer cut at the limit throws
 * ContextLimitError (retried once with twice the context when the model allows it) instead of returning truncated code.
 */
async function callLlm(opts: {
  provider: "ollama" | "gemini" | CloudProvider;
  system: string;
  prompt: string;
  ollamaConfig: any;
  geminiModel: string;
  cloudModel?: string;
  numCtx?: number;
  promptTokens?: number;
  outputTokens?: number;
  maxUsableContext?: number;
  think?: boolean;
}): Promise<{ parsed: any; promptTokens?: number; outputTokens?: number; numCtx?: number; retries: number }> {
  if (opts.provider === "ollama") {
    const ollamaUrl = (opts.ollamaConfig.baseUrl || "http://localhost:11434").replace(/\/$/, "");
    const model = opts.ollamaConfig.model || DEFAULT_OLLAMA_MODEL;
    const text = `${opts.system}\n\n${opts.prompt}`;
    // Answer cap: 1.5 × the budgeted answer (doubled on the retry), not the whole power-of-two context bucket, so a
    // degenerate never-ending answer stops after the budget instead of filling thousands of tokens on CPU.
    let capped = false;
    const once = async (numCtx: number, temperature: number, retry: number) => {
      const room = Math.max(256, numCtx - (opts.promptTokens ?? 0));
      const numPredict = opts.outputTokens ? Math.max(256, Math.min(room, Math.ceil(opts.outputTokens * 1.5 * 2 ** retry))) : room;
      capped = numPredict < room;
      // Scales with the reserved tokens and this model's measured speed on this machine (OLLAMA_TIMEOUT_MS = minimum).
      const timeoutMs = timeoutFor(model, opts.promptTokens ?? 0, numPredict, Number(process.env.OLLAMA_TIMEOUT_MS) || 600_000);
      const data = await ollamaGenerate(
        ollamaUrl,
        {
          model,
          prompt: text,
          format: "json",
          stream: true,
          ...(opts.think === false ? { think: false } : {}),
          options: {
            temperature,
            ...(Number.isInteger(opts.ollamaConfig.seed) ? { seed: opts.ollamaConfig.seed } : {}),
            num_ctx: numCtx,
            num_predict: numPredict,
            ...(OLLAMA_NUM_GPU === undefined ? {} : { num_gpu: OLLAMA_NUM_GPU }),
          },
        },
        timeoutMs
      );
      recordTokenCount(model, text.length, data.prompt_eval_count);
      recordSpeed(model, data);
      if (data.prompt_eval_count >= numCtx) throw new ContextLimitError(`prompt of ${data.prompt_eval_count} tokens filled the ${numCtx}-token context`);
      if (data.done_reason === "length") throw new ContextLimitError(`answer cut at the token limit after ${data.eval_count} tokens (num_predict ${numPredict}, num_ctx ${numCtx})`);
      const parsed = parseJson(data.response || "");
      if (!parsed) throw new Error("LLM response was not valid JSON");
      return { parsed, promptTokens: data.prompt_eval_count as number, outputTokens: data.eval_count as number, numCtx };
    };
    let numCtx = opts.numCtx || opts.ollamaConfig.numCtx || 8192;
    let temperature = opts.ollamaConfig.temperature ?? 0.2;
    let retries = 0;
    for (;;) {
      try {
        return { ...(await once(numCtx, temperature, retries)), retries };
      } catch (err: any) {
        // Answer cut by the cap: retry with a doubled cap (same context if it still fits, else a doubled context) and a
        // higher temperature: with a fixed seed the same temperature would regenerate the identical (looping) answer.
        const capHit = err instanceof ContextLimitError && capped;
        const canGrow = err instanceof ContextLimitError && opts.maxUsableContext && numCtx * 2 <= opts.maxUsableContext;
        if (retries === 0 && (capHit || canGrow || RETRYABLE.test(err.message))) {
          retries++;
          if (capHit) {
            if (canGrow && (opts.promptTokens ?? 0) + (opts.outputTokens ?? 0) * 3 > numCtx) numCtx *= 2;
            temperature = Math.min(1, temperature + 0.3);
          } else if (canGrow) numCtx *= 2;
          else temperature = Math.min(1, temperature + 0.3);
          continue;
        }
        const msg = `Ollama ${model} failed (${err.message})`;
        throw err instanceof ContextLimitError ? new ContextLimitError(msg) : new Error(msg);
      }
    }
  }
  if (isCloudProvider(opts.provider)) {
    // Same sampling settings as the Ollama runs (temperature, seed where the API supports one); one retry at +0.3
    // temperature for broken JSON, as for Ollama. An answer cut at the output limit is reported, never used.
    let temperature = opts.ollamaConfig?.temperature ?? 0.2;
    let retries = 0;
    for (;;) {
      try {
        const r = await callCloudLlm({
          provider: opts.provider,
          model: opts.cloudModel!,
          system: opts.system,
          prompt: opts.prompt,
          temperature,
          seed: Number.isInteger(opts.ollamaConfig?.seed) ? opts.ollamaConfig.seed : undefined,
        });
        retries += r.retries;
        const parsed = parseJson(r.text);
        if (!parsed) throw new Error("LLM response was not valid JSON");
        return { parsed, promptTokens: r.promptTokens ?? undefined, outputTokens: r.outputTokens ?? undefined, retries };
      } catch (err: any) {
        if (retries === 0 && RETRYABLE.test(err.message)) {
          retries++;
          temperature = Math.min(1, temperature + 0.3);
          continue;
        }
        const msg = `${cloudLabel(opts.provider, opts.cloudModel!)} failed (${err.message})`;
        throw err instanceof CloudOutputLimitError ? new ContextLimitError(msg) : new Error(msg);
      }
    }
  }
  try {
    const response = await getGeminiClient()!.models.generateContent({
      model: opts.geminiModel,
      contents: opts.prompt,
      config: { systemInstruction: opts.system, responseMimeType: "application/json", temperature: 0.2 },
    });
    const parsed = parseJson(response.text || "");
    if (!parsed) throw new Error("LLM response was not valid JSON");
    return { parsed, retries: 0 };
  } catch (err: any) {
    throw new Error(`Gemini request failed (${err.message})`);
  }
}

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`MetaRefactor Server running on http://0.0.0.0:${PORT}`);
  });
  // Benchmarks, scans and Defects4J runs can take far longer than Node's 5-minute default request timeout.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.timeout = 0;
}

startServer();
