import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { hashContent } from "../shared/team-contracts/manifest.ts";
import { connectWorkspace } from "../runtime/workbench/binding.ts";
import { TeamMirror } from "../runtime/workbench/mirror.ts";
import { saveDeviceBinding, saveKey, stateDir, stateHome } from "../runtime/workbench/device-state.ts";
import { beginDisconnect, disconnectRequested, endDisconnect } from "../runtime/workbench/paths.ts";
import { ensureClientId, listRegisteredWorkspaces, loadRegistry, registerWorkspace, registryPath, unregisterWorkspace } from "../runtime/workbench/registry.ts";
import {
  buildWindowsSchtasksCreateArgs,
  inspectSyncService,
  installSyncService,
  MACOS_SERVICE_LABEL,
  macOsPlistPath,
  parseLaunchdLabel,
  parseLaunchdProgramArguments,
  parseLaunchdScriptPath,
  renderLaunchdPlist,
  renderWindowsLauncher,
  stableRuntimeDir,
  stableSyncdLauncherPath,
  stableSyncdScriptPath,
  uninstallSyncService,
  WINDOWS_TASK_NAME,
  windowsWscriptPath,
  type ExecRunner,
} from "../runtime/workbench/service.ts";
import { launchAgents } from "../runtime/workbench/launchd.ts";
import { parseSseBlock, WorkspaceSseClient, type SseEvent, type SseStatus } from "../runtime/workbench/sse.ts";
import { readSyncdState, runSyncd, stopSyncd, syncdPaths } from "../runtime/workbench/syncd.ts";
import { workbenchOperation } from "../runtime/workbench/api.ts";

const KEY = "S".repeat(32);
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(REPO_ROOT, "dist");
const SYNCD_SOURCE = fileURLToPath(new URL("../runtime/workbench/syncd.ts", import.meta.url));
const BINDING = { workspaceId: "ws_123456789012345678901234567890", workspaceType: "engineering-dev", serverUrl: "http://127.0.0.1:7410" };

type Call = { file: string; args: string[] };

/** Model separate jobs, using a real isolated worker for identity and readiness. */
function launchdExec(t: test.TestContext, env: NodeJS.ProcessEnv, compiled = false) {
  const calls: Call[] = [];
  const jobs = new Map<string, { path: string; args: string[]; child?: ChildProcess }>();
  const launch = (path: string, start = true) => {
    const xml = readFileSync(path, "utf8");
    const label = parseLaunchdLabel(xml)!;
    const args = parseLaunchdProgramArguments(xml);
    let child: ChildProcess | undefined;
    if (start && !label.endsWith(".watchdog")) {
      child = spawn(process.execPath, compiled ? args.slice(1) : ["--experimental-strip-types", SYNCD_SOURCE, ...args.slice(2)], {
        env: { ...env, VIBE_WORKBENCH_SYNCD_MANAGED: "launchd" }, stdio: "ignore", windowsHide: true,
      });
      const exit = once(child, "exit");
      t.after(async () => { if (child?.exitCode === null && !child.signalCode) child.kill(); await exit; });
    }
    jobs.set(label, { path, args, child });
  };
  const exec: ExecRunner = (file, args) => {
    calls.push({ file, args });
    assert.equal(file, "launchctl");
    const label = args[1].split("/").at(-1)!;
    const job = jobs.get(label);
    if (args[0] === "bootstrap") launch(args[2]);
    if (args[0] === "bootout") { job?.child?.kill(); jobs.delete(label); }
    if (args[0] === "print") {
      if (!job) throw Object.assign(new Error("no job"), { status: 113, stderr: `Could not find service "${label}" in domain` });
      return `path = ${job.path}\narguments = {\n${job.args.join("\n")}\n}\n${job.child ? `pid = ${job.child.pid}` : ""}`;
    }
    return "";
  };
  return { exec, calls, jobs, launch };
}

async function tempDir(t: test.TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return false;
}

test("global registry registers, deduplicates, persists clientId, and unregisters cleanly", async (t) => {
  const base = await tempDir(t, "vibe-registry-");
  const proj = join(base, "proj");
  const env = { ...process.env, VIBE_STATE_HOME: join(base, "state-home") };
  await mkdir(proj, { recursive: true });

  const c1 = await ensureClientId(env);
  const c2 = await ensureClientId(env);
  assert.equal(c1, c2, "clientId must be stable across calls");
  assert.equal(registryPath(env), join(base, "state-home", "sync-registry.json"), "the registry is machine-level, not per project");

  await registerWorkspace(proj, BINDING, env, 1000);
  const list = await listRegisteredWorkspaces(env);
  assert.equal(list.length, 1);
  assert.equal(list[0].root, await realpath(proj));
  assert.equal(list[0].workspaceId, BINDING.workspaceId);

  assert.equal(await unregisterWorkspace(proj, env), true);
  assert.equal((await listRegisteredWorkspaces(env)).length, 0);
  assert.equal((await loadRegistry(env)).clientId, c1, "unregistering one workspace keeps the device identity");
});

