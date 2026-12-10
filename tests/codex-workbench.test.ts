import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadDeviceBinding, loadKey, saveDeviceBinding, saveKey, stateDir } from "../runtime/workbench/device-state.ts";
import { loadBinding } from "../runtime/workbench/binding.ts";
import {
  activityMtime,
  configPluginState,
  daemonStatus,
  detectHostInfo,
  liveHostCount,
  listSessions,
  pluginEnabled,
  processCommand,
  processStartToken,
  registerSession,
  startDaemon,
  stopDaemon,
  touchActivity,
  unregisterSession,
  urgentMtime,
  type HostInfo,
} from "../runtime/codex/workbench/control.ts";
import { beginDisconnect, codexSyncPaths, disconnectRequested, endDisconnect, resolveProjectRoot } from "../runtime/codex/workbench/paths.ts";
import { releaseDaemonLock, runDaemon, type SyncEngine } from "../runtime/codex/workbench/daemon.ts";
import { dispatchHook } from "../runtime/codex/workbench/hooks.ts";
import { readLastResult, type SyncSummary } from "../runtime/codex/workbench/status.ts";
import { workbenchOperation } from "../runtime/codex/workbench/api.ts";

const FAKE_BINDING = { workspaceId: "ws_test123456789012345678901234567890", workspaceType: "engineering-dev", serverUrl: "http://127.0.0.1:7410" };
const KEY = "A".repeat(32);

interface Fixture { base: string; project: string; config: string; pluginRoot: string }

async function fixture(t: test.TestContext): Promise<Fixture> {
  const base = await mkdtemp(join(tmpdir(), "vibe-codex-workbench-"));
  const project = join(base, "project");
  const config = join(base, "config");
  const pluginRoot = join(base, "plugin");
  await mkdir(join(project, ".vibe"), { recursive: true });
  await mkdir(config, { recursive: true });
  await mkdir(join(pluginRoot, ".codex-plugin"), { recursive: true });
  await writeFile(join(pluginRoot, ".codex-plugin", "plugin.json"), "{}\n");
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { base, project, config, pluginRoot };
}

function envFor(f: Pick<Fixture, "config" | "pluginRoot">, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    OPENCODE_CONFIG_DIR: f.config,
    CODEX_HOME: join(f.config, "codex"),
    VIBE_WORKBENCH_PLUGIN_ROOT: f.pluginRoot,
    VIBE_WORKBENCH_PLUGIN_NAME: "vibe-coding",
    VIBE_WORKBENCH_MARKETPLACE: "test-market",
    ...extra,
  };
}

function testHost(): HostInfo {
  return {
    pid: process.pid,
    startedAt: processStartToken(process.pid),
    command: processCommand(process.pid),
    verified: true,
  };
}

async function bind(root: string, env: NodeJS.ProcessEnv): Promise<void> {
  const dir = stateDir(await realpath(root), env);
  await saveKey(dir, KEY);
  await saveDeviceBinding(dir, FAKE_BINDING);
}

