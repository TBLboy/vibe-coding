import { createServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createSecureServer, type Server as SecureServer } from "node:https";
import { readFileSync } from "node:fs";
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
import { ApiError, bodyObject, forbidden, invalid, notFound, unauthenticated } from "./errors.ts";
import { adminIdempotentMutation, idempotentMutation, type Reply } from "./idempotency.ts";

export interface RequestLog { event: "api_request"; method: string; route: string; status: number; durationMs: number }
export interface ServerOptions { adminToken: string; now?: () => number; logger?: (entry: RequestLog) => void; tls?: { cert: string; key: string }; sseHeartbeatMs?: number }
import { MAX_BODY, MAX_DOCUMENT_BODY, MAX_IMPORT_BODY } from "../../shared/team-contracts/limits.ts";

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
  store.db.prepare("DELETE FROM idempotency WHERE created_at<=?").run(clock() - 24 * 60 * 60 * 1000);
  store.db.prepare("DELETE FROM admin_request WHERE created_at<=?").run(clock() - 24 * 60 * 60 * 1000);
  const handler = async (req: IncomingMessage, res: import("node:http").ServerResponse) => {
    const started = Date.now(), method = req.method ?? "GET";
    let route = "not_found", reply: Reply;
    let drain: Promise<void> | undefined;
    try {
      const target = req.url ?? "/";
      if (!target.startsWith("/") || target.startsWith("//") || target.includes("#")) throw new ApiError(400, "invalid_request", "Invalid request target");
      const rawPath = target.split("?")[0], url = new URL(target, "http://localhost");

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
            const result = createWorkspace(store, body, now);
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
            const result = createWorkspace(store, body, now, true);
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
            const subscribed = bus.subscribe(workspaceId, res, { headSeq, since, heartbeatMs: options.sseHeartbeatMs });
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
      if (drain) await drain;
      let failure: ApiError;
      if (error instanceof ApiError) failure = error;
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
  const tuning = { requestTimeout: 65000, headersTimeout: 5000, keepAliveTimeout: 5000, maxHeaderSize: 16384 };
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