test("macOS service definition: own label, --state-root, no plugin variables, replaceable only by itself", async (t) => {
  const base = await tempDir(t, "vibe-service-mac-");
  const launchdDir = join(base, "LaunchAgents");
  const stateRoot = join(base, "state-home");
  await mkdir(launchdDir, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  const env = { ...process.env, VIBE_STATE_HOME: stateRoot, VIBE_WORKBENCH_LAUNCHD_DIR: launchdDir };
  await ensureClientId(env);
  assert.ok(existsSync(registryPath(env)));

  const nodePath = process.execPath;
  // A previous installation of this state root: the entry is inside <state root>/runtime.
  const stable = stableSyncdScriptPath(env);
  const [main, watch] = launchAgents(env, 501);
  const previous = renderLaunchdPlist({ label: main.label, nodePath, scriptPath: stable, stateRoot, logPath: join(stateRoot, "syncd", "launchd.log") });
  await writeFile(macOsPlistPath(env), previous, "utf8");

  const { exec, calls, launch } = launchdExec(t, env);
  launch(main.path, false);
  const installed = await installSyncService({ env, platform: "darwin", nodePath, distDir: DIST, exec, uid: 501 });
  assert.equal(installed.ok, true);
  assert.equal(installed.manager, "launchd");
  assert.equal(installed.label, main.label);
  assert.equal(launchAgents({}, 501)[0].label, MACOS_SERVICE_LABEL);
  assert.notEqual(main.label, MACOS_SERVICE_LABEL, "sandbox must not use the real job label");
  assert.equal(MACOS_SERVICE_LABEL, "com.vibe-coding.codex.syncd");
  assert.equal(installed.scriptPath, stable);
  assert.equal(installed.configPath, macOsPlistPath(env));
  assert.equal(installed.configPath, join(launchdDir, `${main.label}.plist`));

  const plist = await readFile(macOsPlistPath(env), "utf8");
  assert.equal(parseLaunchdLabel(plist), main.label);
  assert.deepEqual(parseLaunchdProgramArguments(plist), [nodePath, stable, "--state-root", stateRoot], "the service is told its state root explicitly");
  assert.equal(parseLaunchdScriptPath(plist), stable);
  assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/u);
  assert.doesNotMatch(plist, /PLUGIN|MARKETPLACE|SKILL/u, "the definition carries no host-plugin variable");

  const changes = calls.filter(call => call.args[0] !== "print");
  assert.deepEqual(changes.map(c => c.args), [["bootout", main.target], ["bootstrap", "gui/501", main.path], ["bootstrap", "gui/501", watch.path]]);
  const watchdog = await readFile(watch.path, "utf8");
  assert.match(watchdog, /StartInterval<\/key>\s*<integer>60/u);
  assert.doesNotMatch(watchdog, /KeepAlive|RunAtLoad/u);
  assert.equal(parseLaunchdProgramArguments(watchdog)[1], join(stable, "..", "mac-watchdog.js"));

  const status = await inspectSyncService({ env, platform: "darwin", exec, uid: 501 });
  assert.equal(status.installed, true);
  assert.equal(status.loaded, true);
  assert.equal(status.watchdogLoaded, true);
  assert.equal(status.configuredScriptPath, stable);
  assert.equal(status.configuredNodePath, nodePath, "doctor reports the interpreter recorded in the definition");
  assert.equal(status.nodePathExists, true);
  assert.equal(status.scriptPath, stable, "status names the entry of the current build");
  assert.equal(status.matchesCurrentBuild, true);
  assert.equal(status.detail, "registered_and_loaded");

  await mkdir(join(stateRoot, "runtime", "0.1.0", "dist"), { recursive: true });
  const uninstalled = await uninstallSyncService({ env, platform: "darwin", scriptPath: stable, exec, uid: 501 });
  assert.equal(uninstalled.ok, true);
  assert.equal(uninstalled.action, "uninstalled");
  assert.deepEqual(calls.filter(c => c.args[0] === "bootout").slice(-2).map(c => c.args[1]), [watch.target, main.target]);
  assert.equal(existsSync(watch.path), false);
  assert.equal(existsSync(macOsPlistPath(env)), false);
  assert.equal(existsSync(registryPath(env)), true, "uninstall must preserve sync-registry.json");
  assert.equal(existsSync(join(stateRoot, "runtime")), false, "uninstall removes the stable runtime copy");
  assert.deepEqual((await readdir(stateRoot)).sort(), ["sync-registry.json", "syncd"], "uninstall keeps the registry and the service log directory");
});

test("macOS watchdog registration failure restores a running worker, not just its plist", async t => {
  const base = await tempDir(t, "vibe-mac-upgrade-");
  const env = { ...process.env, VIBE_STATE_HOME: join(base, "root"), VIBE_WORKBENCH_LAUNCHD_DIR: join(base, "agents") };
  const [main, watch] = launchAgents(env, 501);
  const { exec } = launchdExec(t, env);
  const options = { env, platform: "darwin" as const, exec, distDir: DIST, uid: 501 };
  await installSyncService(options);
  const before = await readSyncdState(env);
  let fail = true;
  const injected: ExecRunner = (file, args) => {
    if (args[0] === "bootstrap" && args[2] === watch.path && fail) {
      fail = false;
      throw new Error("watchdog bootstrap failed");
    }
    return exec(file, args);
  };
  await assert.rejects(installSyncService({ ...options, exec: injected }), { message: "watchdog bootstrap failed" });
  const after = await readSyncdState(env);
  assert.ok(before && after && before.token !== after.token);
  const status = await inspectSyncService(options);
  assert.equal(status.label, main.label);
  assert.equal(status.servicePid, after.pid);
  assert.equal(status.watchdogLoaded, true);
  await uninstallSyncService(options);
});

