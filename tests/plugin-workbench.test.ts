import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIdentity } from "../runtime/build-info.ts";
import { inspectProject } from "../runtime/project.ts";
import { loadDeviceBinding, loadKey, saveDeviceBinding, saveKey, stateDir } from "../runtime/workbench/device-state.ts";
import { loadBinding } from "../runtime/workbench/binding.ts";
import { beginDisconnect, disconnectRequested, endDisconnect, resolveProjectRoot, syncPaths } from "../runtime/workbench/paths.ts";
import { processStartIdentity } from "../runtime/workbench/process-identity.ts";
import { loadRegistry, registerWorkspace, registryPath, unregisterWorkspace } from "../runtime/workbench/registry.ts";
import { readLastResult, type SyncSummary } from "../runtime/workbench/status.ts";
import { readSyncdState, runSyncd, type SyncdState } from "../runtime/workbench/syncd.ts";
import { SERVICE_INSTALL_COMMAND, workbenchOperation } from "../runtime/workbench/api.ts";

const FAKE_BINDING = { workspaceId: "ws_test123456789012345678901234567890", workspaceType: "engineering-dev", serverUrl: "http://127.0.0.1:7410" };
const KEY = "A".repeat(32);
const CLI = fileURLToPath(new URL("../scripts/vibe.mjs", import.meta.url));
const DIST_CLI = fileURLToPath(new URL("../dist/runtime/cli.js", import.meta.url));

interface Fixture { base: string; project: string; stateHome: string; env: NodeJS.ProcessEnv }

/** A project with a memory root and its own device state root; nothing is shared with other tests or the real device. */
async function fixture(t: TestContext): Promise<Fixture> {
  const base = await mkdtemp(join(tmpdir(), "vibe-workbench-"));
  const project = join(base, "project");
  const stateHome = join(base, "state-home");
  await mkdir(join(project, ".vibe"), { recursive: true });
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const env = { ...process.env, VIBE_STATE_HOME: stateHome, VIBE_WORKBENCH_LAUNCHD_DIR: join(base, "launchd"), CODEX_HOME: join(base, "codex-home") };
  return { base, project, stateHome, env };
}

/** Runtime entry points that read the device state root from `process.env` get the fixture's root for the test's duration. */
async function useProcessEnv(t: TestContext, env: NodeJS.ProcessEnv): Promise<void> {
  const saved = { VIBE_STATE_HOME: process.env.VIBE_STATE_HOME, VIBE_WORKBENCH_LAUNCHD_DIR: process.env.VIBE_WORKBENCH_LAUNCHD_DIR };
  process.env.VIBE_STATE_HOME = env.VIBE_STATE_HOME;
  process.env.VIBE_WORKBENCH_LAUNCHD_DIR = env.VIBE_WORKBENCH_LAUNCHD_DIR;
  t.after(() => {
    for (const key of ["VIBE_STATE_HOME", "VIBE_WORKBENCH_LAUNCHD_DIR"] as const) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  });
}

async function bind(root: string, env: NodeJS.ProcessEnv): Promise<void> {
  const dir = stateDir(await realpath(root), env);
  await saveKey(dir, KEY);
  await saveDeviceBinding(dir, FAKE_BINDING);
}

function summary(cursor: number, at = Date.now()): SyncSummary {
  return { ok: true, transportOk: true, needsAttention: false, cursor, warnings: [], lastError: null, lastSyncAt: at, pending: 0, pendingTotal: 0, pendingProcessed: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, halted: null, phase: 'complete', assets: { pending: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, bytes: 0 }, assetMode: 'sse', assetCursor: 0, assetHeadSeq: 0 };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function initRepo(dir: string): void {
  git(dir, ["init", "-q"]);
  git(dir, ["add", "."]);
  // A directory that holds nothing but an empty .vibe/ has nothing to commit; the commit is allowed to be empty.
  git(dir, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "init"]);
}

function runCli(env: NodeJS.ProcessEnv, cwd: string, args: string[], input?: object) {
  const result = spawnSync(process.execPath, [CLI, ...args, ...(input ? ["--input", "-"] : [])], {
    cwd,
    env,
    encoding: "utf8",
    input: input ? JSON.stringify(input) : undefined,
    windowsHide: true,
    timeout: 30_000,
  });
  assert.equal(result.status, 0, `${args.join(" ")} failed: ${result.stderr}`);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

/** Every file below `dir`, as sorted relative paths; an empty list when the directory does not exist. */
async function filesUnder(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1)).sort();
}

