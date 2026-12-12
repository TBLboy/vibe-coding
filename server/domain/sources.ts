import { PROJECT_SKILL_ROOT } from "../../shared/team-contracts/layout.ts";
import type { TeamDatabase } from "../store/sqlite.ts";
import { ApiError, invalid, notFound } from "../http/errors.ts";
import { deleteDocument, getDocument, writeDocument } from "./documents.ts";
import { PathKindConflictError } from "./assets.ts";
import { pathsCollide } from "../../shared/team-contracts/limits.ts";
import { getKnowledge, orgScopeIds } from "./org.ts";
import { anchorExistingRule, detachRule, findUnanchoredRuleBlocks, hasRuleAnchor, insertRule, locateRule, normalizeRuleBody, replaceRule } from "./anchors.ts";
import { loadSelectionInScope, parseKnowledgeIds, parseResolutions, recordSource, type ImportStatus, type SelectionItem } from "./inherit.ts";
import { hashContent } from "../../shared/team-contracts/manifest.ts";

/** Active-source derived states (spec §6, fixed priority order). */
export type SourceState = "current" | "org_updated" | "workspace_modified" | "conflict" | "source_deleted" | "unlocatable" | "workspace_deleted";
export type PositionState = "valid" | "invalid" | "unset";
export type KnowledgeKind = "skill" | "rule" | "doc";

export interface SourceView {
  id: string;
  knowledgeId: string;
  kind: KnowledgeKind;
  nodeId: string | null;
  nodePath: string[];
  title: string | null;
  workspacePath: string;
  state: SourceState;
  baselineHash: string;
  baselineRevision: number;
  org: { revision: number | null; hash: string | null; deleted: boolean };
  workspace: { hash: string | null; present: boolean; filesMissing?: number };
  importedAt: string;
}

interface DiffBlock {
  text: string | null;
  hash: string | null;
  available: boolean;
  truncated?: boolean;
}

const diffBlock = (text: string | null, hash: string | null, available = true): DiffBlock => ({ text, hash, available });
const DIFF_TEXT_LIMIT = 2 * 1024 * 1024;

function truncateDiffBlocks(blocks: DiffBlock[], force = false): DiffBlock[] {
  const size = blocks.reduce((total, block) => total + Buffer.byteLength(block.text ?? "", "utf8"), 0);
  return (force || size > DIFF_TEXT_LIMIT) ? blocks.map((block) => ({ ...block, text: null, truncated: true })) : blocks;
}

export interface ImportTarget { knowledgeId: string; path: string; version: number }
export interface ImportConflict {
  type: "path_conflict" | "duplicate_rule_content" | "already_sourced";
  knowledgeId: string;
  path: string;
  existing: "org" | "workspace" | "selection";
  resolution?: string;
}

interface SourceRow {
  id: string; workspace_id: string; knowledge_id: string; kind: KnowledgeKind;
  node_id: string | null; baseline_hash: string; baseline_revision: number;
  workspace_path: string; imported_at: string;
}

interface FullSourceRow extends SourceRow { detached_at: string | null }

interface KnowledgeLite {
  id: string; node_id: string; kind: KnowledgeKind; title: string;
  revision: number; content_hash: string; deleted_at: string | null;
}

export function getWorkspacePosition(store: TeamDatabase, workspaceId: string): { orgNodeId: string | null; state: PositionState } {
  const row = store.db.prepare("SELECT org_node_id FROM workspace WHERE id=? AND archived_at IS NULL").get(workspaceId) as { org_node_id: string | null } | undefined;
  if (!row) notFound();
  if (row.org_node_id === null) return { orgNodeId: null, state: "unset" };
  const node = store.db.prepare("SELECT deleted_at FROM org_node WHERE id=?").get(row.org_node_id) as { deleted_at: string | null } | undefined;
  return { orgNodeId: row.org_node_id, state: node && node.deleted_at === null ? "valid" : "invalid" };
}

function workspaceScopeIds(store: TeamDatabase, workspaceId: string): string[] {
  const position = getWorkspacePosition(store, workspaceId);
  if (position.orgNodeId === null || position.state === "invalid") return [];
  return orgScopeIds(store, position.orgNodeId);
}

