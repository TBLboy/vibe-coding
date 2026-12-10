import { appendFile } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { loadBinding } from "../../workbench/binding.ts";
import { TeamMirror } from "../../workbench/mirror.ts";
import { pluginEnabled } from "./control.ts";
import { codexSyncPaths, disconnectRequested, ensurePrivateDir, envInt, readJsonFile, removeFile, writeJsonFile } from "./paths.ts";
import { acquireOwnerLock, readOwner, releaseOwnerLock } from "../../workbench/owner-lock.ts";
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

async function log(root: string, env: NodeJS.ProcessEnv, line: string): Promise<void> {
  try {
    await ensurePrivateDir(codexSyncPaths(root, env).dir);
    await appendFile(codexSyncPaths(root, env).log, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch { /* daemon diagnostics must never kill the loop */ }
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
 * One plugin-managed Workbench worker. It mirrors the OpenCode behavior:
 * a 10-second baseline loop plus a 2-second file-change debounce. It does not
 * depend on hooks, Codex Session records, or an active desktop window.
 */
export async function runDaemon(options: DaemonOptions): Promise<void> {
  const root = await realpath(options.root);
  const env = options.env ?? process.env;
  const nowFn = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const tickMs = options.tickMs ?? 1000;
  const intervalMs = options.intervalMs ?? envInt("VIBE_WORKBENCH_SYNC_INTERVAL_MS", 10_000, env);
  const debounceMs = options.debounceMs ?? envInt("VIBE_WORKBENCH_DEBOUNCE_MS", 2_000, env);
  const startedAt = nowFn();
  const checkPlugin = options.isPluginEnabled ?? (() => pluginEnabled(env, { preferConfig: true }));
  if (await disconnectRequested(root, env)) return;
  let pluginOk = false;
  try { pluginOk = await checkPlugin(); } catch { pluginOk = false; }
  if (!pluginOk) return;
  const owner = await acquireOwnerLock(codexSyncPaths(root, env).daemonLock, true, startedAt);
  if (!owner) return;
  const token = owner.token;
  const mirror = options.mirror ?? new TeamMirror(root, { budgetMs: 10_000 });
  const paths = codexSyncPaths(root, env);

  let stopped = false;
  let stopReason = "max-ticks";
  let ticks = 0;
  let lastPeriodic = startedAt;
  let lastAttemptAt: number | null = null;
  let lastSuccessAt: number | null = null;
  let lastTrigger: string | null = null;
  let lastPluginCheck = startedAt;
  let currentAbort: AbortController | null = null;
  let dirtyAt: number | null = null;
  let startupPending = true;
  let lastResult: SyncSummary | null = null;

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

  try {
    await log(root, env, `start pid=${process.pid} token=${token} manager=plugin`);
    await writeDaemonState(root, env, {
      schemaVersion: 1,
      manager: "plugin",
      workerState: "running",
      watcherState: watcher?.state ?? "disabled",
      token,
      pid: process.pid,
      pidStartedAt: owner.pidStartedAt,
      root,
      startedAt,
      heartbeatAt: nowFn(),
      bound: false,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastTrigger: null,
      lastError: null,
      halted: null,
      cursor: 0,
      pending: 0,
      conflicts: 0,
      warnings: [],
    });

    while (!stopped && (options.maxTicks === undefined || ticks < options.maxTicks)) {
      ticks++;
      const now = nowFn();
      if (await disconnectRequested(root, env)) { stopReason = "disconnect"; break; }

      let bound = false;
      try { bound = Boolean(await loadBinding(root, env)); }
      catch (error) { await log(root, env, `binding-unreadable ${String(error)}`); }
      if (!bound) { stopReason = "unbound-or-unreadable"; break; }

      if (now - lastPluginCheck >= PLUGIN_CHECK_INTERVAL_MS) {
        try { pluginOk = await checkPlugin(); }
        catch { pluginOk = false; }
        lastPluginCheck = now;
      }
      if (!pluginOk) { stopReason = "plugin-disabled-or-unavailable"; break; }

      const decision = chooseTrigger(now, { startupPending, intervalMs, debounceMs, lastPeriodic, dirtyAt });
      if (decision.clearDirty) dirtyAt = null;
      lastPeriodic = decision.lastPeriodic;
      if (decision.trigger && !stopped) {
        startupPending = false;
        lastTrigger = decision.trigger;
        lastAttemptAt = now;
        currentAbort = new AbortController();
        const result = await mirror.sync(false, currentAbort.signal, 10_000);
        currentAbort = null;
        lastResult = result;
        if (result.ok) lastSuccessAt = now;
        try {
          await writeJsonFile(paths.result, {
            schemaVersion: 1,
            root,
            trigger: decision.trigger,
            recordedAt: now,
            ...result,
          });
        } catch (error) { await log(root, env, `result-write-failed ${String(error)}`); }
        await log(root, env, `sync trigger=${decision.trigger} ok=${result.ok} error=${result.lastError ?? "none"}`);
      }

      currentAbort = null;
      await writeDaemonState(root, env, {
        schemaVersion: 1,
        manager: "plugin",
        workerState: stopped ? "stopping" : "running",
        watcherState: watcher?.state ?? "disabled",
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
        conflicts: lastResult?.conflicts ?? 0,
        warnings: lastResult?.warnings.slice(-50) ?? [],
      });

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
