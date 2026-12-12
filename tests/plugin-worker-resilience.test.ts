import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { FSWatcher } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildIdentity, compareVersions, type BuildIdentity } from "../runtime/build-info.ts";
import { saveDeviceBinding, saveKey, stateDir } from "../runtime/workbench/device-state.ts";
import { syncPaths } from "../runtime/workbench/paths.ts";
import { registerWorkspace } from "../runtime/workbench/registry.ts";
import { createFileWatcher } from "../runtime/workbench/file-watcher.ts";
import { readDaemonState, readLastResult, type DaemonState, type SyncSummary } from "../runtime/workbench/status.ts";
import { runSyncd } from "../runtime/workbench/syncd.ts";

const FAKE_BINDING = { workspaceId: "ws_test123456789012345678901234567890", workspaceType: "engineering-dev", serverUrl: "http://127.0.0.1:7410" };
const KEY = "A".repeat(32);
const DIST_RUNTIME = fileURLToPath(new URL("../dist/runtime/", import.meta.url));

/** A registered, bound project and a private device state root; no mirror, so nothing touches the network. */
async function fixture(t: test.TestContext): Promise<{ base: string; project: string; env: NodeJS.ProcessEnv }> {
  const base = await mkdtemp(join(tmpdir(), "vibe-resilience-"));
  const project = join(base, "project");
  const stateHome = join(base, "state-home");
  await mkdir(join(project, ".vibe"), { recursive: true });
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const env: NodeJS.ProcessEnv = { ...process.env, VIBE_STATE_HOME: stateHome };
  const dir = stateDir(await realpath(project), env);
  await saveKey(dir, KEY);
  await saveDeviceBinding(dir, FAKE_BINDING);
  await registerWorkspace(project, FAKE_BINDING, env);
  return { base, project, env };
}

function summary(cursor: number, at = Date.now()): SyncSummary {
  return { ok: true, transportOk: true, needsAttention: false, cursor, warnings: [], lastError: null, lastSyncAt: at, pending: 0, pendingTotal: 0, pendingProcessed: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, halted: null, phase: "complete", assets: { pending: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, bytes: 0 }, assetMode: "sse", assetCursor: 0, assetHeadSeq: 0 };
}

function fakeWatcher(): FSWatcher {
  const watcher = { on() { return watcher; }, close() { /* noop */ } } as unknown as FSWatcher;
  return watcher;
}

test("the build identity is unknown when running from source and is read from the build record when compiled", async (t) => {
  assert.deepEqual(buildIdentity(), { version: null, buildHash: null }, "a source checkout has no version or build hash to compare against");
  if (!existsSync(join(DIST_RUNTIME, "build-info.js"))) return t.skip("the compiled runtime is not built");

  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  const record = JSON.parse(await readFile(join(DIST_RUNTIME, "build-info.json"), "utf8")) as { version: string; buildHash: string };
  assert.equal(record.version, pkg.version, "the build record carries the package version");
  assert.match(record.buildHash, /^[0-9a-f]{16}$/u);
  // Loaded by URL because the compiled file has no type declarations of its own.
  const loadBuildInfo = async (dir: string) => (await import(pathToFileURL(join(dir, "build-info.js")).href)) as { buildIdentity(): BuildIdentity };
  assert.deepEqual((await loadBuildInfo(DIST_RUNTIME)).buildIdentity(), record, "the compiled runtime reads the record written next to it");

  // Two copies of one build have the same identity: copying the files never changes it.
  const copy = await mkdtemp(join(tmpdir(), "vibe-build-copy-"));
  t.after(() => rm(copy, { recursive: true, force: true }));
  await mkdir(join(copy, "runtime"), { recursive: true });
  await writeFile(join(copy, "runtime", "build-info.js"), await readFile(join(DIST_RUNTIME, "build-info.js"), "utf8"));
  await writeFile(join(copy, "runtime", "build-info.json"), JSON.stringify(record));
  assert.deepEqual((await loadBuildInfo(join(copy, "runtime"))).buildIdentity(), record);
});

test("versions compare numerically and an unknown version sorts lowest", () => {
  assert.equal(compareVersions("0.1.0", "0.1.0"), 0);
  assert.equal(compareVersions("0.1", "0.1.0"), 0);
  assert.equal(compareVersions("0.1.0", "0.0.9"), 1);
  assert.equal(compareVersions("0.1.0", "0.1.10"), -1);
  assert.equal(compareVersions("0.0.1", null), 1);
  assert.equal(compareVersions(null, "0.0.1"), -1);
  assert.equal(compareVersions(null, null), 0);
  assert.equal(compareVersions("unknown", "0.0.1"), -1);
});

test("per-project daemon state is read only for this exact root and carries the build identity, not a fingerprint", async (t) => {
  const f = await fixture(t);
  const paths = syncPaths(f.project, f.env);
  const state: DaemonState = {
    schemaVersion: 1, token: "t", pid: 123, root: f.project, startedAt: 1_000, heartbeatAt: 1_000, bound: true,
    lastAttemptAt: null, lastSuccessAt: null, lastTrigger: null, lastError: null, halted: null, cursor: 0, pending: 0, conflicts: 0, warnings: [],
    version: "0.1.0", buildHash: "0123456789abcdef",
  };
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });
  await writeFile(paths.daemon, JSON.stringify(state), { mode: 0o600 });
  const read = await readDaemonState(f.project, f.env);
  assert.equal(read?.version, "0.1.0");
  assert.equal(read?.buildHash, "0123456789abcdef");
  assert.deepEqual(read?.assets, { pending: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, bytes: 0 }, "old daemon state gains asset defaults");
  assert.equal(read?.assetMode, "sse");
  assert.equal(read?.assetCursor, 0);
  assert.equal(read?.assetHeadSeq, 0);
  assert.equal("manager" in (read ?? {}), false);
  assert.equal("workerFingerprint" in (read ?? {}), false);
  assert.equal(await readDaemonState(f.project, { VIBE_STATE_HOME: join(f.base, "other-state-home") }), null, "state belongs to one device state root");
  await writeFile(paths.daemon, JSON.stringify({ ...state, schemaVersion: 2 }), { mode: 0o600 });
  assert.equal(await readDaemonState(f.project, f.env), null, "an unknown schema is not trusted");
});