/** TRK-06: an active (non-detached) source already ties this knowledge to the workspace. */
function hasActiveSource(store: TeamDatabase, workspaceId: string, knowledgeId: string): boolean {
  return store.db.prepare("SELECT 1 FROM org_source WHERE workspace_id=? AND knowledge_id=? AND detached_at IS NULL").get(workspaceId, knowledgeId) !== undefined;
}

function assertNoAssetPathConflict(store: TeamDatabase, workspaceId: string, path: string): void {
  if (!path.startsWith(".vibe/docs/")) return;
  const assets = store.db.prepare("SELECT path FROM asset WHERE workspace_id=? AND deleted_at IS NULL").all(workspaceId) as { path: string }[];
  if (assets.some((asset) => asset.path === path || pathsCollide(asset.path, path))) throw new PathKindConflictError();
}

function nodePathNames(store: TeamDatabase, nodeId: string | null): string[] {
  if (nodeId === null) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  let current = store.db.prepare("SELECT id,parent_id,name FROM org_node WHERE id=?").get(nodeId) as { id: string; parent_id: string | null; name: string } | undefined;
  while (current) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    names.unshift(current.name);
    if (current.parent_id === null) break;
    current = store.db.prepare("SELECT id,parent_id,name FROM org_node WHERE id=?").get(current.parent_id) as typeof current | undefined;
  }
  return names;
}

function fourWay(a: string, b: string, c: string | null): SourceState {
  const orgSame = a === b;
  const wsSame = c !== null && a === c;
  if (orgSame && wsSame) return "current";
  if (!orgSame && wsSame) return "org_updated";
  if (orgSame && !wsSame) return "workspace_modified";
  return "conflict";
}

function readWorkspaceCopy(store: TeamDatabase, source: SourceRow, baselineFiles: { path: string; hash: string }[]): SourceView["workspace"] {
  if (source.kind === "doc") {
    const doc = getDocument(store, { workspaceId: source.workspace_id, path: source.workspace_path });
    const present = !!doc && doc.deletedAt === null && doc.content !== null;
    return { hash: present ? doc.hash : null, present };
  }
  if (source.kind === "rule") {
    const doc = getDocument(store, { workspaceId: source.workspace_id, path: "AGENTS.md" });
    if (!doc || doc.deletedAt !== null || doc.content === null) return { hash: null, present: false };
    const found = locateRule(doc.content, source.knowledge_id);
    return { hash: found.status === "found" ? hashContent(normalizeRuleBody(found.location.block)) : null, present: found.status === "found" };
  }
  // skill: unit hash over the actual directory contents, relative paths (same domain as the org baseline).
  const prefix = source.workspace_path;
  const rows = store.db.prepare(
    "SELECT path, content_hash FROM document WHERE workspace_id=? AND path LIKE ? AND deleted_at IS NULL",
  ).all(source.workspace_id, `${prefix}%`) as { path: string; content_hash: string | null }[];
  const pairs = rows
    .map((row) => [row.path.slice(prefix.length), row.content_hash ?? ""] as [string, string])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const missing = baselineFiles.filter((file) => !rows.some((row) => row.path === prefix + file.path)).length;
  // §6: workspace_deleted only when ALL expected baseline files are gone; extra files alone do not count as present.
  const present = missing < baselineFiles.length;
  return {
    hash: rows.length === 0 ? null : hashContent(JSON.stringify(pairs)),
    present,
    ...(missing > 0 ? { filesMissing: missing } : {}),
  };
}