test("P08: project root resolution is shared for subdirectories, worktrees, symlinks and separate projects", async (t) => {
  const { base, project } = await fixture(t);
  const nested = join(project, "a", "b");
  await mkdir(nested, { recursive: true });
  initRepo(project);

  const canonicalProject = await realpath(project);
  assert.equal(await resolveProjectRoot(nested), canonicalProject);

  const worktree = join(base, "worktree");
  git(project, ["worktree", "add", "-q", worktree, "-b", "test-worktree"]);
  const worktreeNested = join(worktree, "src");
  await mkdir(worktreeNested, { recursive: true });
  assert.equal(await resolveProjectRoot(worktreeNested), canonicalProject);

  const link = join(base, "project-link");
  try {
    await symlink(project, link, "dir");
    assert.equal(await resolveProjectRoot(join(link, "a", "b")), canonicalProject);
  } catch (error) {
    // Windows without Developer Mode cannot create symlinks.
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  }

  const empty = join(base, "empty");
  await mkdir(empty);
  assert.equal(await resolveProjectRoot(empty), null, "without .vibe and without allowFresh there is no project root");
  assert.equal(await resolveProjectRoot(empty, true), await realpath(empty));
  git(empty, ["init", "-q"]);
  const freshSub = join(empty, "nested");
  await mkdir(freshSub);
  assert.equal(await resolveProjectRoot(freshSub, true), await realpath(empty), "a fresh project uses its Git top-level");
});

test("project inspect and the Workbench resolve the same root inside a monorepo", async (t) => {
  const { base } = await fixture(t);
  const mono = join(base, "mono");
  const app = join(mono, "apps", "web");
  await mkdir(join(mono, ".vibe"), { recursive: true });
  await mkdir(app, { recursive: true });
  await writeFile(join(mono, ".vibe", "progress.md"), "# progress\n", "utf8");
  await writeFile(join(app, "index.js"), "export {};\n", "utf8");
  initRepo(mono);

  const inspected = await inspectProject(app);
  assert.equal(inspected.memoryRoot, await realpath(mono));
  assert.equal(inspected.memoryRootSource, "git-common-root", "the repository root owns .vibe and is the Git common root");
  assert.equal(inspected.workspaceRoot, await realpath(app));
  assert.equal(await resolveProjectRoot(app), inspected.memoryRoot, "Workbench state is keyed by the memory root, not by the Git top-level or the start directory");
  assert.equal(await resolveProjectRoot(mono), inspected.memoryRoot, "the repository root and its sub-directory share one project state");
  const workbenchRoot = await resolveProjectRoot(app);
  assert.ok(workbenchRoot);
  assert.equal(stateDir(workbenchRoot, { VIBE_STATE_HOME: base }), join(base, "projects", createHash("sha256").update(inspected.memoryRoot).digest("hex").slice(0, 16)), "one per-project state directory for the whole monorepo");
});

test("CLI: project inspect and workbench status report the same project root for a monorepo sub-directory", { skip: !existsSync(DIST_CLI) }, async (t) => {
  const { base, env } = await fixture(t);
  const mono = join(base, "mono");
  const app = join(mono, "apps", "web");
  await mkdir(join(mono, ".vibe"), { recursive: true });
  await mkdir(app, { recursive: true });
  await writeFile(join(mono, ".vibe", "progress.md"), "# progress\n", "utf8");
  initRepo(mono);

  const inspected = await runCli(env, base, ["project", "inspect"], { workspaceRoot: app });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.memoryRoot, await realpath(mono));
  const status = await runCli(env, base, ["workbench", "status"], { workspaceRoot: app });
  assert.equal(status.ok, true);
  assert.equal(status.bound, false);
  assert.equal(status.root, inspected.memoryRoot, "workbench status must not fall back to the Git top-level or the sub-directory");
});

