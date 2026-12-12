import { syncPaths, readJsonFile, writeJsonFile } from "./paths.ts";
import type { SyncPhase } from "./mirror.ts";

export type AssetMode = "sse" | "polling" | "unsupported";
export interface AssetSyncSummary {
  pending: number;
  pulled: number;
  pushed: number;
  skipped: number;
  conflicts: number;
  bytes: number;
}

export const EMPTY_ASSET_SUMMARY: AssetSyncSummary = Object.freeze({ pending: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, bytes: 0 });

export function normalizeAssetSummary(value: unknown): AssetSyncSummary {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...EMPTY_ASSET_SUMMARY };
  const candidate = value as Record<string, unknown>;
  const count = (key: string): number => typeof candidate[key] === "number" && Number.isFinite(candidate[key]) && candidate[key] >= 0 ? candidate[key] as number : 0;
  return { pending: count("pending"), pulled: count("pulled"), pushed: count("pushed"), skipped: count("skipped"), conflicts: count("conflicts"), bytes: count("bytes") };
}

export interface SyncSummary {
  ok: boolean;
  transportOk: boolean;
  needsAttention: boolean;
  cursor: number;
  warnings: string[];
  lastError: string | null;
  lastSyncAt: number | null;
  pending: number;
  pendingTotal: number;
  pendingProcessed: number;
  pulled: number;
  pushed: number;
  skipped: number;
  conflicts: number;
  halted: string | null;
  phase: SyncPhase;
  assets: AssetSyncSummary;
  assetMode: AssetMode;
  assetCursor: number;
  assetHeadSeq: number;
}

export interface LastResult extends SyncSummary {
  schemaVersion: 1;
  root: string;
  trigger: string;
  recordedAt: number;
}

export interface DaemonState {
  schemaVersion: 1;
  syncMode?: "sse" | "polling";
  sseState?: string;
  fallback?: "polling" | null;
  workerState?: "running" | "stopping";
  watcherState?: "active" | "degraded" | "disabled" | "closed";
  /** Build identity of the running sync service. */
  version?: string | null;
  buildHash?: string | null;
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
  pendingTotal?: number;
  pendingProcessed?: number;
  pulled?: number;
  pushed?: number;
  skipped?: number;
  conflicts: number;
  warnings: string[];
  transportOk?: boolean;
  needsAttention?: boolean;
  phase?: SyncPhase;
  assets?: AssetSyncSummary;
  assetMode?: AssetMode;
  assetCursor?: number;
  assetHeadSeq?: number;
}

function normalizeAssetFields<T extends { assets?: AssetSyncSummary; assetMode?: AssetMode; assetCursor?: number; assetHeadSeq?: number }>(value: T): T & Required<Pick<T, "assets" | "assetMode" | "assetCursor" | "assetHeadSeq">> {
  return {
    ...value,
    assets: normalizeAssetSummary(value.assets),
    assetMode: value.assetMode === "polling" || value.assetMode === "unsupported" ? value.assetMode : "sse",
    assetCursor: typeof value.assetCursor === "number" && Number.isSafeInteger(value.assetCursor) && value.assetCursor >= 0 ? value.assetCursor : 0,
    assetHeadSeq: typeof value.assetHeadSeq === "number" && Number.isSafeInteger(value.assetHeadSeq) && value.assetHeadSeq >= 0 ? value.assetHeadSeq : 0,
  };
}

export async function readLastResult(root: string, env: NodeJS.ProcessEnv = process.env): Promise<LastResult | null> {
  const value = await readJsonFile<LastResult>(syncPaths(root, env).result);
  if (!value || value.schemaVersion !== 1 || typeof value.recordedAt !== "number") return null;
  return normalizeAssetFields(value);
}

export async function writeLastResult(root: string, trigger: string, result: SyncSummary, env: NodeJS.ProcessEnv = process.env): Promise<LastResult> {
  const value: LastResult = {
    schemaVersion: 1,
    root,
    trigger,
    recordedAt: Date.now(),
    ok: result.ok,
    transportOk: result.transportOk,
    needsAttention: result.needsAttention,
    cursor: result.cursor,
    warnings: result.warnings.slice(-50),
    lastError: result.lastError,
    lastSyncAt: result.lastSyncAt,
    pending: result.pending,
    pendingTotal: result.pendingTotal,
    pendingProcessed: result.pendingProcessed,
    pulled: result.pulled,
    pushed: result.pushed,
    skipped: result.skipped,
    conflicts: result.conflicts,
    halted: result.halted,
    phase: result.phase,
    assets: normalizeAssetSummary(result.assets),
    assetMode: result.assetMode === "polling" || result.assetMode === "unsupported" ? result.assetMode : "sse",
    assetCursor: result.assetCursor,
    assetHeadSeq: result.assetHeadSeq,
  };
  await writeJsonFile(syncPaths(root, env).result, value);
  return value;
}

export async function readDaemonState(root: string, env: NodeJS.ProcessEnv = process.env): Promise<DaemonState | null> {
  const value = await readJsonFile<DaemonState>(syncPaths(root, env).daemon);
  if (!value || value.schemaVersion !== 1 || value.root !== root) return null;
  return normalizeAssetFields(value);
}