export function buildSourceView(store: TeamDatabase, source: SourceRow): SourceView {
  const knowledge = store.db.prepare(
    "SELECT id,node_id,kind,title,revision,content_hash,deleted_at FROM org_knowledge WHERE id=?",
  ).get(source.knowledge_id) as KnowledgeLite | undefined;
  const orgDeleted = !knowledge || knowledge.deleted_at !== null;
  const baselineFiles = (store.db.prepare("SELECT path,content_hash FROM org_source_file WHERE source_id=? ORDER BY path").all(source.id) as { path: string; content_hash: string }[]).map((row) => ({ path: row.path, hash: row.content_hash }));
  const copy = readWorkspaceCopy(store, source, baselineFiles);
  let state: SourceState;
  if (orgDeleted) {
    state = "source_deleted";
  } else if (source.kind === "rule") {
    const agents = getDocument(store, { workspaceId: source.workspace_id, path: "AGENTS.md" });
    const located = agents && agents.content !== null ? locateRule(agents.content, source.knowledge_id) : { status: "anchor_lost" as const };
    state = located.status === "found" ? fourWay(source.baseline_hash, knowledge!.content_hash, copy.hash) : "unlocatable";
  } else if (!copy.present) {
    state = "workspace_deleted";
  } else {
    state = fourWay(source.baseline_hash, knowledge!.content_hash, copy.hash);
  }
  return {
    id: source.id,
    knowledgeId: source.knowledge_id,
    kind: source.kind,
    nodeId: source.node_id,
    nodePath: nodePathNames(store, source.node_id),
    title: knowledge ? knowledge.title : null,
    workspacePath: source.workspace_path,
    state,
    baselineHash: source.baseline_hash,
    baselineRevision: source.baseline_revision,
    org: { revision: knowledge ? knowledge.revision : null, hash: knowledge ? knowledge.content_hash : null, deleted: orgDeleted },
    workspace: copy,
    importedAt: source.imported_at,
  };
}

function sourceRows(store: TeamDatabase, workspaceId: string): SourceRow[] {
  return store.db.prepare(
    "SELECT id,workspace_id,knowledge_id,kind,node_id,baseline_hash,baseline_revision,workspace_path,imported_at FROM org_source WHERE workspace_id=? AND detached_at IS NULL ORDER BY imported_at,id",
  ).all(workspaceId) as unknown as SourceRow[];
}

function sourceById(store: TeamDatabase, workspaceId: string, sourceId: string): FullSourceRow {
  const row = store.db.prepare(
    "SELECT id,workspace_id,knowledge_id,kind,node_id,baseline_hash,baseline_revision,workspace_path,imported_at,detached_at FROM org_source WHERE id=? AND workspace_id=?",
  ).get(sourceId, workspaceId) as FullSourceRow | undefined;
  if (!row) notFound();
  return row;
}

function baselineFiles(store: TeamDatabase, sourceId: string): { path: string; content: string; hash: string }[] {
  return store.db.prepare("SELECT path,content,content_hash AS hash FROM org_source_file WHERE source_id=? ORDER BY path").all(sourceId) as { path: string; content: string; hash: string }[];
}

function workspacePath(source: SourceRow, relativePath: string): string {
  if (source.kind === "rule") return "AGENTS.md";
  if (source.kind === "doc") return source.workspace_path;
  return `${source.workspace_path}${relativePath}`;
}

function sourceReadVersions(store: TeamDatabase, source: SourceRow): { agentsVersion?: number; documents: { path: string; version: number }[] } {
  if (source.kind === "rule") return { agentsVersion: getDocument(store, { workspaceId: source.workspace_id, path: "AGENTS.md" })?.version ?? 0, documents: [] };
  const files = [...baselineFiles(store, source.id), ...sourceOrgFiles(store, source)];
  const paths = [...new Set(files.map((file) => file.path))];
  return { documents: paths.map((path) => ({ path: workspacePath(source, path), version: getDocument(store, { workspaceId: source.workspace_id, path: workspacePath(source, path) })?.version ?? 0 })) };
}

function sourceOrgFiles(store: TeamDatabase, source: SourceRow): { path: string; content: string; hash: string }[] {
  const knowledge = store.db.prepare("SELECT deleted_at FROM org_knowledge WHERE id=?").get(source.knowledge_id) as { deleted_at: string | null } | undefined;
  if (!knowledge || knowledge.deleted_at !== null) return [];
  return store.db.prepare("SELECT path,content,content_hash AS hash FROM org_knowledge_file WHERE knowledge_id=? ORDER BY path").all(source.knowledge_id) as { path: string; content: string; hash: string }[];
}

