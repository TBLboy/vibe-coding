import { spawn } from "node:child_process";
import { watch, type FSWatcher } from "node:fs";
import { appendFile, lstat, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadCredentials } from "./binding.ts";
import { pluginEnabled, stopDaemon, workerFingerprint } from "./control.ts";
import { codexStateRoot } from "./device-state.ts";
import { createFileWatcher, type WorkerFileWatcher } from "./file-watcher.ts";
import { TeamMirror } from "./mirror.ts";
import { acquireOwnerLock, ownerAlive, readOwner, releaseOwnerLock } from "./owner-lock.ts";
import { codexSyncPaths, disconnectRequested, ensurePrivateDir, envInt, readJsonFile, removeFile, writeJsonFile } from "./paths.ts";
import { processStartIdentity } from "./process-identity.ts";
import { ensureClientId, loadRegistry, registryPath, type RegistryEntry } from "./registry.ts";
import { resolveSyncdScriptPath } from "./service.ts";
import { WorkspaceSseClient, type SseEvent, type SseStatus } from "./sse.ts";
import type { DaemonState, SyncSummary } from "./status.ts";

export interface SyncdPaths {
  dir: string;
  lock: string;
  state: string;
  log: string;
}

export interface SyncdWorkspaceStatus {
  root: string;
  workspaceId: string;
  workspaceType: string;
  serverUrl: string;
  syncMode: "sse" | "polling";
  sseState: SseStatus;
  fallback: "polling" | null;
  watcherState: "active" | "degraded" | "disabled" | "closed";
  cursor: number;
  pending: number;
  pendingTotal: number;
  pendingProcessed: number;
  pulled: number;
  pushed: number;
  skipped: number;
  conflicts: number;
  transportOk: boolean;
  needsAttention: boolean;
  phase: "idle" | "pull" | "push" | "resolve" | "complete";
  lastTrigger: string | null;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  halted: string | null;
  warnings: string[];
}

export interface SyncdState {
  schemaVersion: 1;
  pid: number;
  pidStartedAt: string | null;
  token: string;
  fingerprint: string | null;
  clientId: string;
  managedBy: string | null;
  state: "running" | "stopping";
  startedAt: number;
  heartbeatAt: number;
  workspaces: Record<string, SyncdWorkspaceStatus>;
}

export interface SyncdOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  tickMs?: number;
  pollIntervalMs?: number;
  reconcileIntervalMs?: number;
  debounceMs?: number;
  syncBudgetMs?: number;
  maxTicks?: number;
  isPluginEnabled?: () => Promise<boolean>;
  createMirror?: (root: string, clientId: string) => { sync(force?: boolean, signal?: AbortSignal, budgetMs?: number): Promise<SyncSummary> };
  enableWatchers?: boolean;
  enableSse?: boolean;
  fetchImpl?: typeof fetch;
  onStop?: () => void;
}

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const PLUGIN_CHECK_INTERVAL_MS = 5_000;
const REGISTRY_RECHECK_INTERVAL_MS = 5_000;
const WATCHER_RECHECK_INTERVAL_MS = 5_000;
const HEARTBEAT_WRITE_INTERVAL_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 10_000;
const DEFAULT_RECONCILE_INTERVAL_MS = 300_000;
const DEFAULT_DEBOUNCE_MS = 2_000;
const REMOTE_COALESCE_MS = 150;
const LOG_ROTATE_BYTES = 2 * 1024 * 1024;
const BUSY_RETRY_DELAYS_MS = [200, 500, 1_000];

export function syncdPaths(env: NodeJS.ProcessEnv = process.env): SyncdPaths {
  const dir = join(codexStateRoot(env), "syncd");
  return {
    dir,
    lock: join(dir, "syncd.lock"),
    state: join(dir, "syncd.json"),
    log: join(dir, "syncd.log"),
  };
}

