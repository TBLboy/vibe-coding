import { PROJECT_SKILL_ROOT } from "../../shared/team-contracts/layout.ts";
import { randomUUID } from "node:crypto";
import type { TeamDatabase } from "../store/sqlite.ts";
import { ApiError, invalid } from "../http/errors.ts";
import { getDocument, writeDocument } from "./documents.ts";
import { getKnowledge, orgScopeIds, type KnowledgeFile, type KnowledgeInfo } from "./org.ts";
import { insertRule, normalizeRuleBody } from "./anchors.ts";
import { pathsCollide } from "../../shared/team-contracts/limits.ts";
import { DEFAULT_TYPE, getTemplate } from "../templates/registry.ts";

/** Selection = the organization knowledge a new workspace inherits (CRE-01..07). */
export interface SelectionItem { knowledge: KnowledgeInfo; files: KnowledgeFile[] }
export type ResolutionAction = "skip" | "anchor_existing";
export type ImportStatus = "imported" | "deduplicated";
export interface SelectionConflict {
  type: "path_conflict";
  knowledgeId: string;
  path: string;
  existing: "org" | "workspace" | "selection";
}

const KNOWLEDGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

export function parseKnowledgeIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid("knowledgeIds must be an array");
  const ids: string[] = [];
  for (const id of value) {
    if (typeof id !== "string" || !KNOWLEDGE_ID.test(id)) invalid("Invalid knowledgeId");
    if (ids.includes(id)) invalid("Duplicate knowledgeId");
    ids.push(id);
  }
  return ids;
}

export function parseResolutions(value: unknown, ids: string[]): Map<string, ResolutionAction> {
  const map = new Map<string, ResolutionAction>();
  if (value === undefined || value === null) return map;
  if (!Array.isArray(value)) invalid("resolutions must be an array");
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) invalid("Invalid resolution");
    const item = entry as Record<string, unknown>;
    if (typeof item.knowledgeId !== "string" || !ids.includes(item.knowledgeId)) invalid("Invalid resolution knowledgeId");
    if (item.action !== "skip" && item.action !== "anchor_existing") invalid("Invalid resolution action");
    if (map.has(item.knowledgeId)) invalid("Duplicate resolution");
    map.set(item.knowledgeId, item.action);
  }
  return map;
}

/** Loads and validates the selected knowledge inside an explicit scope: exists, not deleted, node in scope. */
export function loadSelectionInScope(store: TeamDatabase, scope: Set<string>, knowledgeIds: string[]): SelectionItem[] {
  const items: SelectionItem[] = [];
  for (const id of knowledgeIds) {
    if (!store.db.prepare("SELECT 1 FROM org_knowledge WHERE id=? AND deleted_at IS NULL").get(id)) {
      throw new ApiError(422, "out_of_scope", `Unknown knowledge: ${id}`);
    }
    const { knowledge, files } = getKnowledge(store, id);
    if (!scope.has(knowledge.nodeId)) {
      throw new ApiError(422, "out_of_scope", `Knowledge ${id} is outside the organization scope`);
    }
    items.push({ knowledge, files });
  }
  return items;
}

/** Loads and validates the selected knowledge: exists, not deleted, inside the node's ancestor scope. */
export function loadSelection(store: TeamDatabase, orgNodeId: string, knowledgeIds: string[]): SelectionItem[] {
  return loadSelectionInScope(store, new Set(orgScopeIds(store, orgNodeId)), knowledgeIds);
}

/** Create-time conflicts: selected targets colliding with each other or with template paths (CFT-01/02). */
export function computeCreateConflicts(items: SelectionItem[], templatePaths: string[]): SelectionConflict[] {
  const conflicts: SelectionConflict[] = [];
  const claimed: string[] = [];
  const slugs = new Set<string>(), fileNames = new Set<string>();
  for (const item of items) {
    const k = item.knowledge;
    if (k.kind === "skill") {
      const folded = (k.slug ?? "").toLowerCase();
      if (slugs.has(folded)) {
        conflicts.push({ type: "path_conflict", knowledgeId: k.id, path: `${PROJECT_SKILL_ROOT}/${k.slug}/`, existing: "selection" });
        continue;
      }
      slugs.add(folded);
      for (const file of item.files) {
        const path = `${PROJECT_SKILL_ROOT}/${k.slug}/${file.path}`;
        if (templatePaths.some((t) => pathsCollide(t, path))) conflicts.push({ type: "path_conflict", knowledgeId: k.id, path, existing: "workspace" });
        for (const other of claimed) if (pathsCollide(other, path)) conflicts.push({ type: "path_conflict", knowledgeId: k.id, path, existing: "selection" });
        claimed.push(path);
      }
    } else if (k.kind === "doc") {
      const folded = (k.fileName ?? "").toLowerCase();
      if (fileNames.has(folded)) {
        conflicts.push({ type: "path_conflict", knowledgeId: k.id, path: `.vibe/docs/${k.fileName}`, existing: "selection" });
        continue;
      }
      fileNames.add(folded);
      const path = `.vibe/docs/${k.fileName}`;
      if (templatePaths.some((t) => pathsCollide(t, path))) conflicts.push({ type: "path_conflict", knowledgeId: k.id, path, existing: "workspace" });
      for (const other of claimed) if (pathsCollide(other, path)) conflicts.push({ type: "path_conflict", knowledgeId: k.id, path, existing: "selection" });
      claimed.push(path);
    }
  }
  return conflicts;
}