function workspaceSkillPaths(store: TeamDatabase, source: SourceRow): string[] {
  const rows = store.db.prepare(
    "SELECT path FROM document WHERE workspace_id=? AND path LIKE ? AND deleted_at IS NULL",
  ).all(source.workspace_id, `${source.workspace_path}%`) as { path: string }[];
  return rows.map((row) => row.path.slice(source.workspace_path.length));
}

function sourceWorkspaceFiles(store: TeamDatabase, source: SourceRow, paths: string[]): { path: string; content: string | null; hash: string | null; version: number }[] {
  if (source.kind === "rule") {
    const document = getDocument(store, { workspaceId: source.workspace_id, path: "AGENTS.md" });
    const found = document?.content === null || !document ? { status: "anchor_lost" as const } : locateRule(document.content, source.knowledge_id);
    return [{ path: "rule", content: found.status === "found" ? found.location.block : null, hash: found.status === "found" ? hashContent(normalizeRuleBody(found.location.block)) : null, version: document?.version ?? 0 }];
  }
  return paths.map((path) => {
    const document = getDocument(store, { workspaceId: source.workspace_id, path: workspacePath(source, path) });
    return { path, content: document?.content ?? null, hash: document?.hash ?? null, version: document?.version ?? 0 };
  });
}

export function diffSource(store: TeamDatabase, workspaceId: string, sourceId: string): Record<string, unknown> {
  const source = sourceById(store, workspaceId, sourceId);
  if (source.detached_at !== null) throw new ApiError(409, "source_not_active", "Source is detached");
  const view = buildSourceView(store, source);
    const baseline = baselineFiles(store, source.id);
    const org = sourceOrgFiles(store, source);
  const paths = [...new Set([
    ...baseline.map((file) => file.path),
    ...org.map((file) => file.path),
    ...(source.kind === "skill" ? workspaceSkillPaths(store, source) : []),
  ])].sort();
  const workspace = sourceWorkspaceFiles(store, source, paths);
  const readVersions = sourceReadVersions(store, source);
  if (source.kind === "skill") {
    const baseByPath = new Map(baseline.map((file) => [file.path, file]));
    const orgByPath = new Map(org.map((file) => [file.path, file]));
    const workspaceByPath = new Map(workspace.map((file) => [file.path, file]));
    const files = paths.map((path) => ({ path,
      baseline: baseByPath.has(path) ? diffBlock(baseByPath.get(path)!.content, baseByPath.get(path)!.hash) : diffBlock(null, null, false),
      org: orgByPath.has(path) ? diffBlock(orgByPath.get(path)!.content, orgByPath.get(path)!.hash) : diffBlock(null, null, false),
      workspace: workspaceByPath.has(path) && workspaceByPath.get(path)!.content !== null ? diffBlock(workspaceByPath.get(path)!.content, workspaceByPath.get(path)!.hash) : diffBlock(null, null, false),
    }));
    const skillTextSize = files.reduce((total, file) => total
      + Buffer.byteLength(file.baseline.text ?? "", "utf8")
      + Buffer.byteLength(file.org.text ?? "", "utf8")
      + Buffer.byteLength(file.workspace.text ?? "", "utf8"), 0);
    const truncateSkill = skillTextSize > DIFF_TEXT_LIMIT;
    return { state: view.state, readVersions, files: files.map((file) => {
      const [baselineBlock, orgBlock, workspaceBlock] = truncateDiffBlocks([file.baseline, file.org, file.workspace], truncateSkill);
      return { path: file.path, baseline: baselineBlock, org: orgBlock, workspace: workspaceBlock };
    }) };
  }
  const base = baseline[0], orgFile = org[0], copy = workspace[0];
  const [baselineBlock, orgBlock, workspaceBlock] = truncateDiffBlocks([
    base ? diffBlock(base.content, base.hash) : diffBlock(null, source.baseline_hash, false),
    orgFile ? diffBlock(orgFile.content, orgFile.hash) : diffBlock(null, view.org.deleted ? null : view.org.hash, false),
    copy?.content !== null && copy !== undefined ? diffBlock(copy.content, copy.hash) : diffBlock(null, null, false),
  ]);
  return {
    state: view.state,
    readVersions,
    baseline: baselineBlock,
    org: { revision: view.org.revision, ...orgBlock },
    workspace: workspaceBlock,
  };
}