async function appendSyncdLog(env: NodeJS.ProcessEnv, line: string): Promise<void> {
  try {
    const paths = syncdPaths(env);
    await ensurePrivateDir(paths.dir);
    await appendFile(paths.log, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch { /* logging must never crash syncd */ }
}

async function rotateSyncdLogIfNeeded(env: NodeJS.ProcessEnv, limitBytes = LOG_ROTATE_BYTES): Promise<void> {
  const path = syncdPaths(env).log;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size < limitBytes) return;
    const rotated = `${path}.1`;
    await rm(rotated, { force: true });
    await rename(path, rotated);
  } catch { /* ignore */ }
}

export async function readSyncdState(env: NodeJS.ProcessEnv = process.env): Promise<SyncdState | null> {
  const state = await readJsonFile<SyncdState>(syncdPaths(env).state).catch(() => null);
  if (!state || state.schemaVersion !== 1 || typeof state.pid !== "number") return null;
  return state;
}

export function syncdProcessAlive(pid: number, pidStartedAt?: string | null): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  return ownerAlive({ pid, token: "check", startedAt: 0, pidStartedAt: pidStartedAt ?? null });
}

class WorkspaceChannel {
  readonly entry: RegistryEntry;
  private readonly env: NodeJS.ProcessEnv;
  private readonly clientId: string;
  private readonly nowFn: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly pollIntervalMs: number;
  private readonly reconcileIntervalMs: number;
  private readonly debounceMs: number;
  private readonly syncBudgetMs: number;
  private readonly enableSse: boolean;
  private readonly fetchImpl?: typeof fetch;
  private readonly mirror: { sync(force?: boolean, signal?: AbortSignal, budgetMs?: number): Promise<SyncSummary> };
  private readonly daemonMeta: { pid: number; pidStartedAt: string | null; token: string; fingerprint: string | null; startedAt: number };
  private watcher: WorkerFileWatcher | null = null;
  private sse: WorkspaceSseClient | null = null;
  private sseStarted = false;
  private sseState: SseStatus = "idle";
  private syncMode: "sse" | "polling" = "sse";
  private fallback: "polling" | null = null;
  private startupPending = true;
  private retryPending = false;
  private dirtyAt: number | null = null;
  private remotePendingAt: number | null = null;
  private lastReconcileAt: number;
  private lastWatcherCheckAt: number;
  private lastStateBody = "";
  private lastStatePublishedAt = 0;
  private syncing = false;
  private currentAbort: AbortController | null = null;
  private closed = false;
  private status: SyncdWorkspaceStatus;

  constructor(input: {
    entry: RegistryEntry;
    env: NodeJS.ProcessEnv;
    clientId: string;
    nowFn: () => number;
    sleep: (ms: number) => Promise<void>;
    pollIntervalMs: number;
    reconcileIntervalMs: number;
    debounceMs: number;
    syncBudgetMs: number;
    enableWatchers: boolean;
    enableSse: boolean;
    fetchImpl?: typeof fetch;
    createMirror?: SyncdOptions["createMirror"];
    daemonMeta: { pid: number; pidStartedAt: string | null; token: string; fingerprint: string | null; startedAt: number };
  }) {
    this.entry = input.entry;
    this.env = input.env;
    this.clientId = input.clientId;
    this.nowFn = input.nowFn;
    this.sleep = input.sleep;
    this.pollIntervalMs = input.pollIntervalMs;
    this.reconcileIntervalMs = input.reconcileIntervalMs;
    this.debounceMs = input.debounceMs;
    this.syncBudgetMs = input.syncBudgetMs;
    this.enableSse = input.enableSse;
    this.fetchImpl = input.fetchImpl;
    this.daemonMeta = input.daemonMeta;
    this.lastReconcileAt = input.nowFn();
    this.lastWatcherCheckAt = input.nowFn();
    this.mirror = input.createMirror
      ? input.createMirror(input.entry.root, input.clientId)
      : new TeamMirror(input.entry.root, { budgetMs: input.syncBudgetMs, clientId: input.clientId });
    if (!this.enableSse) {
      this.syncMode = "polling";
      this.fallback = "polling";
      this.sseState = "closed";
    }
    if (input.enableWatchers) {
      this.watcher = createFileWatcher({
        root: input.entry.root,
        onChange: (at) => {
          this.dirtyAt = Math.max(this.dirtyAt ?? 0, at ?? this.nowFn());
        },
        onError: (error) => {
          void appendSyncdLog(this.env, `watcher-degraded root=${this.entry.root} err=${String(error)}`);
        },
      });
      this.watcher.start();
    }
    this.status = {
      root: input.entry.root,
      workspaceId: input.entry.workspaceId,
      workspaceType: input.entry.workspaceType,
      serverUrl: input.entry.serverUrl,
      syncMode: this.syncMode,
      sseState: this.sseState,
      fallback: this.fallback,
      watcherState: this.watcher?.state ?? "disabled",
      cursor: 0,
      pending: 0,
      pendingTotal: 0,
      pendingProcessed: 0,
      pulled: 0,
      pushed: 0,
      skipped: 0,
      conflicts: 0,
      transportOk: true,
      needsAttention: false,
      phase: "idle",
      lastTrigger: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastError: null,
      halted: null,
      warnings: [],
    };
  }

