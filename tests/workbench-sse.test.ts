import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { openTeamDatabase } from "../server/store/sqlite.ts";
import { createTeamServer } from "../server/http/router.ts";

const ADMIN = "a".repeat(40);

interface SseFrame {
  id?: string;
  event?: string;
  data?: string;
  comment?: string;
}

function createSseReader(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const queue: SseFrame[] = [];

  const drain = (): SseFrame | null => {
    const idx = buffer.indexOf("\n\n");
    if (idx < 0) return null;
    const raw = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 2);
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
    async next(timeoutMs = 5_000): Promise<SseFrame> {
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
        for (;;) {
          const parsed = drain();
          if (!parsed) break;
          queue.push(parsed);
        }
        if (queue.length > 0) return queue.shift()!;
      }
      throw new Error("SSE timeout");
    },
    async close() {
      await reader.cancel().catch(() => {});
    },
  };
}

async function harness(t: { after(fn: () => void): void }) {
  const store = openTeamDatabase(":memory:");
  store.db.exec("INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES ('node_seed',NULL,'Seed','2026-11-27T00:00:00.000Z','2026-11-27T00:00:00.000Z')");
  const server = createTeamServer(store, { adminToken: ADMIN, sseHeartbeatMs: 1_000 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const call = async (path: string, token: string | null, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const res = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  const create = async (name = "W") => (await call("/api/workspaces", ADMIN, { method: "POST", body: { name, orgNodeId: "node_seed" } })).json as { workspace: { id: string }; key: string };
  return { base, call, create };
}

test("SSE events stream ready, document upsert/delete with originClientId, heartbeat, and archive", async (t) => {
  const h = await harness(t);
  const { workspace, key } = await h.create("SSE-Test");
  const ws = `/api/workspaces/${workspace.id}`;

  // Auth checks
  const unauth = await fetch(`${h.base}${ws}/events`);
  assert.equal(unauth.status, 401);
  const other = await h.create("Other");
  const forbidden = await fetch(`${h.base}${ws}/events`, { headers: { authorization: `Bearer ${other.key}` } });
  assert.equal(forbidden.status, 403);

  // Connect SSE
  const controller = new AbortController();
  t.after(() => controller.abort());
  const res = await fetch(`${h.base}${ws}/events?since=0`, {
    headers: { authorization: `Bearer ${key}` },
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/u);
  assert.equal(res.headers.get("x-accel-buffering"), "no");

  const sse = createSseReader(res);
  const ready = await sse.next();
  assert.equal(ready.event, "ready");
  const readyData = JSON.parse(ready.data!);
  assert.equal(readyData.workspaceId, workspace.id);
  assert.equal(readyData.headSeq, 7);
  assert.equal(readyData.resetRequired, false);

  // Trigger upsert with X-Vibe-Client-Id
  const put = await h.call(`${ws}/documents/.vibe/docs/live.md`, key, {
    method: "PUT",
    body: { content: "hello sse" },
    headers: { "if-match": "0", "x-vibe-client-id": "client-abc-123" },
  });
  assert.equal(put.status, 200);

  const change1 = await sse.next();
  assert.equal(change1.event, "change");
  const c1 = JSON.parse(change1.data!);
  assert.equal(c1.seq, 8);
  assert.equal(c1.path, ".vibe/docs/live.md");
  assert.equal(c1.op, "upsert");
  assert.equal(c1.version, 1);
  assert.equal(c1.originClientId, "client-abc-123");

  // Trigger delete
  const del = await h.call(`${ws}/documents/.vibe/docs/live.md`, key, {
    method: "DELETE",
    headers: { "if-match": "1", "x-vibe-client-id": "client-xyz-999" },
  });
  assert.equal(del.status, 200);

  const change2 = await sse.next();
  assert.equal(change2.event, "change");
  const c2 = JSON.parse(change2.data!);
  assert.equal(c2.seq, 9);
  assert.equal(c2.op, "delete");
  assert.equal(c2.originClientId, "client-xyz-999");

  // Wait for heartbeat ping
  const ping = await sse.next(2_500);
  assert.equal(ping.comment, "ping");

  // Archive workspace -> emits archived event
  const archived = await h.call(`${ws}?confirm=archive_workspace`, ADMIN, { method: "DELETE" });
  assert.equal(archived.status, 200);
  let archivedFrame = await sse.next();
  if (archivedFrame.comment === "ping") archivedFrame = await sse.next();
  assert.equal(archivedFrame.event, "archived");
  await sse.close();
});
