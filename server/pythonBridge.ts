import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const SERVICE_DIR = path.join(process.cwd(), 'optimizer_service');

let warnedBadEnvBin = false;

export function resolvePythonBin(): string {
  const envBin = process.env.PYTHON_BIN;
  // Ignore a PYTHON_BIN that points at a folder / missing path (e.g. a Start Menu shortcut directory).
  if (envBin && (!path.isAbsolute(envBin) || fs.statSync(envBin, { throwIfNoEntry: false })?.isFile())) return envBin;
  if (envBin && !warnedBadEnvBin) {
    warnedBadEnvBin = true;
    console.warn(`[pythonBridge] Ignoring PYTHON_BIN="${envBin}" (not a Python executable); using .venv instead.`);
  }
  const candidates = [
    path.join(process.cwd(), '.venv', 'Scripts', 'python.exe'),
    path.join(process.cwd(), '.venv', 'bin', 'python'),
  ];
  return candidates.find((c) => fs.existsSync(c)) || (process.platform === 'win32' ? 'python' : 'python3');
}

export type OptimizerCommand = 'benchmark' | 'ablation' | 'optimize' | 'sensitivity' | 'tune' | 'calibrate' | 'experiment-stats' | 'readability' | 'health';

/** Finished runs are pickled here, so a timed-out / interrupted benchmark resumes instead of starting over. */
export const OPTIMIZER_CHECKPOINT_DIR = process.env.OPTIMIZER_CHECKPOINT_DIR || path.join(SERVICE_DIR, '.checkpoints');

/** Kills the Python process AND its multiprocessing workers (child.kill() alone leaves the workers running on Windows). */
function killTree(pid?: number) {
  if (!pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      process.kill(pid, 'SIGKILL');
    }
  }
}

/** Runs `python -m metarefactor_opt.cli <command>` with a JSON payload on stdin. */
export function runOptimizerService(
  command: OptimizerCommand,
  payload: unknown,
  // Benchmarks with Optuna MOTPE on hundreds of smells at 3000 evaluations take many hours per run.
  timeoutMs = Number(process.env.OPTIMIZER_TIMEOUT_MS) || 24 * 60 * 60_000
): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolvePythonBin(), ['-m', 'metarefactor_opt.cli', command], {
      cwd: SERVICE_DIR,
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONWARNINGS: 'ignore' },
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      killTree(child.pid);
      reject(new Error(
        `Optimizer service timed out after ${Math.round(timeoutMs / 1000)}s (OPTIMIZER_TIMEOUT_MS). ` +
          `Finished runs are kept in ${OPTIMIZER_CHECKPOINT_DIR}; re-running the same benchmark resumes from them.`
      ));
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => {
      stderr += d;
      // Progress lines from parallel.py, shown in the `npm run dev` terminal.
      String(d).split(/\r?\n/).filter((l) => l.startsWith('[progress]')).forEach((l) => console.log(`[optimizer ${command}] ${l}`));
    });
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
