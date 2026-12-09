import { randomUUID } from "node:crypto";
import type { TeamDatabase } from "../store/sqlite.ts";
import { ApiError, notFound, invalid, text } from "../http/errors.ts";
import { hashContent } from "../../shared/team-contracts/manifest.ts";
import { MAX_DOCUMENT_BYTES, pathsCollide, validText } from "../../shared/team-contracts/limits.ts";
import { PROJECT_SKILL_ROOT, validateServerPath } from "../../shared/team-contracts/layout.ts";
import { normalizeRuleBody } from "./anchors.ts";
import { validateWorkspacePath } from "./paths.ts";

export interface OrgNodeInfo {
  id: string;
  parentId: string | null;
  name: string;
  createdAt: string;
}

interface NodeRow {
  id: string;
  parent_id: string | null;
  name: string;
  created_at: string;
}

interface KnowledgeRow {
  id: string;
  node_id: string;
  kind: "skill" | "rule" | "doc";
  title: string;
  slug: string | null;
  file_name: string | null;
  created_at: string;
}

const nodeInfo = (row: NodeRow): OrgNodeInfo => ({
  id: row.id,
  parentId: row.parent_id,
  name: row.name,
  createdAt: row.created_at,
});

function getNodeRow(store: TeamDatabase, id: string): NodeRow {
  const row = store.db.prepare(
    "SELECT id,parent_id,name,created_at FROM org_node WHERE id=? AND deleted_at IS NULL",
  ).get(id) as NodeRow | undefined;
  if (!row) notFound();
  return row;
}

export function listOrgNodes(store: TeamDatabase): OrgNodeInfo[] {
  const rows = store.db.prepare(
    "SELECT id,parent_id,name,created_at FROM org_node WHERE deleted_at IS NULL ORDER BY created_at,id",
  ).all() as unknown as NodeRow[];
  return rows.map(nodeInfo);
}

export function createOrgNode(store: TeamDatabase, body: Record<string, unknown>, now: number): OrgNodeInfo {
  const name = text(body.name, "name", 100);
  const parentId = body.parentId === undefined ? null : body.parentId;
  if (parentId !== null && (typeof parentId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(parentId))) invalid("Invalid parentId");
  if (parentId !== null && !store.db.prepare("SELECT 1 FROM org_node WHERE id=? AND deleted_at IS NULL").get(parentId)) {
    throw new ApiError(422, "out_of_scope", "Parent organization node not found");
  }
  const id = `node_${randomUUID()}`, iso = new Date(now).toISOString();
  store.db.prepare("INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES (?,?,?,?,?)").run(id, parentId, name, iso, iso);
  return nodeInfo(getNodeRow(store, id));
}

export function renameOrgNode(store: TeamDatabase, id: string, body: Record<string, unknown>, now: number): OrgNodeInfo {
  const name = text(body.name, "name", 100);
  getNodeRow(store, id);
  store.db.prepare("UPDATE org_node SET name=?,updated_at=? WHERE id=? AND deleted_at IS NULL").run(name, new Date(now).toISOString(), id);
  return nodeInfo(getNodeRow(store, id));
}

export function getOrgNode(store: TeamDatabase, id: string): { node: OrgNodeInfo; ancestorIds: string[] } {
  const node = getNodeRow(store, id);
  const ancestorIds: string[] = [];
  const seen = new Set<string>();
  let current: NodeRow | undefined = node;
  while (current) {
    if (seen.has(current.id)) throw new Error("organization node cycle");
    seen.add(current.id);
    ancestorIds.unshift(current.id);
    if (current.parent_id === null) break;
    current = store.db.prepare(
      "SELECT id,parent_id,name,created_at FROM org_node WHERE id=? AND deleted_at IS NULL",
    ).get(current.parent_id) as NodeRow | undefined;
    if (!current) invalid("Organization node parent not found");
  }
  ancestorIds.pop();
  return { node: nodeInfo(node), ancestorIds };
}

