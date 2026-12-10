import { codexSyncPaths, readJsonFile, writeJsonFile } from "./paths.ts";

export interface SyncSummary {
  ok: boolean;
  cursor: number;
  warnings: string[];
  lastError: string | null;
  lastSyncAt: number | null;
  pending: number;
  conflicts: number;
  halted: string | null;
}

export interface LastResult extends SyncSummary {
  schemaVersion: 1;
  root: string;
  trigger: string;
  recordedAt: number;
}

export interface DaemonState {
  schemaVersion: 1;
  manager?: "plugin";
  workerState?: "running" | "stopping";
  watcherState?: "active" | "degraded" | "disabled" | "closed";
  /** Identifies the plugin build that started this worker; absent on legacy workers. */
  workerFingerprint?: string | null;
  token: string;
  pid: number;
  /** Process start time; prevents a reused PID from being treated as the daemon. */
  pidStartedAt?: string | null;
  root: string;
  startedAt: number;
  heartbeatAt: number;
  bound: boolean;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastTrigger: string | null;
  lastError: string | null;
  halted: string | null;
  cursor: number;
  pending: number;
  conflicts: number;
  warnings: string[];
}

export async function readLastResult(root: string, env: NodeJS.ProcessEnv = process.env): Promise<LastResult | null> {
  const value = await readJsonFile<LastResult>(codexSyncPaths(root, env).result);
  if (!value || value.schemaVersion !== 1 || typeof value.recordedAt !== "number") return null;
  return value;
}

export async function writeLastResult(root: string, trigger: string, result: SyncSummary, env: NodeJS.ProcessEnv = process.env): Promise<LastResult> {
  const value: LastResult = {
    schemaVersion: 1,
    root,
    trigger,
    recordedAt: Date.now(),
    ok: result.ok,
    cursor: result.cursor,
    warnings: result.warnings.slice(-50),
    lastError: result.lastError,
    lastSyncAt: result.lastSyncAt,
    pending: result.pending,
    conflicts: result.conflicts,
    halted: result.halted,
  };
  await writeJsonFile(codexSyncPaths(root, env).result, value);
  return value;
}

export async function readDaemonState(root: string, env: NodeJS.ProcessEnv = process.env): Promise<DaemonState | null> {
  const value = await readJsonFile<DaemonState>(codexSyncPaths(root, env).daemon);
  if (!value || value.schemaVersion !== 1 || value.root !== root) return null;
  return value;
}

