import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { FSWatcher } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDeviceBinding, loadKey, saveDeviceBinding, saveKey, stateDir } from "../runtime/workbench/device-state.ts";
import { runDaemon, rotateLogIfNeeded, shouldPublishState, type SyncEngine } from "../runtime/workbench/daemon.ts";
import { shouldReplaceWorker, workerFingerprint } from "../runtime/workbench/control.ts";
import { codexSyncPaths } from "../runtime/workbench/paths.ts";
import { createFileWatcher } from "../runtime/workbench/file-watcher.ts";
import { readDaemonState, readLastResult, type DaemonState, type SyncSummary } from "../runtime/workbench/status.ts";

const FAKE_BINDING = { workspaceId: "ws_test123456789012345678901234567890", workspaceType: "engineering-dev", serverUrl: "http://127.0.0.1:7410" };
const KEY = "A".repeat(32);

async function fixture(t: test.TestContext): Promise<{ base: string; project: string; env: NodeJS.ProcessEnv }> {
  const base = await mkdtemp(join(tmpdir(), "vibe-codex-resilience-"));
  const project = join(base, "project");
  const config = join(base, "config");
  const pluginRoot = join(base, "plugin");
  await mkdir(join(project, ".vibe"), { recursive: true });
  await mkdir(config, { recursive: true });
  await mkdir(join(pluginRoot, ".codex-plugin"), { recursive: true });
  await writeFile(join(pluginRoot, ".codex-plugin", "plugin.json"), "{}\n");
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CODEX_HOME: config,
    VIBE_WORKBENCH_PLUGIN_ROOT: pluginRoot,
    VIBE_WORKBENCH_PLUGIN_NAME: "vibe-coding",
    VIBE_WORKBENCH_MARKETPLACE: "test-market",
  };
  const dir = stateDir(await realpath(project), env);
  await saveKey(dir, KEY);
  await saveDeviceBinding(dir, FAKE_BINDING);
  return { base, project, env };
}

function summary(cursor: number, at = Date.now()): SyncSummary {
  return { ok: true, transportOk: true, needsAttention: false, cursor, warnings: [], lastError: null, lastSyncAt: at, pending: 0, pendingTotal: 0, pendingProcessed: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, halted: null, phase: 'complete' };
}

function fakeWatcher(): FSWatcher {
  const watcher = { on() { return watcher; }, close() { /* noop */ } } as unknown as FSWatcher;
  return watcher;
}

test("idle daemon state is not rewritten until observable state changes or heartbeat ages out", () => {
  assert.equal(shouldPublishState("", "body", 1_000, 0, 15_000), true, "first state must publish");
  assert.equal(shouldPublishState("body", "body", 2_000, 1_000, 15_000), false, "idle tick must not fsync");
  assert.equal(shouldPublishState("body", "changed", 2_000, 1_000, 15_000), true, "state change must publish");
  assert.equal(shouldPublishState("body", "body", 16_000, 1_000, 15_000), true, "heartbeat eventually refreshes liveness metadata");
});

test("worker fingerprint is stable per build and changes when the worker script changes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vibe-codex-fingerprint-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const script = join(dir, "daemon.js");
  await writeFile(script, "export const a = 1;\n", "utf8");
  const first = workerFingerprint(script);
  assert.ok(first);
  assert.equal(workerFingerprint(script), first, "unchanged build keeps the same fingerprint");
  await writeFile(script, "export const a = 2;\n", "utf8");
  assert.notEqual(workerFingerprint(script), first, "a rebuilt worker gets a new fingerprint");
  assert.equal(workerFingerprint(join(dir, "missing.js")), null);
});

