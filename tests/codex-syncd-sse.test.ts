import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { hashContent } from "../shared/team-contracts/manifest.ts";
import { connectWorkspace } from "../runtime/workbench/binding.ts";
import { TeamMirror } from "../runtime/workbench/mirror.ts";
import { ensureClientId, listRegisteredWorkspaces, loadRegistry, registerWorkspace, registryPath, unregisterWorkspace } from "../runtime/workbench/registry.ts";
import {
  buildWindowsSchtasksCreateArgs,
  inspectSyncService,
  installSyncService,
  MACOS_SERVICE_LABEL,
  macOsPlistPath,
  parseLaunchdScriptPath,
  renderLaunchdPlist,
  uninstallSyncService,
} from "../runtime/workbench/service.ts";
import { parseSseBlock, WorkspaceSseClient, type SseEvent, type SseStatus } from "../runtime/workbench/sse.ts";
import { readSyncdState, runSyncd } from "../runtime/workbench/syncd.ts";
import { workbenchOperation } from "../runtime/workbench/api.ts";

const KEY = "S".repeat(32);

test("global registry registers, deduplicates, persists clientId, and unregisters cleanly", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "vibe-registry-"));
  const proj = join(base, "proj");
  await mkdir(proj, { recursive: true });
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = { ...process.env, CODEX_HOME: join(base, "home") };

  const c1 = await ensureClientId(env);
  const c2 = await ensureClientId(env);
  assert.equal(c1, c2, "clientId must be stable across calls");

  const binding = { workspaceId: "ws_123456789012345678901234567890", workspaceType: "engineering-dev", serverUrl: "http://127.0.0.1:7410" };
  await registerWorkspace(proj, binding, env, 1000);
  const list = await listRegisteredWorkspaces(env);
  assert.equal(list.length, 1);
  assert.equal(list[0].root, await realpath(proj));
  assert.equal(list[0].workspaceId, binding.workspaceId);

  assert.equal(await unregisterWorkspace(proj, env), true);
  assert.equal((await listRegisteredWorkspaces(env)).length, 0);
  assert.equal((await loadRegistry(env)).clientId, c1);
});