test("CLI: read-only commands start no sync service and write nothing under the device state root", { skip: !existsSync(DIST_CLI) || process.platform === "win32" }, async (t) => {
  const { base, project, stateHome, env } = await fixture(t);
  const taskId = "vibe-readonly-20261211";
  const started = runCli(env, base, ["task", "start"], { workspaceRoot: project, task: { id: taskId, title: "Read only", goal: "Be read back", doneWhen: ["read back"], policy: "balanced" } });
  assert.equal(started.ok, true);
  // Only the Task file in the project and its ownership receipt exist; the receipt was written by the explicit `task start`.
  const before = await filesUnder(stateHome);
  assert.deepEqual(before, [join("task-receipts", createHash("sha256").update(await realpath(project)).digest("hex"), `${taskId}.json`)]);

  // A service started for this project would be told its state root on the command line.
  const serviceProcesses = (): string[] => execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" })
    .split("\n").filter(line => line.includes(stateHome) && /syncd\.[jt]s/u.test(line));
  const inspected = runCli(env, base, ["project", "inspect"], { workspaceRoot: project });
  const fetched = runCli(env, base, ["task", "get"], { workspaceRoot: project, taskId });
  const status = runCli(env, base, ["workbench", "status"], { workspaceRoot: project });
  assert.equal(inspected.ok, true);
  assert.equal(fetched.ok, true);
  assert.equal(fetched.ownership, "codex-owned");
  assert.equal(status.ok, true);
  assert.equal(status.bound, false);

  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(await filesUnder(stateHome), before, "read-only commands must not leave a file under the state root");
  for (const daemonFile of ["syncd/syncd.json", "syncd/syncd.lock", "syncd/syncd.log", "sync-registry.json"]) {
    assert.equal(existsSync(join(stateHome, ...daemonFile.split("/"))), false, `${daemonFile} must not be created by a read-only command`);
  }
  assert.deepEqual(serviceProcesses(), [], "no sync service process is left running for this state root");
});

test("P04: the disconnect marker is token-scoped; disconnect unregisters the project and clears credentials", async (t) => {
  const f = await fixture(t);
  await useProcessEnv(t, f.env);
  await bind(f.project, f.env);
  const root = await realpath(f.project);

  const marker = await beginDisconnect(f.project, f.env);
  assert.equal(await disconnectRequested(f.project, f.env), true);
  await endDisconnect(f.project, "wrong-token", f.env);
  assert.equal(await disconnectRequested(f.project, f.env), true, "another operation's marker is left alone");
  await endDisconnect(f.project, marker, f.env);
  assert.equal(await disconnectRequested(f.project, f.env), false);

  const status = await workbenchOperation("status", { workspaceRoot: f.project });
  assert.equal(status.bound, true);
  assert.equal(existsSync(registryPath(f.env)), false, "status does not register the workspace");

  await registerWorkspace(f.project, FAKE_BINDING, f.env);
  assert.equal((await loadRegistry(f.env)).workspaces[root]?.workspaceId, FAKE_BINDING.workspaceId);
  const result = await workbenchOperation("disconnect", { workspaceRoot: f.project });
  assert.equal(result.status, "disconnected");
  assert.equal("code" in result, false, "disconnect does not report an incomplete stop of a worker");
  assert.equal(await loadBinding(f.project, f.env), null);
  const dir = stateDir(root, f.env);
  assert.equal(await loadDeviceBinding(dir), null);
  assert.equal(await loadKey(dir), null);
  assert.equal(await disconnectRequested(f.project, f.env), false, "a finished disconnect leaves no marker behind");
  assert.deepEqual(Object.keys((await loadRegistry(f.env)).workspaces), [], "the project is unregistered, so the sync service stops syncing it");
  assert.equal(await unregisterWorkspace(f.project, f.env), false);
});

test("per-project sync paths live under <state home>/projects/<root hash>/sync", async (t) => {
  const { base, project, stateHome, env } = await fixture(t);
  const root = await realpath(project);
  const paths = syncPaths(root, env);
  const rootHash = createHash("sha256").update(root).digest("hex").slice(0, 16);
  assert.equal(paths.dir, join(stateHome, "projects", rootHash, "sync"));
  assert.deepEqual(Object.keys(paths).sort(), ["daemon", "daemonLock", "dir", "disconnect", "log", "result"]);
  assert.equal(paths.daemon, join(paths.dir, "daemon.json"));
  assert.equal(paths.daemonLock, join(paths.dir, "daemon.lock"));
  assert.equal(paths.disconnect, join(paths.dir, "disconnect.json"));
  assert.equal(paths.log, join(paths.dir, "daemon.log"));
  assert.equal(paths.result, join(paths.dir, "last-result.json"));
});

