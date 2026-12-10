import { appendFile } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadBinding } from "../../workbench/binding.ts";
import { TeamMirror } from "../../workbench/mirror.ts";
import { liveHostCount, restoreProjectHosts, startDaemon, pluginEnabled, urgentMtime, activityMtime } from "./control.ts";
import { codexSyncPaths, disconnectRequested, ensurePrivateDir, envInt, readJsonFile, removeFile, writeJsonFile } from "./paths.ts";
import { acquireOwnerLock, readOwner, releaseOwnerLock } from "../../workbench/owner-lock.ts";
import type { DaemonState, SyncSummary } from "./status.ts";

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
  /** @deprecated Kept for call-site compatibility. A live session is never stopped by user idle time. */
  idleTimeoutMs?: number;
  /** Time to allow a new project host to attach after all known hosts are gone. No transfers during grace. */
  emptyTimeoutMs?: number;
  maxTicks?: number;
  mirror?: SyncEngine;
  /** Injected for deterministic tests; production uses the official Codex plugin state. */
  isPluginEnabled?: () => Promise<boolean>;
  onStop?: () => void;
}

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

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
    intervalMs: number;
    debounceMs: number;
    lastPeriodic: number;
    lastActivitySeen: number;
    lastUrgentSeen: number;
    activity: number | null;
    urgent: number | null;
  },
): { trigger: string | null; lastPeriodic: number; lastActivitySeen: number; lastUrgentSeen: number } {
  let { lastPeriodic, lastActivitySeen, lastUrgentSeen } = input;
  let trigger: string | null = null;
  if (input.urgent !== null && input.urgent > lastUrgentSeen) {
    lastUrgentSeen = input.urgent;
    trigger = "urgent";
  } else if (input.activity !== null && input.activity > lastActivitySeen && now - input.activity >= input.debounceMs) {
    lastActivitySeen = input.activity;
    trigger = "debounced-write";
  }
  if (input.intervalMs > 0 && now - lastPeriodic >= input.intervalMs && trigger === null) {
    lastPeriodic = now;
    trigger = "periodic";
  }
  return { trigger, lastPeriodic, lastActivitySeen, lastUrgentSeen };
}

async function writeDaemonState(root: string, env: NodeJS.ProcessEnv, state: DaemonState): Promise<void> {
  await writeJsonFile(codexSyncPaths(root, env).daemon, state);
}