  snapshot(): SyncdWorkspaceStatus {
    this.status.watcherState = this.watcher?.state ?? "disabled";
    this.status.syncMode = this.syncMode;
    this.status.sseState = this.sseState;
    this.status.fallback = this.fallback;
    return { ...this.status, warnings: [...this.status.warnings] };
  }

  async ensureSseStarted(): Promise<void> {
    if (!this.enableSse || this.sseStarted || this.closed) return;
    this.sseStarted = true;
    try {
      const creds = await loadCredentials(this.entry.root, this.env);
      this.sse = new WorkspaceSseClient({
        serverUrl: creds.serverUrl,
        workspaceId: creds.workspaceId,
        token: creds.key,
        getCursor: () => this.status.cursor,
        fetchImpl: this.fetchImpl,
        onEvent: (evt) => this.handleSseEvent(evt),
        onStatus: (state, detail) => this.handleSseStatus(state, detail),
      });
      this.sse.start();
    } catch (error) {
      this.sseStarted = false;
      this.status.lastError = error instanceof Error ? error.message : "credentials_missing";
    }
  }

  private handleSseStatus(state: SseStatus, detail?: string): void {
    this.sseState = state;
    if (state === "unsupported") {
      this.syncMode = "polling";
      this.fallback = "polling";
      void appendSyncdLog(this.env, `sse-fallback-polling root=${this.entry.root} detail=${detail ?? "unsupported"}`);
    } else if (state === "connected") {
      this.syncMode = "sse";
      this.fallback = null;
      void appendSyncdLog(this.env, `sse-connected root=${this.entry.root}`);
    } else if (state === "halted") {
      this.status.halted = detail ?? "halted";
      void appendSyncdLog(this.env, `sse-halted root=${this.entry.root} detail=${detail ?? "halted"}`);
    } else if (state === "reconnecting") {
      void appendSyncdLog(this.env, `sse-reconnecting root=${this.entry.root} detail=${detail ?? "unknown"}`);
    }
  }

  private handleSseEvent(event: SseEvent): void {
    if (this.closed) return;
    if (event.type === "ready") {
      if (event.headSeq > this.status.cursor || event.resetRequired) {
        this.remotePendingAt = this.remotePendingAt ?? this.nowFn();
      }
      return;
    }
    if (event.type === "change") {
      // Anti-loopback: ignore echoes from our own device clientId.
      if (event.originClientId && event.originClientId === this.clientId) {
        return;
      }
      if (event.seq > this.status.cursor) {
        this.remotePendingAt = this.remotePendingAt ?? this.nowFn();
      }
      return;
    }
    if (event.type === "archived") {
      this.status.halted = "workspace_archived";
    }
  }