function summary(cursor: number, at = Date.now()): SyncSummary {
  return { ok: true, cursor, warnings: [], lastError: null, lastSyncAt: at, pending: 0, conflicts: 0, halted: null };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

test("P08: project root resolution is shared for subdirectories, worktrees, symlinks and separate projects", async (t) => {
  const { base, project } = await fixture(t);
  const nested = join(project, "a", "b");
  await mkdir(nested, { recursive: true });
  git(project, ["init"]);
  git(project, ["config", "user.name", "Test"]);
  git(project, ["config", "user.email", "test@example.invalid"]);
  git(project, ["add", "."]);
  git(project, ["commit", "--allow-empty", "-m", "init"]);

  const canonicalProject = await realpath(project);
  assert.equal(await resolveProjectRoot(nested), canonicalProject);

  const worktree = join(base, "worktree");
  git(project, ["worktree", "add", worktree, "-b", "test-worktree"]);
  const worktreeNested = join(worktree, "src");
  await mkdir(worktreeNested, { recursive: true });
  assert.equal(await resolveProjectRoot(worktreeNested), canonicalProject);

  const link = join(base, "project-link");
  await symlink(project, link, "dir");
  assert.equal(await resolveProjectRoot(join(link, "a", "b")), canonicalProject);

  const empty = join(base, "empty");
  await mkdir(empty);
  assert.equal(await resolveProjectRoot(empty), null);
  assert.equal(await resolveProjectRoot(empty, true), await realpath(empty));
  git(empty,["init"]);
  const freshSub = join(empty,"nested"); await mkdir(freshSub);
  assert.equal(await resolveProjectRoot(freshSub,true),await realpath(empty));
});

test("P02/P06: sessions are idempotent and unverified, stale or reused hosts are discarded", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  const first = await registerSession(f.project, { sessionId: "one", hostPid: process.pid, hostVerified: true, cwd: f.project, now: 100 }, env);
  const again = await registerSession(f.project, { sessionId: "one", hostPid: process.pid, hostVerified: true, cwd: f.project, now: 200 }, env);
  assert.equal(again.startedAt, first.startedAt);
  assert.equal(again.lastSeen, 200);
  await registerSession(f.project, { sessionId: "two", hostPid: process.pid, hostVerified: true, cwd: f.project }, env);
  assert.equal((await listSessions(f.project, env)).length, 2);

  await unregisterSession(f.project, "one", env);
  assert.deepEqual((await listSessions(f.project, env)).map(item => item.sessionId), ["two"]);

  await registerSession(f.project, { sessionId: "stale", hostPid: 99_999_999, hostVerified: true, cwd: f.project }, env);
  await registerSession(f.project, { sessionId: "unverified", hostPid: process.pid, hostVerified: false, cwd: f.project }, env);
  await registerSession(f.project, { sessionId: "reused", hostPid: process.pid, hostVerified: true, hostStartedAt: "definitely-not-this-process", cwd: f.project }, env);
  await registerSession(f.project, { sessionId: "wrong-command", hostPid: process.pid, hostVerified: true, hostCommand: "definitely-not-this-process", cwd: f.project }, env);

  assert.deepEqual((await listSessions(f.project, env)).map(item => item.sessionId), ["two"]);
});

test("P01: two chats ending before the first tick do not end the project; only the last host exit does", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  await bind(f.project, env);
  const hosts = await Promise.all(["one", "two"].map(async (sessionId) => {
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    const exited = once(child, "exit");
    const stop = async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; };
    t.after(stop);
    const startedAt = processStartToken(child.pid!);
    assert.ok(startedAt);
    const host = { pid: child.pid!, verified: true, startedAt, command: null };
    await dispatchHook({ hook_event_name: "SessionStart", session_id: sessionId, cwd: f.project }, { env, host, manageDaemon: false });
    await dispatchHook({ hook_event_name: "SessionEnd", session_id: sessionId, cwd: f.project }, { env, manageDaemon: false });
    return stop;
  }));
  assert.equal((await listSessions(f.project, env)).length, 0);
  assert.equal(await liveHostCount(f.project, env), 2);

  let clock = 0;
  const attempts: number[] = [];
  await runDaemon({
    root: f.project, env, isPluginEnabled: async () => true, now: () => clock,
    mirror: { async sync() { attempts.push(clock); return summary(attempts.length); } },
    sleep: async () => {
      clock += 10_000;
      if (clock === 10_000) await hosts[0]!();
      if (clock === 1_000_000) await hosts[1]!();
    },
    intervalMs: 10_000, maxTicks: 110,
  });
  assert.equal(attempts.length, 100);
  assert.equal(attempts.at(-1), 990_000, "no transfers during the hostless grace");
  assert.equal(clock, 1_030_000);
  assert.equal(await liveHostCount(f.project, env), 0);
  assert.match(await readFile(codexSyncPaths(f.project, env).log, "utf8"), /reason=no-live-project-host/);
  assert.equal(await daemonStatus(f.project, env), null);
});