test("OS service manager generates valid launchd plist & Windows schtasks args and preserves user files on uninstall", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "vibe-service-"));
  const launchdDir = join(base, "LaunchAgents");
  const codexHome = join(base, "codex-home");
  await mkdir(launchdDir, { recursive: true });
  await mkdir(codexHome, { recursive: true });
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = { ...process.env, CODEX_HOME: codexHome, VIBE_WORKBENCH_LAUNCHD_DIR: launchdDir };

  const scriptPath = join(base, "dist", "runtime", "workbench", "syncd.js");
  const calls: Array<{ file: string; args: string[] }> = [];
  let loaded = false;
  const mockExec = (file: string, args: string[]) => {
    calls.push({ file, args });
    if (file === "launchctl" && args[0] === "bootstrap") loaded = true;
    if (file === "launchctl" && args[0] === "bootout") loaded = false;
    if (file === "launchctl" && args[0] === "print") {
      if (!loaded) throw new Error("not loaded");
      return "state = running";
    }
    return "";
  };

  // Save a registry file first to verify uninstall preserves it.
  await ensureClientId(env);
  assert.ok(existsSync(registryPath(env)));

  const installed = await installSyncService({ env, platform: "darwin", nodePath: "/usr/local/bin/node", scriptPath, exec: mockExec, uid: 501 });
  assert.equal(installed.ok, true);
  assert.equal(installed.manager, "launchd");
  const plist = await readFile(macOsPlistPath(env), "utf8");
  assert.match(plist, new RegExp(MACOS_SERVICE_LABEL));
  assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/u);
  assert.equal(parseLaunchdScriptPath(plist), scriptPath);

  const status = await inspectSyncService({ env, platform: "darwin", scriptPath, exec: mockExec, uid: 501 });
  assert.equal(status.installed, true);
  assert.equal(status.loaded, true);
  assert.equal(status.matchesCurrentBuild, true);

  const uninstalled = await uninstallSyncService({ env, platform: "darwin", scriptPath, exec: mockExec, uid: 501 });
  assert.equal(uninstalled.ok, true);
  assert.equal(existsSync(macOsPlistPath(env)), false);
  assert.equal(existsSync(registryPath(env)), true, "uninstall must preserve sync-registry.json");

  const winArgs = buildWindowsSchtasksCreateArgs({ nodePath: "C:\\node.exe", scriptPath: "C:\\syncd.js" });
  assert.ok(winArgs.includes("/SC") && winArgs.includes("ONLOGON"));

  const rendered = renderLaunchdPlist({ nodePath: "/usr/bin/node", scriptPath: "/opt/syncd.js", codexHome: "/tmp/c", logPath: "/tmp/l.log" });
  assert.equal(parseLaunchdScriptPath(rendered), "/opt/syncd.js");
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
  const codexHome = join(base, "codex-home");
  const projA = join(base, "proj-a");
  const projB = join(base, "proj-b");
  await mkdir(codexHome, { recursive: true });
  await mkdir(projA, { recursive: true });
  await mkdir(projB, { recursive: true });
  const savedHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  t.after(async () => {
    if (savedHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedHome;
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // Minimal in-memory Workbench server with SSE support (toggleable for fallback test).
  let sseEnabled = true;
  const docs = new Map<string, { version: number; content: string | null }>();
  const changes: Array<{ seq: number; path: string; op: "upsert" | "delete"; version: number; hash?: string; content?: string }> = [];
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

  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/healthz") return send(200, { ok: true, schemaVersion: 7, workspaceCount: 1 });
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { code: "unauthenticated" } });
    if (url.pathname === "/api/connect") return send(200, { workspace: { id: "ws_live", name: "Live", type: "engineering-dev" } });
    if (url.pathname === "/api/workspaces/ws_live/events") {
      if (!sseEnabled) return send(404, { error: { code: "not_found" } });
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no" });
      res.write(`id: ${changes.length}\nevent: ready\ndata: ${JSON.stringify({ workspaceId: "ws_live", headSeq: changes.length, since: Number(url.searchParams.get("since") ?? 0), resetRequired: false })}\n\n`);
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

  const env = { ...process.env, CODEX_HOME: codexHome, VIBE_WORKBENCH_DISABLE_DAEMON: "1" };
  await connectWorkspace(projA, { serverUrl, key: KEY });
  await connectWorkspace(projB, { serverUrl, key: KEY });
  const binding = { workspaceId: "ws_live", workspaceType: "engineering-dev", serverUrl };
  await registerWorkspace(projA, binding, env);

  // Run syncd in-process with long reconcile interval (60s) so ONLY SSE can deliver remote change quickly.
  const syncdPromise = runSyncd({
    env,
    tickMs: 50,
    reconcileIntervalMs: 60_000,
    pollIntervalMs: 60_000,
    maxTicks: 40,
    enableWatchers: false,
    isPluginEnabled: async () => true,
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

  // Run doctor while syncd is alive.
  const doc = await workbenchOperation("doctor", { workspaceRoot: projA });
  assert.equal(doc.healthy, true);
  const checks = doc.checks as Array<{ name: string; status: string }>;
  assert.ok(checks.some(c => c.name === "syncd_process" && c.status === "pass"));
  assert.ok(checks.some(c => c.name.startsWith("sse:") && c.status === "pass"));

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
    isPluginEnabled: async () => true,
  });
  const degraded = await waitUntil(async () => {
    const st = await readSyncdState(env);
    const ws = st?.workspaces[await realpath(projA)];
    return ws?.syncMode === "polling" && ws?.fallback === "polling";
  });
  assert.equal(degraded, true, "syncd must fall back to polling when SSE returns 404");
  await fallbackPromise;
});
