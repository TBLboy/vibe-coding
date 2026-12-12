import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { connectWorkspace } from "../runtime/workbench/binding.ts";
import { TeamMirror } from "../runtime/workbench/mirror.ts";
import { hashContent } from "../shared/team-contracts/manifest.ts";

const KEY = "C".repeat(32);

async function fixture(t: test.TestContext, options: { schema: number; assetChangePath?: string; documentKindConflictPath?: string }) {
  const base = await mkdtemp(join(tmpdir(), "vibe-asset-compat-"));
  const root = join(base, "project");
  await mkdir(join(root, ".vibe", "docs"), { recursive: true });
  const saved = process.env.VIBE_STATE_HOME;
  process.env.VIBE_STATE_HOME = join(base, "state-home");
  t.after(async () => {
    if (saved === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = saved;
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const docs = new Map<string, { version: number; content: string | null }>();
  let assetFeedCalls = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/connect") return send(200, { workspace: { id: "ws_compat", name: "Compat", type: "engineering-dev" } });
    if (url.pathname === "/api/healthz") return send(200, { ok: true, schemaVersion: options.schema, workspaceCount: 1 });
    if (url.pathname === "/api/workspaces/ws_compat/asset-changes") {
      assetFeedCalls++;
      if (!options.assetChangePath) return send(404, { error: { code: "not_found" } });
      const path = options.assetChangePath;
      return send(200, {
        changes: [{ seq: 1, path, op: "upsert", version: 1, hash: "a".repeat(64), size: 12, mediaType: "application/pdf" }],
        headSeq: 1,
      });
    }
    if (url.pathname.startsWith("/api/workspaces/ws_compat/assets/")) return send(404, { error: { code: "asset_not_found" } });
    if (url.pathname === "/api/workspaces/ws_compat/changes") {
      const since = Number(url.searchParams.get("since") ?? 0);
      const changes = [...docs.entries()].map(([path, value], index) => ({
        seq: index + 1, path, op: value.content === null ? "delete" : "upsert", version: value.version,
        ...(value.content === null ? {} : { hash: hashContent(value.content), content: value.content }),
      })).filter(change => change.seq > since);
      return send(200, { changes, nextSeq: changes.at(-1)?.seq ?? since, hasMore: false });
    }
    const prefix = "/api/workspaces/ws_compat/documents/";
    if (url.pathname.startsWith(prefix)) {
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        const path = decodeURIComponent(url.pathname.slice(prefix.length));
        const existing = docs.get(path);
        if (req.method === "GET") {
          if (!existing) return send(404, { error: { code: "not_found" } });
          return send(200, { path, version: existing.version, content: existing.content, hash: existing.content === null ? null : hashContent(existing.content) });
        }
        if (path === options.documentKindConflictPath) return send(409, { error: { code: "path_kind_conflict" } });
        if (Number(req.headers["if-match"] ?? 0) !== (existing?.version ?? 0)) return send(409, { error: { code: "conflict" } });
        const content = req.method === "DELETE" ? null : JSON.parse(body).content;
        const version = (existing?.version ?? 0) + 1;
        docs.set(path, { version, content });
        return send(200, { version, hash: content === null ? null : hashContent(content) });
      });
      return;
    }
    send(404, { error: { code: "not_found" } });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await connectWorkspace(root, { serverUrl, key: KEY });
  return { root, docs, serverUrl, assetFeedCalls: () => assetFeedCalls };
}

test("old schema 7 server is unsupported without probing asset routes; local files and document sync survive", async (t) => {
  const h = await fixture(t, { schema: 7 });
  const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0x00, 0x80]);
  await writeFile(join(h.root, ".vibe", "docs", "legacy.pdf"), pdf);
  await writeFile(join(h.root, "AGENTS.md"), "local rules\n");
  const result = await new TeamMirror(h.root, { budgetMs: 5_000 }).syncAssets();
  assert.equal(result.assetMode, "unsupported");
  assert.equal(result.lastError, "asset_unsupported");
  assert.equal(h.assetFeedCalls(), 0, "schema v7 is a capability gate; no individual asset route is used");
  assert.deepEqual(await readFile(join(h.root, ".vibe", "docs", "legacy.pdf")), pdf);
  const documents = await new TeamMirror(h.root, { budgetMs: 5_000 }).sync(true);
  assert.equal(documents.ok, true, String(documents.lastError));
  assert.equal(h.docs.get("AGENTS.md")?.content, "local rules\n");
  assert.deepEqual(await readFile(join(h.root, ".vibe", "docs", "legacy.pdf")), pdf);
});

test("a single missing asset is a normal 404, not an unsupported capability", async (t) => {
  const h = await fixture(t, { schema: 8, assetChangePath: ".vibe/docs/missing.pdf" });
  const result = await new TeamMirror(h.root, { budgetMs: 5_000 }).syncAssets();
  assert.notEqual(result.assetMode, "unsupported");
  assert.equal(result.assetMode, "sse");
  assert.equal(h.assetFeedCalls(), 1);
  assert.equal(result.lastError, "asset_not_found");
  const documents = await new TeamMirror(h.root, { budgetMs: 5_000 }).sync(true);
  assert.equal(documents.ok, true, "document sync continues after one asset 404");
});

test("a document PUT for a path that is live as an asset gets 409 path_kind_conflict without crashing the old client loop", async (t) => {
  const h = await fixture(t, { schema: 8, documentKindConflictPath: ".vibe/docs/live.md" });
  await writeFile(join(h.root, ".vibe", "docs", "live.md"), "local text\n");
  const result = await new TeamMirror(h.root, { budgetMs: 5_000 }).sync(true);
  assert.equal(result.transportOk, true);
  assert.equal(result.lastError, null);
  assert.ok(result.warnings.some(warning => /path_kind_conflict|untracked after conflict/u.test(warning)), result.warnings.join("; "));
  assert.equal(await readFile(join(h.root, ".vibe", "docs", "live.md"), "utf8"), "local text\n");
});
