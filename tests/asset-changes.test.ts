import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { openTeamDatabase } from "../server/store/sqlite.ts";
import { createTeamServer } from "../server/http/router.ts";

const ADMIN = "a".repeat(40);
const T = "2026-12-12T00:00:00.000Z";

interface SseFrame { id?: string; event?: string; data?: string; comment?: string }

function sseReader(response: Response) {
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let buffer = ""; const queue: SseFrame[] = [];
  const drain = (): SseFrame | null => {
    const index = buffer.indexOf("\n\n");
    if (index < 0) return null;
    const raw = buffer.slice(0, index); buffer = buffer.slice(index + 2);
    const frame: SseFrame = {};
    for (const line of raw.split(/\r?\n/u)) {
      if (line.startsWith(":")) frame.comment = line.slice(1).trim();
      else if (line.startsWith("id:")) frame.id = line.slice(3).trim();
      else if (line.startsWith("event:")) frame.event = line.slice(6).trim();
      else if (line.startsWith("data:")) frame.data = frame.data ? `${frame.data}\n${line.slice(5).trim()}` : line.slice(5).trim();
    }
    return frame;
  };
  return {
    async next(timeoutMs = 5000): Promise<SseFrame> {
      const existing = queue.shift() ?? drain();
      if (existing) return existing;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("SSE timeout")), Math.max(10, deadline - Date.now()))),
        ]);
        if (chunk.done) throw new Error("SSE stream ended");
        buffer += decoder.decode(chunk.value, { stream: true });
        for (;;) { const parsed = drain(); if (!parsed) break; queue.push(parsed); }
        if (queue.length > 0) return queue.shift()!;
      }
      throw new Error("SSE timeout");
    },
    async close() { await reader.cancel().catch(() => undefined); },
  };
}

function raw(base: string, path: string, init: { method?: string; headers?: Record<string, string>; body?: Buffer } = {}): Promise<{ status: number; body: Buffer }> {
  const url = new URL(base + path);
  return new Promise((resolve, reject) => {
    const req = request({ hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method: init.method ?? "GET", headers: init.headers });
    req.once("error", reject);
    req.once("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) }));
    });
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

async function harness(t: { after(fn: () => void): void }) {
  const store = openTeamDatabase(":memory:");
  store.db.exec(`INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES ('node_seed',NULL,'Seed','${T}','${T}')`);
  const root = mkdtempSync(join(tmpdir(), "vibe-asset-feed-"));
  const server = createTeamServer(store, { adminToken: ADMIN, blobRoot: root, assetMaxBytes: 1024, sseHeartbeatMs: 1000 });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, token: string | null, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const response = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: response.status, json: await response.json() as any, response };
  };
  const create = async () => (await call("/api/workspaces", ADMIN, { method: "POST", body: { name: "W", orgNodeId: "node_seed" } })).json as { workspace: { id: string }; key: string };
  return { base, call, create };
}

async function upload(base: string, ws: string, key: string, path: string, body: string, version: number): Promise<void> {
  const result = await raw(base, `${ws}/assets/${encodeURI(path)}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${key}`, "if-match": String(version), "content-type": "text/plain", "content-length": String(Buffer.byteLength(body)), "x-vibe-client-id": "asset-client" },
    body: Buffer.from(body),
  });
  assert.equal(result.status, 200);
}

test("SSE publishes asset_change and ready.assetHeadSeq without touching the document sequence", async (t) => {
  const h = await harness(t);
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(`${h.base}${ws}/events?since=0`, { headers: { authorization: `Bearer ${key}` }, signal: controller.signal });
  assert.equal(response.status, 200);
  const sse = sseReader(response);
  const ready = await sse.next();
  assert.equal(ready.event, "ready");
  const readyData = JSON.parse(ready.data!);
  assert.equal(readyData.headSeq, 7);
  assert.equal(readyData.assetHeadSeq, 0);

  await upload(h.base, ws, key, ".vibe/docs/a.txt", "asset-one", 0);
  const assetFrame = await sse.next();
  assert.equal(assetFrame.event, "asset_change");
  assert.equal(assetFrame.id, "1");
  const assetEvent = JSON.parse(assetFrame.data!);
  assert.equal(assetEvent.seq, 1);
  assert.equal(assetEvent.path, ".vibe/docs/a.txt");
  assert.equal(assetEvent.op, "upsert");
  assert.equal(assetEvent.version, 1);
  assert.equal(assetEvent.originClientId, "asset-client");
  assert.equal(assetEvent.mediaType, "text/plain");

  const document = await h.call(`${ws}/documents/${encodeURI(".vibe/docs/a.md")}`, key, {
    method: "PUT", body: { content: "doc" }, headers: { "if-match": "0", "x-vibe-client-id": "doc-client" },
  });
  assert.equal(document.status, 200);
  const documentFrame = await sse.next();
  assert.equal(documentFrame.event, "change");
  const documentEvent = JSON.parse(documentFrame.data!);
  assert.equal(documentEvent.seq, 8);
  assert.equal(documentEvent.path, ".vibe/docs/a.md");
  const feed = await h.call(`${ws}/asset-changes?since=0`, key);
  assert.equal(feed.status, 200);
  assert.equal(feed.json.headSeq, 1);
  assert.deepEqual(feed.json.changes.map((change: any) => change.seq), [1]);
  await sse.close();
});

test("asset-changes paginates, rejects an ahead cursor and coalesces retained versions", async (t) => {
  const h = await harness(t);
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;
  const path = ".vibe/docs/lifecycle.bin";
  for (let version = 0; version < 5; version += 1) await upload(h.base, ws, key, path, `body-${version}`, version);
  const all = await h.call(`${ws}/asset-changes?since=0`, key);
  assert.equal(all.status, 200);
  assert.equal(all.json.headSeq, 5);
  assert.deepEqual(all.json.changes.map((change: any) => change.version), [5, 5, 5, 5, 5]);
  assert.ok(all.json.changes.every((change: any) => change.op === "upsert" && !Object.hasOwn(change, "content")));

  const page = await h.call(`${ws}/asset-changes?since=0&limit=2`, key);
  assert.deepEqual(page.json.changes.map((change: any) => change.seq), [1, 2]);
  const next = await h.call(`${ws}/asset-changes?since=2&limit=2`, key);
  assert.deepEqual(next.json.changes.map((change: any) => change.seq), [3, 4]);
  assert.equal((await h.call(`${ws}/asset-changes?since=6`, key)).status, 409);

  const deleted = await raw(h.base, `${ws}/assets/${encodeURI(path)}`, { method: "DELETE", headers: { authorization: `Bearer ${key}`, "if-match": "5" } });
  assert.equal(deleted.status, 200);
  const gone = await h.call(`${ws}/asset-changes?since=0`, key);
  assert.deepEqual(gone.json.changes.map((change: any) => [change.op, change.version]), [
    ["delete", 6], ["delete", 6], ["delete", 6], ["delete", 6], ["delete", 6], ["delete", 6],
  ]);

  const revived = await raw(h.base, `${ws}/assets/${encodeURI(path)}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${key}`, "if-match": "0", "content-type": "text/plain", "content-length": "7" },
    body: Buffer.from("revived"),
  });
  assert.equal(revived.status, 200);
  const live = await h.call(`${ws}/asset-changes?since=0`, key);
  assert.ok(live.json.changes.every((change: any) => change.op === "upsert" && change.version === 7));
  assert.equal((await h.call(`${ws}/asset-changes?since=0&limit=0`, key)).status, 422);
});