function assertPreconditionSet(actual: { agentsVersion?: number; documents: { path: string; version: number }[] }, provided: Record<string, unknown>): void {
  if (actual.agentsVersion !== undefined && provided.agentsVersion !== actual.agentsVersion) throw new ApiError(409, "precondition_failed", "AGENTS.md version drift", { currentAgentsVersion: actual.agentsVersion });
  const documents = provided.documents;
  if (!Array.isArray(documents)) invalid("preconditions.documents is required");
  const given = new Map<string, number>();
  for (const item of documents) {
    if (!item || typeof item !== "object" || Array.isArray(item) || typeof (item as Record<string, unknown>).path !== "string" || typeof (item as Record<string, unknown>).version !== "number") invalid("Invalid document precondition");
    const entry = item as { path: string; version: number };
    if (given.has(entry.path)) throw new ApiError(409, "precondition_failed", "Duplicate document precondition", { path: entry.path });
    given.set(entry.path, entry.version);
  }
  const expected = new Map(actual.documents.map((item) => [item.path, item.version]));
  if (given.size !== expected.size || [...expected].some(([path, version]) => given.get(path) !== version)) throw new ApiError(409, "precondition_failed", "Document version drift", { expectedPaths: [...expected.keys()], providedPaths: [...given.keys()] });
}

export function updateSource(store: TeamDatabase, workspaceId: string, sourceId: string, body: Record<string, unknown>, now: number): SourceView {
  if (body.mode !== "adopt_org") invalid("mode must be adopt_org");
  const confirm = body.confirm;
  if (confirm !== "overwrite_workspace_copy") throw new ApiError(400, "confirmation_required", "Confirmation required");
  return store.transaction(() => {
    const source = sourceById(store, workspaceId, sourceId);
    if (source.detached_at !== null) throw new ApiError(409, "source_not_updatable", "Source is not active", { state: "detached" });
    const knowledgeRow = store.db.prepare("SELECT revision,content_hash,deleted_at FROM org_knowledge WHERE id=?").get(source.knowledge_id) as { revision: number; content_hash: string; deleted_at: string | null } | undefined;
    if (!knowledgeRow || knowledgeRow.deleted_at !== null) throw new ApiError(409, "source_not_updatable", "Source is deleted", { state: "source_deleted" });
    const pre = body.preconditions;
    if (!pre || typeof pre !== "object" || Array.isArray(pre)) invalid("preconditions are required");
    const p = pre as Record<string, unknown>;
    if (p.orgRevision !== knowledgeRow.revision || p.orgHash !== knowledgeRow.content_hash) throw new ApiError(409, "precondition_failed", "Organization knowledge drift", { currentRevision: knowledgeRow.revision, currentHash: knowledgeRow.content_hash });
    const actual = sourceReadVersions(store, source);
    assertPreconditionSet(actual, p);
    const org = sourceOrgFiles(store, source), iso = new Date(now).toISOString();
    if (source.kind === "rule") {
      const document = getDocument(store, { workspaceId, path: "AGENTS.md" });
      if (!document || document.content === null) throw new ApiError(409, "precondition_failed", "AGENTS.md is missing");
      const located = locateRule(document.content, source.knowledge_id);
      if (located.status !== "found") throw new ApiError(409, "anchor_lost", "Rule anchor is missing or ambiguous", { sourceId: source.id });
      const next = replaceRule(document.content, source.knowledge_id, org[0]?.content ?? "");
      writeDocument(store, { workspaceId, path: "AGENTS.md", content: next, expectedVersion: document.version, now: iso });
    } else {
      const oldPaths = new Set(baselineFiles(store, source.id).map((file) => file.path));
      const newPaths = new Set(org.map((file) => file.path));
      for (const path of oldPaths) {
        if (!newPaths.has(path)) {
          const target = workspacePath(source, path), document = getDocument(store, { workspaceId, path: target });
          if (document && document.deletedAt === null) deleteDocument(store, { workspaceId, path: target, expectedVersion: document.version, now: iso });
        }
      }
      for (const file of org) writeDocument(store, { workspaceId, path: workspacePath(source, file.path), content: file.content, expectedVersion: getDocument(store, { workspaceId, path: workspacePath(source, file.path) })?.version ?? 0, now: iso });
    }
    store.db.prepare("UPDATE org_source SET baseline_hash=?,baseline_revision=?,imported_at=? WHERE id=?").run(knowledgeRow.content_hash, knowledgeRow.revision, iso, source.id);
    store.db.prepare("DELETE FROM org_source_file WHERE source_id=?").run(source.id);
    const insert = store.db.prepare("INSERT INTO org_source_file (source_id,path,content,content_hash) VALUES (?,?,?,?)");
    for (const file of org) insert.run(source.id, file.path, file.content, file.hash);
    return buildSourceView(store, sourceById(store, workspaceId, sourceId));
  });
}

