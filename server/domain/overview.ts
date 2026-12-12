import type { TeamDatabase } from "../store/sqlite.ts";
import { CURRENT_SCHEMA_VERSION } from "../store/schema.ts";
import { listKnowledgeLibrary } from "./org.ts";
import { listOrgNodes } from "./org.ts";
import { listWorkspaceSources } from "./sources.ts";
import { listWorkspaces } from "./workspace.ts";

interface FileRow {
  kind: "document" | "asset";
  path: string;
  version: number;
  updatedAt: string;
  hash: string | null;
  seq: number;
  size?: number;
  mediaType?: string;
}

interface SeqRow { seq: number }

export function getOverview(store: TeamDatabase) {
  const workspaces = listWorkspaces(store).map((workspace) => {
    const seq = (store.db.prepare("SELECT seq FROM workspace_seq WHERE workspace_id=?").get(workspace.id) as SeqRow | undefined)?.seq ?? 0;
    const documents = store.db.prepare(
      `SELECT d.path,d.version,d.updated_at,d.content_hash,
        COALESCE((SELECT MAX(c.seq) FROM change c WHERE c.workspace_id=d.workspace_id AND c.path=d.path),0) AS seq
         FROM document d
        WHERE d.workspace_id=? AND d.deleted_at IS NULL`,
    ).all(workspace.id) as Array<{ path: string; version: number; updated_at: string; content_hash: string | null; seq: number }>;
    const assets = store.db.prepare(
      `SELECT a.path,a.version,a.updated_at,a.content_hash,a.size,a.media_type,
        COALESCE((SELECT MAX(c.seq) FROM asset_change c WHERE c.workspace_id=a.workspace_id AND c.path=a.path),0) AS seq
         FROM asset a
        WHERE a.workspace_id=? AND a.deleted_at IS NULL`,
    ).all(workspace.id) as Array<{ path: string; version: number; updated_at: string; content_hash: string | null; size: number; media_type: string; seq: number }>;
    const files: FileRow[] = [
      ...documents.map((file) => ({
        kind: "document" as const,
        path: file.path,
        version: file.version,
        updatedAt: file.updated_at,
        hash: file.content_hash,
        seq: file.seq,
      })),
      ...assets.map((file) => ({
        kind: "asset" as const,
        path: file.path,
        version: file.version,
        updatedAt: file.updated_at,
        hash: file.content_hash,
        seq: file.seq,
        size: file.size,
        mediaType: file.media_type,
      })),
    ].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    return {
      ...workspace,
      seq,
      files,
      sources: listWorkspaceSources(store, workspace.id).sources,
    };
  });
  return { schemaVersion: CURRENT_SCHEMA_VERSION, workspaces, nodes: listOrgNodes(store), knowledge: listKnowledgeLibrary(store) };
}