test("a live worker is replaced only when its build is stale", () => {
  const state = (workerFingerprint?: string | null): DaemonState => ({
    schemaVersion: 1,
    workerFingerprint,
    token: "t",
    pid: 123,
    root: "/p",
    startedAt: 1_000,
    heartbeatAt: 1_000,
    bound: true,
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
  assert.equal(shouldReplaceWorker({ state: state("same"), fingerprint: "same", startedAt: 1_000, now: 99_000 }), false);
  assert.equal(shouldReplaceWorker({ state: state("old"), fingerprint: "new", startedAt: 1_000, now: 2_000 }), true);
  assert.equal(shouldReplaceWorker({ state: state(undefined), fingerprint: "new", startedAt: 1_000, now: 5_000 }), false, "legacy worker keeps its start grace window");
  assert.equal(shouldReplaceWorker({ state: state(undefined), fingerprint: "new", startedAt: 1_000, now: 20_000 }), true, "legacy worker is replaced after the grace window");
  assert.equal(shouldReplaceWorker({ state: state("old"), fingerprint: null, startedAt: 1_000, now: 99_000 }), false, "unknown build identity never triggers a restart");
});

test("startup sync-busy is retried in-process with bounded backoff", async (t) => {
  const f = await fixture(t);
  const env = { ...f.env, VIBE_WORKBENCH_WORKER_FINGERPRINT: "build-abc" };
  let calls = 0;
  const mirror: SyncEngine = {
    async sync() {
      calls++;
      if (calls <= 2) return { ...summary(calls), ok: false, lastError: "sync busy" };
      return summary(calls);
    },
  };
  let clock = 0;
  const observed: { value: DaemonState | null } = { value: null };
  const probe: SyncEngine = {
    async sync(force, signal, budget) {
      if (calls === 0) observed.value = await readDaemonState(f.project, env);
      return mirror.sync(force, signal, budget);
    },
  };
  await runDaemon({
    root: f.project,
    env,
    mirror: probe,
    isPluginEnabled: async () => true,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    tickMs: 1,
    intervalMs: 0,
    maxTicks: 1,
    watcher: false,
  });
  assert.equal(calls, 3, "two busy collisions must be retried before giving up");
  const last = await readLastResult(f.project, env);
  assert.equal(last?.ok, true);
  assert.equal(last?.trigger, "startup");
  assert.equal(observed.value?.workerFingerprint, "build-abc");
});

test("budget exhaustion resumes on the next tick instead of waiting for the periodic interval", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const mirror: SyncEngine = {
    async sync() {
      calls++;
      if (calls === 1) {
        return {
          ...summary(1),
          ok: false,
          transportOk: true,
          needsAttention: true,
          lastError: "budget_exhausted",
          phase: "push",
          pendingTotal: 2,
          pendingProcessed: 1,
          pending: 1,
        };
      }
      return summary(2);
    },
  };
  let clock = 0;
  await runDaemon({
    root: f.project,
    env: f.env,
    mirror,
    isPluginEnabled: async () => true,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    tickMs: 1,
    intervalMs: 60_000,
    maxTicks: 3,
    watcher: false,
  });
  assert.equal(calls, 2);
  const last = await readLastResult(f.project, f.env);
  assert.equal(last?.ok, true);
  assert.equal(last?.trigger, "retry");
});

test("watcher remounts failed or late-created watch roots", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-codex-watch-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const mounted: string[] = [];
  let failNext = true;
  const factory = ((path: string) => {
    if (failNext) {
      failNext = false;
      throw Object.assign(new Error("watch failed"), { code: "EPERM" });
    }
    mounted.push(path);
    return fakeWatcher();
  }) as unknown as typeof import("node:fs").watch;

  await mkdir(join(root, ".vibe"), { recursive: true });
  const watcher = createFileWatcher({ root, onChange: () => {}, watchFactory: factory });
  watcher.start();
  assert.equal(watcher.state, "degraded", "a failed watch is reported instead of silently passing");
  watcher.recheck?.();
  assert.equal(watcher.state, "active");
  assert.ok(mounted.includes(join(root, ".vibe")));
  watcher.close();
  assert.equal(watcher.state, "closed");

  const lateRoot = await mkdtemp(join(tmpdir(), "vibe-codex-watch-late-"));
  t.after(() => rm(lateRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  mounted.length = 0;
  const lateWatcher = createFileWatcher({ root: lateRoot, onChange: () => {}, watchFactory: factory });
  lateWatcher.start();
  assert.ok(!mounted.includes(join(lateRoot, ".vibe")));
  await mkdir(join(lateRoot, ".vibe"), { recursive: true });
  lateWatcher.recheck?.();
  assert.ok(mounted.includes(join(lateRoot, ".vibe")), "recreated .vibe is mounted on the next recheck");
  lateWatcher.close();
});

test("daemon log rotation keeps one bounded predecessor", async (t) => {
  const f = await fixture(t);
  const paths = codexSyncPaths(f.project, f.env);
  await mkdir(paths.dir, { recursive: true });
  await writeFile(paths.log, "x".repeat(64), "utf8");
  await rotateLogIfNeeded(f.project, f.env, 32);
  assert.equal((await readFile(`${paths.log}.1`, "utf8")).length, 64);
  await writeFile(paths.log, "fresh\n", "utf8");
  await rotateLogIfNeeded(f.project, f.env, 32);
  assert.equal(await readFile(paths.log, "utf8"), "fresh\n", "a small log is left alone");
});