function sourceWorkspacePath(knowledge: KnowledgeInfo): string {
  if (knowledge.kind === "rule") return "AGENTS.md";
  if (knowledge.kind === "doc") return `.vibe/docs/${knowledge.fileName}`;
  return `${PROJECT_SKILL_ROOT}/${knowledge.slug}/`;
}

/** Records one active source plus its full baseline copy (A) for an imported/written knowledge. */
export function recordSource(store: TeamDatabase, workspaceId: string, item: SelectionItem, now: string): string {
  const id = `src_${randomUUID()}`;
  store.db.prepare(
    "INSERT INTO org_source (id,workspace_id,knowledge_id,kind,node_id,baseline_hash,baseline_revision,workspace_path,imported_at) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(id, workspaceId, item.knowledge.id, item.knowledge.kind, item.knowledge.nodeId, item.knowledge.hash, item.knowledge.revision, sourceWorkspacePath(item.knowledge), now);
  const insert = store.db.prepare("INSERT INTO org_source_file (source_id,path,content,content_hash) VALUES (?,?,?,?)");
  for (const file of item.files) insert.run(id, file.path, file.content, file.hash);
  return id;
}

/**
 * Writes the selected knowledge into a freshly created workspace, inside the caller's transaction:
 * doc/skill files first (selection order), all rules aggregated into one AGENTS.md write,
 * then one org_source (+ full baseline files) per written knowledge. Duplicate rule bodies are
 * deduplicated to a single anchor and get no source (CFT-03).
 */
export function applySelection(store: TeamDatabase, workspaceId: string, items: SelectionItem[], resolutions: Map<string, ResolutionAction>, now: string): { imported: { knowledgeId: string; status: ImportStatus }[] } {
  const imported: { knowledgeId: string; status: ImportStatus }[] = [];
  const written: SelectionItem[] = [];
  const seenRules = new Set<string>();
  let agentsContent: string | null = null, agentsVersion = 0;
  for (const item of items) {
    if (resolutions.get(item.knowledge.id) === "skip") continue;
    if (item.knowledge.kind === "rule") {
      const normalized = normalizeRuleBody(item.files[0].content);
      if (seenRules.has(normalized)) {
        imported.push({ knowledgeId: item.knowledge.id, status: "deduplicated" });
        continue;
      }
      seenRules.add(normalized);
      if (agentsContent === null) {
        const document = getDocument(store, { workspaceId, path: "AGENTS.md" });
        if (!document || document.content === null) throw new Error("template AGENTS.md missing");
        agentsContent = document.content; agentsVersion = document.version;
      }
      agentsContent = insertRule(agentsContent, item.knowledge.id, item.files[0].content);
      written.push(item);
      imported.push({ knowledgeId: item.knowledge.id, status: "imported" });
    } else {
      for (const file of item.files) {
        const path = item.knowledge.kind === "doc" ? `.vibe/docs/${item.knowledge.fileName}` : `${PROJECT_SKILL_ROOT}/${item.knowledge.slug}/${file.path}`;
        writeDocument(store, { workspaceId, path, content: file.content, expectedVersion: 0, now });
      }
      written.push(item);
      imported.push({ knowledgeId: item.knowledge.id, status: "imported" });
    }
  }
  if (agentsContent !== null) {
    writeDocument(store, { workspaceId, path: "AGENTS.md", content: agentsContent, expectedVersion: agentsVersion, now });
  }
  for (const item of written) recordSource(store, workspaceId, item, now);
  return { imported };
}

export interface PreviewTarget { knowledgeId: string; path: string; version: number }

/** Read-only create preflight (CRE-07): template paths, write targets, conflicts, version preconditions. */
export function previewWorkspaceCreation(store: TeamDatabase, body: Record<string, unknown>): {
  templatePaths: string[];
  targets: PreviewTarget[];
  conflicts: SelectionConflict[];
  readVersions: { agentsVersion: number; documents: { path: string; version: number }[] };
} {
  const type = body.type === undefined ? DEFAULT_TYPE : body.type;
  if (typeof type !== "string") invalid("Invalid type");
  const pack = getTemplate(type);
  if (!pack) throw new ApiError(422, "unsupported_type", `Unsupported workspace type: ${type}`);
  if (typeof body.orgNodeId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(body.orgNodeId)) invalid("orgNodeId is required");
  if (!store.db.prepare("SELECT 1 FROM org_node WHERE id=? AND deleted_at IS NULL").get(body.orgNodeId)) {
    throw new ApiError(422, "out_of_scope", "Organization node not found");
  }
  const knowledgeIds = parseKnowledgeIds(body.knowledgeIds);
  const items = loadSelection(store, body.orgNodeId, knowledgeIds);
  parseResolutions(body.resolutions, knowledgeIds);
  const templatePaths = pack.files.map((file) => file.path);
  const conflicts = computeCreateConflicts(items, templatePaths);
  const targets: PreviewTarget[] = [];
  for (const item of items) {
    if (item.knowledge.kind === "rule") targets.push({ knowledgeId: item.knowledge.id, path: "AGENTS.md", version: 1 });
    else if (item.knowledge.kind === "doc") targets.push({ knowledgeId: item.knowledge.id, path: `.vibe/docs/${item.knowledge.fileName}`, version: 0 });
    else for (const file of item.files) targets.push({ knowledgeId: item.knowledge.id, path: `${PROJECT_SKILL_ROOT}/${item.knowledge.slug}/${file.path}`, version: 0 });
  }
  return { templatePaths, targets, conflicts, readVersions: { agentsVersion: 1, documents: [] } };
}
