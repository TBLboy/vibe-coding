import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, realpath, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { connectWorkspace } from "../runtime/workbench/binding.ts";
import { TeamMirror } from "../runtime/workbench/mirror.ts";
import { listConflicts } from "../runtime/workbench/conflicts.ts";
import { boundStateDir, stateDir } from "../runtime/workbench/device-state.ts";
import { readLastResult } from "../runtime/workbench/status.ts";
import { runSyncd } from "../runtime/workbench/syncd.ts";

const repoRoot = resolve(import.meta.dirname, "..");
const SERVER = process.env.VIBE_WORKBENCH_SERVER
  ? resolve(process.env.VIBE_WORKBENCH_SERVER)
  : ["vibe-coding-workbench", "team-workspace-workbench", "workbench"]
      .map(name => resolve(repoRoot, "..", name, "server", "main.ts"))
      .find(candidate => existsSync(candidate))
    ?? resolve(repoRoot, "..", "vibe-coding-workbench", "server", "main.ts");
const ADMIN = "e".repeat(40);

test("Claude Code CLI and sync service converge through a real Workbench: sync, conflict, delete", { skip: existsSync(SERVER) ? false : "no Workbench server checkout found next to the plugin; set VIBE_WORKBENCH_SERVER to its directory to run this test", timeout: 150000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "wb-e2e-"));
  const home = join(base, "state-home");
  await mkdir(home, { recursive: true });
  const savedHome = process.env.VIBE_STATE_HOME;
  process.env.VIBE_STATE_HOME = home;
  t.after(async () => {
    if (savedHome === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = savedHome;
  });
  const child = spawn(process.execPath, ["--experimental-strip-types", SERVER], {
    env: { ...process.env, TEAM_DB_PATH: join(base, "w.sqlite"), TEAM_PORT: "0", WORKBENCH_ADMIN_TOKEN: ADMIN },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null) { child.kill(); await exited; } await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  let out = "", err = "";
  child.stderr.on("data", (c) => { err += c; });
  const port = await new Promise<number>((resolvePort, reject) => {
    child.stdout.on("data", (c) => {
      out += c;
      for (const line of out.split("\n")) {
        try { const event = JSON.parse(line); if (event.event === "listening") resolvePort(event.port); } catch { /* partial line */ }
      }
    });
    child.once("exit", (code) => reject(new Error("server exited " + code + ": " + err)));
  });
  const serverUrl = "http://127.0.0.1:" + port;
  const nodeResponse = await fetch(serverUrl + "/api/org/nodes", { method: "POST", headers: { authorization: "Bearer " + ADMIN, "content-type": "application/json" }, body: JSON.stringify({ name: "E2E root" }) });
  assert.equal(nodeResponse.status, 201);
  const { node } = (await nodeResponse.json()) as { node: { id: string } };
  const created = await fetch(serverUrl + "/api/workspaces", { method: "POST", headers: { authorization: "Bearer " + ADMIN, "content-type": "application/json" }, body: JSON.stringify({ name: "E2E", orgNodeId: node.id }) });
  assert.equal(created.status, 201);
  const { key } = (await created.json()) as { key: string };

  const cli = join(repoRoot, "scripts", "vibe.mjs");
  const input = join(base, "input.json");
  const cliEnv = { ...process.env, VIBE_STATE_HOME: home };
  const run = async (group: string, action: string, data: object) => {
    await writeFile(input, JSON.stringify(data));
    return JSON.parse((await import("node:child_process")).execFileSync(process.execPath, [cli, group, action, "--input", input], { env: cliEnv, encoding: "utf8" }));
  };

  const fresh = join(base, "fresh");
  await mkdir(fresh);
  const connected = await run("workbench", "connect", { workspaceRoot: fresh, serverUrl, key });
  assert.equal(connected.ok, true);
  assert.equal(connected.sync.ok, true, String(connected.sync.lastError));
  assert.match(await readFile(join(fresh, "AGENTS.md"), "utf8"), /VIBE-PROJECT-GENERAL/);
  assert.ok(existsSync(join(fresh, ".vibe", "progress.md")));
  // The CLI never starts or replaces the sync service: only the OS service manager does that.
  assert.deepEqual((await readdir(home)).sort(), ["projects", "sync-registry.json"], "connect leaves project state and the registry, and starts no service");

  const observer = join(base, "observer");
  await mkdir(observer);
  await connectWorkspace(observer, { serverUrl, key });
  const observerMirror = new TeamMirror(observer, { budgetMs: 20_000 });
  assert.equal((await observerMirror.sync(true)).ok, true);
  assert.match(await readFile(join(observer, "AGENTS.md"), "utf8"), /VIBE-PROJECT-GENERAL/);

  await mkdir(join(fresh, ".vibe", "docs"), { recursive: true });
  await writeFile(join(fresh, ".vibe", "docs", "background.md"), "synced in the background\n");
  // The service reads the registry that `connect` wrote; nothing had to start it for this project.
  await runSyncd({ env: cliEnv, tickMs: 10, pollIntervalMs: 0, reconcileIntervalMs: 0, maxTicks: 2, enableWatchers: false, enableSse: false });
  assert.equal((await observerMirror.sync(true)).ok, true);
  assert.equal(await readFile(join(observer, ".vibe", "docs", "background.md"), "utf8"), "synced in the background\n");
  assert.equal((await readLastResult(await realpath(fresh), cliEnv))?.trigger, "startup");
  assert.equal(existsSync(join(home, "syncd", "syncd.json")), false, "a service that ran to its tick limit removes its state file");

  const a = join(base, "a"), b = join(base, "b");
  await mkdir(a); await mkdir(b);
  await connectWorkspace(a, { serverUrl, key });
  await connectWorkspace(b, { serverUrl, key });
  const am = new TeamMirror(a, { budgetMs: 20_000 }), bm = new TeamMirror(b, { budgetMs: 20_000 });
  assert.equal((await am.sync(true)).ok, true);
  assert.equal((await bm.sync(true)).ok, true);
  await mkdir(join(a, ".vibe", "docs"), { recursive: true });
  await writeFile(join(a, ".vibe", "docs", "shared.md"), "from A\n");
  assert.equal((await am.sync(true)).ok, true);
  assert.equal((await bm.sync(true)).ok, true);
  assert.equal(await readFile(join(b, ".vibe", "docs", "shared.md"), "utf8"), "from A\n");

  await mkdir(join(a, ".agents", "skills", "demo"), { recursive: true });
  await writeFile(join(a, ".agents", "skills", "demo", "SKILL.md"), "# Demo\n");
  assert.equal((await am.sync(true)).ok, true);
  assert.equal((await bm.sync(true)).ok, true);
  assert.equal(await readFile(join(b, ".agents", "skills", "demo", "SKILL.md"), "utf8"), "# Demo\n");

  await writeFile(join(a, ".vibe", "progress.md"), "A edit\n");
  await writeFile(join(b, ".vibe", "progress.md"), "B edit\n");
  assert.equal((await am.sync(true)).ok, true);
  const conflictResult = await bm.sync(true);
  assert.equal(conflictResult.ok, false);
  assert.equal(conflictResult.transportOk, true);
  assert.equal(conflictResult.needsAttention, true);
  assert.equal(conflictResult.conflicts, 1);
  const state = await boundStateDir(await realpath(b));
  const conflicts = await listConflicts(state);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].local, "B edit\n");
  assert.equal((await bm.resolveConflict(".vibe/progress.md", "keep_local", undefined)).status, "resolved");
  assert.equal((await bm.sync(true)).ok, true);
  const status = await run("workbench", "status", { workspaceRoot: b });
  assert.equal(status.ok, true);
  assert.equal(status.bound, true);

  await rm(join(b, ".vibe", "docs", "shared.md"));
  assert.equal((await bm.sync(true)).ok, true);
  assert.equal((await am.sync(true)).ok, true);
  await assert.rejects(() => readFile(join(a, ".vibe", "docs", "shared.md")));
  assert.ok(stateDir(await realpath(b), cliEnv).startsWith(join(home, "projects")), "device-private state lives under the state root, outside the project");

  const disconnected = await run("workbench", "disconnect", { workspaceRoot: b });
  assert.equal(disconnected.status, "disconnected");
  const after = await run("workbench", "status", { workspaceRoot: b });
  assert.equal(after.bound, false);
  assert.equal(after.daemon, null, "no per-project worker state is left behind");
  for (const name of ["syncd.json", "syncd.lock"]) {
    assert.equal(existsSync(join(home, "syncd", name)), false, `disconnect must not start the sync service (${name})`);
  }
});