test("startup sync-busy is retried in-process with bounded backoff", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const sleeps: number[] = [];
  let clock = 0;
  await runSyncd({
    env: f.env,
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    tickMs: 1,
    pollIntervalMs: 0,
    reconcileIntervalMs: 0,
    maxTicks: 1,
    enableWatchers: false,
    enableSse: false,
    createMirror: () => ({
      async sync() {
        calls++;
        if (calls <= 2) return { ...summary(calls), ok: false, lastError: "sync busy" };
        return summary(calls);
      },
      async syncAssets() { return summary(0); },
    }),
  });
  assert.equal(calls, 3, "two busy collisions must be retried before the round gives up");
  // The last pause is the 1 ms tick of the main loop; the other two are the busy backoff.
  assert.deepEqual(sleeps.filter(ms => ms !== 1), [200, 500], "the delay grows between the retries and stays bounded");
  const last = await readLastResult(f.project, f.env);
  assert.equal(last?.ok, true);
  assert.equal(last?.trigger, "startup");
  const published = await readDaemonState(f.project, f.env);
  assert.equal(published?.root, f.project, "the service publishes the per-project state the CLI reads");
  const identity = buildIdentity();
  assert.equal(published?.version, identity.version);
  assert.equal(published?.buildHash, identity.buildHash);
});

test("budget exhaustion resumes on the next tick instead of waiting for the periodic interval", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  let clock = 0;
  await runSyncd({
    env: f.env,
    now: () => clock,
    sleep: async () => { clock += 1_000; },
    tickMs: 1,
    pollIntervalMs: 60_000,
    reconcileIntervalMs: 60_000,
    maxTicks: 3,
    enableWatchers: false,
    enableSse: false,
    createMirror: () => ({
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
      async syncAssets() { return summary(0); },
    }),
  });
  assert.equal(calls, 2);
  const last = await readLastResult(f.project, f.env);
  assert.equal(last?.ok, true);
  assert.equal(last?.trigger, "retry");
});

test("asset passes run beside document rounds, keep the heartbeat alive, and abort at shutdown", async (t) => {
  const f = await fixture(t);
  let clock = 0;
  let documentCalls = 0;
  let assetCalls = 0;
  let aborted = false;
  let abortClock = -1;
  await runSyncd({
    env: f.env,
    now: () => clock,
    sleep: async () => { clock += 1_000; },
    tickMs: 1,
    pollIntervalMs: 0,
    reconcileIntervalMs: 0,
    maxTicks: 20,
    enableWatchers: false,
    enableSse: false,
    createMirror: () => ({
      async sync() {
        documentCalls++;
        return summary(documentCalls);
      },
      async syncAssets(signal) {
        assetCalls++;
        return new Promise((resolve) => {
          const finish = () => {
            aborted = true;
            abortClock = clock;
            resolve(summary(0));
          };
          if (signal?.aborted) finish();
          else signal?.addEventListener("abort", finish, { once: true });
        });
      },
    }),
  });
  assert.equal(assetCalls, 1, "one asset pass runs while the document rounds continue");
  assert.equal(documentCalls, 1, "the document pass is not repeated by the asset task");
  assert.equal(aborted, true, "shutdown aborts the in-flight asset pass instead of waiting for it");
  assert.equal(abortClock >= 15_000, true, "the service kept ticking for the full test window");
  const state = await readDaemonState(await realpath(f.project), f.env);
  assert.equal((state?.heartbeatAt ?? 0) >= 15_000, true, "the 15 s heartbeat is published while assets are transferring");
  assert.equal(state?.assets?.pending, 0, "the daemon state carries the asset summary");
});

test("asset results reach the daemon state without overwriting document counters", async (t) => {
  const f = await fixture(t);
  let clock = 0;
  await runSyncd({
    env: f.env,
    now: () => clock,
    sleep: async () => { clock += 1_000; },
    tickMs: 1,
    pollIntervalMs: 0,
    reconcileIntervalMs: 0,
    maxTicks: 2,
    enableWatchers: false,
    enableSse: false,
    createMirror: () => ({
      async sync() {
        return { ...summary(3), pending: 4, pulled: 2, conflicts: 1 };
      },
      async syncAssets() {
        return {
          ...summary(0),
          ok: false,
          needsAttention: true,
          assetMode: "unsupported" as const,
          assetCursor: 7,
          assetHeadSeq: 9,
          assets: { pending: 1, pulled: 2, pushed: 3, skipped: 4, conflicts: 5, bytes: 6_000 },
        };
      },
    }),
  });
  const state = await readDaemonState(await realpath(f.project), f.env);
  assert.equal(state?.cursor, 3, "document cursor remains the document feed's");
  assert.equal(state?.pending, 4);
  assert.equal(state?.conflicts, 1);
  assert.deepEqual(state?.assets, { pending: 1, pulled: 2, pushed: 3, skipped: 4, conflicts: 5, bytes: 6_000 });
  assert.equal(state?.assetCursor, 7);
  assert.equal(state?.assetHeadSeq, 9);
  assert.equal(state?.assetMode, "unsupported");
});

test("watcher remounts failed or late-created watch roots", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-watch-"));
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

  const lateRoot = await mkdtemp(join(tmpdir(), "vibe-watch-late-"));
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