  async tick(now: number): Promise<void> {
    if (this.closed || this.syncing) return;
    if (await disconnectRequested(this.entry.root, this.env)) {
      this.close();
      return;
    }
    if (this.watcher?.recheck && now - this.lastWatcherCheckAt >= WATCHER_RECHECK_INTERVAL_MS) {
      this.lastWatcherCheckAt = now;
      try { this.watcher.recheck(); } catch { /* ignore */ }
    }

    let trigger: string | null = null;
    if (this.startupPending) {
      trigger = "startup";
    } else if (this.retryPending) {
      trigger = "retry";
      this.retryPending = false;
    } else if (this.dirtyAt !== null && now - this.dirtyAt >= this.debounceMs) {
      trigger = "file-change";
      this.dirtyAt = null;
    } else if (this.remotePendingAt !== null && now - this.remotePendingAt >= REMOTE_COALESCE_MS) {
      trigger = "sse-change";
      this.remotePendingAt = null;
    } else {
      const effectiveInterval = this.syncMode === "sse" && this.sseState === "connected"
        ? this.reconcileIntervalMs
        : this.pollIntervalMs;
      if (effectiveInterval > 0 && now - this.lastReconcileAt >= effectiveInterval) {
        trigger = this.syncMode === "sse" && this.sseState === "connected" ? "reconcile" : "periodic";
        this.lastReconcileAt = now;
      }
    }

    if (trigger) {
      await this.runSync(trigger, now);
      await this.ensureSseStarted();
    }
    await this.publishProjectDaemonState(now);
  }

  private async runSync(trigger: string, startedAt: number): Promise<void> {
    this.syncing = true;
    this.startupPending = false;
    this.status.lastTrigger = trigger;
    this.status.lastAttemptAt = startedAt;
    try {
      let result: SyncSummary | null = null;
      for (let attempt = 0; !this.closed; attempt++) {
        this.currentAbort = new AbortController();
        result = await this.mirror.sync(false, this.currentAbort.signal, this.syncBudgetMs);
        this.currentAbort = null;
        if (result.lastError !== "sync busy" || attempt >= BUSY_RETRY_DELAYS_MS.length) break;
        await this.sleep(BUSY_RETRY_DELAYS_MS[attempt]!);
      }
      if (!result) return;
      const completedAt = this.nowFn();
      this.status.cursor = result.cursor;
      this.status.pending = result.pending;
      this.status.pendingTotal = result.pendingTotal;
      this.status.pendingProcessed = result.pendingProcessed;
      this.status.pulled = result.pulled;
      this.status.pushed = result.pushed;
      this.status.skipped = result.skipped;
      this.status.conflicts = result.conflicts;
      this.status.transportOk = result.transportOk;
      this.status.needsAttention = result.needsAttention;
      this.status.phase = result.phase;
      this.status.lastError = result.lastError;
      this.status.halted = result.halted;
      this.status.warnings = result.warnings.slice(-50);
      if (result.ok) this.status.lastSuccessAt = completedAt;
      if (result.lastError === "budget_exhausted") this.retryPending = true;

      // Event-level logging: log errors, conflicts, or non-periodic triggers.
      if (!result.ok || result.conflicts > 0 || trigger === "startup" || trigger === "sse-change" || trigger === "file-change") {
        await appendSyncdLog(
          this.env,
          `sync root=${this.entry.root} trigger=${trigger} mode=${this.syncMode} ok=${result.ok} cursor=${result.cursor} conflicts=${result.conflicts} error=${result.lastError ?? "none"}`,
        );
      }

      const paths = codexSyncPaths(this.entry.root, this.env);
      await writeJsonFile(paths.result, {
        schemaVersion: 1,
        root: this.entry.root,
        trigger,
        recordedAt: completedAt,
        ...result,
      }).catch(() => {});
    } finally {
      this.currentAbort = null;
      this.syncing = false;
    }
  }

