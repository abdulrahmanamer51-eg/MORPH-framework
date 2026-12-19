import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface CommandResult {
  command: string;
  exitCode: number | null;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
  timedOut: boolean;
}

export interface PatchFile {
  path: string;
  content: string;
}

const tail = (s: string, n = 6000) => (s.length > n ? s.slice(-n) : s);

/** Runs a shell command. `redact` values are masked in the returned output. */
export function runCommand(
  command: string,
  opts: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    stdin?: string;
    redact?: string[];
    maxOutput?: number;
  } = {}
): Promise<CommandResult> {
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, shell: true });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, opts.timeoutMs ?? 20 * 60_000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    // wsl.exe writes UTF-16 messages; dropping NUL bytes keeps them readable.
    const mask = (s: string) => (opts.redact || []).filter(Boolean).reduce((acc, r) => acc.split(r).join('***'), s.replace(/\u0000/g, ''));
    const finish = (exitCode: number | null) => {
      clearTimeout(timer);
      resolve({
        command: mask(command),
        exitCode,
        durationMs: Date.now() - start,
        stdoutTail: mask(tail(out, opts.maxOutput)),
        stderrTail: mask(tail(err, opts.maxOutput)),
        timedOut,
      });
    };
    child.on('error', (e) => {
      err += String(e.message);
      finish(null);
    });
    child.on('close', (code) => finish(code));
    // A child that exits early (e.g. wsl.exe without WSL installed) makes stdin writes fail with EPIPE;
    // handle it here instead of letting the unhandled 'error' event crash the server.
    child.stdin.on('error', (e) => {
      err += `\n[stdin] ${e.message}`;
    });
    if (opts.stdin !== undefined) child.stdin.write(opts.stdin);
    child.stdin.end();
  });
}

export function safeJoin(root: string, rel: string): string {
  const target = path.resolve(root, rel.replace(/^[/\\]+/, ''));
  if (!target.startsWith(path.resolve(root) + path.sep)) {
    throw new Error(`Refusing to write outside the workspace: ${rel}`);
  }
  return target;
}

export function applyPatches(root: string, files: PatchFile[] = []): string[] {
  return files.map((f) => {
    const target = safeJoin(root, f.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.content, 'utf8');
    return f.path;
  });
}

export function githubCloneUrl(repoUrl: string, token?: string): string {
  const clean = repoUrl.trim().replace(/\.git$/, '').replace(/\/$/, '');
  const m = clean.match(/github\.com[/:]([^/]+)\/([^/]+)/) || clean.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) return clean;
  const auth = token ? `x-access-token:${encodeURIComponent(token)}@` : '';
  return `https://${auth}github.com/${m[1]}/${m[2]}.git`;
}

/**
 * Shallow-clones the repository into a fresh temp directory and applies optional file patches.
 * With `baseFiles` nothing is cloned: the workspace contains exactly those files (e.g. a Defects4J checkout's
 * sources), then `files` are applied on top.
 */
export async function prepareWorkspace(params: {
  repoUrl: string;
  branch?: string;
  githubToken?: string;
  files?: PatchFile[];
  baseFiles?: PatchFile[];
  label: string;
}): Promise<{ dir: string; clone: CommandResult; applied: string[]; cleanup: () => void }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `metarefactor-${params.label}-`));
  let clone: CommandResult;
  if (params.baseFiles?.length) {
    applyPatches(dir, params.baseFiles);
    clone = { command: `(no clone: ${params.baseFiles.length} supplied files)`, exitCode: 0, durationMs: 0, stdoutTail: '', stderrTail: '', timedOut: false };
  } else {
    const url = githubCloneUrl(params.repoUrl, params.githubToken);
    const branchArg = params.branch ? `--branch "${params.branch}"` : '';
    clone = await runCommand(`git clone --depth 1 ${branchArg} "${url}" "${dir}"`, {
      timeoutMs: 10 * 60_000,
      redact: [params.githubToken || ''],
    });
    if (clone.exitCode !== 0) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new Error(`git clone failed: ${clone.stderrTail}`);
    }
  }
  const applied = applyPatches(dir, params.files);
  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows may keep git pack files locked briefly; leftover temp dirs are harmless.
    }
  };
  return { dir, clone, applied, cleanup };
}
