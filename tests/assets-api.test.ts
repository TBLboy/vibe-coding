import assert from "node:assert/strict";
import test from "node:test";
import { request, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { openTeamDatabase } from "../server/store/sqlite.ts";
import { createTeamServer } from "../server/http/router.ts";
import { blobPath } from "../server/store/blob.ts";
import { hashContent } from "../shared/team-contracts/manifest.ts";

const ADMIN = "a".repeat(40);
const T = "2026-12-12T00:00:00.000Z";

interface RawResult { status: number; headers: IncomingHttpHeaders; body: Buffer }
interface Harness {
  store: ReturnType<typeof openTeamDatabase>;
  root: string;
  base: string;
  server: ReturnType<typeof createTeamServer>;
  call: (path: string, token: string | null, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => Promise<{ status: number; json: any }>;
  create: (name?: string) => Promise<{ workspace: { id: string }; key: string }>;
}

function raw(base: string, path: string, init: { method?: string; headers?: Record<string, string>; body?: Buffer } = {}): Promise<RawResult> {
  const url = new URL(base + path);
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: url.hostname,
      port: Number(url.port),
      path: url.pathname + url.search,
      method: init.method ?? "GET",
      headers: init.headers,
    });
    req.once("error", reject);
    req.once("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

async function harness(t: { after(fn: () => void): void }, options: { assetMaxBytes?: number; assetQuotaBytes?: number; assetTimeoutMs?: number; otherTimeoutMs?: number } = {}): Promise<Harness> {
  const store = openTeamDatabase(":memory:");
  store.db.exec(`INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES ('node_seed',NULL,'Seed','${T}','${T}')`);
  const root = mkdtempSync(join(tmpdir(), "vibe-assets-api-"));
  const server = createTeamServer(store, {
    adminToken: ADMIN,
    blobRoot: root,
    assetMaxBytes: options.assetMaxBytes ?? 1024,
    ...(options.assetQuotaBytes === undefined ? {} : { assetQuotaBytes: options.assetQuotaBytes }),
    ...(options.assetTimeoutMs === undefined ? {} : { assetTimeoutMs: options.assetTimeoutMs }),
    ...(options.otherTimeoutMs === undefined ? {} : { otherTimeoutMs: options.otherTimeoutMs }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, token: string | null, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const response = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: response.status, json: await response.json() as any };
  };
  const create = async (name = "W") => (await call("/api/workspaces", ADMIN, { method: "POST", body: { name, orgNodeId: "node_seed" } })).json as { workspace: { id: string }; key: string };
  return { store, root, base, server, call, create };
}

function assetUrl(ws: string, path: string): string {
  return `${ws}/assets/${encodeURI(path)}`;
}
function upload(h: Harness, ws: string, key: string, path: string, body: Buffer, init: { ifMatch?: string; contentType?: string | null; contentLength?: number } = {}): Promise<RawResult> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${key}`,
    "if-match": init.ifMatch ?? "0",
    "content-length": String(init.contentLength ?? body.length),
  };
  if (init.contentType !== null) headers["content-type"] = init.contentType ?? "application/octet-stream";
  return raw(h.base, assetUrl(ws, path), { method: "PUT", headers, body });
}
function json(result: RawResult): any { return JSON.parse(result.body.toString("utf8")); }

function socketUpload(base: string, path: string, key: string, declaredLength: number, body: Buffer): Promise<{ status: number; text: string }> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: url.hostname, port: Number(url.port) }, () => {
      socket.write(`PUT ${path} HTTP/1.1\r\nHost: ${url.host}\r\nAuthorization: Bearer ${key}\r\nIf-Match: 0\r\nContent-Type: application/octet-stream\r\nContent-Length: ${declaredLength}\r\nConnection: close\r\n\r\n`);
      socket.write(body);
      socket.end();
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("error", reject);
    socket.once("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      resolve({ status: Number(/^HTTP\/1\.[01] (\d{3})/u.exec(text)?.[1] ?? 0), text });
    });
  });
}

test("asset HTTP upload, download, HEAD, history, delete, tombstone and restore", async (t) => {
  const h = await harness(t);
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;
  const first = await upload(h, ws, key, ".vibe/docs/a.txt", Buffer.from("hello"), { contentType: "text/plain" });
  assert.equal(first.status, 200);
  const meta = json(first);
  assert.equal(meta.path, ".vibe/docs/a.txt");
  assert.equal(meta.version, 1);
  assert.match(meta.hash, /^[0-9a-f]{64}$/u);
  assert.equal(meta.size, 5);
  assert.equal(meta.mediaType, "text/plain");
  assert.equal(meta.seq, 1);

  const downloaded = await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt"), { headers: { authorization: `Bearer ${key}` } });
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.body.toString(), "hello");
  assert.match(downloaded.headers["content-type"] ?? "", /^text\/plain/u);
  assert.match(downloaded.headers["content-disposition"] ?? "", /^attachment;/u);
  assert.equal(downloaded.headers["content-length"], "5");
  assert.equal(downloaded.headers.etag, '"1"');
  assert.equal(downloaded.headers["cache-control"], "private, max-age=0, must-revalidate");
  assert.equal(downloaded.headers["accept-ranges"], "none");
  assert.equal(downloaded.headers["x-content-type-options"], "nosniff");

  const inline = await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "?inline=1", { headers: { authorization: `Bearer ${key}` } });
  assert.equal(inline.status, 200);
  assert.match(inline.headers["content-disposition"] ?? "", /^inline;/u);

  const head = await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt"), { method: "HEAD", headers: { authorization: `Bearer ${key}` } });
  assert.equal(head.status, 200);
  assert.equal(head.headers["content-length"], "5");
  assert.equal(head.body.length, 0);

  const history1 = json(await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "?history=1", { headers: { authorization: `Bearer ${key}` } }));
  assert.deepEqual(history1.versions.map((version: any) => [version.version, version.op, version.size]), [[1, "upsert", 5]]);

  const second = await upload(h, ws, key, ".vibe/docs/a.txt", Buffer.from("world!"), { ifMatch: "1", contentType: "text/plain" });
  assert.equal(second.status, 200);
  assert.equal(json(second).version, 2);
  const history2 = json(await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "?history=1", { headers: { authorization: `Bearer ${key}` } }));
  assert.deepEqual(history2.versions.map((version: any) => version.version), [1, 2]);
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "?version=1", { headers: { authorization: `Bearer ${key}` } })).body.toString(), "hello");
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "?version=99", { headers: { authorization: `Bearer ${key}` } })).status, 404);
  const conflict = await upload(h, ws, key, ".vibe/docs/a.txt", Buffer.from("stale"), { ifMatch: "1", contentType: "text/plain" });
  assert.equal(conflict.status, 409);
  assert.equal(json(conflict).error.details.currentVersion, 2);

  const removed = await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt"), { method: "DELETE", headers: { authorization: `Bearer ${key}`, "if-match": "2" } });
  assert.equal(removed.status, 200);
  assert.equal(json(removed).version, 3);
  assert.equal(json(removed).hash, null);
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt"), { headers: { authorization: `Bearer ${key}` } })).status, 404);
  const headGone = await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt"), { method: "HEAD", headers: { authorization: `Bearer ${key}` } });
  assert.equal(headGone.status, 404);
  const tombstone = await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "?version=3", { headers: { authorization: `Bearer ${key}` } });
  assert.equal(tombstone.status, 410);
  assert.equal(json(tombstone).error.code, "asset_version_deleted");
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "?version=2", { headers: { authorization: `Bearer ${key}` } })).status, 404);
  const history3 = json(await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "?history=1", { headers: { authorization: `Bearer ${key}` } }));
  assert.deepEqual(history3.versions.map((version: any) => [version.version, version.op]), [[3, "delete"]]);

  const restoreTombstone = await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "/restore", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "if-match": "3", "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ version: 3 })),
  });
  assert.equal(restoreTombstone.status, 422);
  assert.equal(json(restoreTombstone).error.code, "asset_version_deleted");

  const revived = await upload(h, ws, key, ".vibe/docs/a.txt", Buffer.from("revived"), { contentType: "text/plain" });
  assert.equal(revived.status, 200);
  assert.equal(json(revived).version, 4);
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt"), { headers: { authorization: `Bearer ${key}` } })).body.toString(), "revived");

  const restored = await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt") + "/restore", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "if-match": "4", "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ version: 4 })),
  });
  assert.equal(restored.status, 200);
  assert.equal(json(restored).version, 5);
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/a.txt"), { headers: { authorization: `Bearer ${key}` } })).body.toString(), "revived");
});

test("asset HTTP rejects missing/oversized/chunked lengths without writing a version", async (t) => {
  const h = await harness(t, { assetMaxBytes: 16 });
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;
  const path = ".vibe/docs/limits.bin";

  const noLength = await raw(h.base, assetUrl(ws, path), {
    method: "PUT",
    headers: { authorization: `Bearer ${key}`, "if-match": "0", "content-type": "application/octet-stream", "transfer-encoding": "chunked" },
    body: Buffer.from("abc"),
  });
  assert.equal(noLength.status, 411);
  assert.equal(json(noLength).error.code, "length_required");

  const oversized = await raw(h.base, assetUrl(ws, path), {
    method: "PUT",
    headers: { authorization: `Bearer ${key}`, "if-match": "0", "content-type": "application/octet-stream", "content-length": "17" },
  });
  assert.equal(oversized.status, 413);
  assert.equal(json(oversized).error.code, "asset_too_large");

  const fake = await socketUpload(h.base, assetUrl(ws, path), key, 8, Buffer.from("abc"));
  assert.equal(fake.status, 400);
  assert.equal((await raw(h.base, assetUrl(ws, path), { headers: { authorization: `Bearer ${key}` } })).status, 404);

  const exact = await upload(h, ws, key, path, Buffer.alloc(16, 1), { contentType: "application/octet-stream" });
  assert.equal(exact.status, 200);
  assert.equal(json(exact).size, 16);
  assert.equal((await raw(h.base, assetUrl(ws, path), { headers: { authorization: `Bearer ${key}` } })).body.length, 16);

  const invalidPath = await upload(h, ws, key, ".vibe/secret.bin", Buffer.from("x"));
  assert.equal(invalidPath.status, 400);
  assert.equal(json(invalidPath).error.code, "invalid_path");
  const invalidMedia = await upload(h, ws, key, ".vibe/docs/bad.bin", Buffer.from("x"), { contentType: "text" });
  assert.equal(invalidMedia.status, 400);
  assert.equal(json(invalidMedia).error.code, "invalid_media_type");
  const noMatch = await upload(h, ws, key, ".vibe/docs/no-match.bin", Buffer.from("x"), { ifMatch: "" });
  assert.equal(noMatch.status, 400);

  const zero = await upload(h, ws, key, ".vibe/docs/zero.bin", Buffer.alloc(0), { contentType: "application/octet-stream" });
  assert.equal(zero.status, 200);
  assert.equal(json(zero).size, 0);
  const zeroGet = await raw(h.base, assetUrl(ws, ".vibe/docs/zero.bin"), { headers: { authorization: `Bearer ${key}` } });
  assert.equal(zeroGet.status, 200);
  assert.equal(zeroGet.headers["content-length"], "0");
  assert.equal(zeroGet.body.length, 0);

  const other = await h.create("Other");
  assert.equal((await upload(h, ws, other.key, ".vibe/docs/forbidden.bin", Buffer.from("x"))).status, 403);
  const unauth = await raw(h.base, assetUrl(ws, ".vibe/docs/forbidden.bin"), { method: "PUT", headers: { "if-match": "0", "content-length": "0" } });
  assert.equal(unauth.status, 401);

  const bytesBefore = (h.store.db.prepare("SELECT count(*) AS n FROM asset WHERE workspace_id=?").get(workspace.id) as { n: number }).n;
  const interrupted = await new Promise<void>((resolve) => {
    const url = new URL(h.base + assetUrl(ws, ".vibe/docs/interrupted.bin"));
    const req = request({ hostname: url.hostname, port: Number(url.port), path: url.pathname, method: "PUT", headers: {
      authorization: `Bearer ${key}`, "if-match": "0", "content-type": "application/octet-stream", "content-length": "10",
    } });
    req.once("error", () => resolve());
    req.write(Buffer.from("abc"));
    setTimeout(() => req.destroy(), 10);
  });
  void interrupted;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((h.store.db.prepare("SELECT count(*) AS n FROM asset WHERE workspace_id=?").get(workspace.id) as { n: number }).n, bytesBefore);
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/interrupted.bin"), { headers: { authorization: `Bearer ${key}` } })).status, 404);
});

test("asset HTTP enforces cross-kind and active-source conflicts and exposes assets in overview", async (t) => {
  const h = await harness(t);
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;
  const document = await h.call(`${ws}/documents/${encodeURI(".vibe/docs/shared.txt")}`, key, {
    method: "PUT", body: { content: "document" }, headers: { "if-match": "0" },
  });
  assert.equal(document.status, 200);
  const documentVsAsset = await upload(h, ws, key, ".vibe/docs/shared.txt", Buffer.from("asset"));
  assert.equal(documentVsAsset.status, 409);
  assert.equal(json(documentVsAsset).error.code, "path_kind_conflict");

  const asset = await upload(h, ws, key, ".vibe/docs/asset.bin", Buffer.from("asset"), { contentType: "application/octet-stream" });
  assert.equal(asset.status, 200);
  const assetVsDocument = await h.call(`${ws}/documents/${encodeURI(".vibe/docs/asset.bin")}`, key, {
    method: "PUT", body: { content: "document" }, headers: { "if-match": "0" },
  });
  assert.equal(assetVsDocument.status, 409);
  assert.equal(assetVsDocument.json.error.code, "path_kind_conflict");

  const sourcePath = ".vibe/docs/source.md";
  h.store.db.prepare(`INSERT INTO org_source (id,workspace_id,knowledge_id,kind,node_id,baseline_hash,baseline_revision,workspace_path,imported_at,detached_at)
    VALUES (?,?,?,?,?,?,?,?,?,NULL)`).run("source-1", workspace.id, "knowledge-1", "doc", null, hashContent("source"), 1, sourcePath, T);
  const sourceConflict = await upload(h, ws, key, sourcePath, Buffer.from("asset"));
  assert.equal(sourceConflict.status, 409);
  assert.equal(json(sourceConflict).error.code, "source_path_conflict");

  const overview = await h.call("/api/overview", ADMIN);
  assert.equal(overview.status, 200);
  assert.equal(overview.json.schemaVersion, 8);
  const item = overview.json.workspaces.find((value: any) => value.id === workspace.id);
  const assetFile = item.files.find((value: any) => value.path === ".vibe/docs/asset.bin");
  assert.deepEqual({ kind: assetFile.kind, size: assetFile.size, mediaType: assetFile.mediaType }, { kind: "asset", size: 5, mediaType: "application/octet-stream" });
  const documentFile = item.files.find((value: any) => value.path === ".vibe/docs/shared.txt");
  assert.equal(documentFile.kind, "document");
});

test("server asset quota applies to newly created workspaces", async (t) => {
  const h = await harness(t, { assetQuotaBytes: 42 });
  const { workspace } = await h.create();
  const row = h.store.db.prepare("SELECT asset_quota_bytes FROM workspace WHERE id=?").get(workspace.id) as { asset_quota_bytes: number };
  assert.equal(row.asset_quota_bytes, 42);
});

test("asset HTTP reports quota failures and missing or corrupt blobs", async (t) => {
  const h = await harness(t, { assetQuotaBytes: 5 });
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;
  const first = await upload(h, ws, key, ".vibe/docs/first.bin", Buffer.alloc(5, 1));
  assert.equal(first.status, 200);
  const over = await upload(h, ws, key, ".vibe/docs/second.bin", Buffer.alloc(1, 2));
  assert.equal(over.status, 413);
  assert.equal(json(over).error.code, "asset_quota_exceeded");
  assert.deepEqual(json(over).error.details, { quotaBytes: 5, usedBytes: 6, assetBytes: 1 });
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/second.bin"), { headers: { authorization: `Bearer ${key}` } })).status, 404);

  const missingHash = json(first).hash;
  rmSync(blobPath(h.root, missingHash));
  const missing = await raw(h.base, assetUrl(ws, ".vibe/docs/first.bin"), { headers: { authorization: `Bearer ${key}` } });
  assert.equal(missing.status, 500);
  assert.equal(json(missing).error.code, "asset_blob_missing");
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/first.bin"), { method: "DELETE", headers: { authorization: `Bearer ${key}`, "if-match": "1" } })).status, 200);

  const corrupt = await upload(h, ws, key, ".vibe/docs/corrupt.bin", Buffer.from("bad"));
  assert.equal(corrupt.status, 200);
  writeFileSync(blobPath(h.root, json(corrupt).hash), Buffer.from("x"));
  const corruptGet = await raw(h.base, assetUrl(ws, ".vibe/docs/corrupt.bin"), { headers: { authorization: `Bearer ${key}` } });
  assert.equal(corruptGet.status, 500);
  assert.equal(json(corruptGet).error.code, "asset_blob_corrupt");
});

test("asset HTTP sets inline only for the media whitelist and encodes filenames", async (t) => {
  const h = await harness(t);
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;
  const pdfPath = ".vibe/docs/报告.pdf";
  const pdf = await upload(h, ws, key, pdfPath, Buffer.from("%PDF-1.4"), { contentType: "application/pdf" });
  assert.equal(pdf.status, 200);
  const pdfGet = await raw(h.base, assetUrl(ws, pdfPath) + "?inline=1", { headers: { authorization: `Bearer ${key}` } });
  assert.equal(pdfGet.status, 200);
  assert.match(pdfGet.headers["content-disposition"] ?? "", /^inline;/u);
  assert.match(pdfGet.headers["content-disposition"] ?? "", /filename\*=UTF-8''/u);

  const html = await upload(h, ws, key, ".vibe/docs/page.html", Buffer.from("<html></html>"), { contentType: "text/html" });
  assert.equal(html.status, 200);
  const htmlGet = await raw(h.base, assetUrl(ws, ".vibe/docs/page.html") + "?inline=1", { headers: { authorization: `Bearer ${key}` } });
  assert.equal(htmlGet.status, 200);
  assert.match(htmlGet.headers["content-disposition"] ?? "", /^attachment;/u);
  assert.equal(htmlGet.headers["x-content-type-options"], "nosniff");
});

test("asset HTTP accepts exactly 50,000,000 bytes and rejects one more", { timeout: 60000 }, async (t) => {
  const h = await harness(t, { assetMaxBytes: 50_000_000 });
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;
  const path = ".vibe/docs/large.bin";
  const content = Buffer.alloc(50_000_000, 7);
  const exact = await upload(h, ws, key, path, content, { contentType: "application/octet-stream", contentLength: 50_000_000 });
  assert.equal(exact.status, 200);
  assert.equal(json(exact).size, 50_000_000);
  const downloaded = await raw(h.base, assetUrl(ws, path), { headers: { authorization: `Bearer ${key}` } });
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.body.length, 50_000_000);
  const tooLarge = await raw(h.base, assetUrl(ws, ".vibe/docs/too-large.bin"), {
    method: "PUT",
    headers: { authorization: `Bearer ${key}`, "if-match": "0", "content-type": "application/octet-stream", "content-length": "50000001" },
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(json(tooLarge).error.code, "asset_too_large");
});

test("asset route deadlines are independent from events and other routes", { timeout: 10000 }, async (t) => {
  const h = await harness(t, { assetTimeoutMs: 100, otherTimeoutMs: 100 });
  assert.equal(h.server.requestTimeout, 0);
  const { workspace, key } = await h.create();
  const ws = `/api/workspaces/${workspace.id}`;

  const stalledAsset = await new Promise<void>((resolve, reject) => {
    const url = new URL(h.base + assetUrl(ws, ".vibe/docs/stalled.bin"));
    const req = request({ hostname: url.hostname, port: Number(url.port), path: url.pathname, method: "PUT", headers: {
      authorization: `Bearer ${key}`, "if-match": "0", "content-type": "application/octet-stream", "content-length": "10",
    } });
    const done = () => resolve();
    req.once("error", done);
    req.once("response", (response) => { response.resume(); response.once("end", done); });
    setTimeout(() => reject(new Error("asset socket did not close")), 1000);
    req.flushHeaders();
    req.write(Buffer.from("x"));
  });
  await stalledAsset;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await raw(h.base, assetUrl(ws, ".vibe/docs/stalled.bin"), { headers: { authorization: `Bearer ${key}` } })).status, 404);

  const stalledOther = await new Promise<void>((resolve, reject) => {
    const url = new URL(h.base + "/api/connect");
    const req = request({ hostname: url.hostname, port: Number(url.port), path: url.pathname, method: "POST", headers: {
      authorization: `Bearer ${key}`, "content-type": "application/json", "content-length": "10",
    } });
    const done = () => resolve();
    req.once("error", done);
    req.once("response", (response) => { response.resume(); response.once("end", done); });
    setTimeout(() => reject(new Error("other socket did not close")), 1000);
    req.flushHeaders();
    req.write(Buffer.from("{"));
  });
  await stalledOther;

  const controller = new AbortController();
  t.after(() => controller.abort());
  const events = await fetch(`${h.base}${ws}/events?since=0`, { headers: { authorization: `Bearer ${key}` }, signal: controller.signal });
  assert.equal(events.status, 200);
  const reader = events.body!.getReader();
  const ready = await reader.read();
  assert.equal(ready.done, false);
  await new Promise((resolve) => setTimeout(resolve, 200));
  await reader.cancel();
});