  private async publishProjectDaemonState(now: number): Promise<void> {
    const state: DaemonState = {
      schemaVersion: 1,
      manager: "syncd",
      workerState: this.closed ? "stopping" : "running",
      watcherState: this.watcher?.state ?? "disabled",
      syncMode: this.syncMode,
      sseState: this.sseState,
      fallback: this.fallback,
      workerFingerprint: this.daemonMeta.fingerprint,
      token: this.daemonMeta.token,
      pid: this.daemonMeta.pid,
      pidStartedAt: this.daemonMeta.pidStartedAt,
      root: this.entry.root,
      startedAt: this.daemonMeta.startedAt,
      heartbeatAt: now,
      bound: true,
      lastAttemptAt: this.status.lastAttemptAt,
      lastSuccessAt: this.status.lastSuccessAt,
      lastTrigger: this.status.lastTrigger,
      lastError: this.status.lastError,
      halted: this.status.halted,
      cursor: this.status.cursor,
      pending: this.status.pending,
      pendingTotal: this.status.pendingTotal,
      pendingProcessed: this.status.pendingProcessed,
      pulled: this.status.pulled,
      pushed: this.status.pushed,
      skipped: this.status.skipped,
      conflicts: this.status.conflicts,
      transportOk: this.status.transportOk,
      needsAttention: this.status.needsAttention,
      phase: this.status.phase,
      warnings: this.status.warnings,
    };
    const body = JSON.stringify({ ...state, heartbeatAt: 0 });
    if (body === this.lastStateBody && now - this.lastStatePublishedAt < HEARTBEAT_WRITE_INTERVAL_MS) return;
    await writeJsonFile(codexSyncPaths(this.entry.root, this.env).daemon, state).catch(() => {});
    this.lastStateBody = body;
    this.lastStatePublishedAt = now;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.currentAbort?.abort();
    this.sse?.close();
    this.watcher?.close();
  }
}

