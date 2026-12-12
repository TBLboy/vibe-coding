import { randomUUID } from "node:crypto";
import type { TeamDatabase } from "../store/sqlite.ts";
import { ApiError, invalid, notFound, text } from "../http/errors.ts";
import { writeDocument } from "./documents.ts";
import { issueWorkspaceKey } from "./key.ts";
import { validateWorkspacePath } from "./paths.ts";
import { validText, pathsCollide, MAX_DOCUMENT_BYTES, DEFAULT_ASSET_QUOTA_BYTES } from "../../shared/team-contracts/limits.ts";
import { DEFAULT_TYPE, getTemplate } from "../templates/registry.ts";
import { applySelection, computeCreateConflicts, loadSelection, parseKnowledgeIds, parseResolutions, type ImportStatus, type SelectionItem } from "./inherit.ts";

export interface WorkspaceInfo { id: string; name: string; type: string; createdAt: string; orgNodeId: string | null }

interface Row { id: string; name: string; type: string; created_at: string; org_node_id: string | null }
const info = (r: Row): WorkspaceInfo => ({ id: r.id, name: r.name, type: r.type, createdAt: r.created_at, orgNodeId: r.org_node_id });

export function getWorkspace(store: TeamDatabase, id: string): WorkspaceInfo {
  const row = store.db.prepare("SELECT id,name,type,created_at,org_node_id FROM workspace WHERE id=? AND archived_at IS NULL").get(id) as Row | undefined;
  if (!row) notFound();
  return info(row);
}

const ORG_NODE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
function requireOrgNode(store: TeamDatabase, orgNodeId: string): void {
  if (!store.db.prepare("SELECT 1 FROM org_node WHERE id=? AND deleted_at IS NULL").get(orgNodeId)) {
    throw new ApiError(422, "out_of_scope", "Organization node not found");
  }
}

