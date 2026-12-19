import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const SERVICE_DIR = path.join(process.cwd(), 'optimizer_service');

export function resolvePythonBin(): string {
  if (process.env.PYTHON_BIN) return process.env.PYTHON_BIN;
  const candidates = [
    path.join(process.cwd(), '.venv', 'Scripts', 'python.exe'),
    path.join(process.cwd(), '.venv', 'bin', 'python'),
  ];
  return candidates.find((c) => fs.existsSync(c)) || (process.platform === 'win32' ? 'python' : 'python3');
}

export type OptimizerCommand = 'benchmark' | 'ablation' | 'optimize' | 'sensitivity' | 'tune' | 'health';

/** Runs `python -m metarefactor_opt.cli <command>` with a JSON payload on stdin. */
export function runOptimizerService(
  command: OptimizerCommand,
  payload: unknown,
  // Tuning + 30-run benchmarks with Optuna MOTPE at large budgets can take hours.
  timeoutMs = Number(process.env.OPTIMIZER_TIMEOUT_MS) || 4 * 60 * 60_000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolvePythonBin(), ['-m', 'metarefactor_opt.cli', command], {
      cwd: SERVICE_DIR,
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONWARNINGS: 'ignore' },
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Optimizer service timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Cannot start Python (${resolvePythonBin()}): ${err.message}. See AGENTS.md for setup.`));
    });
    // If Python exits early (missing venv / packages), writing the payload fails with EPIPE.
    // Without this handler Node treats it as an unhandled 'error' event and the whole server crashes.
    child.stdin.on('error', (err) => {
      stderr += `\n[stdin] ${err.message}`;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout);
        if (parsed && parsed.error) return reject(new Error(parsed.error));
        resolve(parsed);
      } catch {
        const hint = /No module named|ModuleNotFoundError|did not find executable|cannot find|not recognized/i.test(stderr)
          ? ' The Python environment is missing or incomplete on this computer: run "py -3.12 -m venv .venv" and ' +
            '".venv\\Scripts\\python -m pip install -r optimizer_service\\requirements.txt" in the project folder (see AGENTS.md).'
          : '';
        reject(new Error(
          `Optimizer service failed (python: ${resolvePythonBin()}, exit code ${code}).${hint} stderr: ${stderr.slice(-1500)}`
        ));
      }
    });
    if (command !== 'health') child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}