export function detachSource(store: TeamDatabase, workspaceId: string, sourceId: string, now: number): { id: string; state: "detached" } {
  return store.transaction(() => {
    const source = sourceById(store, workspaceId, sourceId);
    if (source.detached_at !== null) throw new ApiError(409, "source_not_active", "Source is not active");
    if (source.kind === "rule") {
      const document = getDocument(store, { workspaceId, path: "AGENTS.md" });
      if (!document || document.content === null) throw new ApiError(409, "anchor_lost", "Rule anchor is missing or ambiguous", { sourceId: source.id });
      const located = locateRule(document.content, source.knowledge_id);
      if (located.status !== "found") throw new ApiError(409, "anchor_lost", "Rule anchor is missing or ambiguous", { sourceId: source.id });
      const next = detachRule(document.content, source.knowledge_id);
      if (next !== document.content) writeDocument(store, { workspaceId, path: "AGENTS.md", content: next, expectedVersion: document.version, now: new Date(now).toISOString() });
    }
    store.db.prepare("UPDATE org_source SET detached_at=? WHERE id=?").run(new Date(now).toISOString(), source.id);
    return { id: source.id, state: "detached" as const };
  });
}

export function listWorkspaceSources(store: TeamDatabase, workspaceId: string): { position: { orgNodeId: string | null; state: PositionState }; sources: SourceView[] } {
  return { position: getWorkspacePosition(store, workspaceId), sources: sourceRows(store, workspaceId).map((row) => buildSourceView(store, row)) };
}

interface CheckResult {
  targets: ImportTarget[];
  conflicts: ImportConflict[];
  readVersions: { agentsVersion: number; documents: { path: string; version: number }[] };
}