export async function runSyncd(options: SyncdOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  const nowFn = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const tickMs = options.tickMs ?? 500;
  const pollIntervalMs = options.pollIntervalMs ?? envInt("VIBE_WORKBENCH_SYNC_INTERVAL_MS", DEFAULT_POLL_INTERVAL_MS, env);
  const reconcileIntervalMs = options.reconcileIntervalMs ?? envInt("VIBE_WORKBENCH_RECONCILE_INTERVAL_MS", DEFAULT_RECONCILE_INTERVAL_MS, env);
  const debounceMs = options.debounceMs ?? envInt("VIBE_WORKBENCH_DEBOUNCE_MS", DEFAULT_DEBOUNCE_MS, env);
  const syncBudgetMs = options.syncBudgetMs ?? envInt("VIBE_WORKBENCH_DAEMON_BUDGET_MS", 30_000, env);
  const checkPlugin = options.isPluginEnabled ?? (() => pluginEnabled(env, { preferConfig: true }));
  const startedAt = nowFn();

  let pluginOk = false;
  try { pluginOk = await checkPlugin(); } catch { pluginOk = false; }
  if (!pluginOk) return;

  const paths = syncdPaths(env);
  const owner = await acquireOwnerLock(paths.lock, true, startedAt);
  if (!owner) return;

  const clientId = await ensureClientId(env);
  const fingerprint = env.VIBE_WORKBENCH_WORKER_FINGERPRINT ?? workerFingerprint(resolveSyncdScriptPath(env));
  const managedBy = env.VIBE_WORKBENCH_SYNCD_MANAGED ?? null;
  const channels = new Map<string, WorkspaceChannel>();

  let stopped = false;
  let stopReason = "max-ticks";
  let registryDirty = true;
  let lastPluginCheck = startedAt;
  let lastRegistryCheck = Number.NEGATIVE_INFINITY;
  let lastStateBody = "";
  let lastStatePublishedAt = 0;
  let ticks = 0;

  const onSignal = (): void => { stopReason = "signal"; stopped = true; };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);

  let regWatcher: FSWatcher | null = null;
  try {
    await ensurePrivateDir(dirname(registryPath(env)));
    regWatcher = watch(dirname(registryPath(env)), { persistent: false }, (_evt, filename) => {
      if (!filename || String(filename) === "sync-registry.json") registryDirty = true;
    });
    regWatcher.on("error", () => { /* periodic recheck covers it */ });
  } catch { /* periodic recheck covers it */ }

  const reloadRegistry = async (): Promise<void> => {
    registryDirty = false;
    const reg = await loadRegistry(env);
    const activeRoots = new Set<string>();
    for (const entry of Object.values(reg.workspaces)) {
      if (!entry.enabled) continue;
      const canonical = await realpath(entry.root).catch(() => entry.root);
      activeRoots.add(canonical);
      const existing = channels.get(canonical);
      if (existing && existing.entry.workspaceId === entry.workspaceId && existing.entry.serverUrl === entry.serverUrl) {
        continue;
      }
      if (existing) {
        existing.close();
        channels.delete(canonical);
      }
      // Retire any legacy per-project worker before taking ownership.
      await stopDaemon(canonical, { env, timeoutMs: 2_000, killTimeoutMs: 500 }).catch(() => {});
      channels.set(canonical, new WorkspaceChannel({
        entry: { ...entry, root: canonical },
        env,
        clientId,
        nowFn,
        sleep,
        pollIntervalMs,
        reconcileIntervalMs,
        debounceMs,
        syncBudgetMs,
        enableWatchers: options.enableWatchers !== false,
        enableSse: options.enableSse !== false,
        fetchImpl: options.fetchImpl,
        createMirror: options.createMirror,
        daemonMeta: { pid: process.pid, pidStartedAt: owner.pidStartedAt, token: owner.token, fingerprint, startedAt },
      }));
      await appendSyncdLog(env, `workspace-attached root=${canonical} workspaceId=${entry.workspaceId}`);
    }
    for (const [root, channel] of [...channels.entries()]) {
      if (!activeRoots.has(root)) {
        channel.close();
        channels.delete(root);
        await appendSyncdLog(env, `workspace-detached root=${root}`);
      }
    }
  };

  const publishState = async (now: number, force = false): Promise<void> => {
    const workspaces: Record<string, SyncdWorkspaceStatus> = {};
    for (const [root, channel] of channels.entries()) {
      workspaces[root] = channel.snapshot();
    }
    const state: SyncdState = {
      schemaVersion: 1,
      pid: process.pid,
      pidStartedAt: owner.pidStartedAt,
      token: owner.token,
      fingerprint,
      clientId,
      managedBy,
      state: stopped ? "stopping" : "running",
      startedAt,
      heartbeatAt: now,
      workspaces,
    };
    const body = JSON.stringify({ ...state, heartbeatAt: 0 });
    if (!force && body === lastStateBody && now - lastStatePublishedAt < HEARTBEAT_WRITE_INTERVAL_MS) return;
    await writeJsonFile(paths.state, state);
    lastStateBody = body;
    lastStatePublishedAt = now;
  };

  try {
    await rotateSyncdLogIfNeeded(env);
    await appendSyncdLog(env, `start pid=${process.pid} token=${owner.token} managedBy=${managedBy ?? "detached"} fingerprint=${fingerprint ?? "unknown"}`);
    await publishState(startedAt, true);

    while (!stopped && (options.maxTicks === undefined || ticks < options.maxTicks)) {
      ticks++;
      const now = nowFn();

      if (now - lastPluginCheck >= PLUGIN_CHECK_INTERVAL_MS) {
        lastPluginCheck = now;
        try { pluginOk = await checkPlugin(); } catch { pluginOk = false; }
        if (!pluginOk) {
          stopReason = "plugin-disabled-or-uninstalled";
          break;
        }
      }

      if (registryDirty || now - lastRegistryCheck >= REGISTRY_RECHECK_INTERVAL_MS) {
        lastRegistryCheck = now;
        await reloadRegistry();
      }

      await Promise.all([...channels.values()].map(ch => ch.tick(now)));
      await publishState(now);

      if (!stopped) await sleep(Math.max(1, tickMs));
    }
  } catch (error) {
    stopReason = "error";
    await appendSyncdLog(env, `loop-failed pid=${process.pid}: ${String(error)}`);
    throw error;
  } finally {
    regWatcher?.close();
    for (const channel of channels.values()) channel.close();
    channels.clear();
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
    await appendSyncdLog(env, `stop pid=${process.pid} reason=${stopReason}`);
    const current = await readSyncdState(env);
    if (current?.token === owner.token) await removeFile(paths.state);
    await releaseOwnerLock(paths.lock, owner.token);
    options.onStop?.();
  }
}

export interface EnsureSyncdResult {
  started: boolean;
  pid: number | null;
  reason: "started" | "running" | "disabled";
}