test("host discovery prefers the desktop to its short-lived children, without matching shell arguments", () => {
  const inspect = (exes: string[]) => (pid: number) => exes[pid - 2]
    ? { pid, ppid: pid - 1, startedAt: String(pid), executable: exes[pid - 2]! } : null;
  assert.equal(detectHostInfo(4, inspect(["/Applications/ChatGPT.app/Contents/MacOS/ChatGPT", "/usr/bin/codex", "/bin/sh"]))?.pid, 2);
  assert.equal(detectHostInfo(4, inspect(["Codex.exe", "codex.exe", "node.exe"]))?.pid, 2);
  assert.equal(detectHostInfo(3, inspect(["/usr/bin/codex", "/bin/bash"]))?.pid, 2);
  assert.equal(detectHostInfo(2, inspect(["/bin/bash"])), null);
});

test("P05: daemon fails closed when the plugin is disabled or unknown, and stops after a later disable", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  await bind(f.project, env);
  await registerSession(f.project, { sessionId: "plugin", hostPid: process.pid, hostStartedAt: processStartToken(process.pid), hostVerified: true, cwd: f.project }, env);

  let calls = 0;
  const mirror: SyncEngine = { async sync() { calls++; return summary(calls); } };
  await runDaemon({ root: f.project, env, mirror, isPluginEnabled: async () => false, maxTicks: 3 });
  assert.equal(calls, 0);

  let checks = 0;
  let clock = 0;
  await runDaemon({
    root: f.project,
    env,
    mirror,
    isPluginEnabled: async () => (++checks === 1),
    now: () => clock,
    sleep: async () => { clock += 10_000; },
    tickMs: 1,
    intervalMs: 10_000,
    maxTicks: 5,
  });
  assert.equal(calls, 1, "one sync before the five-second status refresh observes the disable");
});

test("P03: one live daemon, safe partial-lock recovery and stale-lock reclamation", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  await bind(f.project, env);
  await registerSession(f.project, { sessionId: "lock", hostPid: process.pid, hostStartedAt: processStartToken(process.pid), hostVerified: true, cwd: f.project }, env);

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const firstEntered = new Promise<void>(resolve => { entered = resolve; });
  let firstCalls = 0;
  const first = runDaemon({
    root: f.project,
    env,
    mirror: { async sync() { firstCalls++; entered(); await gate; return summary(1); } },
    isPluginEnabled: async () => true,
    tickMs: 2,
    intervalMs: 1,
    maxTicks: 1,
  });
  await firstEntered;

  let secondCalls = 0;
  await runDaemon({
    root: f.project,
    env,
    mirror: { async sync() { secondCalls++; return summary(2); } },
    isPluginEnabled: async () => true,
    tickMs: 2,
    intervalMs: 1,
    maxTicks: 1,
  });
  assert.equal(secondCalls, 0, "a concurrent daemon must not enter the mirror");
  release();
  await first;
  assert.equal(firstCalls, 1);

  const paths = codexSyncPaths(f.project, env);
  await writeFile(paths.daemonLock, JSON.stringify({ pid: 99_999_999, token: "dead-owner", startedAt: 0, pidStartedAt: null }), { mode: 0o600 });
  let staleCalls = 0;
  await runDaemon({
    root: f.project,
    env,
    mirror: { async sync() { staleCalls++; return summary(3); } },
    isPluginEnabled: async () => true,
    tickMs: 2,
    intervalMs: 1,
    maxTicks: 1,
  });
  assert.equal(staleCalls, 1, "a dead owner must be reclaimed");

  await writeFile(paths.daemonLock, "", { mode: 0o600 });
  let partialCalls = 0;
  await runDaemon({
    root: f.project,
    env,
    mirror: { async sync() { partialCalls++; return summary(4); } },
    isPluginEnabled: async () => true,
    tickMs: 2,
    intervalMs: 1,
    maxTicks: 1,
  });
  assert.equal(partialCalls, 0, "a freshly created but not yet written lock must not be stolen");
  assert.equal(await readFile(paths.daemonLock, "utf8"), "", "the initializing lock is left untouched");

  const old = new Date(Date.now() - 5_000);
  await utimes(paths.daemonLock, old, old);
  await runDaemon({
    root: f.project,
    env,
    mirror: { async sync() { partialCalls++; return summary(5); } },
    isPluginEnabled: async () => true,
    tickMs: 2,
    intervalMs: 1,
    maxTicks: 1,
  });
  assert.equal(partialCalls, 0, "an ambiguous legacy lock is never stolen based on age");
  await rm(paths.daemonLock, { force: true });

  await writeFile(paths.daemonLock, JSON.stringify({ pid: process.pid, token: "new-owner", startedAt: 1, pidStartedAt: null }), { mode: 0o600 });
  await writeFile(paths.daemon, JSON.stringify({ schemaVersion: 1, token: "new-owner", pid: process.pid, root: f.project, startedAt: 1, heartbeatAt: 1, bound: true }), { mode: 0o600 });
  await releaseDaemonLock(f.project, env, "old-owner");
  assert.equal(JSON.parse(await readFile(paths.daemonLock, "utf8")).token, "new-owner");
  assert.equal(JSON.parse(await readFile(paths.daemon, "utf8")).token, "new-owner");
  await rm(paths.daemonLock, { force: true });
  await rm(paths.daemon, { force: true });
});