/** Run one serialized daemon. Exported for deterministic lifecycle tests. */
export async function runDaemon(options: DaemonOptions): Promise<void> {
  const root = await realpath(options.root);
  const env = options.env ?? process.env;
  const nowFn = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const tickMs = options.tickMs ?? 1000;
  const intervalMs = options.intervalMs ?? envInt("VIBE_WORKBENCH_SYNC_INTERVAL_MS", 10_000, env);
  const debounceMs = options.debounceMs ?? envInt("VIBE_WORKBENCH_DEBOUNCE_MS", 2_000, env);
  const emptyTimeoutMs = options.emptyTimeoutMs ?? 30_000;
  const startedAt = nowFn();
  const checkPlugin = options.isPluginEnabled ?? (() => pluginEnabled(env));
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
  let ticks = 0;
  let lastPeriodic = startedAt - intervalMs;
  let lastActivitySeen = (await activityMtime(root, env)) ?? startedAt;
  let lastUrgentSeen = (await urgentMtime(root, env)) ?? startedAt;
  let noHostSince: number | null = null;
  let stopReason = "tick-limit";
  let lastResult: SyncSummary | null = null;
  let lastAttemptAt: number | null = null;
  let lastSuccessAt: number | null = null;
  let lastTrigger: string | null = null;
  let lastPluginCheck = startedAt;
  let currentAbort: AbortController | null = null;

  const stop = (): void => { stopped = true; currentAbort?.abort(); };
  const onSignal = (): void => { stopReason = "signal"; stop(); };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);

  try {
    await log(root, env, `start pid=${process.pid} token=${token}`);
    await writeDaemonState(root, env, {
      schemaVersion: 1, token, pid: process.pid, pidStartedAt: owner.pidStartedAt, root, startedAt, heartbeatAt: nowFn(), bound: false,
      lastAttemptAt: null, lastSuccessAt: null, lastTrigger: null, lastError: null, halted: null,
      cursor: 0, pending: 0, conflicts: 0, warnings: [],
    });
    await restoreProjectHosts(root, env);
    while (!stopped && (options.maxTicks === undefined || ticks < options.maxTicks)) {
      ticks++;
      const now = nowFn();
      if (await disconnectRequested(root, env)) { stopReason = "disconnect"; break; }
      const hosts = await liveHostCount(root, env);
      let bound = false;
      try { bound = Boolean(await loadBinding(root, env)); }
      catch (error) { await log(root, env, `binding-unreadable ${String(error)}`); }
      const activity = await activityMtime(root, env);
      const urgent = await urgentMtime(root, env);
      if (now - lastPluginCheck >= 5_000) {
        try { pluginOk = await checkPlugin(); }
        catch { pluginOk = false; }
        lastPluginCheck = now;
      }
      if (!pluginOk) { stopReason = "plugin-disabled-or-unavailable"; break; }
      if (!bound) { stopReason = "unbound-or-unreadable"; break; }
      if (hosts === 0) {
        noHostSince ??= now;
        if (now - noHostSince >= emptyTimeoutMs) { stopReason = "no-live-project-host"; break; }
        await sleep(Math.max(1, tickMs));
        continue;
      }
      noHostSince = null;
      const decision = chooseTrigger(now, {
        intervalMs, debounceMs, lastPeriodic, lastActivitySeen, lastUrgentSeen, activity, urgent,
      });
      lastPeriodic = decision.lastPeriodic;
      lastActivitySeen = decision.lastActivitySeen;
      lastUrgentSeen = decision.lastUrgentSeen;
      if (decision.trigger && !stopped) {
        lastTrigger = decision.trigger;
        lastAttemptAt = now;
        currentAbort = new AbortController();
        const result = await mirror.sync(false, currentAbort.signal, 10_000);
        currentAbort = null;
        lastResult = result;
        if (result.ok) lastSuccessAt = now;
        try {
          await writeJsonFile(paths.result, {
            schemaVersion: 1, root, trigger: decision.trigger, recordedAt: now, ...result,
          });
        } catch (error) { await log(root, env, `result-write-failed ${String(error)}`); }
        await log(root, env, `sync trigger=${decision.trigger} ok=${result.ok} error=${result.lastError ?? "none"}`);
      }
      currentAbort = null;
      const state: DaemonState = {
        schemaVersion: 1, token, pid: process.pid, pidStartedAt: owner.pidStartedAt, root, startedAt, heartbeatAt: now, bound,
        lastAttemptAt, lastSuccessAt, lastTrigger,
        lastError: lastResult?.lastError ?? null, halted: lastResult?.halted ?? null,
        cursor: lastResult?.cursor ?? 0, pending: lastResult?.pending ?? 0,
        conflicts: lastResult?.conflicts ?? 0, warnings: lastResult?.warnings.slice(-50) ?? [],
      };
      await writeDaemonState(root, env, state);
      if (!stopped) await sleep(Math.max(1, tickMs));
    }
  } catch (error) {
    stopReason = "error";
    await log(root, env, `loop-failed pid=${process.pid}: ${String(error)}`);
    throw error;
  } finally {
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
    await log(root, env, `stop pid=${process.pid} reason=${stopReason}`);
    await releaseDaemonLock(root, env, token);
    // Close the handoff race: a new host may have registered and found our
    // old lock between the final host scan and lock release.
    if (stopReason === "no-live-project-host" && await liveHostCount(root, env)) await startDaemon(root, { env });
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
