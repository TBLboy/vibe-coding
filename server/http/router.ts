import { createServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createSecureServer, type Server as SecureServer } from "node:https";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { TeamDatabase } from "../store/sqlite.ts";
import { CURRENT_SCHEMA_VERSION } from "../store/schema.ts";
import { assertId } from "../../shared/team-contracts/binding.ts";
import { validateWorkspacePath } from "../domain/paths.ts";
import { isAdmin } from "../domain/admin.ts";
import { findWorkspaceByKey, getWorkspaceKey } from "../domain/key.ts";
import { archiveWorkspace, createWorkspace, getWorkspace, listWorkspaces, renameWorkspace, updateWorkspace } from "../domain/workspace.ts";
import { DocumentConflictError, writeDocument, deleteDocument, getDocument, listDocumentVersions } from "../domain/documents.ts";
import { getChanges } from "../domain/changes.ts";
import { WorkspaceEventBus } from "../domain/events.ts";
import { getOverview } from "../domain/overview.ts";
import { createKnowledge, createOrgNode, deleteKnowledge, getKnowledge, getOrgNode, getOrgScope, listOrgNodes, renameOrgNode, updateKnowledge } from "../domain/org.ts";
import { previewWorkspaceCreation } from "../domain/inherit.ts";
import { checkKnowledgeImport, diffSource, detachSource, importKnowledge, listWorkspaceSources, updateSource } from "../domain/sources.ts";
import { AssetBlobCorruptError, AssetConflictError, AssetInvalidCursorError, AssetNotFoundError, AssetQuotaError, AssetVersionDeletedError, AssetVersionNotFoundError, PathKindConflictError, SourcePathConflictError, assetHeadSeq, deleteAsset, getAsset, getAssetVersion, isAssetPath, listAssetChanges, listAssetVersions, restoreAsset, writeAsset, type AssetWriteResult } from "../domain/assets.ts";
import { BlobCorruptError, BlobMissingError, BlobTooLargeError, blobSize, commitStagedBlob, openBlob, stageBlob } from "../store/blob.ts";
import { ApiError, bodyObject, forbidden, invalid, notFound, unauthenticated } from "./errors.ts";
import { adminIdempotentMutation, idempotentMutation, type Reply } from "./idempotency.ts";

export interface RequestLog { event: "api_request"; method: string; route: string; status: number; durationMs: number }
export interface ServerOptions {
  adminToken: string;
  now?: () => number;
  logger?: (entry: RequestLog) => void;
  tls?: { cert: string; key: string };
  sseHeartbeatMs?: number;
  blobRoot?: string;
  assetMaxBytes?: number;
  assetQuotaBytes?: number;
  assetTimeoutMs?: number;
  otherTimeoutMs?: number;
}
import { DEFAULT_ASSET_QUOTA_BYTES, MAX_ASSET_BYTES, MAX_BODY, MAX_DOCUMENT_BODY, MAX_IMPORT_BODY } from "../../shared/team-contracts/limits.ts";

function readBody(req: IncomingMessage, maxBytes = MAX_BODY): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let bytes = 0, failed = false, failure: ApiError | undefined; const chunks: Buffer[] = [];
    const timer=setTimeout(()=>{if(!failed){failed=true;chunks.length=0;reject(new ApiError(400,"invalid_request","Request body timed out"));}},maxBytes===MAX_IMPORT_BODY?60000:10000);timer.unref();
    req.once('end',()=>clearTimeout(timer));req.once('close',()=>clearTimeout(timer));
    req.on("data", (chunk: Buffer) => {
      if (failed) return;
      bytes += chunk.length;
      if (bytes > maxBytes) { failed = true; chunks.length = 0; failure = new ApiError(413, "too_large", "Request body is too large"); return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (failed) { reject(failure ?? new ApiError(400, "invalid_request", "Request stream failed")); return; }
      try {
        if (bytes === 0) { resolve({}); return; }
        if (!/^application\/json(?:\s*;|$)/iu.test(req.headers["content-type"] ?? "")) throw new ApiError(400, "invalid_request", "Expected application/json");
        resolve(bodyObject(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))));
      } catch (error) { reject(error instanceof ApiError ? error : new ApiError(400, "invalid_request", "Invalid JSON body")); }
    });
    req.on("error", () => reject(new ApiError(400, "invalid_request", "Request stream failed")));
    req.on("aborted", () => reject(new ApiError(400, "invalid_request", "Request aborted")));
  });
}
function bearer(req: IncomingMessage): string {
  const m = /^Bearer (\S{1,512})$/u.exec(req.headers.authorization ?? "");
  if (!m) unauthenticated();
  return m[1];
}
function decode(value: string): string { try { return decodeURIComponent(value); } catch { throw new ApiError(400, "invalid_request", "Invalid URL encoding"); } }
function identifier(value: string): string { const id = decode(value); try { assertId(id, "workspaceId"); } catch { invalid("Invalid identifier"); } return id; }
function orgIdentifier(value: string): string {
  const id = decode(value);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(id)) invalid("Invalid identifier");
  return id;
}
function integer(value: string | null, field: string, fallback?: number): number {
  if (value === null && fallback !== undefined) return fallback;
  if (value === null || !/^(0|[1-9][0-9]*)$/u.test(value) || !Number.isSafeInteger(Number(value))) invalid(`Invalid ${field}`);
  return Number(value);
}
function parameter(url: URL, name: string): string | null {
  if (url.searchParams.getAll(name).length > 1) throw new ApiError(400, "invalid_request", `Duplicate ${name}`);
  return url.searchParams.get(name);
}
function ifMatch(req: IncomingMessage): number {
  const value = req.headers["if-match"];
  if (typeof value !== "string") throw new ApiError(400, "invalid_request", "If-Match is required");
  const m = value.match(/^(?:"(0|[1-9][0-9]*)"|(0|[1-9][0-9]*))$/u);
  if (!m || !Number.isSafeInteger(Number(m[1] ?? m[2]))) throw new ApiError(400, "invalid_request", "Invalid If-Match");
  return Number(m[1] ?? m[2]);
}
function documentPath(value: string): string {
  const path = decode(value), result = validateWorkspacePath(path);
  if (!result.ok) invalid(`Invalid document path: ${result.reason}`);
  return path;
}

