import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { launchAgents, managedState, withLifecycleLock } from "../runtime/workbench/launchd.ts";
import { checkWatchdog, sample } from "../runtime/workbench/mac-watchdog.ts";
import { acquireOwnerLock } from "../runtime/workbench/owner-lock.ts";
import { installSyncService, parseLaunchdProgramArguments, renderLaunchdPlist, stableSyncdScriptPath, uninstallSyncService, type ExecRunner } from "../runtime/workbench/service.ts";
import { syncdPaths } from "../runtime/workbench/syncd.ts";

const stalled = { state: "running" as const, token: "a", startedAt: 0, heartbeatAt: 10_000 };

test("macOS watchdog needs two spaced observations of the same stalled generation", () => {
  assert.equal(sample(null, stalled, 100_000).next.suspect, undefined);
  const first = sample(null, stalled, 120_000);
  assert.equal(first.action, undefined);
  assert.equal(sample(first.next, stalled, 121_000).action, undefined);
  for (const state of [null, { ...stalled, heartbeatAt: 180_000 }, { ...stalled, heartbeatAt: 20_000 },
    { ...stalled, token: "b" }, { ...stalled, state: "stopping" as const }]) {
    assert.equal(sample(first.next, state, 180_000).action, undefined);
  }
  assert.equal(sample(first.next, stalled, 180_000).action, "restart");
});

test("macOS watchdog gives wake and clock jumps grace, bounds requests and recovers after cooldown", () => {
  const first = sample(null, stalled, 120_000).next;
  assert.equal(sample(first, stalled, 110_000).next.graceUntil, 230_000);
  let history = sample(first, stalled, 800_000).next;
  assert.equal(history.graceUntil, 920_000);
  history = sample(history, stalled, 860_000).next;
  assert.equal(history.suspect, undefined);
  for (let i = 0; i < 5; i++) {
    const now = 920_000 + i * 120_000;
    history = sample(history, stalled, now).next;
    const decision = sample(history, stalled, now + 60_000);
    assert.equal(decision.action, i < 3 ? "restart" : "rate-limited");
    history = decision.next;
    if (decision.action === "restart") history.attempts.push(now + 60_000);
  }
  assert.equal(sample(sample(history, stalled, 1_520_000).next, stalled, 1_580_000).action, "restart");
});

