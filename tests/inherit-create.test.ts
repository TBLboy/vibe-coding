import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { openTeamDatabase } from "../server/store/sqlite.ts";
import { createTeamServer } from "../server/http/router.ts";

const ADMIN = "a".repeat(40);

interface Fixture {
  call: (path: string, token?: string | null, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => Promise<{ status: number; body: any }>;
  store: ReturnType<typeof openTeamDatabase>;
  nodeId: string;
  otherNodeId: string;
  ruleId: string;
  duplicateRuleId: string;
  docId: string;
  skillId: string;
}

async function fixture(t: { after(fn: () => void): void }): Promise<Fixture> {
  const store = openTeamDatabase(":memory:");
  const server = createTeamServer(store, { adminToken: ADMIN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; token?: string | null } = {}) => {
    const token = init.token === undefined ? ADMIN : init.token;
    const response = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: response.status, body: await response.json() as any };
  };
  store.db.exec(`
    INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES
      ('node_root',NULL,'Root','2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z'),
      ('node_other',NULL,'Other','2026-12-05T00:00:01.000Z','2026-12-05T00:00:01.000Z');
    INSERT INTO org_knowledge (id,node_id,kind,title,slug,file_name,revision,content_hash,created_at,updated_at) VALUES
      ('kn_rule','node_root','rule','Rule',NULL,NULL,1,'h-rule','2026-12-05T00:00:10.000Z','2026-12-05T00:00:10.000Z'),
      ('kn_rule_dup','node_root','rule','Rule duplicate',NULL,NULL,1,'h-rule','2026-12-05T00:00:11.000Z','2026-12-05T00:00:11.000Z'),
      ('kn_doc','node_root','doc','Guide',NULL,'guide.md',1,'h-doc','2026-12-05T00:00:12.000Z','2026-12-05T00:00:12.000Z'),
      ('kn_skill','node_root','skill','Skill','demo',NULL,1,'h-skill','2026-12-05T00:00:13.000Z','2026-12-05T00:00:13.000Z'),
      ('kn_foreign','node_other','rule','Foreign',NULL,NULL,1,'h-foreign','2026-12-05T00:00:14.000Z','2026-12-05T00:00:14.000Z');
    INSERT INTO org_knowledge_file (knowledge_id,path,content,content_hash) VALUES
      ('kn_rule','rule','- inherited rule
  detail','b-rule'),
      ('kn_rule_dup','rule','- inherited rule
  detail','b-rule'),
      ('kn_doc','guide.md','# Guide','b-doc'),
      ('kn_skill','SKILL.md','# Skill','b-skill'),
      ('kn_skill','reference.md','reference','b-skill-ref'),
      ('kn_foreign','rule','- foreign rule','b-foreign');
  `);
  return { call, store, nodeId: "node_root", otherNodeId: "node_other", ruleId: "kn_rule", duplicateRuleId: "kn_rule_dup", docId: "kn_doc", skillId: "kn_skill" };
}

test("create with three knowledge kinds: template first, rules aggregated, sources recorded", async (t) => {
  const f = await fixture(t);
  const created = await f.call("/api/workspaces", {
    method: "POST",
    body: { name: "W", orgNodeId: f.nodeId, knowledgeIds: [f.ruleId, f.duplicateRuleId, f.docId, f.skillId] },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.workspace.orgNodeId, f.nodeId);
  assert.deepEqual(created.body.imported, [
    { knowledgeId: f.ruleId, status: "imported" },
    { knowledgeId: f.duplicateRuleId, status: "deduplicated" },
    { knowledgeId: f.docId, status: "imported" },
    { knowledgeId: f.skillId, status: "imported" },
  ]);
  const workspaceId = created.body.workspace.id;
  const feed = (await f.call(`/api/workspaces/${workspaceId}/changes?since=0&limit=500`, { token: created.body.key })).body.changes;
  // Template files come first (CRE-04), then doc/skill files in selection order, rules last as one AGENTS.md write.
  const paths = feed.map((change: any) => change.path);
  assert.deepEqual(paths.slice(0, 7).sort(), [
    ".vibe/docs/.gitkeep", ".vibe/framework/defects.md", ".vibe/lessons/README.md",
    ".vibe/progress.md", ".vibe/requirements/README.md", ".vibe/tasks/.gitkeep", "AGENTS.md",
  ]);
  assert.deepEqual(paths.slice(7), [".vibe/docs/guide.md", ".opencode/skill/demo/SKILL.md", ".opencode/skill/demo/reference.md", "AGENTS.md"]);
  // Duplicate rule body produced exactly one anchor (CFT-03).
  const agents = feed.at(-1).content as string;
  assert.equal(agents.split("<!-- vibe-rule: ").length - 1, 1);
  assert.ok(agents.includes("<!-- vibe-rule: kn_rule -->"));
  assert.ok(agents.includes("- inherited rule"));
  assert.ok(agents.includes("八荣八耻"));
  // Sources: one per written knowledge; the deduplicated rule gets none.
  const sources = f.store.db.prepare("SELECT knowledge_id,workspace_path,baseline_hash FROM org_source ORDER BY knowledge_id").all() as any[];
  assert.deepEqual(sources.map((s) => s.knowledge_id), [f.docId, f.ruleId, f.skillId].sort());
  const byKnowledge = new Map(sources.map((s) => [s.knowledge_id, s]));
  assert.equal(byKnowledge.get(f.ruleId).workspace_path, "AGENTS.md");
  assert.equal(byKnowledge.get(f.docId).workspace_path, ".vibe/docs/guide.md");
  assert.equal(byKnowledge.get(f.skillId).workspace_path, ".opencode/skill/demo/");
  const baselineFiles = f.store.db.prepare("SELECT source_id,path FROM org_source_file ORDER BY path").all() as any[];
  assert.equal(baselineFiles.length, 4);
});

test("create rejects missing/unknown orgNodeId, unknown and out-of-scope knowledge without writing", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.call("/api/workspaces", { method: "POST", body: { name: "A" } })).body.error.code, "validation_failed");
  assert.equal((await f.call("/api/workspaces", { method: "POST", body: { name: "A", orgNodeId: "node_missing" } })).body.error.code, "out_of_scope");
  assert.equal((await f.call("/api/workspaces", { method: "POST", body: { name: "A", orgNodeId: f.nodeId, knowledgeIds: ["kn_missing"] } })).body.error.code, "out_of_scope");
  const foreign = await f.call("/api/workspaces", { method: "POST", body: { name: "A", orgNodeId: f.nodeId, knowledgeIds: ["kn_foreign"] } });
  assert.equal(foreign.status, 422);
  assert.equal(foreign.body.error.code, "out_of_scope");
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM workspace").get() as any).n, 0);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM document").get() as any).n, 0);
});