test("P07: a file change syncs after the debounce; the periodic sync remains the fallback", async (t) => {
  const f = await fixture(t);
  await bind(f.project, f.env);
  await registerWorkspace(f.project, FAKE_BINDING, f.env);
  // The file watcher stamps a change with the real time, so the virtual clock follows real elapsed time.
  const start = Date.now();
  const clock = () => start + (Date.now() - start);
  let calls = 0;
  let changed = false;
  await runSyncd({
    env: f.env,
    now: clock,
    sleep: async () => {
      if (!changed) {
        // Reach the moment of the change without spending ticks.
        const remaining = start + 300 - Date.now();
        if (remaining > 0) { await new Promise(resolve => setTimeout(resolve, remaining)); return; }
        changed = true;
        await writeFile(join(f.project, ".vibe", "progress.md"), "# changed\n", "utf8");
      }
      // Real time for the filesystem event to arrive; the sync decision uses the real clock, so ticks wait for it.
      await new Promise(resolve => setTimeout(resolve, 1));
    },
    tickMs: 1,
    pollIntervalMs: 0,
    reconcileIntervalMs: 0,
    debounceMs: 500,
    // Every tick after the change waits a millisecond or more: the 500 ms debounce, then a wide margin.
    maxTicks: 900,
    enableSse: false,
    createMirror: () => ({ async sync() { calls++; return summary(calls); }, async syncAssets() { return summary(0); } }),
  });
  assert.equal(calls, 2, "startup plus one debounced file-change sync");
  const last = await readLastResult(await realpath(f.project), f.env);
  assert.equal(last?.trigger, "file-change");
});

test("the periodic sync runs when nothing else triggers, and the service publishes its build identity", async (t) => {
  const f = await fixture(t);
  await bind(f.project, f.env);
  await registerWorkspace(f.project, FAKE_BINDING, f.env);
  let clock = 0;
  let calls = 0;
  const observed: Array<SyncdState | null> = [];
  await runSyncd({
    env: f.env,
    now: () => clock,
    sleep: async () => { clock += 1_000; },
    tickMs: 1,
    pollIntervalMs: 10_000,
    reconcileIntervalMs: 10_000,
    maxTicks: 21,
    enableWatchers: false,
    enableSse: false,
    createMirror: () => ({
      async sync() {
        calls++;
        if (calls === 1) observed.push(await readSyncdState(f.env));
        return summary(calls);
      },
      async syncAssets() { return summary(0); },
    }),
  });
  assert.equal(calls, 3, "startup, then one sync per polling interval");
  const last = await readLastResult(await realpath(f.project), f.env);
  assert.equal(last?.trigger, "periodic");
  const identity = buildIdentity();
  assert.equal(observed[0]?.version, identity.version);
  assert.equal(observed[0]?.buildHash, identity.buildHash);
  assert.equal("fingerprint" in (observed[0] ?? {}), false, "the build identity replaces the file fingerprint");
  assert.equal(observed[0]?.managedBy, null, "started by hand, not by an OS service manager");
  assert.equal(await readSyncdState(f.env), null, "a stopped service removes its state file");
});

test("launchd keeps publishing heartbeats during an in-budget document transfer", { timeout: 50_000 }, async t => {
  const f = await fixture(t);
  await bind(f.project, f.env);
  await registerWorkspace(f.project, FAKE_BINDING, f.env);
  let observed = false;
  await runSyncd({
    env: { ...f.env, VIBE_WORKBENCH_SYNCD_MANAGED: "launchd" },
    maxTicks: 1, tickMs: 1, enableWatchers: false, enableSse: false, syncBudgetMs: 30_000,
    createMirror: () => ({
      async sync() {
        const initial = await readSyncdState(f.env);
        const deadline = Date.now() + 25_000;
        while (Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 250));
          const state = await readSyncdState(f.env);
          if (initial && state && initial.token === state.token && state.heartbeatAt > initial.heartbeatAt) {
            observed = true;
            break;
          }
        }
        return summary(1);
      },
      async syncAssets() { return summary(0); },
    }),
  });
  assert.ok(observed, "a slow transfer does not starve the global heartbeat");
});