function runCheck(store: TeamDatabase, workspaceId: string, knowledgeIds: string[]): CheckResult {
  const items = loadSelectionInScope(store, new Set(workspaceScopeIds(store, workspaceId)), knowledgeIds);
  const agents = getDocument(store, { workspaceId, path: "AGENTS.md" });
  const agentsVersion = agents?.version ?? 0;
  const agentsContent = agents?.content ?? "";
  const conflicts: ImportConflict[] = [];
  const targets: ImportTarget[] = [];
  const documents: { path: string; version: number }[] = [];
  const slugs = new Set<string>(), fileNames = new Set<string>();
  for (const item of items) {
    const k = item.knowledge;
    // TRK-06/AC23: an active source (or, for rules, an existing anchor) means already sourced —
    // no write, no second source, and never a blocking path/duplicate conflict (§8.2).
    if (hasActiveSource(store, workspaceId, k.id) || (k.kind === "rule" && hasRuleAnchor(agentsContent, k.id))) {
      const path = k.kind === "rule" ? "AGENTS.md" : k.kind === "doc" ? `.vibe/docs/${k.fileName}` : `${PROJECT_SKILL_ROOT}/${k.slug}/`;
      conflicts.push({ type: "already_sourced", knowledgeId: k.id, path, existing: "workspace" });
      targets.push({ knowledgeId: k.id, path, version: k.kind === "rule" ? agentsVersion : 0 });
      continue;
    }
    if (k.kind === "rule") {
      const matches = findUnanchoredRuleBlocks(agentsContent).filter((block) => block.body === normalizeRuleBody(item.files[0].content));
      if (matches.length > 0) {
        conflicts.push({ type: "duplicate_rule_content", knowledgeId: k.id, path: "AGENTS.md", existing: "workspace", resolution: matches.length === 1 ? "skip | anchor_existing" : "skip" });
      }
      targets.push({ knowledgeId: k.id, path: "AGENTS.md", version: agentsVersion });
      continue;
    }
    if (k.kind === "doc") {
      const folded = (k.fileName ?? "").toLowerCase();
      if (fileNames.has(folded)) {
        conflicts.push({ type: "path_conflict", knowledgeId: k.id, path: `.vibe/docs/${k.fileName}`, existing: "selection" });
        continue;
      }
      fileNames.add(folded);
      const path = `.vibe/docs/${k.fileName}`;
      assertNoAssetPathConflict(store, workspaceId, path);
      const doc = getDocument(store, { workspaceId, path });
      if (doc && doc.deletedAt === null) conflicts.push({ type: "path_conflict", knowledgeId: k.id, path, existing: "workspace" });
      else documents.push({ path, version: doc?.version ?? 0 });
      targets.push({ knowledgeId: k.id, path, version: doc?.version ?? 0 });
    } else {
      const folded = (k.slug ?? "").toLowerCase();
      if (slugs.has(folded)) {
        conflicts.push({ type: "path_conflict", knowledgeId: k.id, path: `${PROJECT_SKILL_ROOT}/${k.slug}/`, existing: "selection" });
        continue;
      }
      slugs.add(folded);
      for (const file of item.files) {
        const path = `${PROJECT_SKILL_ROOT}/${k.slug}/${file.path}`;
        const doc = getDocument(store, { workspaceId, path });
        if (doc && doc.deletedAt === null) conflicts.push({ type: "path_conflict", knowledgeId: k.id, path, existing: "workspace" });
        else documents.push({ path, version: doc?.version ?? 0 });
        targets.push({ knowledgeId: k.id, path, version: doc?.version ?? 0 });
      }
    }
  }
  return { targets, conflicts, readVersions: { agentsVersion, documents } };
}

export function checkKnowledgeImport(store: TeamDatabase, workspaceId: string, body: Record<string, unknown>): CheckResult {
  const knowledgeIds = parseKnowledgeIds(body.knowledgeIds);
  parseResolutions(body.resolutions, knowledgeIds);
  return runCheck(store, workspaceId, knowledgeIds);
}

interface Preconditions { agentsVersion: number; documents: { path: string; version: number }[] }

function parsePreconditions(value: unknown): Preconditions {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("preconditions are required");
  const item = value as Record<string, unknown>;
  const agentsVersion = item.agentsVersion;
  if (typeof agentsVersion !== "number" || !Number.isSafeInteger(agentsVersion) || agentsVersion < 0) invalid("Invalid agentsVersion");
  if (!Array.isArray(item.documents)) invalid("Invalid preconditions documents");
  const documents: { path: string; version: number }[] = [];
  for (const entry of item.documents) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) invalid("Invalid precondition document");
    const doc = entry as Record<string, unknown>;
    const version = doc.version;
    if (typeof doc.path !== "string" || typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) invalid("Invalid precondition document");
    documents.push({ path: doc.path, version });
  }
  return { agentsVersion, documents };
}

