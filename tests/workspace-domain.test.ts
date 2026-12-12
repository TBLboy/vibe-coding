import assert from "node:assert/strict";
import test from "node:test";
import { openTeamDatabase } from "../server/store/sqlite.ts";
import { archiveWorkspace, createWorkspace, getWorkspace, listWorkspaces, renameWorkspace } from "../server/domain/workspace.ts";
import { findWorkspaceByKey } from "../server/domain/key.ts";
import { getDocument } from "../server/domain/documents.ts";
import { getChanges } from "../server/domain/changes.ts";
import { ApiError } from "../server/http/errors.ts";

const NOW = Date.parse("2026-11-27T00:00:00.000Z");

function seedNode(store: ReturnType<typeof openTeamDatabase>, id = "node_seed"): string {
  store.db.exec(`INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES ('${id}',NULL,'Seed','2026-11-27T00:00:00.000Z','2026-11-27T00:00:00.000Z')`);
  return id;
}

test("create defaults to engineering-dev and writes exactly the template files", () => {
  const store = openTeamDatabase(":memory:");
  try {
    const { workspace, key } = createWorkspace(store, { name: "My Work", orgNodeId: seedNode(store) }, NOW);
    assert.equal(workspace.type, "engineering-dev");
    assert.equal(findWorkspaceByKey(store, key)?.workspaceId, workspace.id);
    const batch = getChanges(store, { workspaceId: workspace.id, since: 0 });
    assert.deepEqual(batch.changes.map((c) => c.path).sort(), [
      ".vibe/docs/.gitkeep", ".vibe/framework/defects.md", ".vibe/lessons/README.md", ".vibe/progress.md",
      ".vibe/requirements/README.md", ".vibe/tasks/.gitkeep", "AGENTS.md",
    ]);
    assert.ok(getDocument(store, { workspaceId: workspace.id, path: "AGENTS.md" })?.content?.includes("八荣八耻"));
  } finally { store.close(); }
});

test("unknown type is rejected with 422 and creates nothing", () => {
  const store = openTeamDatabase(":memory:");
  try {
    assert.throws(() => createWorkspace(store, { name: "x", type: "nope", orgNodeId: seedNode(store) }, NOW),
      (e) => e instanceof ApiError && e.status === 422 && e.code === "unsupported_type");
    assert.equal(listWorkspaces(store).length, 0);
    assert.throws(() => createWorkspace(store, { name: "x" }, NOW), (e) => e instanceof ApiError && e.status === 422);
  } finally { store.close(); }
});

test("rename and archive: archived space leaves the list and its Key reports archived", () => {
  const store = openTeamDatabase(":memory:");
  try {
    const { workspace, key } = createWorkspace(store, { name: "A", orgNodeId: seedNode(store) }, NOW);
    assert.equal(renameWorkspace(store, workspace.id, { name: "B" }).name, "B");
    archiveWorkspace(store, workspace.id, NOW + 1);
    assert.deepEqual(listWorkspaces(store), []);
    assert.equal(findWorkspaceByKey(store, key)?.archived, true);
    assert.throws(() => getWorkspace(store, workspace.id), (e) => e instanceof ApiError && e.status === 404);
  } finally { store.close(); }
});


test('refinement: import transaction rolls back workspace, key, document, versions, change and seq on second file failure',()=>{
 const s=openTeamDatabase(':memory:');try{
 s.db.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON document WHEN NEW.path='.vibe/progress.md' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;`);
 assert.throws(()=>createWorkspace(s,{name:'Fail',type:'engineering-dev',files:[{path:'AGENTS.md',content:'a'},{path:'.vibe/progress.md',content:'b'}]},NOW,true));
 for(const table of ['workspace','workspace_key','document','document_version','change','workspace_seq','workspace_asset_seq'])assert.equal((s.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as any).n,0,table);
 }finally{s.close();}
});