function clientIdHeader(req: IncomingMessage): string | null {
  const raw = req.headers["x-vibe-client-id"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return /^[A-Za-z0-9_-]{1,128}$/u.test(trimmed) ? trimmed : null;
}
function assetPath(value: string): string {
  let path: string;
  try { path = decodeURIComponent(value); } catch { throw new ApiError(400, "invalid_path", "Invalid asset path"); }
  if (!isAssetPath(path)) throw new ApiError(400, "invalid_path", "Asset path must be under .vibe/docs/");
  return path;
}
function requiredContentLength(req: IncomingMessage, maxBytes: number): number {
  const raw = req.headers["content-length"];
  if (typeof raw !== "string") throw new ApiError(411, "length_required", "Content-Length is required");
  if (!/^(0|[1-9][0-9]*)$/u.test(raw) || !Number.isSafeInteger(Number(raw))) throw new ApiError(400, "invalid_request", "Invalid Content-Length");
  const size = Number(raw);
  if (size > maxBytes) throw new ApiError(413, "asset_too_large", "Asset is too large");
  return size;
}
function inferMediaType(path: string): string {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (extension === "pdf") return "application/pdf";
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "gif") return "image/gif";
  if (extension === "webp") return "image/webp";
  if (extension === "txt") return "text/plain";
  return "application/octet-stream";
}
function requestMediaType(req: IncomingMessage, path: string): string {
  const raw = req.headers["content-type"];
  if (raw === undefined) return inferMediaType(path);
  if (typeof raw !== "string") throw new ApiError(400, "invalid_media_type", "Invalid media type");
  const value = raw.trim();
  if (!value || value.length > 255 || !/^[\x20-\x7E]+$/u.test(value)) throw new ApiError(400, "invalid_media_type", "Invalid media type");
  const mediaPattern = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}(?:\s*;\s*[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}=(?:"[^"\\\r\n]*"|[A-Za-z0-9!#$&^_.+-]+))*$/u;
  if (!mediaPattern.test(value)) throw new ApiError(400, "invalid_media_type", "Invalid media type");
  const essence = value.split(";")[0].trim().toLowerCase();
  return essence;
}
function mediaTypeForHeader(value: string | null): string {
  return value && /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/u.test(value)
    ? value : "application/octet-stream";
}
function contentDisposition(path: string, mediaType: string, inline: boolean): string {
  const name = path.slice(path.lastIndexOf("/") + 1) || "asset";
  const fallback = name.replace(/[^\x20-\x7E]|["\\]/gu, "_").slice(0, 120) || "asset";
  const encoded = encodeURIComponent(name).replace(/[!'()*]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  const disposition = inline && new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "text/plain"]).has(mediaType.toLowerCase())
    ? "inline" : "attachment";
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
function assetHeaders(asset: { version: number; size: number; mediaType: string | null }, path: string, inline: boolean): Record<string, string | number> {
  if (asset.size === null) throw new AssetBlobCorruptError();
  return {
    "content-type": mediaTypeForHeader(asset.mediaType),
    "content-length": asset.size,
    "content-disposition": contentDisposition(path, mediaTypeForHeader(asset.mediaType), inline),
    "cache-control": "private, max-age=0, must-revalidate",
    "etag": `"${asset.version}"`,
    "accept-ranges": "none",
    "x-content-type-options": "nosniff",
  };
}
async function sendAsset(
  req: IncomingMessage,
  res: import("node:http").ServerResponse,
  blobRoot: string,
  path: string,
  asset: { version: number; hash: string | null; size: number | null; mediaType: string | null },
  inline: boolean,
): Promise<void> {
  if (asset.hash === null || asset.size === null) throw new AssetBlobCorruptError();
  const headers = assetHeaders({ version: asset.version, size: asset.size, mediaType: asset.mediaType }, path, inline);
  if (req.method === "HEAD") {
    if (await blobSize(blobRoot, asset.hash) !== asset.size) throw new BlobCorruptError();
    res.writeHead(200, headers);
    res.end();
    return;
  }
  const opened = await openBlob(blobRoot, asset.hash);
  if (opened.size !== asset.size) {
    opened.stream.destroy();
    throw new BlobCorruptError();
  }
  res.writeHead(200, headers);
  try { await pipeline(opened.stream, res); }
  catch { res.destroy(); }
}
function assetMetadata(value: { path: string; version: number; hash: string | null; size: number | null; mediaType: string | null; seq: number }) {
  return { path: value.path, version: value.version, hash: value.hash, size: value.size, mediaType: value.mediaType, seq: value.seq };
}
function workspaceHeadSeq(store: TeamDatabase, workspaceId: string): number {
  return (store.db.prepare("SELECT seq FROM workspace_seq WHERE workspace_id = ?").get(workspaceId) as { seq: number } | undefined)?.seq ?? 0;
}
function emitChangesSince(bus: WorkspaceEventBus, store: TeamDatabase, workspaceId: string, beforeSeq: number, originClientId: string | null): void {
  if (bus.subscriberCount(workspaceId) === 0) return;
  const rows = store.db.prepare(
    "SELECT seq, path, op, version FROM change WHERE workspace_id = ? AND seq > ? ORDER BY seq ASC"
  ).all(workspaceId, beforeSeq) as Array<{ seq: number; path: string; op: "upsert" | "delete"; version: number }>;
  for (const row of rows) {
    bus.publishChange(workspaceId, { seq: row.seq, path: row.path, op: row.op, version: row.version, originClientId });
  }
}

export function createTeamServer(store: TeamDatabase, options: ServerOptions): Server | SecureServer {
  const bus = new WorkspaceEventBus();
  const clock = options.now ?? Date.now;
  const assetMaxBytes = options.assetMaxBytes ?? MAX_ASSET_BYTES;
  if (!Number.isSafeInteger(assetMaxBytes) || assetMaxBytes < 1 || assetMaxBytes > MAX_ASSET_BYTES) throw new Error("Invalid assetMaxBytes");
  const assetQuotaBytes = options.assetQuotaBytes ?? DEFAULT_ASSET_QUOTA_BYTES;
  if (!Number.isSafeInteger(assetQuotaBytes) || assetQuotaBytes < 1) throw new Error("Invalid assetQuotaBytes");
  const assetTimeoutMs = options.assetTimeoutMs ?? 300000;
  const otherTimeoutMs = options.otherTimeoutMs ?? 65000;
  if (!Number.isSafeInteger(assetTimeoutMs) || assetTimeoutMs < 1) throw new Error("Invalid assetTimeoutMs");
  if (!Number.isSafeInteger(otherTimeoutMs) || otherTimeoutMs < 1) throw new Error("Invalid otherTimeoutMs");
  const blobRoot = options.blobRoot ?? join(process.cwd(), "team-data", "blobs");
  store.db.prepare("DELETE FROM idempotency WHERE created_at<=?").run(clock() - 24 * 60 * 60 * 1000);
  store.db.prepare("DELETE FROM admin_request WHERE created_at<=?").run(clock() - 24 * 60 * 60 * 1000);
  const handler = async (req: IncomingMessage, res: import("node:http").ServerResponse) => {
    const started = Date.now(), method = req.method ?? "GET";
    let route = "not_found", reply: Reply;
    let drain: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
    try {
      const target = req.url ?? "/";
      if (!target.startsWith("/") || target.startsWith("//") || target.includes("#")) throw new ApiError(400, "invalid_request", "Invalid request target");
      const rawPath = target.split("?")[0], url = new URL(target, "http://localhost");
      const timeoutMs = rawPath.includes("/assets/") ? assetTimeoutMs : rawPath.endsWith("/events") ? 0 : otherTimeoutMs;
      if (timeoutMs > 0) {
        timer = setTimeout(() => { req.destroy(); }, timeoutMs);
        timer.unref();
        res.once("finish", clearTimer);
        res.once("close", clearTimer);
      }

      const now = clock();
      // Reject unauthorized requests before buffering the body, but drain the stream so the client receives the HTTP error instead of ECONNRESET.
      const deny = (error: ApiError): never => {
        // Revalidation after readBody runs after end; do not wait for an event already emitted.
        if (!req.readableEnded && !req.destroyed) drain = new Promise<void>((resolve) => { req.once("end", resolve); req.once("close", resolve); req.resume(); });
        throw error;
      };
      // A Key presented on an admin route is a valid credential for the wrong audience: 403, not 401.
      const admin = () => { if (!req.headers.authorization) deny(new ApiError(401, "unauthenticated", "Authentication required")); const t = bearer(req); if (!isAdmin(options.adminToken, t)) { if (findWorkspaceByKey(store, t)) deny(new ApiError(403, "forbidden", "Forbidden")); deny(new ApiError(401, "unauthenticated", "Authentication required")); } };
      const keyed = (workspaceId?: string) => {
        if (!req.headers.authorization) deny(new ApiError(401, "unauthenticated", "Authentication required"));
        const found = findWorkspaceByKey(store, bearer(req));
        if (!found) return deny(new ApiError(401, "unauthenticated", "Authentication required"));
        if (found.archived) deny(new ApiError(410, "workspace_archived", "Workspace is archived"));
        if (workspaceId !== undefined && found.workspaceId !== workspaceId) deny(new ApiError(403, "forbidden", "Forbidden"));
        return found.workspaceId;
      };
      if (rawPath === "/api/healthz" && method === "GET") {
        route = "healthz";
        const n = (store.db.prepare("SELECT count(*) AS n FROM workspace WHERE archived_at IS NULL").get() as { n: number }).n;
        reply = { status: 200, body: { ok: true, schemaVersion: CURRENT_SCHEMA_VERSION, workspaceCount: n } };
      } else if (rawPath === "/api/connect" && method === "POST") {
        route = "connect"; const id = keyed(); await readBody(req); keyed(id); reply = { status: 200, body: { workspace: getWorkspace(store, id) } };
      } else if (rawPath === "/api/workspaces" && method === "POST") {
        route = "workspaces.create"; admin();
        const body = await readBody(req);
        reply = adminIdempotentMutation(store, req.headers["idempotency-key"], { method, path: rawPath, body }, now,
          () => {
            const result = createWorkspace(store, body, now, false, assetQuotaBytes);
            return { status: 201, body: result, storedBody: { ...result, key: "", keyRetrievable: true } };
          });
      } else if (rawPath === "/api/workspaces/preview" && method === "POST") {
        route = "workspaces.preview"; admin();
        reply = { status: 200, body: previewWorkspaceCreation(store, await readBody(req)) };
      } else if (rawPath === "/api/workspaces/import" && method === "POST") {
        route="workspaces.import";admin();
        const body = await readBody(req, MAX_IMPORT_BODY);
        reply = adminIdempotentMutation(store, req.headers["idempotency-key"], { method, path: rawPath, body }, now,
          () => {
            const result = createWorkspace(store, body, now, true, assetQuotaBytes);
            return { status: 201, body: result, storedBody: { ...result, key: "", keyRetrievable: true } };
          });
      } else if (rawPath === "/api/workspaces" && method === "GET") {
        route = "workspaces.list"; admin(); reply = { status: 200, body: { workspaces: listWorkspaces(store) } };
      } else if (rawPath === "/api/overview" && method === "GET") {
        route = "overview"; admin(); reply = { status: 200, body: getOverview(store) };
      } else if (rawPath === "/api/org/tree" && method === "GET") {
        route = "org.tree"; admin(); reply = { status: 200, body: { nodes: listOrgNodes(store) } };
      } else if (rawPath === "/api/org/scope" && method === "GET") {
        route = "org.scope"; admin();
        const nodeId = parameter(url, "nodeId");
        if (nodeId === null) invalid("nodeId is required");
        reply = { status: 200, body: getOrgScope(store, orgIdentifier(nodeId)) };
      } else {
        const orgNodeMatch = rawPath.match(/^\/api\/org\/nodes\/([^/]+)$/u);
        const orgKnowledgeMatch = rawPath.match(/^\/api\/org\/nodes\/([^/]+)\/knowledge$/u);
        if (rawPath === "/api/org/nodes" && method === "POST") {
          route = "org.node.create"; admin();
          const body = await readBody(req);
          reply = adminIdempotentMutation(store, req.headers["idempotency-key"], { method, path: rawPath, body }, now,
            () => ({ status: 201, body: { node: createOrgNode(store, body, now) } }));
        } else if (orgNodeMatch && method === "GET") {
          route = "org.node"; admin();
          reply = { status: 200, body: getOrgNode(store, orgIdentifier(orgNodeMatch[1])) };
        } else if (orgNodeMatch && method === "PATCH") {
          route = "org.node.rename"; admin();
          const body = await readBody(req), nodeId = orgIdentifier(orgNodeMatch[1]);
          reply = adminIdempotentMutation(store, req.headers["idempotency-key"], { method, path: rawPath, body }, now,
            () => ({ status: 200, body: { node: renameOrgNode(store, nodeId, body, now) } }));
        } else if (orgKnowledgeMatch && method === "POST") {
          route = "org.knowledge.create"; admin();
          const nodeId = orgIdentifier(orgKnowledgeMatch[1]), body = await readBody(req, MAX_IMPORT_BODY);
          reply = adminIdempotentMutation(store, req.headers["idempotency-key"], { method, path: rawPath, body }, now,
            () => {
              const result = createKnowledge(store, nodeId, body, now);
              return { status: 201, body: { knowledge: result.knowledge, files: result.files.map(({ path, hash }) => ({ path, hash })) } };
            });
        } else {
          const knowledgeMatch = rawPath.match(/^\/api\/org\/knowledge\/([^/]+)$/u);
          if (knowledgeMatch && method === "GET") {
            route = "org.knowledge.get"; admin();
            reply = { status: 200, body: getKnowledge(store, orgIdentifier(knowledgeMatch[1])) };
          } else if (knowledgeMatch && method === "PATCH") {
            route = "org.knowledge.update"; admin();
            const body = await readBody(req, MAX_IMPORT_BODY), knowledgeId = orgIdentifier(knowledgeMatch[1]), expectedRevision = ifMatch(req);
            reply = adminIdempotentMutation(store, req.headers["idempotency-key"], { method, path: rawPath, ifMatch: req.headers["if-match"], body }, now,
              () => ({ status: 200, body: updateKnowledge(store, knowledgeId, expectedRevision, body, now) }));
          } else if (knowledgeMatch && method === "DELETE") {
            route = "org.knowledge.delete"; admin();
            const knowledgeId = orgIdentifier(knowledgeMatch[1]), confirm = parameter(url, "confirm");
            if (confirm !== "delete_org_knowledge") throw new ApiError(400, "confirmation_required", "Confirmation required");
            reply = adminIdempotentMutation(store, req.headers["idempotency-key"], { method, path: rawPath, confirm }, now,
              () => { deleteKnowledge(store, knowledgeId, now); return { status: 200, body: { deleted: true } }; });
          } else {
          const match = rawPath.match(/^\/api\/workspaces\/([^/]+)(\/.*)?$/u);
          if (!match) notFound();
          const workspaceId = identifier(match[1]), suffix = match[2] ?? "";
          if (suffix === "" && method === "GET") { route = "workspaces.get"; admin(); reply = { status: 200, body: { workspace: getWorkspace(store, workspaceId) } }; }
           else if (suffix === "/sources" && method === "GET") { route = "sources.list"; keyed(workspaceId); reply = { status: 200, body: listWorkspaceSources(store, workspaceId) }; }
           else if (suffix.match(/^\/sources\/[^/]+\/diff$/u) && method === "GET") { route = "sources.diff"; keyed(workspaceId); reply = { status: 200, body: diffSource(store, workspaceId, orgIdentifier(suffix.split("/")[2])) }; }
           else if (suffix.match(/^\/sources\/[^/]+\/update$/u) && method === "POST") {
             route = "sources.update"; keyed(workspaceId); const sourceId = orgIdentifier(suffix.split("/")[2]), confirm = parameter(url, "confirm");
             const body = await readBody(req, MAX_IMPORT_BODY); body.confirm = confirm;
             const beforeSeq = workspaceHeadSeq(store, workspaceId);
             reply = store.transaction(() => {
               keyed(workspaceId);
               return idempotentMutation(store, workspaceId, req.headers["idempotency-key"], { method, path: rawPath, confirm, body }, now, () => ({ status: 200, body: { source: updateSource(store, workspaceId, sourceId, body, now) } }));
             });
             emitChangesSince(bus, store, workspaceId, beforeSeq, clientIdHeader(req));
           }
           else if (suffix.match(/^\/sources\/[^/]+\/detach$/u) && method === "POST") {
             route = "sources.detach"; admin(); getWorkspace(store, workspaceId); const sourceId = orgIdentifier(suffix.split("/")[2]), confirm = parameter(url, "confirm");
             if (confirm !== "detach_source") throw new ApiError(400, "confirmation_required", "Confirmation required");
             const beforeSeq = workspaceHeadSeq(store, workspaceId);
             reply = adminIdempotentMutation(store, req.headers["idempotency-key"], { method, path: rawPath, confirm }, now,
               () => ({ status: 200, body: { source: detachSource(store, workspaceId, sourceId, now) } }));
             emitChangesSince(bus, store, workspaceId, beforeSeq, clientIdHeader(req));
            }
          else if (suffix === "/organization" && method === "GET") { route = "workspaces.organization"; admin(); getWorkspace(store, workspaceId); reply = { status: 200, body: listWorkspaceSources(store, workspaceId) }; }
          else if (suffix === "/knowledge/check" && method === "POST") { route = "knowledge.check"; keyed(workspaceId); const body = await readBody(req); keyed(workspaceId); reply = { status: 200, body: checkKnowledgeImport(store, workspaceId, body) }; }
          else if (suffix === "/knowledge/import" && method === "POST") {
            route = "knowledge.import"; keyed(workspaceId);
            const body = await readBody(req, MAX_IMPORT_BODY);
            const beforeSeq = workspaceHeadSeq(store, workspaceId);
            reply = store.transaction(() => {
              keyed(workspaceId);
              return idempotentMutation(store, workspaceId, req.headers["idempotency-key"],
                { method, path: rawPath, body }, now,
                () => ({ status: 200, body: importKnowledge(store, workspaceId, body, now) }));
            });
            emitChangesSince(bus, store, workspaceId, beforeSeq, clientIdHeader(req));
          }
          else if (suffix === "/key" && method === "GET") { route = "workspaces.key"; admin(); getWorkspace(store, workspaceId); reply = { status: 200, body: { key: getWorkspaceKey(store, workspaceId) } }; }
           else if (suffix === "" && method === "PATCH") { route = "workspaces.update"; admin(); reply = { status: 200, body: { workspace: updateWorkspace(store, workspaceId, await readBody(req)) } }; }
           else if (suffix === "" && method === "DELETE") { route = "workspaces.archive"; admin(); if (parameter(url, "confirm") !== "archive_workspace") throw new ApiError(400, "confirmation_required", "Confirmation required"); await readBody(req); archiveWorkspace(store, workspaceId, now); bus.publishArchived(workspaceId); reply = { status: 200, body: { archived: true } }; }
          else if (suffix === "/events" && method === "GET") {
            route = "events.stream"; keyed(workspaceId);
            const since = integer(parameter(url, "since"), "since", 0);
            const headSeq = workspaceHeadSeq(store, workspaceId);
            const subscribed = bus.subscribe(workspaceId, res, { headSeq, assetHeadSeq: assetHeadSeq(store, workspaceId), since, heartbeatMs: options.sseHeartbeatMs });
            if (!subscribed) throw new ApiError(503, "too_many_subscribers", "Too many active event subscribers");
            try { options.logger?.({ event: "api_request", method, route, status: 200, durationMs: Date.now() - started }); }
            catch { process.stderr.write("Workbench request logger failed\n"); }
            return;
          }
          else if (suffix === "/changes" && method === "GET") {
            route = "changes.list"; keyed(workspaceId);
            const since = integer(parameter(url, "since"), "since", 0), limit = integer(parameter(url, "limit"), "limit", 200);
            if (limit < 1 || limit > 500) invalid("Invalid limit");
            const content = parameter(url, "includeContent");
            if (content !== null && content !== "0" && content !== "1") invalid("Invalid includeContent");
            reply = { status: 200, body: getChanges(store, { workspaceId, since, limit, includeContent: content !== "0" }) };
          } else if (suffix === "/asset-changes" && method === "GET") {
            route = "asset-changes.list"; keyed(workspaceId);
            const since = integer(parameter(url, "since"), "since", 0), limit = integer(parameter(url, "limit"), "limit", 200);
            if (limit < 1 || limit > 500) invalid("Invalid limit");
            reply = { status: 200, body: listAssetChanges(store, { workspaceId, since, limit }) };
          } else if (suffix.startsWith("/assets/") && method === "POST" && suffix.endsWith("/restore")) {
            route = "assets.restore"; keyed(workspaceId);
            const path = assetPath(suffix.slice("/assets/".length, -"/restore".length));
            const expectedVersion = ifMatch(req);
            const body = await readBody(req);
            const version = body.version;
            if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) invalid("Invalid version");
            const beforeAssetSeq = assetHeadSeq(store, workspaceId);
            let result: AssetWriteResult;
            try {
              result = store.transaction(() => {
                keyed(workspaceId);
                return restoreAsset(store, { workspaceId, path, expectedVersion, version, originClientId: clientIdHeader(req), now: new Date(now).toISOString() });
              });
            } catch (error) {
              if (error instanceof AssetVersionDeletedError) throw new ApiError(422, "asset_version_deleted", "Asset version is a tombstone");
              throw error;
            }
            if (result.seq > beforeAssetSeq) bus.publishAssetChange(workspaceId, { seq: result.seq, path, op: "upsert", version: result.version, hash: result.hash ?? undefined, size: result.size ?? undefined, mediaType: result.mediaType ?? undefined, originClientId: clientIdHeader(req) });
            reply = { status: 200, body: assetMetadata(result) };
          } else if (suffix.startsWith("/assets/") && ["GET", "HEAD", "PUT", "DELETE"].includes(method)) {
            route = `assets.${method.toLowerCase()}`; keyed(workspaceId);
            const path = assetPath(suffix.slice("/assets/".length));
            if (method === "PUT") {
              const declaredSize = requiredContentLength(req, assetMaxBytes);
              const mediaType = requestMediaType(req, path);
              const expectedVersion = ifMatch(req);
              const staged = await stageBlob(blobRoot, req, assetMaxBytes);
              if (staged.size !== declaredSize) {
                await rm(staged.tempPath, { force: true });
                throw new ApiError(400, "invalid_request", "Content-Length does not match the request body");
              }
              await commitStagedBlob(blobRoot, staged);
              const beforeAssetSeq = assetHeadSeq(store, workspaceId);
              const result = store.transaction(() => {
                keyed(workspaceId);
                return writeAsset(store, { workspaceId, path, expectedVersion, hash: staged.hash, size: staged.size, mediaType, originClientId: clientIdHeader(req), now: new Date(now).toISOString() });
              });
              if (result.seq > beforeAssetSeq) bus.publishAssetChange(workspaceId, { seq: result.seq, path, op: "upsert", version: result.version, hash: result.hash ?? undefined, size: result.size ?? undefined, mediaType: result.mediaType ?? undefined, originClientId: clientIdHeader(req) });
              reply = { status: 200, body: assetMetadata(result) };
            } else if (method === "DELETE") {
              const expectedVersion = ifMatch(req);
              await readBody(req);
              const beforeAssetSeq = assetHeadSeq(store, workspaceId);
              const result = store.transaction(() => {
                keyed(workspaceId);
                return deleteAsset(store, { workspaceId, path, expectedVersion, originClientId: clientIdHeader(req), now: new Date(now).toISOString() });
              });
              if (result.seq > beforeAssetSeq) bus.publishAssetChange(workspaceId, { seq: result.seq, path, op: "delete", version: result.version, originClientId: clientIdHeader(req) });
              reply = { status: 200, body: assetMetadata(result) };
            } else {
              const history = parameter(url, "history"), requested = parameter(url, "version"), inlineValue = parameter(url, "inline");
              if (inlineValue !== null && inlineValue !== "1") invalid("Invalid inline");
              if (history !== null) {
                if (method === "HEAD") throw new ApiError(400, "invalid_request", "history is not available for HEAD");
                if (history !== "1") invalid("Invalid history");
                if (requested !== null) throw new ApiError(400, "invalid_request", "history and version are mutually exclusive");
                const versions = listAssetVersions(store, workspaceId, path);
                if (versions === null) throw new AssetNotFoundError();
                reply = { status: 200, body: { path, versions } };
              } else {
                let asset: { version: number; hash: string | null; size: number | null; mediaType: string | null };
                if (requested !== null) {
                  const version = integer(requested, "version");
                  if (version < 1) throw new ApiError(400, "invalid_request", "Invalid version");
                  const found = getAssetVersion(store, workspaceId, path, version);
                  if (!found) throw new AssetVersionNotFoundError();
                  if (found.deletedAt !== null) throw new AssetVersionDeletedError();
                  asset = { version: found.version, hash: found.hash, size: found.size, mediaType: found.mediaType };
                } else {
                  const found = getAsset(store, workspaceId, path);
                  if (!found || found.deletedAt !== null) throw new AssetNotFoundError();
                  asset = { version: found.version, hash: found.hash, size: found.size, mediaType: found.mediaType };
                }
                await sendAsset(req, res, blobRoot, path, asset, inlineValue === "1");
                try { options.logger?.({ event: "api_request", method, route, status: 200, durationMs: Date.now() - started }); }
                catch { process.stderr.write("Workbench request logger failed\n"); }
                return;
              }
            }
          } else if (suffix.startsWith("/documents/") && ["GET", "PUT", "DELETE"].includes(method)) {
            route = `documents.${method.toLowerCase()}`; keyed(workspaceId);
            const path = documentPath(suffix.slice("/documents/".length));
            if (method === "GET") {
              const history = parameter(url, "history");
              if (history !== null) {
                if (history !== "1") invalid("Invalid history");
                const versions = listDocumentVersions(store, { workspaceId, path }); if (!versions) notFound();
                reply = { status: 200, body: { versions } };
              } else {
                const requested = parameter(url, "version"), version = requested === null ? undefined : integer(requested, "version");
                if (version === 0) invalid("Invalid version");
                const doc = getDocument(store, { workspaceId, path, version }); if (!doc) notFound();
                reply = { status: 200, body: doc };
              }
            } else {
              const expectedVersion = ifMatch(req);
              const body = await readBody(req, method === "PUT" ? MAX_DOCUMENT_BODY : MAX_BODY);
              if (method === "PUT" && typeof body.content !== "string") invalid("content must be a string");
              if (method === "PUT" && Buffer.byteLength(body.content as string) > 1024 * 1024) throw new ApiError(413, "too_large", "Document is too large");
              const beforeSeq = workspaceHeadSeq(store, workspaceId);
              reply = store.transaction(() => {
                // The body read yields to other requests. Recheck authorization inside
                // the write transaction, before replaying or creating an idempotent result.
                keyed(workspaceId);
                return idempotentMutation(store, workspaceId, req.headers["idempotency-key"],
                  { method, path: rawPath, ifMatch: req.headers["if-match"], body }, now,
                  () => ({ status: 200, body: method === "DELETE" ? deleteDocument(store, { workspaceId, path, expectedVersion }) : writeDocument(store, { workspaceId, path, content: body.content as string, expectedVersion }) }));
              });
              emitChangesSince(bus, store, workspaceId, beforeSeq, clientIdHeader(req));
            }
          } else notFound();
          }
        }
      }
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded && !res.destroyed) res.destroy();
        clearTimer();
        return;
      }
      if (res.destroyed) { clearTimer(); return; }
      if (drain) await drain;
      let failure: ApiError;
      if (error instanceof ApiError) failure = error;
      else if (error instanceof PathKindConflictError) failure = new ApiError(409, "path_kind_conflict", error.message);
      else if (error instanceof SourcePathConflictError) failure = new ApiError(409, "source_path_conflict", error.message);
      else if (error instanceof AssetConflictError) failure = new ApiError(409, "conflict", error.message, {
        currentVersion: error.currentVersion,
        currentHash: error.currentHash,
        currentSize: error.currentSize,
        currentMediaType: error.currentMediaType,
        size: error.currentSize,
        mediaType: error.currentMediaType,
      });
      else if (error instanceof AssetQuotaError) failure = new ApiError(413, "asset_quota_exceeded", error.message, {
        quotaBytes: error.quotaBytes,
        usedBytes: error.usedBytes,
        assetBytes: error.assetBytes,
      });
      else if (error instanceof AssetNotFoundError) failure = new ApiError(404, "asset_not_found", "Asset not found");
      else if (error instanceof AssetVersionNotFoundError) failure = new ApiError(404, "asset_version_not_found", "Asset version not found");
      else if (error instanceof AssetVersionDeletedError) failure = new ApiError(410, "asset_version_deleted", "Asset version is a tombstone");
      else if (error instanceof AssetInvalidCursorError) failure = new ApiError(409, "invalid_cursor", error.message);
      else if (error instanceof BlobTooLargeError) failure = new ApiError(413, "asset_too_large", "Asset is too large");
      else if (error instanceof BlobMissingError) failure = new ApiError(500, "asset_blob_missing", "Asset blob is missing");
      else if (error instanceof BlobCorruptError || error instanceof AssetBlobCorruptError) failure = new ApiError(500, "asset_blob_corrupt", "Asset blob is corrupt");
      else if (error instanceof DocumentConflictError) failure = new ApiError(409, "conflict", error.message, { currentVersion: error.currentVersion, currentHash: error.currentHash });
      else if (error instanceof Error && /^invalid /iu.test(error.message)) failure = new ApiError(422, "validation_failed", error.message);
      else if (error instanceof Error && error.message === "document not found") failure = new ApiError(404, "not_found", "Document not found");
      else failure = new ApiError(500, "internal_error", "Internal server error");
      reply = { status: failure.status, body: { error: { code: failure.code, message: failure.message, ...(failure.details === undefined ? {} : { details: failure.details }) } } };
    }
    if (!req.complete && !req.readableEnded) { res.setHeader("Connection","close"); req.resume(); }
    res.writeHead(reply.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify(reply.body));
    try { options.logger?.({ event: "api_request", method, route, status: reply.status, durationMs: Date.now() - started }); }
    catch { process.stderr.write("Workbench request logger failed\n"); }
  };
  const tuning = { requestTimeout: 0, headersTimeout: 5000, keepAliveTimeout: 5000, maxHeaderSize: 16384 };
  // TLS is opt-in; without it the server stays plain HTTP and must not be exposed publicly.
  const server = options.tls
    ? createSecureServer({ ...tuning, cert: readFileSync(options.tls.cert), key: readFileSync(options.tls.key) }, handler)
    : createServer(tuning, handler);
  const originalClose = server.close.bind(server);
  server.close = ((callback?: (err?: Error) => void) => {
    bus.closeAll();
    return originalClose(callback);
  }) as typeof server.close;
  return server;
}
