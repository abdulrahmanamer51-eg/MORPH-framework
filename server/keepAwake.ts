/**
 * Keeps Windows from sleeping while long jobs run (LLM calls, optimizer, Defects4J, SonarQube). A sleep attempt during
 * a run aborts it, and with Docker/Hyper-V active it has crashed this machine (bugcheck 0x9F DRIVER_POWER_STATE_FAILURE).
 * A helper PowerShell process holds ES_SYSTEM_REQUIRED (the display may still turn off) while at least one long request
 * is active, and for GRACE_MS afterwards so the gaps between the pipeline's requests stay covered.
 */
import { spawn, ChildProcess } from 'child_process';

const GRACE_MS = Number(process.env.KEEP_AWAKE_GRACE_MS) || 10 * 60_000;
const SCRIPT = [
  "Add-Type -Namespace Win32 -Name Power -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'",
  '[Win32.Power]::SetThreadExecutionState([uint32]2147483649) | Out-Null', // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
  'while ($true) { Start-Sleep -Seconds 60 }',
].join('; ');

let helper: ChildProcess | null = null;
let active = 0;
let releaseTimer: NodeJS.Timeout | null = null;

function start() {
  if (helper || process.platform !== 'win32' || process.env.KEEP_AWAKE === '0') return;
  helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { stdio: 'ignore', windowsHide: true });
  helper.on('exit', () => (helper = null));
  console.log('[keep-awake] system sleep blocked while long jobs run');
}

function stop() {
  if (!helper) return;
  helper.kill();
  helper = null;
  console.log('[keep-awake] released (no long job for 10 min)');
}

export function acquireKeepAwake(): () => void {
  active++;
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = null;
  start();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active = Math.max(0, active - 1);
    if (!active) releaseTimer = setTimeout(stop, GRACE_MS);
  };
}

process.on('exit', stop);
