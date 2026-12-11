// Machine-local generation identifier, shared by process locks and sync-service state.
import { execFileSync } from "node:child_process";

// `ps` formats start times and dates in the caller's locale. A service started by
// launchd has no locale while the CLI inherits the shell's, so both must force one.
const NEUTRAL_LOCALE: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C", LANG: "C", LC_MESSAGES: "C" };

function output(bin: string, args: string[]): string {
  return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000, windowsHide: true, env: NEUTRAL_LOCALE }).trim();
}

export interface ProcessInfo { pid: number; ppid: number; executable: string; startedAt: string }

function windowsProcess(pid: number): ProcessInfo | null {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  // Only a validated numeric PID is interpolated. Do not collect command lines.
  const query = `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { [pscustomobject]@{pid=$p.ProcessId;ppid=$p.ParentProcessId;executable=$p.Name;startedAt=$p.CreationDate.ToUniversalTime().Ticks.ToString()} | ConvertTo-Json -Compress }`;
  try {
    const p = JSON.parse(output("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query]));
    return p.pid === pid && Number.isSafeInteger(p.ppid) && typeof p.executable === "string" &&
      typeof p.startedAt === "string" && /^\d+$/.test(p.startedAt) ? p : null;
  } catch { return null; }
}

export function processStartIdentity(pid: number): string | null {
  if (process.platform === "win32") return windowsProcess(pid)?.startedAt ?? null;
  try { return output("ps", ["-o", "lstart=", "-p", String(pid)]) || null; }
  catch { return null; }
}

export function processInfo(pid: number): ProcessInfo | null {
  if (process.platform === "win32") return windowsProcess(pid);
  try {
    const row = output("ps", ["-o", "ppid=,lstart=,comm=", "-p", String(pid)]);
    const m = row.match(/^(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/u);
    return m ? { pid, ppid: Number(m[1]), startedAt: m[2], executable: m[3] } : null;
  } catch { return null; }
}
