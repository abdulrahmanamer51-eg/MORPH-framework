/*
 * Runs experiment configs one after another, unattended, after an experiment that is currently running.
 *   npx tsx scripts/run_queue.ts --after experiments/<running>.json experiments/<next1>.json [experiments/<next2>.json ...]
 * Waits until the running experiment's runner has exited, restarts the API server once (so a changed .env, e.g. new
 * API keys, is loaded; same SONAR_SCANNER_BIN / OPTIMIZER_WORKERS overrides as before), then runs each config with
 * scripts/run_experiments.ts (resumable). Log: logs_local/queue.log; each experiment logs to logs_local/<name>.log.
 */
import fs from 'fs';
import path from 'path';
import { spawn, spawnSync } from 'child_process';

const argv = process.argv.slice(2);
const ai = argv.indexOf('--after');
const after = ai >= 0 ? argv.splice(ai, 2)[1] : '';
const queue = argv;
// SonarScanner CLI used by the restarted API server (process env wins over .env); set SONAR_SCANNER_BIN before starting the queue.
const SCANNER = process.env.SONAR_SCANNER_BIN || 'sonar-scanner';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`[${new Date().toLocaleString('sv-SE')}] ${m}`);
/** Runs a PowerShell command (argument array: no shell quoting) and returns stdout; throws on failure. */
const ps = (cmd: string) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`powershell failed (${r.status}): ${(r.stderr || '').slice(0, 300)}`);
  return (r.stdout || '').trim();
};
/** Number of node processes whose command line matches; a failed check counts as "still running" (never as finished). */
const running = (pattern: string) => {
  try {
    const out = ps(`@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match '${pattern}' }).Count`);
    const n = Number(out);
    return !Number.isFinite(n) || n > 0;
  } catch (e: any) {
    log(`process check failed (${e.message}); treating the experiment as still running`);
    return true;
  }
};
const healthy = () => fetch('http://localhost:3000/api/health').then((r) => r.ok, () => false);

function runExperiment(cfg: string): Promise<number> {
  const name = path.basename(cfg, '.json');
  const out = fs.openSync(path.join('logs_local', `${name}.log`), 'a');
  const err = fs.openSync(path.join('logs_local', `${name}_err.log`), 'a');
  return new Promise((resolve) => {
    const p = spawn('npx.cmd', ['tsx', 'scripts/run_experiments.ts', cfg], { stdio: ['ignore', out, err], windowsHide: true, shell: true });
    p.on('close', (code) => resolve(code ?? 1));
  });
}

(async () => {
  if (argv.includes('--check')) {
    // Diagnostics only: is the --after experiment's runner detected as running?
    log(`${after}: ${running(`run_experiments.*${path.basename(after).replace(/\./g, '\\.')}`) ? 'running' : 'not running'}`);
    process.exit(0);
  }
  if (!queue.length) throw new Error('usage: run_queue.ts --after <running config> <config> [<config> ...]');
  log(`queue: ${queue.join(', ')}${after ? ` (after ${after})` : ''}`);
  if (after) {
    const pattern = `run_experiments.*${path.basename(after).replace(/\./g, '\\.')}`;
    // Two consecutive "not running" checks 1 minute apart (a runner restart must not look like the end).
    for (let i = 0, gone = 0; gone < 2; i++) {
      gone = running(pattern) ? 0 : gone + 1;
      if (i % 12 === 0 && !gone) log(`waiting for ${after} to finish...`);
      await sleep(gone ? 60_000 : 5 * 60_000);
    }
    log(`${after} finished (runner exited)`);
  }
  // Restart the API server so the current .env (API keys, model ids) is loaded.
  log('restarting the API server to load the current .env...');
  ps(`Get-CimInstance Win32_Process | Where-Object { ($_.Name -match 'node|cmd') -and ($_.CommandLine -match 'run dev|server\\.ts') -and ($_.CommandLine -notmatch 'run_experiments|run_queue|run_rq1') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  await sleep(3000);
  // windowsVerbatimArguments: Node would otherwise quote the /c string, cmd then kept the quotes inside
  // SONAR_SCANNER_BIN and every SonarQube after-scan failed ("The system cannot find the path specified", 2026-10-30).
  spawn('cmd', ['/d', '/s', '/c', `"set "SONAR_SCANNER_BIN=${SCANNER}" && set "OPTIMIZER_WORKERS=16" && npm run dev >> logs_local\\server.log 2>> logs_local\\server_err.log"`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  }).unref();
  for (let i = 0; !(await healthy()); i++) {
    if (i > 60) throw new Error('API server did not come up within 2 minutes');
    await sleep(2000);
  }
  log('API server up');
  // Never start experiments on a server whose measurement tools are broken.
  const t: any = await fetch('http://localhost:3000/api/tooling/status').then((r) => r.json());
  const sq: any = await fetch('http://localhost:3000/api/sonarqube/config').then((r) => r.json());
  const problems = [
    !t?.sonarScanner?.ok && `SonarScanner not runnable (${String(t?.sonarScanner?.output || '').slice(0, 120)})`,
    !t?.sonarServer?.ok && 'SonarQube server not reachable',
    sq?.tokenValid !== true && 'SonarQube token not valid',
    !t?.defects4j?.ok && 'Defects4J not reachable',
  ].filter(Boolean);
  if (problems.length) throw new Error(`tooling check failed, queue stopped before any experiment: ${problems.join('; ')}`);
  log('tooling check passed (SonarScanner, SonarQube token, Defects4J)');
  for (const cfg of queue) {
    log(`starting ${cfg}`);
    const code = await runExperiment(cfg);
    log(`${cfg} finished (exit ${code})`);
  }
  log('queue done');
  process.exit(0);
})().catch((e) => {
  log(`QUEUE FAILED: ${e?.stack || e}`);
  process.exit(1);
});