/** Creates the workspace, its Key, the type template files and any selected organization knowledge in one transaction. */
export function createWorkspace(store: TeamDatabase, body: Record<string, unknown>, now: number, importing = false, assetQuotaBytes = DEFAULT_ASSET_QUOTA_BYTES): { workspace: WorkspaceInfo; key: string; imported?: { knowledgeId: string; status: ImportStatus }[] } {
  const name = text(body.name, "name", 100);
  if (!Number.isSafeInteger(assetQuotaBytes) || assetQuotaBytes < 1) throw new Error("invalid asset quota");
  const type = body.type === undefined ? DEFAULT_TYPE : body.type;
  if (typeof type !== "string") invalid("Invalid type");
  const pack = getTemplate(type);
  if (!pack) throw new ApiError(422, "unsupported_type", `Unsupported workspace type: ${type}`);
  // MOD-04: a brand-new workspace must declare its organization position; an imported legacy one may stay unset (§14 A1).
  let orgNodeId: string | null = null;
  if (importing) {
    if (body.orgNodeId !== undefined && body.orgNodeId !== null) {
      if (typeof body.orgNodeId !== "string" || !ORG_NODE_ID.test(body.orgNodeId)) invalid("Invalid orgNodeId");
      requireOrgNode(store, body.orgNodeId);
      orgNodeId = body.orgNodeId;
    }
  } else {
    if (typeof body.orgNodeId !== "string" || !ORG_NODE_ID.test(body.orgNodeId)) invalid("orgNodeId is required");
    requireOrgNode(store, body.orgNodeId);
    orgNodeId = body.orgNodeId;
  }
  let files=pack.files;
  if(importing){
    if(body.type===undefined||!Array.isArray(body.files)||!body.files.length)invalid('Invalid import files or type');
    const seen=new Set<string>();files=[];
    for(const item of body.files){
      if(!item||typeof item!=='object'||Array.isArray(item)||typeof item.path!=='string'||!validateWorkspacePath(item.path).ok||typeof item.content!=='string'||!validText(item.content)||seen.has(item.path)||[...seen].some(p=>pathsCollide(p,item.path)))invalid('Invalid import file or path collision');
      if(Buffer.byteLength(item.content)>MAX_DOCUMENT_BYTES)throw new ApiError(413,'too_large','Document is too large');
      seen.add(item.path);files.push({path:item.path,content:item.content});
    }
    if(!seen.has('AGENTS.md')||!seen.has('.vibe/progress.md'))invalid('Invalid import: AGENTS.md and .vibe/progress.md required');
  }
  // Selection is resolved and conflict-checked before any write; the transaction keeps it atomic (CFT-04/07).
  let selection: SelectionItem[] = [];
  const resolutions = new Map<string, "skip" | "anchor_existing">();
  if (!importing) {
    const knowledgeIds = parseKnowledgeIds(body.knowledgeIds);
    selection = loadSelection(store, orgNodeId!, knowledgeIds);
    for (const [id, action] of parseResolutions(body.resolutions, knowledgeIds)) resolutions.set(id, action);
    const conflicts = computeCreateConflicts(selection, files.map((file) => file.path));
    if (conflicts.length > 0) throw new ApiError(409, "selection_conflict", "Selection conflicts", { conflicts });
  }
  const id = `ws_${randomUUID()}`, iso = new Date(now).toISOString();
  return store.transaction((db) => {
    db.prepare("INSERT INTO org (id,name,created_at) VALUES ('single','single',?) ON CONFLICT(id) DO NOTHING").run(iso);
    db.prepare("INSERT INTO workspace (id,org_id,name,slug,created_by,created_at,type,org_node_id,asset_quota_bytes) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(id, "single", name, id, "admin", iso, type, orgNodeId, assetQuotaBytes);
    db.prepare("INSERT INTO workspace_seq (workspace_id,seq) VALUES (?,0)").run(id);
    db.prepare("INSERT INTO workspace_asset_seq (workspace_id,seq) VALUES (?,0)").run(id);
    const key = issueWorkspaceKey(store, id, now);
    // CRE-04: template files first, then organization knowledge; the change feed proves the order.
    for (const f of files) writeDocument(store, { workspaceId: id, path: f.path, content: f.content, expectedVersion: 0, now: iso });
    const imported = importing ? undefined : applySelection(store, id, selection, resolutions, iso).imported;
    return { workspace: getWorkspace(store, id), key, ...(imported === undefined ? {} : { imported }) };
  });
}

export function listWorkspaces(store: TeamDatabase): WorkspaceInfo[] {
  const rows = store.db.prepare("SELECT id,name,type,created_at,org_node_id FROM workspace WHERE archived_at IS NULL ORDER BY created_at,id").all() as unknown as Row[];
  return rows.map(info);
}

export function renameWorkspace(store: TeamDatabase, id: string, body: Record<string, unknown>): WorkspaceInfo {
  const name = text(body.name, "name", 100);
  getWorkspace(store, id);
  store.db.prepare("UPDATE workspace SET name=? WHERE id=?").run(name, id);
  return getWorkspace(store, id);
}

/** Updates the workspace name and/or organization position. Position changes do not alter sources. */
export function updateWorkspace(store: TeamDatabase, id: string, body: Record<string, unknown>): WorkspaceInfo {
  const current = getWorkspace(store, id);
  const hasName = Object.prototype.hasOwnProperty.call(body, "name");
  const hasPosition = Object.prototype.hasOwnProperty.call(body, "orgNodeId");
  if (!hasName && !hasPosition) invalid("name or orgNodeId is required");
  const name = hasName ? text(body.name, "name", 100) : current.name;
  let orgNodeId = current.orgNodeId;
  if (hasPosition) {
    if (body.orgNodeId !== null && (typeof body.orgNodeId !== "string" || !ORG_NODE_ID.test(body.orgNodeId))) invalid("Invalid orgNodeId");
    if (typeof body.orgNodeId === "string") requireOrgNode(store, body.orgNodeId);
    orgNodeId = body.orgNodeId as string | null;
  }
  store.db.prepare("UPDATE workspace SET name=?,org_node_id=? WHERE id=?").run(name, orgNodeId, id);
  return getWorkspace(store, id);
}

/** Archive: data is kept, the Key stops working (findWorkspaceByKey reports archived). */
export function archiveWorkspace(store: TeamDatabase, id: string, now: number): void {
  getWorkspace(store, id);
  store.db.prepare("UPDATE workspace SET archived_at=? WHERE id=?").run(new Date(now).toISOString(), id);
}

export function getWorkspaceKeyHint(store: TeamDatabase, id: string): { exists: boolean } {
  getWorkspace(store, id);
  return { exists: store.db.prepare("SELECT 1 FROM workspace_key WHERE workspace_id=?").get(id) !== undefined };
}
