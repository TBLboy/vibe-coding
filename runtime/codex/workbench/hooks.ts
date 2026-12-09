import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadBinding } from "../../workbench/binding.ts";
import { TeamMirror } from "../../workbench/mirror.ts";
import { detectHostInfo, registerSession, startDaemon, touchActivity, touchSession, touchUrgent, unregisterSession, type HostInfo } from "./control.ts";
import { resolveProjectRoot } from "./paths.ts";
import { writeLastResult, type SyncSummary } from "./status.ts";

export interface HookPayload {
  hook_event_name?: unknown;
  session_id?: unknown;
  cwd?: unknown;
  [key: string]: unknown;
}

export interface HookOptions {
  now?: number;
  /** Test-only explicit host facts. Production always resolves the real host from the process tree. */
  host?: HostInfo;
  env?: NodeJS.ProcessEnv;
  manageDaemon?: boolean;
  promptSyncBudgetMs?: number;
  mirror?: { sync(force?: boolean, signal?: AbortSignal, budgetMs?: number): Promise<SyncSummary> };
}

async function logHook(message: string): Promise<void> {
  const dir = process.env.PLUGIN_DATA;
  if (!dir) return;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await appendFile(join(dir, "workbench-hook.log"), `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
  } catch { /* Hooks are best-effort and must not break the host. */ }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveHost(options: HookOptions): HostInfo | null {
  return options.host ?? detectHostInfo();
}

const WRITE_TOOLS = new Set(["bash", "apply_patch"]);

export async function dispatchHook(payload: HookPayload, options: HookOptions = {}): Promise<void> {
  const event = text(payload.hook_event_name);
  const sessionId = text(payload.session_id);
  const cwd = text(payload.cwd) ?? process.cwd();
  if (!event || !sessionId) return;
  const env = options.env ?? process.env;
  const root = await resolveProjectRoot(cwd, true);
  if (!root) return;

  // SessionEnd is valid even for an unbound project; never leave a dead
  // session registration behind.
  if (event === "SessionEnd") {
    await unregisterSession(root, sessionId, env);
    return;
  }

  const host = resolveHost(options);
  if (!host) {
    await logHook(`host-not-found ${root} session=${sessionId}`);
    return;
  }
  if (!host.verified) {
    await logHook(`host-unverified ${root} session=${sessionId} pid=${host.pid}`);
    return;
  }
  const now = options.now ?? Date.now();
  const sessionInput = {
    sessionId,
    hostPid: host.pid,
    hostStartedAt: host.startedAt,
    hostCommand: host.command,
    hostVerified: host.verified,
    cwd,
    now,
  };

  // Register/repair the real session before checking binding. A project that
  // was opened before Workbench connection must already have a live session
  // record when connect starts the daemon.
  if (event === "SessionStart") await registerSession(root, sessionInput, env);
  else await touchSession(root, sessionInput, env);

  let binding;
  try { binding = await loadBinding(root, env); }
  catch (error) { await logHook(`binding-unreadable ${root}: ${String(error)}`); return; }
  if (!binding) return;

  if (event === "SessionStart") {
    if (options.manageDaemon !== false) {
      try { await startDaemon(root, { env }); }
      catch (error) { await logHook(`daemon-start-failed ${root}: ${String(error)}`); }
    }
    return;
  }
  if (event === "PostToolUse") {
    const tool = text(payload.tool_name)?.toLowerCase();
    if (!tool || !WRITE_TOOLS.has(tool)) return;
    await touchActivity(root, env);
    return;
  }
  if (event === "Stop") {
    await touchUrgent(root, env);
    return;
  }
  if (event === "UserPromptSubmit") {
    if (options.manageDaemon !== false) {
      try { await startDaemon(root, { env }); }
      catch (error) { await logHook(`daemon-start-failed ${root}: ${String(error)}`); }
    }
    const mirror = options.mirror ?? new TeamMirror(root, { budgetMs: options.promptSyncBudgetMs ?? 1200 });
    try {
      const result = await mirror.sync(false, undefined, options.promptSyncBudgetMs ?? 1200);
      if (result.lastError !== "sync busy") await writeLastResult(root, "prompt", result, env);
    } catch (error) {
      await logHook(`prompt-sync-failed ${root}: ${String(error)}`);
    }
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export async function main(): Promise<void> {
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) as HookPayload : {};
    await dispatchHook(payload);
  } catch (error) {
    await logHook(`hook-failed: ${String(error)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
