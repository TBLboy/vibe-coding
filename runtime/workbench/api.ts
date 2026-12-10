import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { VibeCliError, errorMessage } from "../errors.ts";
import { clearDeviceBinding, loadDeviceBinding, migrateExplicitLegacyState, migrateLegacyState, stateDir, withStateLock } from "./device-state.ts";
import { loadBinding, connectWorkspace, type ConnectResult } from "./binding.ts";
import { TeamMirror } from "./mirror.ts";
import { TeamError } from "./client.ts";
import { listConflicts } from "./conflicts.ts";
import { boundStateDir } from "./device-state.ts";
import { daemonStatus, ensureWorker, stopDaemon } from "./control.ts";
import { beginDisconnect, clearDisconnect, endDisconnect, resolveProjectRoot } from "./paths.ts";
import { readLastResult, writeLastResult, type SyncSummary } from "./status.ts";

const RESOLUTIONS = ["keep_remote", "keep_local", "merged", "accept_delete", "keep_modified"] as const;
type Resolution = (typeof RESOLUTIONS)[number];

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function canonicalRoot(value: unknown): Promise<string> {
  if (typeof value !== "string" || !value.trim()) throw new VibeCliError("INVALID_INPUT", "workspaceRoot is required");
  let root: string;
  try { root = await realpath(value); if (!(await stat(root)).isDirectory()) throw new Error("not directory"); }
  catch { throw new VibeCliError("PROJECT_NOT_FOUND", "workspaceRoot does not exist"); }
  const memoryRoot = await resolveProjectRoot(root, true);
  if (memoryRoot) {
    await migrateExplicitLegacyState(memoryRoot);
    return memoryRoot;
  }
  await migrateExplicitLegacyState(root);
  return root;
}

function asSummary(value: Awaited<ReturnType<TeamMirror["sync"]>>): SyncSummary {
  return {
    ok: value.ok,
    cursor: value.cursor,
    warnings: value.warnings,
    lastError: value.lastError,
    lastSyncAt: value.lastSyncAt,
    pending: value.pending,
    conflicts: value.conflicts,
    halted: value.halted,
  };
}

async function mapResult(root: string, trigger: string, result: Awaited<ReturnType<TeamMirror["sync"]>>): Promise<SyncSummary> {
  const summary = asSummary(result);
  await writeLastResult(root, trigger, summary);
  return summary;
}

async function retryStateLock<T>(dir: string, work: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < 30; attempt++) {
    try { return await withStateLock(dir, work); }
    catch (error) {
      last = error;
      if (!(error instanceof Error) || !/sync busy/iu.test(error.message)) throw error;
      await sleep(100);
    }
  }
  throw last instanceof Error ? last : new Error("sync busy");
}

function conflictSummary(value: Awaited<ReturnType<typeof listConflicts>>): Array<{ path: string; kind: string; createdAt: string }> {
  return value.map(({ path, kind, createdAt }) => ({ path, kind, createdAt }));
}

async function statusOperation(workspaceRoot: unknown) {
  const root = await canonicalRoot(workspaceRoot);
  const binding = await loadBinding(root);
  if (!binding) return { bound: false, root, daemon: await daemonStatus(root) };
  // A bound project with an enabled plugin self-heals its background worker
  // whenever Vibe is invoked.
  try { await ensureWorker(root); } catch { /* status remains readable */ }
  const mirror = new TeamMirror(root);
  let inspected: Awaited<ReturnType<TeamMirror["inspect"]>> | null = null;
  let busy = false;
  try { inspected = await mirror.inspect(); }
  catch (error) { if (error instanceof Error && /sync busy/iu.test(error.message)) busy = true; else throw error; }
  const last = await readLastResult(root);
  let conflicts: Array<{ path: string; kind: string; createdAt: string }> = [];
  try { conflicts = conflictSummary(await listConflicts(await boundStateDir(root))); } catch { /* state is best-effort read-only */ }
  return {
    bound: true,
    root,
    workspaceId: binding.workspaceId,
    workspaceType: binding.workspaceType,
    serverUrl: binding.serverUrl,
    busy,
    ...(inspected ?? {}),
    lastResult: last,
    conflictList: conflicts,
    daemon: await daemonStatus(root),
  };
}