export interface OrgScopeKnowledge {
  id: string;
  nodeId: string;
  kind: "skill" | "rule" | "doc";
  title: string;
  slug?: string;
  fileName?: string;
}

/** The import scope of a node: itself plus all ancestors (root first). */
export function orgScopeIds(store: TeamDatabase, nodeId: string): string[] {
  const { ancestorIds } = getOrgNode(store, nodeId);
  return [...ancestorIds, nodeId];
}

export function getOrgScope(store: TeamDatabase, nodeId: string): { nodes: OrgNodeInfo[]; knowledge: OrgScopeKnowledge[] } {
  if (!store.db.prepare("SELECT 1 FROM org_node WHERE id=? AND deleted_at IS NULL").get(nodeId)) invalid("Unknown nodeId");
  const scopeIds = orgScopeIds(store, nodeId);
  const placeholders = scopeIds.map(() => "?").join(",");
  const nodes = scopeIds.map((id) => getNodeRow(store, id)).map(nodeInfo);
  const rows = store.db.prepare(
    `SELECT id,node_id,kind,title,slug,file_name,created_at
       FROM org_knowledge
      WHERE deleted_at IS NULL AND node_id IN (${placeholders})
      ORDER BY created_at,id`,
    ).all(...scopeIds) as unknown as KnowledgeRow[];
  return {
    nodes,
    knowledge: rows.map((row) => ({
      id: row.id,
      nodeId: row.node_id,
      kind: row.kind,
      title: row.title,
      ...(row.slug === null ? {} : { slug: row.slug }),
      ...(row.file_name === null ? {} : { fileName: row.file_name }),
    })),
  };
}

export type KnowledgeKind = "skill" | "rule" | "doc";
export interface KnowledgeFile { path: string; content: string; hash: string }
export interface KnowledgeInfo {
  id: string; nodeId: string; kind: KnowledgeKind; title: string; slug: string | null; fileName: string | null;
  revision: number; hash: string; createdAt: string; updatedAt: string; deletedAt: string | null;
}
function contentHash(kind: KnowledgeKind, files: KnowledgeFile[]): string {
  if (kind === "rule") return hashContent(normalizeRuleBody(files[0].content));
  if (kind === "doc") return files[0].hash;
  return hashContent(JSON.stringify(files.map((file) => [file.path, file.hash]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

function validateRuleBody(body: string): void {
  const normalized = body.replace(/\r\n/g, "\n"), lines = normalized.split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first < 0 || !/^(?:[-*+]|[0-9]+[.)]) /u.test(lines[first]) || body.includes("<!-- vibe-rule:")) {
    throw new ApiError(422, "invalid_rule_body", "Invalid rule body");
  }
  if (Buffer.byteLength(body, "utf8") > 64 * 1024) throw new ApiError(422, "rule_too_large", "Rule body is too large");
  for (let i = first + 1; i < lines.length; i += 1) {
    if (lines[i].trim() !== "" && !/^[ \t]/u.test(lines[i])) throw new ApiError(422, "invalid_rule_body", "Rule continuation lines must be indented");
  }
}

function filesFromBody(body: Record<string, unknown>, kind: KnowledgeKind): { slug: string | null; fileName: string | null; files: KnowledgeFile[] } {
  let slug: string | null = null, fileName: string | null = null;
  if (kind === "skill") {
    if (typeof body.slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(body.slug)) invalid("Invalid slug");
    slug = body.slug;
  } else if (kind === "doc") {
    if (typeof body.fileName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.md$/u.test(body.fileName)) invalid("Invalid fileName");
    fileName = body.fileName;
  }
  const rawFiles = kind === "rule" ? [{ path: "rule", content: body.body }] : body.files;
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) invalid("files must be a non-empty array");
  const seen = new Set<string>(), files: KnowledgeFile[] = [];
  for (const raw of rawFiles) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid("Invalid knowledge file");
    const item = raw as Record<string, unknown>;
    const path = kind === "doc" ? fileName! : item.path;
    const content = item.content;
    if (typeof path !== "string" || !validateServerPath(path).ok || seen.has(path) || [...seen].some((previous) => pathsCollide(previous, path))) invalid("Invalid knowledge file path");
    if (kind === "doc" && item.path !== fileName) invalid("Document path must match fileName");
    const targetPath = kind === "doc" ? `.vibe/docs/${path}` : kind === "skill" ? `${PROJECT_SKILL_ROOT}/${slug}/${path}` : path;
    if (kind !== "rule" && !validateWorkspacePath(targetPath).ok) invalid("Invalid knowledge target path");
    if (typeof content !== "string" || !validText(content)) invalid("Invalid knowledge file content");
    if (Buffer.byteLength(content, "utf8") > MAX_DOCUMENT_BYTES) throw new ApiError(413, "too_large", "Knowledge file is too large");
    seen.add(path); files.push({ path, content, hash: hashContent(content) });
  }
  if (kind === "skill" && !seen.has("SKILL.md")) invalid("Skill must include SKILL.md");
  if (kind === "rule") {
    if (files.length !== 1) invalid("Rule requires one body");
    validateRuleBody(files[0].content);
  }
  return { slug, fileName, files };
}