/** KEY-side import: one transaction re-checks scope, conflicts and version preconditions, then writes and records sources. */
export function importKnowledge(store: TeamDatabase, workspaceId: string, body: Record<string, unknown>, now: number): { imported: { knowledgeId: string; status: ImportStatus | "already_sourced" }[]; sources: SourceView[] } {
  const knowledgeIds = parseKnowledgeIds(body.knowledgeIds);
  const resolutions = parseResolutions(body.resolutions, knowledgeIds);
  const preconditions = parsePreconditions(body.preconditions);
  const iso = new Date(now).toISOString();
  return store.transaction(() => {
    const check = runCheck(store, workspaceId, knowledgeIds);
    if (preconditions.agentsVersion !== check.readVersions.agentsVersion) {
      throw new ApiError(409, "precondition_failed", "AGENTS.md version drift", { currentAgentsVersion: check.readVersions.agentsVersion });
    }
    const currentVersions = new Map(check.readVersions.documents.map((doc) => [doc.path, doc.version]));
    const suppliedVersions = new Map<string, number>();
    for (const entry of preconditions.documents) {
      if (suppliedVersions.has(entry.path)) {
        throw new ApiError(409, "precondition_failed", "Document preconditions must contain each path exactly once", { path: entry.path, currentVersion: currentVersions.get(entry.path) ?? null });
      }
      suppliedVersions.set(entry.path, entry.version);
    }
    if (suppliedVersions.size !== currentVersions.size) {
      throw new ApiError(409, "precondition_failed", "Document preconditions do not match the check", { expectedPaths: [...currentVersions.keys()], providedPaths: [...suppliedVersions.keys()] });
    }
    for (const [path, version] of currentVersions) {
      if (suppliedVersions.get(path) !== version) {
        throw new ApiError(409, "precondition_failed", "Document version drift", { path, currentVersion: version });
      }
    }
    for (const path of suppliedVersions.keys()) {
      if (!currentVersions.has(path)) {
        throw new ApiError(409, "precondition_failed", "Document preconditions do not match the check", { path, currentVersion: null });
      }
    }
    const blocking = check.conflicts.filter((conflict) => conflict.type === "path_conflict" ||
      (conflict.type === "duplicate_rule_content" && resolutions.get(conflict.knowledgeId) === undefined));
    if (blocking.length > 0) throw new ApiError(409, "selection_conflict", "Selection conflicts", { conflicts: blocking });

    const items = loadSelectionInScope(store, new Set(workspaceScopeIds(store, workspaceId)), knowledgeIds);
    const agents = getDocument(store, { workspaceId, path: "AGENTS.md" });
    if (!agents || agents.deletedAt !== null || agents.content === null) throw new ApiError(409, "precondition_failed", "AGENTS.md is missing");
    let agentsContent = agents.content;
    const imported: { knowledgeId: string; status: ImportStatus | "already_sourced" }[] = [];
    const written: SelectionItem[] = [];
    const seenRules = new Set<string>();
    for (const item of items) {
      const k = item.knowledge;
      if (resolutions.get(k.id) === "skip") continue;
      if (hasActiveSource(store, workspaceId, k.id) || (k.kind === "rule" && hasRuleAnchor(agentsContent, k.id))) {
        imported.push({ knowledgeId: k.id, status: "already_sourced" });
        continue;
      }
      if (k.kind === "rule") {
        const normalized = normalizeRuleBody(item.files[0].content);
        if (seenRules.has(normalized)) { imported.push({ knowledgeId: k.id, status: "deduplicated" }); continue; }
        const matches = findUnanchoredRuleBlocks(agentsContent).filter((block) => block.body === normalized);
        if (matches.length > 0 && resolutions.get(k.id) === "anchor_existing") {
          if (matches.length !== 1) throw new ApiError(409, "selection_conflict", "Ambiguous duplicate rule content", { conflicts: check.conflicts });
          agentsContent = anchorExistingRule(agentsContent, k.id, matches[0]);
        } else {
          agentsContent = insertRule(agentsContent, k.id, item.files[0].content);
        }
        seenRules.add(normalized);
        written.push(item);
        imported.push({ knowledgeId: k.id, status: "imported" });
      } else {
        for (const file of item.files) {
          const path = k.kind === "doc" ? `.vibe/docs/${k.fileName}` : `${PROJECT_SKILL_ROOT}/${k.slug}/${file.path}`;
          writeDocument(store, { workspaceId, path, content: file.content, expectedVersion: currentVersions.get(path) ?? 0, now: iso });
        }
        written.push(item);
        imported.push({ knowledgeId: k.id, status: "imported" });
      }
    }
    if (agentsContent !== agents.content) {
      writeDocument(store, { workspaceId, path: "AGENTS.md", content: agentsContent, expectedVersion: preconditions.agentsVersion, now: iso });
    }
    for (const item of written) recordSource(store, workspaceId, item, iso);
    return { imported, sources: listWorkspaceSources(store, workspaceId).sources };
  });
}