test("selection conflicts return 409 with the full conflict list and zero writes", async (t) => {
  const f = await fixture(t);
  f.store.db.exec(`
    INSERT INTO org_knowledge (id,node_id,kind,title,slug,file_name,revision,content_hash,created_at,updated_at) VALUES
      ('kn_doc2','node_root','doc','Guide 2',NULL,'guide.md',1,'h-doc2','2026-12-05T00:00:20.000Z','2026-12-05T00:00:20.000Z'),
      ('kn_skill2','node_root','skill','Skill 2','demo',NULL,1,'h-skill2','2026-12-05T00:00:21.000Z','2026-12-05T00:00:21.000Z');
    INSERT INTO org_knowledge_file (knowledge_id,path,content,content_hash) VALUES ('kn_doc2','guide.md','# Guide 2','b-doc2'),('kn_skill2','SKILL.md','# Skill 2','b-skill2');
  `);
  const docs = await f.call("/api/workspaces", { method: "POST", body: { name: "A", orgNodeId: f.nodeId, knowledgeIds: [f.docId, "kn_doc2"] } });
  assert.equal(docs.status, 409);
  assert.equal(docs.body.error.code, "selection_conflict");
  assert.deepEqual(docs.body.error.details.conflicts, [{ type: "path_conflict", knowledgeId: "kn_doc2", path: ".vibe/docs/guide.md", existing: "selection" }]);
  const skills = await f.call("/api/workspaces", { method: "POST", body: { name: "A", orgNodeId: f.nodeId, knowledgeIds: [f.skillId, "kn_skill2"] } });
  assert.equal(skills.status, 409);
  assert.deepEqual(skills.body.error.details.conflicts, [{ type: "path_conflict", knowledgeId: "kn_skill2", path: ".opencode/skill/demo/", existing: "selection" }]);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM workspace").get() as any).n, 0);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM document").get() as any).n, 0);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source").get() as any).n, 0);
});

test("skip resolution omits the knowledge from the created workspace", async (t) => {
  const f = await fixture(t);
  const created = await f.call("/api/workspaces", {
    method: "POST",
    body: { name: "W", orgNodeId: f.nodeId, knowledgeIds: [f.ruleId, f.docId], resolutions: [{ knowledgeId: f.ruleId, action: "skip" }] },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.imported, [{ knowledgeId: f.docId, status: "imported" }]);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get() as any).n, 0);
  const agents = (await f.call(`/api/workspaces/${created.body.workspace.id}/documents/AGENTS.md`, { token: created.body.key })).body.content as string;
  assert.equal(agents.includes("vibe-rule"), false);
});

test("source write failure rolls back the whole creation (AC24)", async (t) => {
  const f = await fixture(t);
  f.store.db.exec("CREATE TRIGGER fail_source BEFORE INSERT ON org_source BEGIN SELECT RAISE(ABORT,'fixture source failure'); END;");
  const failed = await f.call("/api/workspaces", { method: "POST", body: { name: "W", orgNodeId: f.nodeId, knowledgeIds: [f.docId, f.skillId] } });
  assert.equal(failed.status, 500);
  for (const table of ["workspace", "workspace_key", "workspace_seq", "document", "document_version", "change", "org_source", "org_source_file", "admin_request"]) {
    assert.equal((f.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as any).n, 0, table);
  }
});

