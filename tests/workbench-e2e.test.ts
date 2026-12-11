import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { connectWorkspace } from "../runtime/workbench/binding.ts";
import { TeamMirror } from "../runtime/workbench/mirror.ts";
import { listConflicts } from "../runtime/workbench/conflicts.ts";
import { boundStateDir, stateDir } from "../runtime/workbench/device-state.ts";

const repoRoot = resolve(import.meta.dirname, "..");
const SERVER = process.env.VIBE_WORKBENCH_SERVER
  ? resolve(process.env.VIBE_WORKBENCH_SERVER)
  : ["vibe-coding-workbench", "team-workspace-workbench", "workbench"]
      .map(name => resolve(repoRoot, "..", name, "server", "main.ts"))
      .find(candidate => existsSync(candidate))
    ?? resolve(repoRoot, "..", "vibe-coding-workbench", "server", "main.ts");
const ADMIN = "e".repeat(40);

test("Codex CLI and worker converge through a real Workbench: sync, conflict, delete", { skip: !existsSync(SERVER), timeout: 150000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "wb-e2e-"));
  const home = join(base, "codex-home");
  await mkdir(home, { recursive: true });
  const savedHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(async () => {
    if (savedHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedHome;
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
  const cliEnv = { ...process.env, CODEX_HOME: home, VIBE_WORKBENCH_DISABLE_DAEMON: "1" };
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

  const observer = join(base, "observer");
  await mkdir(observer);
  await connectWorkspace(observer, { serverUrl, key });
  const observerMirror = new TeamMirror(observer, { budgetMs: 20_000 });
  assert.equal((await observerMirror.sync(true)).ok, true);
  assert.match(await readFile(join(observer, "AGENTS.md"), "utf8"), /VIBE-PROJECT-GENERAL/);

  await mkdir(join(fresh, ".vibe", "docs"), { recursive: true });
  await writeFile(join(fresh, ".vibe", "docs", "worker.md"), "worker output\n");
  const { runDaemon } = await import("../runtime/workbench/daemon.ts");
  await runDaemon({ root: fresh, env: { ...cliEnv, CODEX_HOME: home }, isPluginEnabled: async () => true, intervalMs: 10, tickMs: 10, maxTicks: 1, watcher: false });
  assert.equal((await observerMirror.sync(true)).ok, true);
  assert.equal(await readFile(join(observer, ".vibe", "docs", "worker.md"), "utf8"), "worker output\n");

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
  assert.ok(stateDir(await realpath(b)).startsWith(join(home, "vibe-worklog")));
});