async function fixture(t: test.TestContext) {
  const base = await mkdtemp(join(tmpdir(), "mac & } test-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = { VIBE_STATE_HOME: join(base, "state"), VIBE_WORKBENCH_LAUNCHD_DIR: join(base, "agents") };
  const [main, watch] = launchAgents(env, 501);
  const stable = stableSyncdScriptPath(env);
  const jobs = new Map<string, string>();
  const calls: string[][] = [];
  await mkdir(dirname(stable), { recursive: true });
  await mkdir(dirname(main.path), { recursive: true });
  for (const agent of [main, watch]) {
    const scriptPath = join(dirname(stable), `${agent.entry}.js`);
    await writeFile(scriptPath, "original");
    const xml = renderLaunchdPlist({ nodePath: process.execPath, scriptPath, label: agent.label, stateRoot: env.VIBE_STATE_HOME, logPath: join(base, "old.log") });
    await writeFile(agent.path, xml);
    jobs.set(agent.target, xml);
  }
  const exec: ExecRunner = (file, args) => {
    assert.equal(file, "launchctl");
    calls.push(args);
    const target = args[1];
    const agent = [main, watch].find(a => a.target === target || a.path === args[2])!;
    if (args[0] === "bootstrap") jobs.set(agent.target, readFileSync(agent.path, "utf8"));
    if (args[0] === "bootout") jobs.delete(target);
    if (args[0] !== "print") return "";
    const xml = jobs.get(target);
    if (!xml) throw Object.assign(new Error("no job"), { status: 113, stderr: `Could not find service "${agent.label}" in domain` });
    return `path = ${agent.path}\narguments = {\n${parseLaunchdProgramArguments(xml).join("\n")}\n}\n`;
  };
  const options = { env, exec, platform: "darwin" as const, uid: 501, timeoutMs: 0, distDir: fileURLToPath(new URL("../dist", import.meta.url)) };
  return { env, main, watch, jobs, exec, calls, stable, options };
}

test("macOS bootstrap with no worker rolls back the previous same-version runtime and both jobs", async t => {
  const f = await fixture(t);
  const old = new Map(f.jobs);
  await assert.rejects(installSyncService(f.options), /No verified new heartbeat/);
  assert.deepEqual(f.jobs, old);
  assert.equal(await readFile(f.stable, "utf8"), "original");
  assert.equal(await readFile(f.main.path, "utf8"), old.get(f.main.target));
});

test("macOS bootout errors, unconfirmed stops and inaccessible launchctl never delete the installation", async t => {
  const f = await fixture(t);
  for (const mode of ["denied", "lingering", "print"]) {
    const exec: ExecRunner = (file, args) => {
      if (mode === "print") throw new Error("print permission denied");
      if (args[0] !== "bootout") return f.exec(file, args);
      if (mode === "denied") throw new Error("permission denied");
      return "";
    };
    await assert.rejects(uninstallSyncService({ ...f.options, exec }), /denied|confirm/);
    for (const path of [f.main.path, f.watch.path, f.stable]) assert.ok(existsSync(path));
  }
});

test("macOS foreign loaded arguments or a different state root block changes to both jobs", async t => {
  const f = await fixture(t);
  const other = f.jobs.get(f.watch.target)!.replace("--state-root", "--other");
  f.jobs.set(f.watch.target, other);
  await assert.rejects(uninstallSyncService(f.options), /ownership/);
  await writeFile(f.watch.path, other);
  await assert.rejects(uninstallSyncService(f.options), /another installation/);
  assert.ok(f.calls.every(call => call[0] === "print"));
});

test("macOS watchdog rechecks process generation, lock, build and heartbeat before targeted recovery", async t => {
  const f = await fixture(t);
  const paths = syncdPaths(f.env);
  const owner = (await acquireOwnerLock(paths.lock))!;
  const state = { ...owner, managedBy: "launchd", schemaVersion: 1, version: null, buildHash: null, state: "running", heartbeatAt: owner.startedAt };
  const publish = (change = {}) => writeFile(paths.state, JSON.stringify({ ...state, ...change }));
  for (const change of [{ pidStartedAt: "other" }, { token: "other" }, { buildHash: "other" }, { managedBy: null }]) {
    await publish(change);
    assert.equal(await managedState(f.env, process.pid), null);
  }
  await publish();
  const exec: ExecRunner = (file, args) => f.exec(file, args) + `pid = ${process.pid}\n`;
  const check = (offset: number) => checkWatchdog(f.env, exec, 501, () => owner.startedAt + offset);
  await withLifecycleLock(f.env, async () => { await assert.rejects(check(110_000), /in progress/); });
  assert.equal(await check(120_000), false);
  let count = 0;
  const changed: ExecRunner = (file, args) => {
    if (args[1] === f.main.target && ++count === 2) return f.exec(file, args);
    return exec(file, args);
  };
  assert.equal(await checkWatchdog(f.env, changed, 501, () => owner.startedAt + 180_000), false);
  assert.deepEqual(JSON.parse(await readFile(join(paths.dir, "watchdog.json"), "utf8")).attempts, []);
  assert.equal(await check(240_000), false);
  let clockReads = 0;
  const wake = () => owner.startedAt + (++clockReads === 1 ? 300_000 : 900_000);
  assert.equal(await checkWatchdog(f.env, exec, 501, wake), false);
  const history = async () => JSON.parse(await readFile(join(paths.dir, "watchdog.json"), "utf8"));
  assert.equal((await history()).graceUntil, owner.startedAt + 1_020_000);
  assert.deepEqual((await history()).attempts, []);
  assert.equal(await check(960_000), false);
  assert.equal(await check(1_020_000), false);
  let probes = 0;
  const interrupted: ExecRunner = (file, args) => {
    if (args[1] === f.main.target && ++probes === 2) throw new Error("probe failed");
    return exec(file, args);
  };
  await assert.rejects(checkWatchdog(f.env, interrupted, 501, () => owner.startedAt + 1_080_000), /probe failed/);
  assert.deepEqual((await history()).attempts, []);
  assert.equal(await check(1_140_000), false);
  assert.equal(await check(1_200_000), true);
  assert.deepEqual(f.calls.filter(c => c[0] === "kickstart"), [["kickstart", "-k", f.main.target]]);
});

test("macOS ambiguous print after bootstrap keeps old definitions and runtime for recovery", async t => {
  const f = await fixture(t);
  let loaded = false;
  const exec: ExecRunner = (file, args) => {
    if (args[0] === "bootstrap") loaded = true;
    if (loaded && args[0] === "print" && args[1] === f.main.target) return "unexpected output";
    return f.exec(file, args);
  };
  await assert.rejects(installSyncService({ ...f.options, exec }), /rollback incomplete/);
  const runtime = join(f.env.VIBE_STATE_HOME, "runtime");
  const recovery = (await readdir(runtime)).find(file => file.startsWith("recovery-"))!;
  assert.ok(existsSync(join(runtime, recovery, `${f.main.label}.plist`)));
  const version = join(runtime, "source");
  const backup = (await readdir(version)).find(file => file.startsWith("dist.old-"))!;
  assert.equal(await readFile(join(version, backup, "runtime", "workbench", "syncd.js"), "utf8"), "original");
});

test("macOS service definition is shared across device roots only for production labels", () => {
  const a = { CODEX_HOME: join(tmpdir(), "a") }, b = { CODEX_HOME: join(tmpdir(), "b") };
  assert.equal(launchAgents(a, 501)[0].path, launchAgents(b, 501)[0].path);
  const testAgent = (env: NodeJS.ProcessEnv) => launchAgents({ ...env, VIBE_WORKBENCH_LAUNCHD_DIR: tmpdir() }, 501)[0];
  assert.notEqual(testAgent(a).target, testAgent(b).target);
});
