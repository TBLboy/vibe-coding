import { appendFile, lstat, realpath, rename, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { loadBinding } from "./binding.ts";
import { TeamMirror } from "./mirror.ts";
import { pluginEnabled } from "./control.ts";
import { codexSyncPaths, disconnectRequested, ensurePrivateDir, envInt, readJsonFile, removeFile, writeJsonFile } from "./paths.ts";
import { acquireOwnerLock, readOwner, releaseOwnerLock } from "./owner-lock.ts";
import type { DaemonState, SyncSummary } from "./status.ts";
import { createFileWatcher, type WorkerFileWatcher } from "./file-watcher.ts";

export interface SyncEngine {
  sync(force?: boolean, signal?: AbortSignal, budgetMs?: number): Promise<SyncSummary>;
}

export interface DaemonOptions {
  root: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  tickMs?: number;
  intervalMs?: number;
  debounceMs?: number;
  syncBudgetMs?: number;
  /** @deprecated Kept for call-site compatibility. Host/session lifetime no longer controls the worker. */
  idleTimeoutMs?: number;
  /** @deprecated Kept for call-site compatibility. Host/session lifetime no longer controls the worker. */
  emptyTimeoutMs?: number;
  maxTicks?: number;
  mirror?: SyncEngine;
  /** Injected for deterministic tests; production uses the official Codex plugin state. */
  isPluginEnabled?: () => Promise<boolean>;
  watcher?: WorkerFileWatcher | false;
  watcherFactory?: (onChange: (at?: number) => void) => WorkerFileWatcher;
  onStop?: () => void;
}

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const PLUGIN_CHECK_INTERVAL_MS = 5_000;
const BINDING_CHECK_INTERVAL_MS = 5_000;
const WATCHER_RECHECK_INTERVAL_MS = 5_000;
const HEARTBEAT_WRITE_INTERVAL_MS = 15_000;
const LOG_ROTATE_BYTES = 2 * 1024 * 1024;
const BUSY_RETRY_DELAYS_MS = [200, 500, 1_000];

async function log(root: string, env: NodeJS.ProcessEnv, line: string): Promise<void> {
  try {
    await ensurePrivateDir(codexSyncPaths(root, env).dir);
    await appendFile(codexSyncPaths(root, env).log, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch { /* daemon diagnostics must never kill the loop */ }
}

/** Status writes are skipped unless the observable state changed or the heartbeat aged out. */
export function shouldPublishState(
  previousBody: string,
  nextBody: string,
  now: number,
  lastPublishedAt: number,
  heartbeatMs = HEARTBEAT_WRITE_INTERVAL_MS,
): boolean {
  return previousBody !== nextBody || now - lastPublishedAt >= heartbeatMs;
}

/** Keeps daemon.log bounded: one active file plus one rotated predecessor. */
export async function rotateLogIfNeeded(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  limitBytes = LOG_ROTATE_BYTES,
): Promise<void> {
  const path = codexSyncPaths(root, env).log;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size < limitBytes) return;
    const rotated = `${path}.1`;
    await rm(rotated, { force: true });
    await rename(path, rotated);
  } catch { /* an absent or unreadable log must not stop the worker */ }
}

export async function releaseDaemonLock(root: string, env: NodeJS.ProcessEnv, token: string): Promise<void> {
  const paths = codexSyncPaths(root, env);
  const owner = await readOwner(paths.daemonLock).catch(() => null);
  // Remove own status BEFORE releasing the generation; a new daemon cannot
  // publish its status until this generation is gone.
  if (owner?.token === token && owner.pid === process.pid) {
    const state = await readJsonFile<DaemonState>(paths.daemon).catch(() => null);
    if (state?.token === token) await removeFile(paths.daemon);
    await releaseOwnerLock(paths.daemonLock, token);
  }
}

function chooseTrigger(
  now: number,
  input: {
    startupPending: boolean;
    intervalMs: number;
    debounceMs: number;
    lastPeriodic: number;
    dirtyAt: number | null;
  },
): { trigger: string | null; lastPeriodic: number; clearDirty: boolean } {
  if (input.startupPending) return { trigger: "startup", lastPeriodic: input.lastPeriodic, clearDirty: false };
  if (input.dirtyAt !== null && now - input.dirtyAt >= input.debounceMs) {
    return { trigger: "file-change", lastPeriodic: input.lastPeriodic, clearDirty: true };
  }
  if (input.intervalMs > 0 && now - input.lastPeriodic >= input.intervalMs) {
    return { trigger: "periodic", lastPeriodic: now, clearDirty: false };
  }
  return { trigger: null, lastPeriodic: input.lastPeriodic, clearDirty: false };
}

async function writeDaemonState(root: string, env: NodeJS.ProcessEnv, state: DaemonState): Promise<void> {
  await writeJsonFile(codexSyncPaths(root, env).daemon, state);
}

/**
 * One plugin-managed Workbench worker. It runs a 10-second baseline loop with a
 * 2-second file-change debounce. It does not depend on hooks, Codex Session
 * records, or an active desktop window.
 *
 * Efficiency rules:
 * - binding and plugin state are revalidated on an interval, not every tick;
 * - daemon.json is only rewritten when observable state changes or the
 *   heartbeat ages out (previously it fsynced a fresh file every second);
 * - sync-busy is retried in-process with a short bounded backoff.
 */
export async function runDaemon(options: DaemonOptions): Promise<void> {
  const root = await realpath(options.root);
  const env = options.env ?? process.env;
  const nowFn = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const tickMs = options.tickMs ?? 1000;
  const intervalMs = options.intervalMs ?? envInt("VIBE_WORKBENCH_SYNC_INTERVAL_MS", 10_000, env);
  const debounceMs = options.debounceMs ?? envInt("VIBE_WORKBENCH_DEBOUNCE_MS", 2_000, env);
  const syncBudgetMs = options.syncBudgetMs ?? envInt("VIBE_WORKBENCH_DAEMON_BUDGET_MS", 30_000, env);
  const startedAt = nowFn();
  const checkPlugin = options.isPluginEnabled ?? (() => pluginEnabled(env, { preferConfig: true }));
  const workerFingerprint = env.VIBE_WORKBENCH_WORKER_FINGERPRINT ?? null;
  if (await disconnectRequested(root, env)) return;
  let pluginOk = false;
  try { pluginOk = await checkPlugin(); } catch { pluginOk = false; }
  if (!pluginOk) return;
  const owner = await acquireOwnerLock(codexSyncPaths(root, env).daemonLock, true, startedAt);
  if (!owner) return;
  const token = owner.token;
  const mirror = options.mirror ?? new TeamMirror(root, { budgetMs: syncBudgetMs });
  const paths = codexSyncPaths(root, env);

  let stopped = false;
  let stopReason = "max-ticks";
  let ticks = 0;
  let lastPeriodic = startedAt;
  let lastAttemptAt: number | null = null;
  let retryPending = false;
  let lastSuccessAt: number | null = null;
  let lastTrigger: string | null = null;
  let lastPluginCheck = startedAt;
  let lastBindingCheck = Number.NEGATIVE_INFINITY;
  let lastWatcherCheck = startedAt;
  let bound = false;
  let currentAbort: AbortController | null = null;
  let dirtyAt: number | null = null;
  let startupPending = true;
  let lastResult: SyncSummary | null = null;
  let lastStateBody = "";
  let lastStatePublishedAt = startedAt;

  const stop = (): void => { stopped = true; currentAbort?.abort(); };
  const onSignal = (): void => { stopReason = "signal"; stop(); };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);

  const onChange = (at?: number): void => {
    const observedAt = at ?? nowFn();
    dirtyAt = Math.max(dirtyAt ?? 0, observedAt);
  };
  const makeWatcher = options.watcherFactory ?? ((notify: (at?: number) => void) => createFileWatcher({
    root,
    onChange: notify,
    onError: (error) => { void log(root, env, `watcher-degraded ${String(error)}`); },
  }));
  const watcher = options.watcher === false ? null : (options.watcher ?? makeWatcher(onChange));
  watcher?.start();

  const publish = async (now: number): Promise<void> => {
    const state: DaemonState = {
      schemaVersion: 1,
      manager: "plugin",
      workerState: stopped ? "stopping" : "running",
      watcherState: watcher?.state ?? "disabled",
      workerFingerprint,
      token,
      pid: process.pid,
      pidStartedAt: owner.pidStartedAt,
      root,
      startedAt,
      heartbeatAt: now,
      bound,
      lastAttemptAt,
      lastSuccessAt,
      lastTrigger,
      lastError: lastResult?.lastError ?? null,
      halted: lastResult?.halted ?? null,
      cursor: lastResult?.cursor ?? 0,
      pending: lastResult?.pending ?? 0,
      pendingTotal: lastResult?.pendingTotal ?? 0,
      pendingProcessed: lastResult?.pendingProcessed ?? 0,
      pulled: lastResult?.pulled ?? 0,
      pushed: lastResult?.pushed ?? 0,
      skipped: lastResult?.skipped ?? 0,
      conflicts: lastResult?.conflicts ?? 0,
      transportOk: lastResult?.transportOk,
      needsAttention: lastResult?.needsAttention,
      phase: lastResult?.phase,
      warnings: lastResult?.warnings.slice(-50) ?? [],
    };
    const body = JSON.stringify({ ...state, heartbeatAt: 0 });
    if (!shouldPublishState(lastStateBody, body, now, lastStatePublishedAt)) return;
    await writeDaemonState(root, env, state);
    lastStateBody = body;
    lastStatePublishedAt = now;
  };

  try {
    await rotateLogIfNeeded(root, env);
    await log(root, env, `start pid=${process.pid} token=${token} manager=plugin fingerprint=${workerFingerprint ?? "unknown"}`);
    await publish(startedAt);

    while (!stopped && (options.maxTicks === undefined || ticks < options.maxTicks)) {
      ticks++;
      const now = nowFn();
      if (await disconnectRequested(root, env)) { stopReason = "disconnect"; break; }

      if (now - lastBindingCheck >= BINDING_CHECK_INTERVAL_MS) {
        lastBindingCheck = now;
        try { bound = Boolean(await loadBinding(root, env)); }
        catch (error) { bound = false; await log(root, env, `binding-unreadable ${String(error)}`); }
      }
      if (!bound) { stopReason = "unbound-or-unreadable"; break; }

      if (now - lastPluginCheck >= PLUGIN_CHECK_INTERVAL_MS) {
        try { pluginOk = await checkPlugin(); }
        catch { pluginOk = false; }
        lastPluginCheck = now;
      }
      if (!pluginOk) { stopReason = "plugin-disabled-or-unavailable"; break; }

      if (watcher?.recheck && now - lastWatcherCheck >= WATCHER_RECHECK_INTERVAL_MS) {
        lastWatcherCheck = now;
        try { watcher.recheck(); }
        catch (error) { await log(root, env, `watcher-recheck-failed ${String(error)}`); }
      }

      const decision = chooseTrigger(now, { startupPending, intervalMs, debounceMs, lastPeriodic, dirtyAt });
      if (retryPending) {
        decision.trigger = "retry";
        retryPending = false;
      }
      if (decision.clearDirty) dirtyAt = null;
      lastPeriodic = decision.lastPeriodic;
      if (decision.trigger && !stopped) {
        startupPending = false;
        lastTrigger = decision.trigger;
        lastAttemptAt = now;
        let result: SyncSummary | null = null;
        for (let attempt = 0; !stopped; attempt++) {
          currentAbort = new AbortController();
          result = await mirror.sync(false, currentAbort.signal, syncBudgetMs);
          currentAbort = null;
          if (result.lastError !== "sync busy" || attempt >= BUSY_RETRY_DELAYS_MS.length) break;
          const delay = BUSY_RETRY_DELAYS_MS[attempt]!;
          await log(root, env, `sync-busy retry=${attempt + 1} delay=${delay}`);
          await sleep(delay);
        }
        currentAbort = null;
        if (!result) continue;
        lastResult = result;
        const completedAt = nowFn();
        if (result.ok) lastSuccessAt = completedAt;
        if (result.lastError === "budget_exhausted") retryPending = true;
        try {
          await writeJsonFile(paths.result, {
            schemaVersion: 1,
            root,
            trigger: decision.trigger,
            recordedAt: completedAt,
            ...result,
          });
        } catch (error) { await log(root, env, `result-write-failed ${String(error)}`); }
        await log(root, env, `sync trigger=${decision.trigger} ok=${result.ok} phase=${result.phase} pending=${result.pending} error=${result.lastError ?? "none"}`);
      }

      currentAbort = null;
      await publish(now);

      if (!stopped) await sleep(Math.max(1, tickMs));
    }
  } catch (error) {
    stopReason = "error";
    await log(root, env, `loop-failed pid=${process.pid}: ${String(error)}`);
    throw error;
  } finally {
    watcher?.close();
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
    await log(root, env, `stop pid=${process.pid} reason=${stopReason}`);
    await releaseDaemonLock(root, env, token);
    options.onStop?.();
  }
}

async function main(): Promise<void> {
  const rootIndex = process.argv.indexOf("--root");
  if (rootIndex < 0 || !process.argv[rootIndex + 1]) {
    process.stderr.write("daemon requires --root <project-root>\n");
    process.exitCode = 64;
    return;
  }
  try {
    await runDaemon({ root: process.argv[rootIndex + 1] });
  } catch (error) {
    process.stderr.write(`daemon failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