export async function stopSyncd(env: NodeJS.ProcessEnv = process.env, timeoutMs = 5_000): Promise<boolean> {
  const paths = syncdPaths(env);
  const lock = await readOwner(paths.lock).catch(() => null);
  const state = await readSyncdState(env);
  const targets: Array<{ pid: number; pidStartedAt: string | null; token: string }> = [];
  const push = (pid: number, pidStartedAt: string | null, token: string) => {
    if (!syncdProcessAlive(pid, pidStartedAt)) return;
    if (!targets.some(t => t.pid === pid && t.token === token)) targets.push({ pid, pidStartedAt, token });
  };
  if (lock) push(lock.pid, lock.pidStartedAt, lock.token);
  if (state) push(state.pid, state.pidStartedAt, state.token);

  if (targets.length === 0) {
    if (state && !syncdProcessAlive(state.pid, state.pidStartedAt)) await removeFile(paths.state);
    if (lock && !syncdProcessAlive(lock.pid, lock.pidStartedAt)) await releaseOwnerLock(paths.lock, lock.token);
    return true;
  }
  for (const target of targets) {
    if (!target.pidStartedAt || processStartIdentity(target.pid) !== target.pidStartedAt) return false;
  }
  for (const target of targets) {
    try { process.kill(target.pid, "SIGTERM"); } catch { /* already gone */ }
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && targets.some(t => syncdProcessAlive(t.pid, t.pidStartedAt))) {
    await defaultSleep(100);
  }
  for (const target of targets.filter(t => syncdProcessAlive(t.pid, t.pidStartedAt))) {
    try { process.kill(target.pid, "SIGKILL"); } catch { /* already gone */ }
  }
  const killDeadline = Date.now() + 2_000;
  while (Date.now() < killDeadline && targets.some(t => syncdProcessAlive(t.pid, t.pidStartedAt))) {
    await defaultSleep(100);
  }
  if (targets.some(t => syncdProcessAlive(t.pid, t.pidStartedAt))) return false;
  const tokens = new Set(targets.map(t => t.token));
  const currentState = await readSyncdState(env);
  if (!currentState || tokens.has(currentState.token)) await removeFile(paths.state);
  const currentLock = await readOwner(paths.lock).catch(() => null);
  if (currentLock && tokens.has(currentLock.token)) await releaseOwnerLock(paths.lock, currentLock.token);
  return true;
}

export async function ensureSyncd(env: NodeJS.ProcessEnv = process.env): Promise<EnsureSyncdResult> {
  if (env.VIBE_WORKBENCH_DISABLE_DAEMON === "1") {
    return { started: false, pid: null, reason: "disabled" };
  }
  if (!await pluginEnabled(env, { preferConfig: true })) {
    return { started: false, pid: null, reason: "disabled" };
  }
  const script = resolveSyncdScriptPath(env);
  const fingerprint = workerFingerprint(script);
  const paths = syncdPaths(env);
  const lock = await readOwner(paths.lock).catch(() => null);
  const state = await readSyncdState(env);

  const livePid = lock && syncdProcessAlive(lock.pid, lock.pidStartedAt)
    ? lock.pid
    : (state && syncdProcessAlive(state.pid, state.pidStartedAt) ? state.pid : null);

  if (livePid !== null) {
    const staleBuild = Boolean(fingerprint && state?.fingerprint && state.fingerprint !== fingerprint);
    if (!staleBuild) return { started: false, pid: livePid, reason: "running" };
    if (!await stopSyncd(env)) return { started: false, pid: livePid, reason: "running" };
  }

  const args = script.endsWith(".ts") ? ["--experimental-strip-types", script] : [script];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...env,
      VIBE_WORKBENCH_SYNCD: "1",
      ...(fingerprint ? { VIBE_WORKBENCH_WORKER_FINGERPRINT: fingerprint } : {}),
    },
  });
  child.unref();
  return { started: true, pid: child.pid ?? null, reason: "started" };
}

async function main(): Promise<void> {
  try {
    await runSyncd();
  } catch (error) {
    process.stderr.write(`syncd failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