test("P03: startDaemon rejects a reused daemon PID and keeps a verified live daemon", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  await bind(f.project, env);
  const stub = join(f.base, "stub-daemon.mjs");
  await writeFile(stub, "process.exit(0);\n");
  const pluginList = JSON.stringify({ installed: [{ pluginId: "vibe-coding@test-market", installed: true, enabled: true }] });
  const paths = codexSyncPaths(f.project, env);
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });

  await writeFile(paths.daemon, JSON.stringify({
    schemaVersion: 1, token: "old", pid: process.pid, pidStartedAt: "definitely-not-this-process", root: f.project,
    startedAt: 0, heartbeatAt: Date.now(), bound: true, lastAttemptAt: null, lastSuccessAt: null, lastTrigger: null,
    lastError: null, halted: null, cursor: 0, pending: 0, conflicts: 0, warnings: [],
  }), { mode: 0o600 });
  const reused = await startDaemon(f.project, { env, daemonPath: stub, runPluginList: () => pluginList });
  assert.equal(reused.started, true, "a reused PID is not a running daemon");

  await writeFile(paths.daemon, JSON.stringify({
    schemaVersion: 1, token: "live", pid: process.pid, pidStartedAt: null, root: f.project,
    startedAt: 0, heartbeatAt: 0, bound: true, lastAttemptAt: null, lastSuccessAt: null, lastTrigger: null,
    lastError: null, halted: null, cursor: 0, pending: 0, conflicts: 0, warnings: [],
  }), { mode: 0o600 });
  const live = await startDaemon(f.project, { env, daemonPath: stub, runPluginList: () => pluginList });
  assert.equal(live.started, false);
  assert.equal(live.reason, "running");
  await rm(paths.daemon, { force: true });
});

test("P04: disconnect marker blocks restarts, and disconnect clears credentials before releasing the marker", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  await bind(f.project, env);

  const marker = await beginDisconnect(f.project, env);
  assert.equal(await disconnectRequested(f.project, env), true);
  const blocked = await startDaemon(f.project, {
    env,
    runPluginList: () => JSON.stringify({ installed: [{ pluginId: "vibe-coding@test-market", installed: true, enabled: true }] }),
  });
  assert.equal(blocked.started, false);
  assert.equal(blocked.reason, "disconnecting");
  await endDisconnect(f.project, "wrong-token", env);
  assert.equal(await disconnectRequested(f.project, env), true);
  await endDisconnect(f.project, marker, env);
  assert.equal(await disconnectRequested(f.project, env), false);

  const saved = new Map<string, string | undefined>();
  for (const key of ["OPENCODE_CONFIG_DIR", "CODEX_HOME"] as const) {
    saved.set(key, process.env[key]);
    process.env[key] = env[key];
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  await bind(f.project, env);
  const result = await workbenchOperation("disconnect", { workspaceRoot: f.project });
  assert.equal(result.status, "disconnected");
  assert.equal(await loadBinding(f.project), null);
  const dir = stateDir(await realpath(f.project));
  assert.equal(await loadDeviceBinding(dir), null);
  assert.equal(await loadKey(dir), null);
  assert.equal(await disconnectRequested(f.project), false);

  let syncs = 0;
  await dispatchHook(
    { hook_event_name: "UserPromptSubmit", session_id: "after-disconnect", cwd: f.project },
    { host: testHost(), env, manageDaemon: false, mirror: { async sync() { syncs++; return summary(1); } } },
  );
  assert.equal(syncs, 0, "an unbound project must not make a new sync request");
});