test("doctor reports a service interpreter that no longer exists", async (t) => {
  const base = await tempDir(t, "vibe-service-interpreter-");
  const launchdDir = join(base, "LaunchAgents");
  const stateRoot = join(base, "state-home");
  await mkdir(launchdDir, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  const env = { ...process.env, VIBE_STATE_HOME: stateRoot, VIBE_WORKBENCH_LAUNCHD_DIR: launchdDir };
  const missingNode = join(base, "removed", "node");
  const stable = stableSyncdScriptPath(env);
  await writeFile(macOsPlistPath(env), renderLaunchdPlist({ nodePath: missingNode, scriptPath: stable, stateRoot, logPath: join(base, "syncd.log") }), "utf8");
  const { exec } = launchdExec(t, env);
  const status = await inspectSyncService({ env, platform: "darwin", exec, uid: 501 });
  assert.equal(status.configuredNodePath, missingNode);
  assert.equal(status.nodePathExists, false);
});

test("macOS refuses to replace a service definition that belongs to another installation", async (t) => {
  const base = await tempDir(t, "vibe-service-foreign-mac-");
  const launchdDir = join(base, "LaunchAgents");
  const stateRoot = join(base, "state-home");
  await mkdir(launchdDir, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  const env = { ...process.env, VIBE_STATE_HOME: stateRoot, VIBE_WORKBENCH_LAUNCHD_DIR: launchdDir };
  const nodePath = process.execPath;
  const plistPath = macOsPlistPath(env);
  const stable = stableSyncdScriptPath(env);
  const foreign = [
    { name: "another label", xml: renderLaunchdPlist({ label: "com.example.other.syncd", nodePath, scriptPath: stable, stateRoot, logPath: join(base, "other.log") }) },
    { name: "an entry outside this state root", xml: renderLaunchdPlist({ label: launchAgents(env, 501)[0].label, nodePath, scriptPath: join(base, "elsewhere", "syncd.js"), stateRoot, logPath: join(base, "other.log") }) },
  ];
  for (const { name, xml } of foreign) {
    await writeFile(plistPath, xml, "utf8");
    const { exec, calls } = launchdExec(t, env);
    await assert.rejects(
      () => installSyncService({ env, platform: "darwin", nodePath, scriptPath: stable, distDir: null, exec, uid: 501 }),
      /belongs to another installation and was left untouched/u,
      name,
    );
    assert.equal(await readFile(plistPath, "utf8"), xml, `${name}: the definition is not rewritten`);
    assert.deepEqual(calls, [], `${name}: nothing is unloaded or loaded`);
  }
  assert.equal(existsSync(join(stateRoot, "runtime")), false, "a refused installation leaves no runtime copy behind");
});

test("Windows service definition: own task name, --state-root, never forced, and ownership refusal", async (t) => {
  const base = await tempDir(t, "vibe-service-win-");
  const stateRoot = join(base, "state-home");
  await mkdir(stateRoot, { recursive: true });
  const env = { ...process.env, VIBE_STATE_HOME: stateRoot };
  const nodePath = "C:\\node\\node.exe";
  const scriptPath = "C:\\vibe\\syncd.js";

  assert.equal(WINDOWS_TASK_NAME, "VibeCodingCodexSyncd");
  const launcherPath = stableSyncdLauncherPath(env);
  const createArgs = buildWindowsSchtasksCreateArgs({ launcherPath, env });
  assert.deepEqual(createArgs, [
    "/Create", "/TN", "VibeCodingCodexSyncd", "/SC", "ONLOGON", "/TR", `"${windowsWscriptPath(env)}" //B //NoLogo "${launcherPath}"`,
  ], "the task runs the hidden launcher, never node.exe directly");
  assert.equal(createArgs.includes("/F"), false, "an existing task is never overwritten blindly");
  assert.match(renderWindowsLauncher({ nodePath, scriptPath: join(base, "syncd.ts"), stateRoot }), /--experimental-strip-types/u, "a source entry is run with type stripping");
  assert.match(renderWindowsLauncher({ nodePath, scriptPath, stateRoot }), /VIBE_SYNCD_LAUNCHER/u, "the launcher marks its child so the child exits when wscript does");

  // `schtasks /Query /V /FO CSV`: a header and one record. The column order is the same in every UI language.
  const CSV_HEADER = '"HostName","TaskName","Next Run Time","Status","Logon Mode","Last Run Time","Last Result","Author","Task To Run","Start Date"';
  const query = (command: string, status = "Running", header = CSV_HEADER, lastResult = "267009") =>
    [header, `"PC","\\${WINDOWS_TASK_NAME}","N/A","${status}","Interactive only","N/A","${lastResult}","user","${command.replaceAll('"', '""')}","N/A"`].join("\r\n");
  let registered = "";
  const calls: Call[] = [];
  const exec: ExecRunner = (file, args) => {
    calls.push({ file, args });
    if (args[0] === "/Query") {
      if (!registered) throw new Error("not registered");
      return query(registered);
    }
    return "";
  };
  const stable = stableSyncdScriptPath(env);
  const options = { env, platform: "win32" as const, nodePath, scriptPath: stable, distDir: null, exec };
  const installed = await installSyncService(options);
  assert.equal(installed.ok, true);
  assert.equal(installed.manager, "schtasks");
  assert.equal(installed.label, WINDOWS_TASK_NAME);
  assert.deepEqual(calls.map(call => call.args[0]), ["/Query", "/End", "/Delete", "/Create", "/Run"], "the task is checked for ownership, a leftover of this installation is removed, then it is created and started");
  assert.equal(calls.find(call => call.args[0] === "/Create")?.args.includes("/F"), false, "creation is never forced");
  assert.equal(calls[0]?.args[2], WINDOWS_TASK_NAME);

  registered = `"${windowsWscriptPath(env)}" //B //NoLogo "${launcherPath}"`;
  calls.length = 0;
  const again = await installSyncService(options);
  assert.equal(again.ok, true, "a task of this state root is replaced");
  assert.deepEqual(calls.map(call => call.args[0]), ["/Query", "/End", "/Delete", "/Create", "/Run"], "the owned task is stopped and removed before it is created again");
  const status = await inspectSyncService({ env, platform: "win32", exec });
  assert.equal(status.installed, true);
  assert.equal(status.loaded, true);
  assert.equal(status.launcherPath, launcherPath);
  assert.equal(status.configuredScriptPath, launcherPath);
  assert.equal(status.configuredNodePath, nodePath, "the interpreter is read back from the launcher");
  assert.equal(status.matchesCurrentBuild, true);
  assert.equal(status.detail, "registered_and_running");

  registered = `"C:\\other\\node.exe" "C:\\other-install\\syncd.js" --state-root "C:\\other"`;
  calls.length = 0;
  const launcherBefore = await readFile(stableSyncdLauncherPath(env));
  await assert.rejects(() => installSyncService(options), /belongs to another installation and was left untouched/u);
  assert.deepEqual(calls.map(call => call.args[0]), ["/Query"], "the foreign task is only read; it is never created, run, ended or deleted");
  assert.deepEqual(await readFile(stableSyncdLauncherPath(env)), launcherBefore, "a refused installation writes nothing");

  // A localized UI translates the header; column positions and CSV quoting do not change.
  const LOCALIZED_HEADER = '"主机名","任务名","下次运行时间","模式","登录模式","上次运行时间","上次结果","作者","要运行的任务","开始日期"';
  const localizedExec: ExecRunner = (file, args) => { calls.push({ file, args }); return query(registered, "Running", LOCALIZED_HEADER); };
  assert.equal((await inspectSyncService({ env, platform: "win32", exec: localizedExec })).configuredScriptPath, "C:\\other-install\\syncd.js");

  calls.length = 0;
  const uninstalled = await uninstallSyncService({ env, platform: "win32", nodePath, scriptPath: stable, distDir: null, exec });
  assert.equal(uninstalled.ok, true);
  assert.equal(uninstalled.manager, "schtasks");
  assert.deepEqual(calls.map(call => call.args[0]), ["/End", "/Delete"]);
});

test("a refused installation writes nothing even when a compiled runtime would be copied", { skip: !existsSync(join(DIST, "runtime", "workbench", "syncd.js")) }, async (t) => {
  const base = await tempDir(t, "vibe-service-refused-copy-");
  const launchdDir = join(base, "LaunchAgents");
  const stateRoot = join(base, "state-home");
  await mkdir(launchdDir, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  const env = { ...process.env, VIBE_STATE_HOME: stateRoot, VIBE_WORKBENCH_LAUNCHD_DIR: launchdDir };
  const nodePath = process.execPath;
  // The default entry of a compiled installation: a copy would be made under <state root>/runtime/<version>.
  const entry = join(base, "plugin-cache", "dist", "runtime", "workbench", "syncd.js");
  await mkdir(join(entry, ".."), { recursive: true });
  await writeFile(entry, "", "utf8");
  await writeFile(macOsPlistPath(env), renderLaunchdPlist({ label: "com.example.other.syncd", nodePath, scriptPath: join(base, "elsewhere", "syncd.js"), stateRoot, logPath: join(base, "other.log") }), "utf8");
  const { exec, calls } = launchdExec(t, env);
  await assert.rejects(() => installSyncService({ env, platform: "darwin", nodePath, scriptPath: entry, distDir: DIST, exec, uid: 501 }), /belongs to another installation/u);
  assert.deepEqual(calls, []);
  assert.deepEqual(await readdir(stateRoot), [], "the refusal comes before any file is written");
});

test("installation copies the compiled runtime to <state root>/runtime/<version> and runs that copy", { skip: !existsSync(join(DIST, "runtime", "workbench", "syncd.js")) }, async (t) => {
  const base = await tempDir(t, "vibe-service-stable-");
  const launchdDir = join(base, "LaunchAgents");
  const stateRoot = join(base, "state-home");
  await mkdir(launchdDir, { recursive: true });
  await mkdir(stateRoot, { recursive: true });
  const env = { ...process.env, VIBE_STATE_HOME: stateRoot, VIBE_WORKBENCH_LAUNCHD_DIR: launchdDir };
  const nodePath = process.execPath;
  // The plugin cache the host may clean up at any time.
  const cacheEntry = join(base, "plugin-cache", "dist", "runtime", "workbench", "syncd.js");
  await mkdir(join(cacheEntry, ".."), { recursive: true });
  await writeFile(cacheEntry, "", "utf8");

  const { exec } = launchdExec(t, env, true);
  const moduleUrl = new URL("../dist/runtime/workbench/service.js", import.meta.url);
  const service: typeof import("../runtime/workbench/service.ts") = await import(moduleUrl.href);
  const options = { env, platform: "darwin" as const, nodePath, scriptPath: cacheEntry, distDir: DIST, exec, uid: 501 };
  const installed = await service.installSyncService(options);
  const stable = service.stableSyncdScriptPath(env);
  assert.equal(installed.scriptPath, stable);
  const build = JSON.parse(await readFile(join(DIST, "runtime", "build-info.json"), "utf8"));
  assert.equal((await readSyncdState(env))?.buildHash, build.buildHash);
  assert.equal(service.stableRuntimeDir(env), join(stateRoot, "runtime", build.version), "the copy is keyed by the build version");
  assert.equal(stable, join(service.stableRuntimeDir(env), "dist", "runtime", "workbench", "syncd.js"));
  assert.equal(existsSync(stable), true, "the service entry exists in the stable copy");
  const copied = JSON.parse(await readFile(join(service.stableRuntimeDir(env), "dist", "runtime", "build-info.json"), "utf8")) as { buildHash: string };
  assert.equal(copied.buildHash, JSON.parse(await readFile(join(DIST, "runtime", "build-info.json"), "utf8")).buildHash, "the copy is the same build");
  const plist = await readFile(macOsPlistPath(env), "utf8");
  assert.deepEqual(parseLaunchdProgramArguments(plist), [nodePath, stable, "--state-root", stateRoot], "the service runs the stable copy, not the plugin cache");
  assert.equal(JSON.stringify(plist).includes("plugin-cache"), false);
  const status = await service.inspectSyncService({ env, platform: "darwin", exec, uid: 501 });
  assert.equal(status.matchesCurrentBuild, true);
  assert.equal(status.scriptPath, stable);
  await service.uninstallSyncService(options);
});

/** Starts the real service entry with its own state root; the registry is empty, so it never contacts a server. */
async function startService(t: test.TestContext, stateRoot: string, ignoredStateRoot: string): Promise<{ child: ChildProcess; exited: Promise<unknown[]> }> {
  const child = spawn(process.execPath, ["--experimental-strip-types", SYNCD_SOURCE, "--state-root", stateRoot], {
    env: { ...process.env, VIBE_STATE_HOME: ignoredStateRoot },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited.catch(() => {});
  });
  const env = { VIBE_STATE_HOME: stateRoot };
  const ready = await waitFor(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`syncd exited early: ${output}`);
    return (await readSyncdState(env))?.pid === child.pid;
  }, 15_000);
  assert.equal(ready, true, `syncd must publish its state: ${output}`);
  return { child, exited };
}

test("the service entry takes --state-root, is a singleton per state root, and is stopped only by an explicit stop", { skip: process.platform === "win32", timeout: 60_000 }, async (t) => {
  const stateRoot = await tempDir(t, "vibe-syncd-root-");
  const ignoredStateRoot = await tempDir(t, "vibe-syncd-ignored-");
  const env = { VIBE_STATE_HOME: stateRoot };

  const relative = spawn(process.execPath, ["--experimental-strip-types", SYNCD_SOURCE, "--state-root", "relative/state"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let relativeError = "";
  relative.stderr.on("data", chunk => { relativeError += chunk; });
  const [relativeCode] = await once(relative, "exit");
  assert.equal(relativeCode, 2);
  assert.match(relativeError, /--state-root must be an absolute path/u);

  const { child, exited } = await startService(t, stateRoot, ignoredStateRoot);
  const state = await readSyncdState(env);
  assert.equal(state?.managedBy, null, "started by hand; launchd sets the managed marker");
  assert.equal(state?.state, "running");
  assert.deepEqual(state?.workspaces, {});
  assert.equal("fingerprint" in (state ?? {}), false);
  assert.equal(state?.version, null, "started from source: no build record");
  assert.equal(existsSync(join(ignoredStateRoot, "syncd")), false, "--state-root wins over the inherited environment variable");
  assert.equal(existsSync(syncdPaths(env).lock), true, "the state root is locked by one service");

  await runSyncd({ env: { ...process.env, ...env }, maxTicks: 1, createMirror: () => { throw new Error("a second service must not sync anything"); } });
  assert.equal((await readSyncdState(env))?.pid, child.pid, "a second service in the same state root exits and leaves the running one alone");
  assert.equal(child.exitCode, null);

  assert.equal(await stopSyncd({ VIBE_STATE_HOME: join(stateRoot, "other") }, 1_000), true, "stopping an unused state root is a no-op");
  assert.equal(await stopSyncd(env, 10_000), true, "the service is stopped by the explicit stop");
  assert.deepEqual(await exited, [0, null], "the service exits cleanly on SIGTERM");
  assert.equal(existsSync(syncdPaths(env).log), true, "the service keeps its own log under the state root");
  assert.equal(existsSync(syncdPaths(env).state), false);
  assert.equal(existsSync(syncdPaths(env).lock), false, "the stopped service releases its lock");
});

test("stopSyncd only signals a service whose process identity is proven; stale records are reclaimed", { skip: process.platform === "win32", timeout: 30_000 }, async (t) => {
  const stateRoot = await tempDir(t, "vibe-syncd-stop-");
  const env = { VIBE_STATE_HOME: stateRoot };
  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { stdio: "ignore", windowsHide: true });
  const bystanderExited = once(bystander, "exit");
  t.after(async () => { if (bystander.exitCode === null && bystander.signalCode === null) bystander.kill("SIGKILL"); await bystanderExited.catch(() => {}); });
  assert.ok(bystander.pid, "the bystander process has a PID");
  const record = (pid: number, pidStartedAt: string | null, token: string) => JSON.stringify({
    schemaVersion: 1, pid, pidStartedAt, token, version: null, buildHash: null,
    clientId: "vibe-stop", managedBy: null, state: "running", startedAt: Date.now(), heartbeatAt: Date.now(), workspaces: {},
  });
  await mkdir(syncdPaths(env).dir, { recursive: true, mode: 0o700 });

  // A reused PID is not the service: nothing is signalled and the stale record is removed.
  await writeFile(syncdPaths(env).state, record(bystander.pid, "not-the-start-identity-of-this-process", "reused-pid"), { mode: 0o600 });
  assert.equal(await stopSyncd(env, 1_000), true);
  assert.equal(bystander.exitCode, null, "a process that only reuses the PID is never signalled");
  assert.equal(existsSync(syncdPaths(env).state), false, "the record of the process that once owned the PID is reclaimed");

  // A live PID whose start identity is unknown cannot be proven to be the service: fail closed.
  await writeFile(syncdPaths(env).state, record(bystander.pid, null, "unknown-identity"), { mode: 0o600 });
  assert.equal(await stopSyncd(env, 1_000), false, "an unproven identity is not signalled");
  assert.equal(bystander.exitCode, null);
  assert.equal(existsSync(syncdPaths(env).state), true, "and its record is kept for the operator to inspect");

  await writeFile(syncdPaths(env).state, record(99_999_999, null, "dead"), { mode: 0o600 });
  assert.equal(await stopSyncd(env, 1_000), true);
  assert.equal(existsSync(syncdPaths(env).state), false, "the record of a dead service is cleaned up");
});

test("disconnect unregisters the project from the running sync service and leaves the service running", { timeout: 30_000 }, async (t) => {
  const base = await tempDir(t, "vibe-syncd-disconnect-");
  const project = join(base, "project");
  const env = { ...process.env, VIBE_STATE_HOME: join(base, "state-home") };
  await mkdir(join(project, ".vibe"), { recursive: true });
  const root = await realpath(project);
  const dir = stateDir(root, env);
  await saveKey(dir, KEY);
  await saveDeviceBinding(dir, BINDING);
  await registerWorkspace(root, BINDING, env);

  let finished = false;
  let syncs = 0;
  const service = runSyncd({
    env,
    tickMs: 100,
    pollIntervalMs: 0,
    reconcileIntervalMs: 0,
    maxTicks: 40,
    enableWatchers: false,
    enableSse: false,
    createMirror: () => {
      const empty = () => ({ ok: true, transportOk: true, needsAttention: false, cursor: 0, warnings: [], lastError: null, lastSyncAt: 0, pending: 0, pendingTotal: 0, pendingProcessed: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, halted: null, phase: "complete" as const, assets: { pending: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, bytes: 0 }, assetMode: "sse" as const, assetCursor: 0, assetHeadSeq: 0 });
      return { async sync() { syncs++; return empty(); }, async syncAssets() { return empty(); } };
    },
  }).finally(() => { finished = true; });
  t.after(() => process.emit("SIGTERM"));
  assert.equal(await waitFor(async () => Object.keys((await readSyncdState(env))?.workspaces ?? {}).length === 1), true, "the service picks the registered project up");
  assert.equal(syncs, 1, "startup sync");

  const marker = await beginDisconnect(root, env);
  assert.equal(await disconnectRequested(root, env), true);
  await endDisconnect(root, marker, env);
  const saved = process.env.VIBE_STATE_HOME;
  process.env.VIBE_STATE_HOME = env.VIBE_STATE_HOME;
  t.after(() => { if (saved === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = saved; });
  const result = await workbenchOperation("disconnect", { workspaceRoot: project });
  assert.equal(result.status, "disconnected");
  assert.equal(finished, false, "disconnect does not stop the machine-level sync service");
  assert.equal(await disconnectRequested(root, env), false);

  const detached = await waitFor(async () => Object.keys((await readSyncdState(env))?.workspaces ?? {}).length === 0);
  assert.equal(detached, true, "the service drops the project once it is unregistered");
  assert.equal(finished, false, "...and keeps running for other projects");
  assert.equal((await readSyncdState(env))?.state, "running");
  assert.deepEqual(Object.keys((await loadRegistry(env)).workspaces), []);
  process.emit("SIGTERM");
  await service;
});

test("SSE client parses frames, degrades on 404, and reconnects with backoff", async (t) => {
  const parsed = parseSseBlock("id: 4\nevent: change\ndata: {\"seq\":4}");
  assert.deepEqual(parsed, { id: "4", event: "change", data: '{"seq":4}' });

  const statuses: SseStatus[] = [];
  const client404 = new WorkspaceSseClient({
    serverUrl: "http://127.0.0.1:9",
    workspaceId: "ws_1",
    token: KEY,
    getCursor: () => 0,
    onEvent: () => {},
    onStatus: (s) => statuses.push(s),
    fetchImpl: async () => new Response("Not Found", { status: 404 }),
  });
  t.after(() => client404.close());
  client404.start();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(client404.currentStatus, "unsupported");
  assert.ok(statuses.includes("unsupported"));
});

test("vibe-syncd syncs in real time via SSE, falls back to polling on 404, and reports doctor diagnostics", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "vibe-syncd-e2e-"));
  const stateHome = join(base, "state-home");
  const projA = join(base, "proj-a");
  const projB = join(base, "proj-b");
  await mkdir(stateHome, { recursive: true });
  await mkdir(projA, { recursive: true });
  await mkdir(projB, { recursive: true });
  const savedHome = process.env.VIBE_STATE_HOME;
  const savedCodexHome = process.env.CODEX_HOME;
  process.env.VIBE_STATE_HOME = stateHome;
  process.env.CODEX_HOME = join(base, "codex-home");
  t.after(async () => {
    if (savedHome === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = savedHome;
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedCodexHome;
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // Minimal in-memory Workbench server with SSE support (toggleable for fallback test).
  let sseEnabled = true;
  const docs = new Map<string, { version: number; content: string | null }>();
  const changes: Array<{ seq: number; path: string; op: "upsert" | "delete"; version: number; hash?: string; content?: string }> = [];
  const assets = new Map<string, { version: number; bytes: Buffer; hash: string; mediaType: string }>();
  const assetChanges: Array<{ seq: number; path: string; op: "upsert" | "delete"; version: number; hash?: string; size?: number; mediaType?: string; originClientId?: string }> = [];
  const subscribers = new Set<http.ServerResponse>();
  const putDoc = (path: string, content: string | null, originClientId?: string) => {
    const version = (docs.get(path)?.version ?? 0) + 1;
    docs.set(path, { version, content });
    const seq = changes.length + 1;
    const op: "upsert" | "delete" = content === null ? "delete" : "upsert";
    changes.push({ seq, path, op, version, ...(content === null ? {} : { hash: hashContent(content), content }) });
    const frame = `id: ${seq}\nevent: change\ndata: ${JSON.stringify({ seq, path, op, version, ...(originClientId ? { originClientId } : {}) })}\n\n`;
    for (const res of subscribers) { try { res.write(frame); } catch { /* ignore */ } }
    return { version, seq };
  };
  putDoc("AGENTS.md", "rules\n");
  putDoc(".vibe/progress.md", "init\n");
  const putRemoteAsset = (path: string, bytes: Buffer, originClientId?: string) => {
    const version = (assets.get(path)?.version ?? 0) + 1;
    const hash = createHash("sha256").update(bytes).digest("hex");
    assets.set(path, { version, bytes, hash, mediaType: "application/pdf" });
    const seq = assetChanges.length + 1;
    const change = { seq, path, op: "upsert" as const, version, hash, size: bytes.byteLength, mediaType: "application/pdf", ...(originClientId ? { originClientId } : {}) };
    assetChanges.push(change);
    const frame = `id: ${seq}\nevent: asset_change\ndata: ${JSON.stringify(change)}\n\n`;
    for (const res of subscribers) { try { res.write(frame); } catch { /* ignore */ } }
    return change;
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/healthz") return send(200, { ok: true, schemaVersion: 8, workspaceCount: 1 });
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { code: "unauthenticated" } });
    if (url.pathname === "/api/connect") return send(200, { workspace: { id: "ws_live", name: "Live", type: "engineering-dev" } });
    if (url.pathname === "/api/workspaces/ws_live/asset-changes") {
      const since = Number(url.searchParams.get("since") ?? 0);
      const page = assetChanges.filter(change => change.seq > since);
      return send(200, { changes: page, headSeq: assetChanges.length });
    }
    const assetPrefix = "/api/workspaces/ws_live/assets/";
    if (url.pathname.startsWith(assetPrefix)) {
      const path = decodeURIComponent(url.pathname.slice(assetPrefix.length));
      const asset = assets.get(path);
      if (req.method === "GET" && url.searchParams.get("history") === "1") {
        if (!asset) return send(404, { error: { code: "asset_not_found" } });
        return send(200, { path, versions: [{ version: asset.version, op: "upsert", hash: asset.hash, size: asset.bytes.byteLength, mediaType: asset.mediaType, at: new Date().toISOString(), seq: assetChanges.length }] });
      }
      if (req.method === "GET") {
        if (!asset) return send(404, { error: { code: "asset_not_found" } });
        res.writeHead(200, { "content-type": asset.mediaType, "content-length": String(asset.bytes.byteLength), etag: `"${asset.version}"` });
        return res.end(asset.bytes);
      }
      return send(405, { error: { code: "method_not_allowed" } });
    }
    if (url.pathname === "/api/workspaces/ws_live/events") {
      if (!sseEnabled) return send(404, { error: { code: "not_found" } });
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no" });
      res.write(`id: ${changes.length}\nevent: ready\ndata: ${JSON.stringify({ workspaceId: "ws_live", headSeq: changes.length, assetHeadSeq: assetChanges.length, since: Number(url.searchParams.get("since") ?? 0), resetRequired: false })}\n\n`);
      subscribers.add(res);
      res.once("close", () => subscribers.delete(res));
      return;
    }
    if (url.pathname === "/api/workspaces/ws_live/changes") {
      const since = Number(url.searchParams.get("since") ?? 0);
      const page = changes.filter(c => c.seq > since);
      return send(200, { changes: page, nextSeq: page.at(-1)?.seq ?? since, hasMore: false });
    }
    const prefix = "/api/workspaces/ws_live/documents/";
    if (url.pathname.startsWith(prefix)) {
      let body = "";
      req.on("data", c => { body += c; });
      req.on("end", () => {
        const path = decodeURIComponent(url.pathname.slice(prefix.length));
        const d = docs.get(path);
        if (req.method === "GET") {
          if (!d) return send(404, { error: {} });
          return send(200, { path, version: d.version, hash: d.content === null ? null : hashContent(d.content), content: d.content });
        }
        const content = req.method === "DELETE" ? null : JSON.parse(body).content;
        const origin = typeof req.headers["x-vibe-client-id"] === "string" ? req.headers["x-vibe-client-id"] : undefined;
        const { version, seq } = putDoc(path, content, origin);
        send(200, { version, hash: content === null ? null : hashContent(content), seq });
      });
      return;
    }
    send(404, { error: { code: "not_found" } });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { for (const s of subscribers) s.end(); server.closeAllConnections(); server.close(); });
  const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const env = { ...process.env, VIBE_STATE_HOME: stateHome };
  const connectPdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x43, 0xff, 0x10]);
  putRemoteAsset(".vibe/docs/connect.pdf", connectPdf);
  // `connect` binds, syncs documents and assets once and registers the workspace; that registration is how the service learns about it.
  const connectResult = await workbenchOperation("connect", { workspaceRoot: projA, serverUrl, key: KEY });
  assert.equal(connectResult.status, "connected");
  const connectSummary = connectResult.sync as { ok: boolean; assetMode: string; assets: { pulled: number } };
  assert.equal(connectSummary.ok, true);
  assert.equal(connectSummary.assetMode, "sse", "connect runs the asset pass against schema v8");
  assert.equal(connectSummary.assets.pulled, 1, "connect pulls the asset feed, not only documents");
  assert.equal((await readFile(join(projA, ".vibe", "docs", "connect.pdf"))).equals(connectPdf), true);
  await connectWorkspace(projB, { serverUrl, key: KEY });
  const binding = { workspaceId: "ws_live", workspaceType: "engineering-dev", serverUrl };
  assert.deepEqual((await listRegisteredWorkspaces(env)).map(entry => entry.root), [await realpath(projA)]);
  assert.equal(existsSync(join(stateHome, "syncd")), false, "connect registers the workspace and never starts the sync service");

  // Run syncd in-process with long reconcile interval (60s) so ONLY SSE can deliver remote change quickly.
  const syncdPromise = runSyncd({
    env,
    tickMs: 50,
    reconcileIntervalMs: 60_000,
    pollIntervalMs: 60_000,
    maxTicks: 40,
    enableWatchers: false,
  });

  // Wait for startup sync + SSE connection.
  const waitUntil = async (fn: () => Promise<boolean>, timeoutMs = 3_000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await fn()) return true;
      await new Promise(r => setTimeout(r, 40));
    }
    return false;
  };

  const connected = await waitUntil(async () => {
    const st = await readSyncdState(env);
    const ws = st?.workspaces[await realpath(projA)];
    return ws?.sseState === "connected" && ws.cursor >= 2;
  });
  assert.equal(connected, true, "syncd should connect via SSE and complete initial sync");

  // Push a new file from Device B (different clientId) -> Device A should receive it via SSE immediately!
  const mirrorB = new TeamMirror(projB, { budgetMs: 5_000, clientId: "remote-device-b" });
  assert.equal((await mirrorB.sync(true)).ok, true);
  await mkdir(join(projB, ".vibe", "docs"), { recursive: true });
  await writeFile(join(projB, ".vibe", "docs", "realtime.md"), "pushed via sse\n");
  assert.equal((await mirrorB.sync(true)).ok, true);

  const received = await waitUntil(async () => {
    try {
      return (await readFile(join(projA, ".vibe", "docs", "realtime.md"), "utf8")) === "pushed via sse\n";
    } catch {
      return false;
    }
  });
  assert.equal(received, true, "projA must receive remote change via SSE before 60s reconcile");

  // The asset feed uses its own SSE event and cursor; the daemon must pull it without waiting for reconciliation.
  const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0xff, 0x00, 0x80]);
  putRemoteAsset(".vibe/docs/report.pdf", pdf);
  const assetReceived = await waitUntil(async () => {
    try { return (await readFile(join(projA, ".vibe", "docs", "report.pdf"))).equals(pdf); }
    catch { return false; }
  });
  assert.equal(assetReceived, true, "asset_change must trigger an independent asset pass over SSE");
  const assetState = await waitUntil(async () => {
    const st = await readSyncdState(env);
    const ws = st?.workspaces[await realpath(projA)];
    return ws !== undefined && ws.assetCursor >= 1 && ws.assets.bytes >= pdf.byteLength && ws.assetMode === "sse";
  });
  assert.equal(assetState, true, "status exposes the asset cursor, byte count and SSE mode");

  // Run doctor while syncd is alive.
  const doc = await workbenchOperation("doctor", { workspaceRoot: projA });
  assert.equal(doc.healthy, true);
  const checks = doc.checks as Array<{ name: string; status: string }>;
  assert.ok(checks.some(c => c.name === "syncd_process" && c.status === "pass"));
  assert.ok(checks.some(c => c.name.startsWith("sse:") && c.status === "pass"));
  assert.ok(checks.some(c => c.name.startsWith("schema:") && c.status === "pass"), "doctor reads schemaVersion from healthz JSON");
  assert.ok(checks.some(c => c.name.startsWith("assets:") && c.status === "pass"), "doctor probes the asset feed, not a single asset");

  await syncdPromise;

  // Polling fallback when SSE returns 404.
  sseEnabled = false;
  const fallbackPromise = runSyncd({
    env,
    tickMs: 40,
    pollIntervalMs: 80,
    reconcileIntervalMs: 60_000,
    maxTicks: 12,
    enableWatchers: false,
  });
  const degraded = await waitUntil(async () => {
    const st = await readSyncdState(env);
    const ws = st?.workspaces[await realpath(projA)];
    return ws?.syncMode === "polling" && ws?.fallback === "polling" && ws?.assetMode === "polling";
  });
  assert.equal(degraded, true, "syncd must fall back to polling when SSE returns 404, including the asset cadence");
  await fallbackPromise;
});