function knowledgeRow(store: TeamDatabase, id: string, includeDeleted = false): KnowledgeInfo {
  const row = store.db.prepare(
    `SELECT id,node_id,kind,title,slug,file_name,revision,content_hash,created_at,updated_at,deleted_at
       FROM org_knowledge WHERE id=?${includeDeleted ? "" : " AND deleted_at IS NULL"}`,
  ).get(id) as { id: string; node_id: string; kind: KnowledgeKind; title: string; slug: string | null; file_name: string | null; revision: number; content_hash: string; created_at: string; updated_at: string; deleted_at: string | null } | undefined;
  if (!row) notFound();
  return { id: row.id, nodeId: row.node_id, kind: row.kind, title: row.title, slug: row.slug, fileName: row.file_name, revision: row.revision, hash: row.content_hash, createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at };
}

export function createKnowledge(store: TeamDatabase, nodeId: string, body: Record<string, unknown>, now: number): { knowledge: KnowledgeInfo; files: KnowledgeFile[] } {
  getNodeRow(store, nodeId);
  if (body.kind !== "skill" && body.kind !== "rule" && body.kind !== "doc") invalid("Invalid kind");
  const kind = body.kind as KnowledgeKind, title = text(body.title, "title", 200), parsed = filesFromBody(body, kind), iso = new Date(now).toISOString();
  const id = `kn_${randomUUID()}`;
  store.db.prepare("INSERT INTO org_knowledge (id,node_id,kind,title,slug,file_name,revision,content_hash,created_at,updated_at) VALUES (?,?,?,?,?, ?,1,?,?,?)")
    .run(id, nodeId, kind, title, parsed.slug, parsed.fileName, contentHash(kind, parsed.files), iso, iso);
  const insert = store.db.prepare("INSERT INTO org_knowledge_file (knowledge_id,path,content,content_hash) VALUES (?,?,?,?)");
  for (const file of parsed.files) insert.run(id, file.path, file.content, file.hash);
  return { knowledge: knowledgeRow(store, id), files: parsed.files };
}

export function getKnowledge(store: TeamDatabase, id: string): { knowledge: KnowledgeInfo; files: KnowledgeFile[] } {
  const knowledge = knowledgeRow(store, id);
  const rows = store.db.prepare("SELECT path,content,content_hash FROM org_knowledge_file WHERE knowledge_id=? ORDER BY path").all(id) as unknown as { path: string; content: string; content_hash: string }[];
  return { knowledge, files: rows.map((row) => ({ path: row.path, content: row.content, hash: row.content_hash })) };
}