test("P02/P06/P07: hooks register before binding, repair the session, and ignore read-only tools", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  let syncs = 0;
  const mirror: SyncEngine = { async sync() { syncs++; return summary(1); } };

  await dispatchHook({ hook_event_name: "SessionStart", session_id: "s1", cwd: f.project }, { host: testHost(), env, manageDaemon: false });
  assert.deepEqual((await listSessions(f.project, env)).map(item => item.sessionId), ["s1"], "registration happens before binding");

  await bind(f.project, env);
  assert.equal(await activityMtime(f.project, env), null);
  await dispatchHook({ hook_event_name: "PostToolUse", session_id: "s1", cwd: f.project, tool_name: "Read" }, { host: testHost(), env, manageDaemon: false });
  assert.equal(await activityMtime(f.project, env), null, "a read-only tool must not touch write activity");

  await dispatchHook({ hook_event_name: "PostToolUse", session_id: "s1", cwd: f.project, tool_name: "apply_patch" }, { host: testHost(), env, manageDaemon: false });
  const afterPatch = await activityMtime(f.project, env);
  assert.ok(afterPatch !== null, "apply_patch must touch write activity");

  await new Promise(resolve => setTimeout(resolve, 25));
  await dispatchHook({ hook_event_name: "PostToolUse", session_id: "s1", cwd: f.project, tool_name: "Bash" }, { host: testHost(), env, manageDaemon: false });
  assert.ok((await activityMtime(f.project, env))! > afterPatch!, "Bash must touch write activity too");

  await dispatchHook({ hook_event_name: "UserPromptSubmit", session_id: "s1", cwd: f.project }, { host: testHost(), env, manageDaemon: false, mirror });
  assert.equal(syncs, 1);
  assert.equal((await listSessions(f.project, env)).length, 1);

  const unverifiedHost: HostInfo = { ...testHost(), verified: false };
  await dispatchHook({ hook_event_name: "SessionStart", session_id: "fake", cwd: f.project }, { host: unverifiedHost, env, manageDaemon: false });
  assert.equal((await listSessions(f.project, env)).some(item => item.sessionId === "fake"), false, "unverified hosts may not create sessions");

  await dispatchHook({ hook_event_name: "SessionStart", session_id: "s2", cwd: f.project }, { host: testHost(), env, manageDaemon: false });
  await dispatchHook({ hook_event_name: "SessionEnd", session_id: "s1", cwd: f.project }, { env, manageDaemon: false });
  assert.deepEqual((await listSessions(f.project, env)).map(item => item.sessionId), ["s2"]);
});

test("P07: write activity syncs only after the two-second debounce; periodic sync remains the fallback", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  await bind(f.project, env);
  await registerSession(f.project, { sessionId: "debounce", hostPid: process.pid, hostStartedAt: processStartToken(process.pid), hostVerified: true, cwd: f.project }, env);

  let clock = 0;
  let calls = 0;
  let touched = false;
  const mirror: SyncEngine = { async sync() { calls++; return summary(calls, clock); } };
  await runDaemon({
    root: f.project,
    env,
    mirror,
    isPluginEnabled: async () => true,
    now: () => clock,
    sleep: async () => {
      clock += 1_000;
      if (!touched) {
        touched = true;
        await touchActivity(f.project, env);
        const at = new Date(clock);
        await utimes(codexSyncPaths(f.project, env).activity, at, at);
      }
    },
    tickMs: 1,
    intervalMs: 0,
    debounceMs: 2_000,
    maxTicks: 6,
  });
  assert.equal(calls, 1, "only the debounced write should trigger");
  const last = await readLastResult(f.project, env);
  assert.equal(last?.trigger, "debounced-write");
});

