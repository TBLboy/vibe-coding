import type { TeamDatabase } from "../store/sqlite.ts";
import { listKnowledgeLibrary } from "./org.ts";
import { listOrgNodes } from "./org.ts";
import { listWorkspaceSources } from "./sources.ts";
import { listWorkspaces } from "./workspace.ts";

interface FileRow {
  path: string;
  version: number;
  updated_at: string;
  content_hash: string | null;
  seq: number;
}

interface SeqRow { seq: number }

export function getOverview(store: TeamDatabase) {
  const workspaces = listWorkspaces(store).map((workspace) => {
    const seq = (store.db.prepare("SELECT seq FROM workspace_seq WHERE workspace_id=?").get(workspace.id) as SeqRow | undefined)?.seq ?? 0;
    const files = store.db.prepare(
      `SELECT d.path,d.version,d.updated_at,d.content_hash,
        COALESCE((SELECT MAX(c.seq) FROM change c WHERE c.workspace_id=d.workspace_id AND c.path=d.path),0) AS seq
         FROM document d
        WHERE d.workspace_id=? AND d.deleted_at IS NULL
        ORDER BY d.path`,
    ).all(workspace.id) as unknown as FileRow[];
    return {
      ...workspace,
      seq,
      files: files.map((file) => ({
        path: file.path,
        version: file.version,
        updatedAt: file.updated_at,
        hash: file.content_hash,
        seq: file.seq,
      })),
      sources: listWorkspaceSources(store, workspace.id).sources,
    };
  });
  return { workspaces, nodes: listOrgNodes(store), knowledge: listKnowledgeLibrary(store) };
}