function assertSecureServerUrl(value: string): void {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new VibeCliError("INVALID_INPUT", "serverUrl is invalid"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new VibeCliError("INVALID_INPUT", "serverUrl must use HTTP or HTTPS");
  if (url.protocol === "http:" && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) {
    throw new VibeCliError("INSECURE_URL", "Public Workbench connections require verified HTTPS");
  }
}

async function connectOperation(input: Record<string, unknown>) {
  const root = await canonicalRoot(input.workspaceRoot);
  const existing = await loadBinding(root);
  const serverUrl = typeof input.serverUrl === "string"
    ? input.serverUrl
    : existing?.serverUrl ?? process.env.WORKBENCH_URL;
  const key = typeof input.key === "string" ? input.key : process.env.WORKBENCH_KEY;
  if (!serverUrl) throw new VibeCliError("CONNECT_REQUIRES_URL", "A Workbench serverUrl is required for the first connection");
  assertSecureServerUrl(serverUrl);
  if (!key) throw new VibeCliError("CONNECT_REQUIRES_KEY", "A Workbench Key is required");
  let result: ConnectResult;
  try { result = await connectWorkspace(root, { serverUrl, key }); }
  catch (error) { throw mapTeamError(error); }
  if (result.status === "bound_to_other") return result;
  const mirror = new TeamMirror(root, { budgetMs: 10_000 });
  const sync = await mapResult(root, "connect", await mirror.sync(true, undefined, 10_000));
  // A stale disconnect marker must not block a new explicit connection.
  await clearDisconnect(root);
  await ensureWorker(root);
  return { ...result, sync };
}

async function syncOperation(input: Record<string, unknown>) {
  const root = await canonicalRoot(input.workspaceRoot);
  if (!await loadBinding(root)) throw new VibeCliError("NOT_BOUND", "This project is not bound to a Workbench workspace", 3);
  const result = await new TeamMirror(root, { budgetMs: 10_000 }).sync(true, undefined, 10_000);
  try { await ensureWorker(root); } catch { /* manual sync result remains authoritative */ }
  return { root, sync: await mapResult(root, "manual", result) };
}

async function conflictsOperation(input: Record<string, unknown>) {
  const root = await canonicalRoot(input.workspaceRoot);
  if (!await loadBinding(root)) throw new VibeCliError("NOT_BOUND", "This project is not bound to a Workbench workspace", 3);
  const state = await boundStateDir(root);
  return { root, conflicts: conflictSummary(await listConflicts(state)) };
}

async function resolveOperation(input: Record<string, unknown>) {
  const root = await canonicalRoot(input.workspaceRoot);
  if (!await loadBinding(root)) throw new VibeCliError("NOT_BOUND", "This project is not bound to a Workbench workspace", 3);
  if (typeof input.path !== "string" || !input.path.trim()) throw new VibeCliError("INVALID_INPUT", "path is required");
  if (!RESOLUTIONS.includes(input.resolution as Resolution)) throw new VibeCliError("INVALID_INPUT", `resolution must be one of ${RESOLUTIONS.join(", ")}`);
  if (input.resolution === "merged" && typeof input.content !== "string") throw new VibeCliError("INVALID_INPUT", "merged resolution requires content");
  const result = await new TeamMirror(root, { budgetMs: 5_000 }).resolveConflict(
    input.path,
    input.resolution as Resolution,
    typeof input.content === "string" ? input.content : undefined,
  );
  return { root, result };
}

async function disconnectOperation(input: Record<string, unknown>) {
  const root = await canonicalRoot(input.workspaceRoot);
  const dir = stateDir(root);
  // The marker closes the restart window between stopping the daemon and
  // clearing credentials: startDaemon and the daemon loop both fail closed.
  const marker = await beginDisconnect(root);
  let stopped = false;
  let revoked = false;
  try {
    stopped = await stopDaemon(root, { timeoutMs: 8_000, killTimeoutMs: 2_000, waitForStartMs: 500 });
    await retryStateLock(dir, async () => {
      await migrateLegacyState(dir, await loadDeviceBinding(dir));
      await clearDeviceBinding(dir);
    });
    revoked = true;
    if (!stopped) {
      throw new VibeCliError("DISCONNECT_INCOMPLETE", "Workbench credentials were cleared, but the sync daemon did not stop", 2);
    }
    return { root, bound: false, status: "disconnected" };
  } finally {
    if (stopped && revoked) await endDisconnect(root, marker);
  }
}

function mapTeamError(error: unknown): VibeCliError {
  if (error instanceof VibeCliError) return error;
  if (error instanceof TeamError) {
    return new VibeCliError(error.code, error.code, error.status === 401 || error.status === 403 ? 3 : 2);
  }
  return new VibeCliError("WORKBENCH_FAILED", errorMessage(error), 2);
}

export async function workbenchOperation(action: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    switch (action) {
      case "connect": return await connectOperation(input) as Record<string, unknown>;
      case "status": return await statusOperation(input.workspaceRoot) as Record<string, unknown>;
      case "sync": return await syncOperation(input) as Record<string, unknown>;
      case "conflicts": return await conflictsOperation(input) as Record<string, unknown>;
      case "resolve": return await resolveOperation(input) as Record<string, unknown>;
      case "disconnect": return await disconnectOperation(input) as Record<string, unknown>;
      default: throw new VibeCliError("INVALID_INPUT", `Unsupported Workbench operation: ${action}`);
    }
  } catch (error) {
    throw mapTeamError(error);
  }
}

export function workbenchHelp(): string {
  return [
    "Workbench operations: connect, status, sync, conflicts, resolve, disconnect",
    "Usage: vibe.mjs workbench <operation> --input <json-file>",
    "Environment: WORKBENCH_URL, WORKBENCH_KEY, VIBE_WORKBENCH_SYNC_INTERVAL_MS,",
    "VIBE_WORKBENCH_DEBOUNCE_MS, VIBE_WORKBENCH_PROMPT_SYNC_BUDGET_MS,",
    "VIBE_WORKBENCH_DISABLE_DAEMON=1 (diagnostics), VIBE_WORKBENCH_CODEX_BIN (default codex).",
    "Never place a Key in .vibe/, a Task, source, logs, or terminal output.",
  ].join("\n");
}