test("P05: plugin state is fail-closed for disabled, unreadable and uninstalled configurations", async (t) => {
  const f = await fixture(t);
  const name = "vibe-coding";
  const marketplace = "test-market";
  const home = join(f.base, "codex-home");
  await mkdir(home);
  await writeFile(join(home, "config.toml"), `[plugins."vibe-coding@test-market"]\nenabled = false\n`);

  assert.equal(configPluginState(`[plugins."vibe-coding@test-market"]\nenabled = false\n`, name, marketplace), "disabled");
  assert.equal(configPluginState(`[plugins."vibe-coding@test-market"]\nenabled = true\n`, name, marketplace), "enabled");
  assert.equal(configPluginState("[plugins.other]\nenabled = true\n", name, marketplace), "disabled");
  assert.equal(configPluginState(`[plugins."vibe-coding@test-market"]\n`, name, marketplace), "unknown");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CODEX_HOME: home,
    VIBE_WORKBENCH_PLUGIN_NAME: name,
    VIBE_WORKBENCH_MARKETPLACE: marketplace,
    VIBE_WORKBENCH_PLUGIN_ROOT: f.pluginRoot,
  };
  const enabled = JSON.stringify({ installed: [{ pluginId: "vibe-coding@test-market", installed: true, enabled: true }] });
  const disabled = JSON.stringify({ installed: [{ pluginId: "vibe-coding@test-market", installed: true, enabled: false }] });
  const uninstalled = JSON.stringify({ installed: [] });

  assert.equal(await pluginEnabled(env, { runPluginList: () => enabled }), true);
  assert.equal(await pluginEnabled(env, { runPluginList: () => disabled }), false);
  await writeFile(join(home, "config.toml"), `[plugins."vibe-coding@test-market"]\nenabled = true\n`);
  assert.equal(await pluginEnabled(env, { runPluginList: () => uninstalled }), false, "an uninstalled plugin must override a stale config section");

  await rm(join(f.pluginRoot, ".codex-plugin", "plugin.json"));
  assert.equal(await pluginEnabled(env, { runPluginList: () => enabled }), false, "missing plugin files cannot be authorized");
});

test("unbound daemon performs no sync and no binding lookup side effects", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  await registerSession(f.project, { sessionId: "unbound", hostPid: process.pid, hostStartedAt: processStartToken(process.pid), hostVerified: true, cwd: f.project }, env);
  let calls = 0;
  await runDaemon({
    root: f.project,
    env,
    mirror: { async sync() { calls++; return summary(1); } },
    isPluginEnabled: async () => true,
    tickMs: 2,
    intervalMs: 1,
    maxTicks: 3,
  });
  assert.equal(calls, 0);
  assert.equal(await loadBinding(f.project, env), null);
});

test("P04: stopDaemon confirms a live stub process is gone and removes its owned lock", async (t) => {
  const f = await fixture(t);
  const env = envFor(f);
  const script = join(f.base, "sleep-daemon.mjs");
  await writeFile(script, "process.on('SIGTERM', () => process.exit(0));\nsetInterval(() => {}, 1000);\n");
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [script], { stdio: "ignore", detached: true });
  child.unref();
  const startedAt = processStartToken(child.pid!); assert.ok(startedAt);
  t.after(() => { try { process.kill(child.pid!, "SIGKILL"); } catch { /* already gone */ } });

  const paths = codexSyncPaths(f.project, env);
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });
  await writeFile(paths.daemon, JSON.stringify({
    schemaVersion: 1, token: "stub", pid: child.pid, pidStartedAt: startedAt, root: f.project,
    startedAt: 0, heartbeatAt: Date.now(), bound: true, lastAttemptAt: null, lastSuccessAt: null, lastTrigger: null,
    lastError: null, halted: null, cursor: 0, pending: 0, conflicts: 0, warnings: [],
  }), { mode: 0o600 });
  await writeFile(paths.daemonLock, JSON.stringify({ pid: child.pid, token: "stub", startedAt: 0, pidStartedAt: startedAt }), { mode: 0o600 });

  assert.equal(await stopDaemon(f.project, { env, timeoutMs: 3_000, killTimeoutMs: 1_000 }), true);
  assert.equal(await readFile(paths.daemonLock, "utf8").then(() => true).catch(() => false), false);
  assert.equal(await readFile(paths.daemon, "utf8").then(() => true).catch(() => false), false);
});