test("idempotent create replays without a second workspace and never stores the Key", async (t) => {
  const f = await fixture(t);
  const body = { name: "W", orgNodeId: f.nodeId, knowledgeIds: [f.docId] };
  const first = await f.call("/api/workspaces", { method: "POST", body, headers: { "idempotency-key": "create-1" } });
  assert.equal(first.status, 201);
  const realKey = first.body.key as string;
  const replay = await f.call("/api/workspaces", { method: "POST", body, headers: { "idempotency-key": "create-1" } });
  assert.equal(replay.status, 201);
  assert.equal(replay.body.workspace.id, first.body.workspace.id);
  assert.equal(replay.body.key, "");
  assert.equal(replay.body.keyRetrievable, true);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM workspace").get() as any).n, 1);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM document").get() as any).n, 8);
  const stored = f.store.db.prepare("SELECT response_json FROM admin_request WHERE key=?").get("create-1") as any;
  assert.equal(JSON.parse(stored.response_json).key, "");
  assert.equal(JSON.parse(stored.response_json).keyRetrievable, true);
  assert.equal((JSON.parse(stored.response_json) as any).key.length, 0);
  // The admin can still retrieve the real Key (AC30).
  assert.equal((await f.call(`/api/workspaces/${first.body.workspace.id}/key`)).body.key, realKey);
  const conflict = await f.call("/api/workspaces", { method: "POST", body: { ...body, name: "Other" }, headers: { "idempotency-key": "create-1" } });
  assert.equal(conflict.status, 409);
});

test("import keeps orgNodeId optional and supports idempotent replay", async (t) => {
  const f = await fixture(t);
  const files = [{ path: "AGENTS.md", content: "rules" }, { path: ".vibe/progress.md", content: "progress" }];
  const body = { name: "Imported", type: "engineering-dev", files };
  const plain = await f.call("/api/workspaces/import", { method: "POST", body });
  assert.equal(plain.status, 201);
  assert.equal(plain.body.workspace.orgNodeId, null);
  const positioned = await f.call("/api/workspaces/import", { method: "POST", body: { ...body, name: "Positioned", orgNodeId: f.nodeId } });
  assert.equal(positioned.status, 201);
  assert.equal(positioned.body.workspace.orgNodeId, f.nodeId);
  const first = await f.call("/api/workspaces/import", { method: "POST", body: { ...body, name: "Idem", orgNodeId: f.nodeId }, headers: { "idempotency-key": "import-1" } });
  assert.equal(first.status, 201);
  const replay = await f.call("/api/workspaces/import", { method: "POST", body: { ...body, name: "Idem", orgNodeId: f.nodeId }, headers: { "idempotency-key": "import-1" } });
  assert.equal(replay.status, 201);
  assert.equal(replay.body.workspace.id, first.body.workspace.id);
  assert.equal(replay.body.key, "");
  assert.equal(replay.body.keyRetrievable, true);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM workspace").get() as any).n, 3);
});

test("preview returns template paths, targets and conflicts without writing", async (t) => {
  const f = await fixture(t);
  const preview = await f.call("/api/workspaces/preview", {
    method: "POST",
    body: { orgNodeId: f.nodeId, knowledgeIds: [f.ruleId, f.duplicateRuleId, f.docId, f.skillId] },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.templatePaths.length, 7);
  assert.deepEqual(preview.body.conflicts, []);
  assert.deepEqual(preview.body.readVersions, { agentsVersion: 1, documents: [] });
  const paths = preview.body.targets.map((target: any) => target.path);
  assert.deepEqual(paths, ["AGENTS.md", "AGENTS.md", ".vibe/docs/guide.md", ".opencode/skill/demo/SKILL.md", ".opencode/skill/demo/reference.md"]);
  assert.equal(preview.body.targets[0].version, 1);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM workspace").get() as any).n, 0);
  assert.equal((await f.call("/api/workspaces/preview", { method: "POST", body: { orgNodeId: f.nodeId, knowledgeIds: ["kn_foreign"] } })).body.error.code, "out_of_scope");
  assert.equal((await f.call("/api/workspaces/preview", { method: "POST", body: {} })).status, 422);
});

test("Key cannot create workspaces or preview; empty selection stays at seven template files", async (t) => {
  const f = await fixture(t);
  const created = await f.call("/api/workspaces", { method: "POST", body: { name: "W", orgNodeId: f.nodeId, knowledgeIds: [] } });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.imported, []);
  const feed = (await f.call(`/api/workspaces/${created.body.workspace.id}/changes?since=0`, { token: created.body.key })).body.changes;
  assert.equal(feed.length, 7);
  assert.equal((await f.call("/api/workspaces", { method: "POST", body: { name: "X", orgNodeId: f.nodeId }, token: created.body.key })).status, 403);
  assert.equal((await f.call("/api/workspaces/preview", { method: "POST", body: { orgNodeId: f.nodeId }, token: created.body.key })).status, 403);
});