test("CLI: doctor compares the running sync service with the CLI build and points at the install command", { skip: !existsSync(DIST_CLI) }, async (t) => {
  const f = await fixture(t);
  // The compiled CLI knows its build; a source checkout has no version to compare against.
  const build = JSON.parse(await readFile(DIST_CLI.replace(/[\\/]cli\.js$/u, "/build-info.json"), "utf8")) as { version: string; buildHash: string };
  assert.match(build.version, /^\d+\.\d+\.\d+$/u);
  const writeServiceState = async (version: string | null, buildHash: string | null, age = 0) => {
    const dir = join(f.stateHome, "syncd");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(dir, "syncd.json"), JSON.stringify({
      schemaVersion: 1, pid: process.pid, pidStartedAt: processStartIdentity(process.pid), token: "live", version, buildHash,
      clientId: "vibe-doctor", managedBy: null, state: "running", startedAt: Date.now() - age, heartbeatAt: Date.now() - age, workspaces: {},
    }), { mode: 0o600 });
  };
  const checks = async () => {
    const report = runCli(f.env, f.base, ["workbench", "doctor"]);
    return { report, checks: report.checks as Array<{ name: string; status: string; detail: string; remediation?: string }> };
  };

  await writeServiceState(build.version, build.buildHash);
  const current = await checks();
  assert.equal(current.report.healthy, true);
  assert.equal(current.checks.find(item => item.name === "syncd_process")?.status, "pass");
  const osService = current.checks.find(item => item.name === "os_service");
  assert.equal(osService?.status, "warn");
  if (osService?.detail.includes("is not registered")) {
    assert.equal(osService.remediation, `Ask the user, then run \`${SERVICE_INSTALL_COMMAND}\` to register OS auto-start.`);
  } else {
    // A host that already runs the service reports the fixture state root as a stale entry instead.
    assert.match(osService?.detail ?? "", /points to another version/u);
  }

  await writeServiceState(build.version, build.buildHash, 600_000);
  const stale = await checks();
  assert.equal(stale.report.healthy, false);
  assert.equal((runCli(f.env, f.base, ["workbench", "status"]).syncd as { running: boolean }).running, false);
  assert.equal(stale.checks.find(item => item.name === "syncd_process")?.status, "fail");
  await writeServiceState("0.0.1", "another-build");
  const outdated = await checks();
  const syncProcess = outdated.checks.find(item => item.name === "syncd_process");
  assert.equal(syncProcess?.status, "warn", "a service older than the CLI is reported, not silently accepted");
  assert.match(syncProcess?.detail ?? "", /runs version 0\.0\.1/u, "the detail names the version the service runs");
  assert.equal(syncProcess?.remediation, `Run \`${SERVICE_INSTALL_COMMAND}\` to restart vibe-syncd on the installed build.`);
  assert.ok((outdated.report.remediation as string[]).includes(syncProcess.remediation!), "the remediation is collected at the top level");
});

test("CLI: doctor reports whether Codex has trusted this plugin's SessionStart hook", { skip: !existsSync(DIST_CLI) }, async (t) => {
  const f = await fixture(t);
  const codexHome = join(f.base, "codex-home");
  const env = { ...f.env, CODEX_HOME: codexHome };
  const hookTrust = () => (runCli(env, f.base, ["workbench", "doctor"]).checks as Array<{ name: string; status: string; detail: string; remediation?: string }>)
    .find(item => item.name === "hook_trust");

  // No config.toml at all: never opened a Codex session against this CODEX_HOME.
  const missing = hookTrust();
  assert.equal(missing?.status, "warn");
  assert.match(missing?.detail ?? "", /No .*config\.toml/u);
  assert.match(missing?.remediation ?? "", /Trust all hooks/u);

  // A config.toml with unrelated content, and no matching [hooks.state] entry.
  await mkdir(codexHome, { recursive: true });
  await writeFile(join(codexHome, "config.toml"), "[some_other_section]\nkey = \"value\"\n");
  const untrusted = hookTrust();
  assert.equal(untrusted?.status, "warn");
  assert.match(untrusted?.detail ?? "", /no \[hooks\.state\] entry/u);

  // A config.toml carrying this plugin's trust record. Real Codex 0.176 writes the event as
  // `session_start`; the M0 probe-era shape used `SessionStart`. Both must be recognized.
  for (const event of ["session_start", "SessionStart"]) {
    await writeFile(
      join(codexHome, "config.toml"),
      `[hooks.state."vibe-coding@vibe-coding-codex:hooks.json:${event}:0:0"]\ntrusted_hash = "x"\ntrusted_content_hash = "y"\n`,
    );
    const trusted = hookTrust();
    assert.equal(trusted?.status, "pass", `trust record with event ${event} is recognized`);
    assert.match(trusted?.detail ?? "", /records a trust decision/u);
    assert.equal(trusted?.remediation, undefined);
  }
});