export interface KnowledgeLibraryItem extends KnowledgeInfo { files: KnowledgeFile[] }

/** Lists active organization knowledge without the per-node scope fan-out used by the browser. */
export function listKnowledgeLibrary(store: TeamDatabase): KnowledgeLibraryItem[] {
  const rows = store.db.prepare(
    `SELECT id,node_id,kind,title,slug,file_name,revision,content_hash,created_at,updated_at,deleted_at
       FROM org_knowledge WHERE deleted_at IS NULL ORDER BY created_at,id`,
  ).all() as unknown as Array<{
    id: string; node_id: string; kind: KnowledgeKind; title: string; slug: string | null; file_name: string | null;
    revision: number; content_hash: string; created_at: string; updated_at: string; deleted_at: null;
  }>;
  const files = store.db.prepare(
    `SELECT f.knowledge_id,f.path,f.content,f.content_hash
       FROM org_knowledge_file f JOIN org_knowledge k ON k.id=f.knowledge_id
      WHERE k.deleted_at IS NULL ORDER BY f.knowledge_id,f.path`,
  ).all() as unknown as Array<{ knowledge_id: string; path: string; content: string; content_hash: string }>;
  const byKnowledge = new Map<string, KnowledgeFile[]>();
  for (const file of files) {
    const list = byKnowledge.get(file.knowledge_id) ?? [];
    list.push({ path: file.path, content: file.content, hash: file.content_hash });
    byKnowledge.set(file.knowledge_id, list);
  }
  return rows.map((row) => ({
    id: row.id, nodeId: row.node_id, kind: row.kind, title: row.title, slug: row.slug, fileName: row.file_name,
    revision: row.revision, hash: row.content_hash, createdAt: row.created_at, updatedAt: row.updated_at,
    deletedAt: row.deleted_at, files: byKnowledge.get(row.id) ?? [],
  }));
}

export function updateKnowledge(store: TeamDatabase, id: string, expectedRevision: number, body: Record<string, unknown>, now: number): { knowledge: KnowledgeInfo; files: KnowledgeFile[] } {
  const current = getKnowledge(store, id);
  if (current.knowledge.revision !== expectedRevision) throw new ApiError(409, "precondition_failed", "Knowledge revision conflict", { currentRevision: current.knowledge.revision, currentHash: current.knowledge.hash });
  const title = body.title === undefined ? current.knowledge.title : text(body.title, "title", 200);
  const hasContent = body.body !== undefined || body.files !== undefined;
  if (!hasContent) {
    store.db.prepare("UPDATE org_knowledge SET title=?,updated_at=? WHERE id=?").run(title, new Date(now).toISOString(), id);
    return getKnowledge(store, id);
  }
  const parsed = filesFromBody({ ...body, kind: current.knowledge.kind, slug: current.knowledge.slug, fileName: current.knowledge.fileName }, current.knowledge.kind);
  const iso = new Date(now).toISOString(), nextHash = contentHash(current.knowledge.kind, parsed.files);
  store.db.prepare("UPDATE org_knowledge SET title=?,revision=revision+1,content_hash=?,updated_at=? WHERE id=?").run(title, nextHash, iso, id);
  store.db.prepare("DELETE FROM org_knowledge_file WHERE knowledge_id=?").run(id);
  const insert = store.db.prepare("INSERT INTO org_knowledge_file (knowledge_id,path,content,content_hash) VALUES (?,?,?,?)");
  for (const file of parsed.files) insert.run(id, file.path, file.content, file.hash);
  return { knowledge: knowledgeRow(store, id), files: parsed.files };
}

export function deleteKnowledge(store: TeamDatabase, id: string, now: number): void {
  knowledgeRow(store, id);
  store.db.prepare("UPDATE org_knowledge SET deleted_at=?,updated_at=? WHERE id=?").run(new Date(now).toISOString(), new Date(now).toISOString(), id);
}
