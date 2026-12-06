import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { openTeamDatabase } from "../server/store/sqlite.ts";
import { createTeamServer } from "../server/http/router.ts";
import { hashContent } from "../shared/team-contracts/manifest.ts";
import { normalizeRuleBody } from "../server/domain/anchors.ts";

const ADMIN = "a".repeat(40);
const ruleHash = (body: string) => hashContent(normalizeRuleBody(body));

interface Fixture {
  call: (path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string>; token?: string | null }) => Promise<{ status: number; body: any }>;
  store: ReturnType<typeof openTeamDatabase>;
  workspaceId: string;
  key: string;
  nodeId: string;
  ruleId: string;
  docId: string;
  skillId: string;
  freshRuleId: string;
  foreignId: string;
  agentsVersion: () => Promise<number>;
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
  // Real API creation so node ids and knowledge hashes come from the domain code.
  const root = (await call("/api/org/nodes", { method: "POST", body: { name: "Root" } })).body.node;
  const other = (await call("/api/org/nodes", { method: "POST", body: { name: "Other" } })).body.node;
  const addKnowledge = async (nodeId: string, body: Record<string, unknown>) => {
    const created = await call(`/api/org/nodes/${nodeId}/knowledge`, { method: "POST", body });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.knowledge.id as string;
  };
  const ruleId = await addKnowledge(root.id, { kind: "rule", title: "Rule", body: "- inherited rule\n  detail" });
  const docId = await addKnowledge(root.id, { kind: "doc", title: "Guide", fileName: "guide.md", files: [{ path: "guide.md", content: "# Guide" }] });
  const skillId = await addKnowledge(root.id, { kind: "skill", title: "Skill", slug: "demo", files: [{ path: "SKILL.md", content: "# Skill" }, { path: "reference.md", content: "reference" }] });
  const freshRuleId = await addKnowledge(root.id, { kind: "rule", title: "Fresh", body: "- fresh rule" });
  const foreignId = await addKnowledge(other.id, { kind: "rule", title: "Foreign", body: "- foreign rule" });
  const created = await call("/api/workspaces", { method: "POST", body: { name: "W", orgNodeId: root.id, knowledgeIds: [ruleId, docId, skillId] } });
  assert.equal(created.status, 201);
  const agentsVersion = async () => (await call(`/api/workspaces/${created.body.workspace.id}/documents/AGENTS.md`, { token: created.body.key })).body.version as number;
  return { call, store, workspaceId: created.body.workspace.id, key: created.body.key, nodeId: root.id, ruleId, docId, skillId, freshRuleId, foreignId, agentsVersion };
}

function sourceOf(body: any, knowledgeId: string): any { return body.sources.find((s: any) => s.knowledgeId === knowledgeId); }

test("source states derive correctly across the fixture matrix", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  // current: nothing changed since import.
  let view = (await f.call(`${ws}/sources`, { token: f.key })).body;
  assert.deepEqual(view.position, { orgNodeId: f.nodeId, state: "valid" });
  assert.equal(sourceOf(view, f.ruleId).state, "current");
  assert.equal(sourceOf(view, f.docId).state, "current");
  assert.equal(sourceOf(view, f.skillId).state, "current");
  assert.equal(sourceOf(view, f.skillId).workspace.filesMissing, undefined);
  assert.deepEqual(sourceOf(view, f.ruleId).nodePath, ["Root"]);
  assert.equal(sourceOf(view, f.docId).workspacePath, ".vibe/docs/guide.md");
  assert.equal(sourceOf(view, f.ruleId).org.revision, 1);
  assert.equal(sourceOf(view, f.ruleId).baselineHash, ruleHash("- inherited rule\n  detail"));

  // org_updated: organization edited, workspace copy untouched.
  const patched = await f.call(`/api/org/knowledge/${f.docId}`, { method: "PATCH", body: { files: [{ path: "guide.md", content: "# Guide v2" }] }, headers: { "if-match": '"1"' } });
  assert.equal(patched.status, 200);
  view = (await f.call(`${ws}/sources`, { token: f.key })).body;
  assert.equal(sourceOf(view, f.docId).state, "org_updated");

  // workspace_modified then conflict: user edits the workspace copy.
  const docGet = await f.call(`${ws}/documents/.vibe/docs/guide.md`, { token: f.key });
  await f.call(`${ws}/documents/.vibe/docs/guide.md`, { method: "PUT", body: { content: "# Guide user edit" }, headers: { "if-match": String(docGet.body.version) }, token: f.key });
  view = (await f.call(`${ws}/sources`, { token: f.key })).body;
  assert.equal(sourceOf(view, f.docId).state, "conflict");

  // unlocatable: rule anchor removed from AGENTS.md.
  const agents = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  await f.call(`${ws}/documents/AGENTS.md`, { method: "PUT", body: { content: agents.body.content.replace(`<!-- vibe-rule: ${f.ruleId} -->\n`, "") }, headers: { "if-match": String(agents.body.version) }, token: f.key });
  view = (await f.call(`${ws}/sources`, { token: f.key })).body;
  assert.equal(sourceOf(view, f.ruleId).state, "unlocatable");

  // skill partial missing -> workspace_modified with filesMissing; all missing -> workspace_deleted.
  const ref = await f.call(`${ws}/documents/.opencode/skill/demo/reference.md`, { token: f.key });
  await f.call(`${ws}/documents/.opencode/skill/demo/reference.md`, { method: "DELETE", headers: { "if-match": String(ref.body.version) }, token: f.key });
  view = (await f.call(`${ws}/sources`, { token: f.key })).body;
  assert.equal(sourceOf(view, f.skillId).state, "workspace_modified");
  assert.equal(sourceOf(view, f.skillId).workspace.filesMissing, 1);
  const skillDoc = await f.call(`${ws}/documents/.opencode/skill/demo/SKILL.md`, { token: f.key });
  await f.call(`${ws}/documents/.opencode/skill/demo/SKILL.md`, { method: "DELETE", headers: { "if-match": String(skillDoc.body.version) }, token: f.key });
  view = (await f.call(`${ws}/sources`, { token: f.key })).body;
  assert.equal(sourceOf(view, f.skillId).state, "workspace_deleted");

  // source_deleted: organization knowledge soft-deleted (top priority).
  await f.call(`/api/org/knowledge/${f.docId}?confirm=delete_org_knowledge`, { method: "DELETE" });
  view = (await f.call(`${ws}/sources`, { token: f.key })).body;
  assert.equal(sourceOf(view, f.docId).state, "source_deleted");
  assert.equal(sourceOf(view, f.docId).org.deleted, true);

  // Admin parity: same shape on /organization.
  const adminView = (await f.call(`${ws}/organization`)).body;
  assert.equal(sourceOf(adminView, f.docId).state, "source_deleted");
});

test("check and import: preflight, atomic write, already_sourced, out_of_scope, precondition drift", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const agentsVersion = await f.agentsVersion();
  const check = await f.call(`${ws}/knowledge/check`, { method: "POST", body: { knowledgeIds: [f.freshRuleId] }, token: f.key });
  assert.equal(check.status, 200);
  assert.deepEqual(check.body.conflicts, []);
  assert.deepEqual(check.body.targets, [{ knowledgeId: f.freshRuleId, path: "AGENTS.md", version: agentsVersion }]);
  assert.deepEqual(check.body.readVersions, { agentsVersion, documents: [] });

  // Import succeeds and records the source; AGENTS.md gains one anchor.
  const importResult = await f.call(`${ws}/knowledge/import`, {
    method: "POST",
    body: { knowledgeIds: [f.freshRuleId], preconditions: { agentsVersion, documents: [] } },
    token: f.key,
  });
  assert.equal(importResult.status, 200);
  assert.deepEqual(importResult.body.imported, [{ knowledgeId: f.freshRuleId, status: "imported" }]);
  assert.equal(sourceOf(importResult.body, f.freshRuleId).state, "current");
  const agents = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  assert.ok(agents.body.content.includes(`<!-- vibe-rule: ${f.freshRuleId} -->`));

  // Repeat import: already_sourced, no new anchor or source row (AC23).
  const repeat = await f.call(`${ws}/knowledge/import`, {
    method: "POST",
    body: { knowledgeIds: [f.freshRuleId], preconditions: { agentsVersion: agents.body.version, documents: [] } },
    token: f.key,
  });
  assert.equal(repeat.status, 200);
  assert.deepEqual(repeat.body.imported, [{ knowledgeId: f.freshRuleId, status: "already_sourced" }]);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(f.freshRuleId) as any).n, 1);
  const afterRepeat = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  assert.equal(afterRepeat.body.version, agents.body.version);

  // Out-of-scope: knowledge on a sibling branch.
  assert.equal((await f.call(`${ws}/knowledge/check`, { method: "POST", body: { knowledgeIds: [f.foreignId] }, token: f.key })).body.error.code, "out_of_scope");
  assert.equal((await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [f.foreignId], preconditions: { agentsVersion: afterRepeat.body.version, documents: [] } }, token: f.key })).body.error.code, "out_of_scope");

  // Precondition drift: stale agentsVersion.
  const drifted = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: ["kn_missing"], preconditions: { agentsVersion: 999, documents: [] } }, token: f.key });
  assert.equal(drifted.status, 422); // unknown knowledge hits out_of_scope before preconditions
  const extra = (await f.call(`/api/org/nodes/${f.nodeId}/knowledge`, { method: "POST", body: { kind: "rule", title: "Extra", body: "- extra" } })).body.knowledge.id;
  const stale = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [extra], preconditions: { agentsVersion: 1, documents: [] } }, token: f.key });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "precondition_failed");
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(extra) as any).n, 0);

  // Path conflict: doc target already exists.
  const doc2 = (await f.call(`/api/org/nodes/${f.nodeId}/knowledge`, { method: "POST", body: { kind: "doc", title: "Guide 2", fileName: "guide.md", files: [{ path: "guide.md", content: "# Guide 2" }] } })).body.knowledge.id;
  const conflictCheck = await f.call(`${ws}/knowledge/check`, { method: "POST", body: { knowledgeIds: [doc2] }, token: f.key });
  assert.equal(conflictCheck.body.conflicts[0].type, "path_conflict");
  const conflictImport = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [doc2], preconditions: { agentsVersion: afterRepeat.body.version, documents: [] } }, token: f.key });
  assert.equal(conflictImport.status, 409);
  assert.equal(conflictImport.body.error.code, "selection_conflict");
  assert.equal((await f.call(`${ws}/documents/.vibe/docs/guide.md`, { token: f.key })).body.content, "# Guide");

  // AC23 for doc/skill: active source means already_sourced, not a blocking path conflict (TRK-06).
  const docRepeat = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [f.docId, f.skillId], preconditions: { agentsVersion: afterRepeat.body.version, documents: [] } }, token: f.key });
  assert.equal(docRepeat.status, 200);
  assert.deepEqual(docRepeat.body.imported, [
    { knowledgeId: f.docId, status: "already_sourced" },
    { knowledgeId: f.skillId, status: "already_sourced" },
  ]);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(f.docId) as any).n, 1);

  // Re-import after the workspace copy was deleted: still already_sourced, zero write, unique index safe.
  const guide = await f.call(`${ws}/documents/.vibe/docs/guide.md`, { token: f.key });
  await f.call(`${ws}/documents/.vibe/docs/guide.md`, { method: "DELETE", headers: { "if-match": String(guide.body.version) }, token: f.key });
  const docAfterDelete = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [f.docId], preconditions: { agentsVersion: afterRepeat.body.version, documents: [] } }, token: f.key });
  assert.equal(docAfterDelete.status, 200);
  assert.deepEqual(docAfterDelete.body.imported, [{ knowledgeId: f.docId, status: "already_sourced" }]);
  assert.equal((await f.call(`${ws}/documents/.vibe/docs/guide.md`, { token: f.key })).body.content, null);
  assert.equal(sourceOf(docAfterDelete.body, f.docId).state, "workspace_deleted");

  // Rule whose anchor was lost: active source wins over anchor_existing -> already_sourced, no 500, anchor not restored.
  const agentsBefore = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  await f.call(`${ws}/documents/AGENTS.md`, { method: "PUT", body: { content: agentsBefore.body.content.replace(`<!-- vibe-rule: ${f.freshRuleId} -->\n`, "") }, headers: { "if-match": String(agentsBefore.body.version) }, token: f.key });
  const driftedVersion = await f.agentsVersion();
  const afterAnchorLoss = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [f.freshRuleId], preconditions: { agentsVersion: driftedVersion, documents: [] }, resolutions: [{ knowledgeId: f.freshRuleId, action: "anchor_existing" }] }, token: f.key });
  assert.equal(afterAnchorLoss.status, 200);
  assert.deepEqual(afterAnchorLoss.body.imported, [{ knowledgeId: f.freshRuleId, status: "already_sourced" }]);
  const agentsAfterLoss = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  assert.equal(agentsAfterLoss.body.content.includes(`<!-- vibe-rule: ${f.freshRuleId} -->`), false);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(f.freshRuleId) as any).n, 1);
});

test("import requires the complete document readVersions set", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const created = await f.call(`/api/org/nodes/${f.nodeId}/knowledge`, {
    method: "POST",
    body: { kind: "doc", title: "Fresh", fileName: "fresh.md", files: [{ path: "fresh.md", content: "# Fresh" }] },
  });
  assert.equal(created.status, 201);
  const knowledgeId = created.body.knowledge.id as string;
  const check = await f.call(`${ws}/knowledge/check`, { method: "POST", body: { knowledgeIds: [knowledgeId] }, token: f.key });
  assert.equal(check.status, 200);
  assert.deepEqual(check.body.readVersions.documents, [{ path: ".vibe/docs/fresh.md", version: 0 }]);

  // A check-time target is created and deleted. The tombstone version changes,
  // but an omitted precondition must still be rejected before any import write.
  const firstWrite = await f.call(`${ws}/documents/.vibe/docs/fresh.md`, { method: "PUT", body: { content: "temporary" }, headers: { "if-match": "0" }, token: f.key });
  assert.equal(firstWrite.status, 200);
  const deleted = await f.call(`${ws}/documents/.vibe/docs/fresh.md`, { method: "DELETE", headers: { "if-match": String(firstWrite.body.version) }, token: f.key });
  assert.equal(deleted.status, 200);
  const omitted = await f.call(`${ws}/knowledge/import`, {
    method: "POST",
    body: { knowledgeIds: [knowledgeId], preconditions: { agentsVersion: check.body.readVersions.agentsVersion, documents: [] } },
    token: f.key,
  });
  assert.equal(omitted.status, 409);
  assert.equal(omitted.body.error.code, "precondition_failed");
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(knowledgeId) as any).n, 0);
  const stale = await f.call(`${ws}/knowledge/import`, {
    method: "POST",
    body: { knowledgeIds: [knowledgeId], preconditions: { agentsVersion: check.body.readVersions.agentsVersion, documents: [{ path: ".vibe/docs/fresh.md", version: 0 }] } },
    token: f.key,
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "precondition_failed");
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(knowledgeId) as any).n, 0);
});

test("duplicate rule content resolves only through explicit skip or anchor_existing (A5)", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  // Put an unanchored identical block into the workspace AGENTS.md.
  const agents = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  const edited = agents.body.content.replace("（暂无，可在此补充项目级规则。）", "（暂无，可在此补充项目级规则。）\n\n- inherited rule\n  detail");
  await f.call(`${ws}/documents/AGENTS.md`, { method: "PUT", body: { content: edited }, headers: { "if-match": String(agents.body.version) }, token: f.key });
  const version = await f.agentsVersion();

  const same = (await f.call(`/api/org/nodes/${f.nodeId}/knowledge`, { method: "POST", body: { kind: "rule", title: "Same", body: "- inherited rule\n  detail" } })).body.knowledge.id;
  const check = await f.call(`${ws}/knowledge/check`, { method: "POST", body: { knowledgeIds: [same] }, token: f.key });
  assert.equal(check.body.conflicts[0].type, "duplicate_rule_content");
  assert.equal(check.body.conflicts[0].resolution, "skip | anchor_existing");

  // Unresolved -> 409 zero write.
  const blocked = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [same], preconditions: { agentsVersion: version, documents: [] } }, token: f.key });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, "selection_conflict");

  // skip -> not imported, block untouched.
  const skipped = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [same], preconditions: { agentsVersion: version, documents: [] }, resolutions: [{ knowledgeId: same, action: "skip" }] }, token: f.key });
  assert.equal(skipped.status, 200);
  assert.deepEqual(skipped.body.imported, []);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(same) as any).n, 0);

  // anchor_existing -> anchor line inserted above the existing block, source recorded, content preserved.
  const anchored = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [same], preconditions: { agentsVersion: version, documents: [] }, resolutions: [{ knowledgeId: same, action: "anchor_existing" }] }, token: f.key });
  assert.equal(anchored.status, 200);
  assert.deepEqual(anchored.body.imported, [{ knowledgeId: same, status: "imported" }]);
  assert.equal(sourceOf(anchored.body, same).state, "current");
  const after = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  assert.ok(after.body.content.includes(`<!-- vibe-rule: ${same} -->\n- inherited rule`));
  assert.equal(after.body.content.split("inherited rule").length - 1, 2); // original anchored block + the re-anchored one

  // Two identical unanchored blocks (§3.4): only skip is allowed; anchor_existing is rejected with zero writes.
  const same2 = (await f.call(`/api/org/nodes/${f.nodeId}/knowledge`, { method: "POST", body: { kind: "rule", title: "Same 2", body: "- twin rule" } })).body.knowledge.id;
  const twinEdit = after.body.content.replace(`<!-- vibe-rule: ${same} -->\n- inherited rule\n  detail`, `<!-- vibe-rule: ${same} -->\n- inherited rule\n  detail\n\n- twin rule\n\n- twin rule`);
  await f.call(`${ws}/documents/AGENTS.md`, { method: "PUT", body: { content: twinEdit }, headers: { "if-match": String(after.body.version) }, token: f.key });
  const twinVersion = await f.agentsVersion();
  const twinCheck = await f.call(`${ws}/knowledge/check`, { method: "POST", body: { knowledgeIds: [same2] }, token: f.key });
  assert.equal(twinCheck.body.conflicts[0].type, "duplicate_rule_content");
  assert.equal(twinCheck.body.conflicts[0].resolution, "skip");
  const twinBlocked = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [same2], preconditions: { agentsVersion: twinVersion, documents: [] }, resolutions: [{ knowledgeId: same2, action: "anchor_existing" }] }, token: f.key });
  assert.equal(twinBlocked.status, 409);
  assert.equal(twinBlocked.body.error.code, "selection_conflict");
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(same2) as any).n, 0);
  const twinAfter = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  assert.equal(twinAfter.body.version, twinVersion); // zero writes
});

test("import is idempotent per workspace Key; unset or invalid position empties the scope", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const version = await f.agentsVersion();
  const first = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [f.freshRuleId], preconditions: { agentsVersion: version, documents: [] } }, headers: { "idempotency-key": "import-1" }, token: f.key });
  assert.equal(first.status, 200);
  const replay = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [f.freshRuleId], preconditions: { agentsVersion: version, documents: [] } }, headers: { "idempotency-key": "import-1" }, token: f.key });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.imported, first.body.imported);
  assert.equal((f.store.db.prepare("SELECT count(*) AS n FROM org_source WHERE knowledge_id=?").get(f.freshRuleId) as any).n, 1);
  const clash = await f.call(`${ws}/knowledge/import`, { method: "POST", body: { knowledgeIds: [], preconditions: { agentsVersion: version, documents: [] } }, headers: { "idempotency-key": "import-1" }, token: f.key });
  assert.equal(clash.status, 409);

  // Cross-workspace Key isolation and admin/organization parity.
  const other = await f.call("/api/workspaces", { method: "POST", body: { name: "Other", orgNodeId: f.nodeId } });
  assert.equal((await f.call(`${ws}/knowledge/check`, { method: "POST", body: { knowledgeIds: [f.freshRuleId] }, token: other.body.key })).status, 403);
  assert.equal((await f.call(`${ws}/sources`, { token: other.body.key })).status, 403);
  assert.equal((await f.call(`${ws}/sources`, { token: f.key })).status, 200);

  // Unset position (imported legacy workspace): scope is empty.
  const legacy = await f.call("/api/workspaces/import", { method: "POST", body: { name: "Legacy", type: "engineering-dev", files: [{ path: "AGENTS.md", content: "rules" }, { path: ".vibe/progress.md", content: "p" }] } });
  const legacyCheck = await f.call(`/api/workspaces/${legacy.body.workspace.id}/knowledge/check`, { method: "POST", body: { knowledgeIds: [f.freshRuleId] }, token: legacy.body.key });
  assert.equal(legacyCheck.status, 422);
  assert.equal(legacyCheck.body.error.code, "out_of_scope");
  assert.deepEqual((await f.call(`/api/workspaces/${legacy.body.workspace.id}/sources`, { token: legacy.body.key })).body.position, { orgNodeId: null, state: "unset" });

  // Invalid position: node removed underneath (deleted_at simulated directly).
  f.store.db.exec(`UPDATE org_node SET deleted_at='2026-12-05T00:05:00.000Z' WHERE id='${f.nodeId}'`);
  const invalid = await f.call(`${ws}/sources`, { token: f.key });
  assert.deepEqual(invalid.body.position, { orgNodeId: f.nodeId, state: "invalid" });
});

test("T5 source diff/update/detach and workspace position changes honor confirmations and preconditions", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const sources = (await f.call(`${ws}/sources`, { token: f.key })).body.sources;
  const docSource = sourceOf({ sources }, f.docId);
  const ruleSource = sourceOf({ sources }, f.ruleId);

  const diff = await f.call(`${ws}/sources/${docSource.id}/diff`, { token: f.key });
  assert.equal(diff.status, 200);
  assert.equal(diff.body.state, "current");
  assert.equal(diff.body.baseline.available, true);
  assert.equal(diff.body.baseline.text, "# Guide");
  assert.equal(diff.body.baseline.hash.length > 0, true);
  assert.equal(diff.body.org.available, true);
  assert.equal(diff.body.workspace.available, true);
  assert.equal(diff.body.org.text, "# Guide");
  assert.equal(diff.body.workspace.text, "# Guide");

  const changed = await f.call(`/api/org/knowledge/${f.docId}`, { method: "PATCH", body: { files: [{ path: "guide.md", content: "# Guide v2" }] }, headers: { "if-match": '"1"' } });
  assert.equal(changed.status, 200);
  const staleUpdate = await f.call(`${ws}/sources/${docSource.id}/update?confirm=overwrite_workspace_copy`, { method: "POST", body: { mode: "adopt_org", preconditions: { orgRevision: 1, orgHash: diff.body.org.hash, documents: diff.body.readVersions.documents } }, token: f.key });
  assert.equal(staleUpdate.status, 409);
  assert.equal(staleUpdate.body.error.code, "precondition_failed");

  const freshDiff = await f.call(`${ws}/sources/${docSource.id}/diff`, { token: f.key });
  const updated = await f.call(`${ws}/sources/${docSource.id}/update?confirm=overwrite_workspace_copy`, { method: "POST", body: { mode: "adopt_org", preconditions: { orgRevision: freshDiff.body.org.revision, orgHash: freshDiff.body.org.hash, documents: freshDiff.body.readVersions.documents } }, token: f.key });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.source.state, "current");
  assert.equal((await f.call(`${ws}/documents/.vibe/docs/guide.md`, { token: f.key })).body.content, "# Guide v2");

  // Skill adopt tracks the union of baseline/current organization files and removes deleted files.
  const skillChanged = await f.call(`/api/org/knowledge/${f.skillId}`, { method: "PATCH", body: { files: [{ path: "SKILL.md", content: "# Skill v2" }, { path: "reference.md", content: "reference" }, { path: "extra.md", content: "extra" }] }, headers: { "if-match": '"1"' } });
  assert.equal(skillChanged.status, 200);
  const skillDiff = await f.call(`${ws}/sources/${sourceOf({ sources: (await f.call(`${ws}/sources`, { token: f.key })).body.sources }, f.skillId).id}/diff`, { token: f.key });
  assert.ok(skillDiff.body.readVersions.documents.some((item: any) => item.path.endsWith("extra.md")));
  const skillSource = sourceOf({ sources: (await f.call(`${ws}/sources`, { token: f.key })).body.sources }, f.skillId);
  const skillKnowledgeV2 = await f.call(`/api/org/knowledge/${f.skillId}`);
  const skillUpdated = await f.call(`${ws}/sources/${skillSource.id}/update?confirm=overwrite_workspace_copy`, { method: "POST", body: { mode: "adopt_org", preconditions: { orgRevision: skillKnowledgeV2.body.knowledge.revision, orgHash: skillKnowledgeV2.body.knowledge.hash, documents: skillDiff.body.readVersions.documents } }, token: f.key });
  assert.equal(skillUpdated.status, 200, JSON.stringify(skillUpdated.body));
  assert.equal((await f.call(`${ws}/documents/.opencode/skill/demo/extra.md`, { token: f.key })).body.content, "extra");
  const skillRemoved = await f.call(`/api/org/knowledge/${f.skillId}`, { method: "PATCH", body: { files: [{ path: "SKILL.md", content: "# Skill v3" }, { path: "reference.md", content: "reference" }] }, headers: { "if-match": '"2"' } });
  assert.equal(skillRemoved.status, 200);
  const skillDiff2 = await f.call(`${ws}/sources/${skillSource.id}/diff`, { token: f.key });
  const skillKnowledgeV3 = await f.call(`/api/org/knowledge/${f.skillId}`);
  const skillUpdated2 = await f.call(`${ws}/sources/${skillSource.id}/update?confirm=overwrite_workspace_copy`, { method: "POST", body: { mode: "adopt_org", preconditions: { orgRevision: skillKnowledgeV3.body.knowledge.revision, orgHash: skillKnowledgeV3.body.knowledge.hash, documents: skillDiff2.body.readVersions.documents } }, token: f.key });
  assert.equal(skillUpdated2.status, 200, JSON.stringify(skillUpdated2.body));
  assert.equal((await f.call(`${ws}/documents/.opencode/skill/demo/extra.md`, { token: f.key })).body.content, null);

  // Missing rule anchors are a typed conflict and cause no workspace write.
  const ruleAgents = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  await f.call(`${ws}/documents/AGENTS.md`, { method: "PUT", body: { content: ruleAgents.body.content.replace(`<!-- vibe-rule: ${f.ruleId} -->\n`, "") }, headers: { "if-match": String(ruleAgents.body.version) }, token: f.key });
  const ruleChanged = await f.call(`/api/org/knowledge/${f.ruleId}`, { method: "PATCH", body: { body: "- inherited rule v2" }, headers: { "if-match": '"1"' } });
  assert.equal(ruleChanged.status, 200);
  const ruleDiff = await f.call(`${ws}/sources/${ruleSource.id}/diff`, { token: f.key });
  assert.equal(ruleDiff.body.workspace.available, false);
  assert.equal(Object.hasOwn(ruleDiff.body.workspace, "text"), true);
  const anchorLost = await f.call(`${ws}/sources/${ruleSource.id}/update?confirm=overwrite_workspace_copy`, { method: "POST", body: { mode: "adopt_org", preconditions: { orgRevision: ruleDiff.body.org.revision, orgHash: ruleDiff.body.org.hash, agentsVersion: ruleDiff.body.readVersions.agentsVersion, documents: [] } }, token: f.key });
  assert.equal(anchorLost.status, 409);
  assert.equal(anchorLost.body.error.code, "anchor_lost");
  assert.equal((await f.call(`${ws}/documents/AGENTS.md`, { token: f.key })).body.version, ruleAgents.body.version + 1);

  assert.equal((await f.call(`${ws}/sources/${ruleSource.id}/detach`, { method: "POST", token: f.key })).status, 403);
  assert.equal((await f.call(`${ws}/sources/${ruleSource.id}/detach?confirm=wrong`, { method: "POST" })).status, 400);
  const restored = await f.call(`${ws}/documents/AGENTS.md`, { method: "PUT", body: { content: ruleAgents.body.content }, headers: { "if-match": String(ruleAgents.body.version + 1) }, token: f.key });
  assert.equal(restored.status, 200);
  const detachKey = "t5-detach-replay";
  const detached = await f.call(`${ws}/sources/${ruleSource.id}/detach?confirm=detach_source`, { method: "POST", headers: { "idempotency-key": detachKey } });
  assert.equal(detached.status, 200);
  assert.equal(detached.body.source.state, "detached");
  const replayed = await f.call(`${ws}/sources/${ruleSource.id}/detach?confirm=detach_source`, { method: "POST", headers: { "idempotency-key": detachKey } });
  assert.deepEqual(replayed, detached);
  const agentsAfterDetach = (await f.call(`${ws}/documents/AGENTS.md`, { token: f.key })).body.content as string;
  assert.equal(agentsAfterDetach.includes(`<!-- vibe-rule: ${f.ruleId} -->`), false);
  assert.equal(agentsAfterDetach.includes("- inherited rule"), true);

  const newNode = (await f.call("/api/org/nodes", { method: "POST", body: { name: "Moved" } })).body.node.id as string;
  assert.equal((await f.call(`/api/workspaces/${f.workspaceId}`, { method: "PATCH", body: { orgNodeId: newNode }, token: f.key })).status, 403);
  const moved = await f.call(`/api/workspaces/${f.workspaceId}`, { method: "PATCH", body: { orgNodeId: newNode } });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.workspace.orgNodeId, newNode);
  const unset = await f.call(`/api/workspaces/${f.workspaceId}`, { method: "PATCH", body: { orgNodeId: null } });
  assert.equal(unset.status, 200);
  assert.equal(unset.body.workspace.orgNodeId, null);
  assert.equal((await f.call(`${ws}/sources`, { token: f.key })).body.position.state, "unset");
});

test("skill diff truncates large A/B/C text while retaining hashes", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const source = sourceOf({ sources: (await f.call(`${ws}/sources`, { token: f.key })).body.sources }, f.skillId);
  const baselineLarge = "b".repeat(700_000);
  const first = await f.call(`/api/org/knowledge/${f.skillId}`, { method: "PATCH", body: { files: [{ path: "SKILL.md", content: baselineLarge }, { path: "reference.md", content: baselineLarge }] }, headers: { "if-match": '"1"' } });
  assert.equal(first.status, 200);
  const firstDiff = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  const firstKnowledge = await f.call(`/api/org/knowledge/${f.skillId}`);
  const firstUpdate = await f.call(`${ws}/sources/${source.id}/update?confirm=overwrite_workspace_copy`, { method: "POST", body: { mode: "adopt_org", preconditions: { orgRevision: firstKnowledge.body.knowledge.revision, orgHash: firstKnowledge.body.knowledge.hash, documents: firstDiff.body.readVersions.documents } }, token: f.key });
  assert.equal(firstUpdate.status, 200, JSON.stringify(firstUpdate.body));
  const large = "x".repeat(900_000);
  const changed = await f.call(`/api/org/knowledge/${f.skillId}`, { method: "PATCH", body: { files: [{ path: "SKILL.md", content: large }, { path: "reference.md", content: large }] }, headers: { "if-match": '"2"' } });
  assert.equal(changed.status, 200);
  const diff = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  assert.equal(diff.status, 200);
  assert.ok(diff.body.files.some((file: any) => file.baseline.truncated === true && file.org.truncated === true && file.workspace.truncated === true));
  assert.ok(diff.body.files.every((file: any) => typeof file.baseline.hash === "string" && typeof file.org.hash === "string" && typeof file.workspace.hash === "string"));
  assert.equal(diff.body.files.some((file: any) => typeof file.workspace.text === "string"), false);
  assert.equal(diff.body.files.every((file: any) => Object.hasOwn(file.baseline, "text") && Object.hasOwn(file.baseline, "hash") && Object.hasOwn(file.baseline, "available") && Object.hasOwn(file.org, "text") && Object.hasOwn(file.org, "hash") && Object.hasOwn(file.org, "available") && Object.hasOwn(file.workspace, "text") && Object.hasOwn(file.workspace, "hash") && Object.hasOwn(file.workspace, "available")), true);
});

test("skill diff keeps text when the actual A/B/C text total is below 2 MiB", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const source = sourceOf({ sources: (await f.call(`${ws}/sources`, { token: f.key })).body.sources }, f.skillId);
  const content = "z".repeat(349_000);
  const changed = await f.call(`/api/org/knowledge/${f.skillId}`, { method: "PATCH", body: { files: [{ path: "SKILL.md", content }, { path: "reference.md", content }] }, headers: { "if-match": '"1"' } });
  assert.equal(changed.status, 200);
  const diff = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  assert.equal(diff.status, 200);
  assert.equal(diff.body.files.some((file: any) => file.baseline.truncated === true || file.org.truncated === true || file.workspace.truncated === true), false);
  assert.equal(diff.body.files.every((file: any) => typeof file.org.text === "string"), true);
});

test("skill diff applies the 2 MiB limit across all files", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const source = sourceOf({ sources: (await f.call(`${ws}/sources`, { token: f.key })).body.sources }, f.skillId);
  const content = "q".repeat(400_000);
  const first = await f.call(`/api/org/knowledge/${f.skillId}`, { method: "PATCH", body: { files: [{ path: "SKILL.md", content }, { path: "reference.md", content }] }, headers: { "if-match": '"1"' } });
  assert.equal(first.status, 200);
  const firstDiff = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  const knowledge = await f.call(`/api/org/knowledge/${f.skillId}`);
  const adopted = await f.call(`${ws}/sources/${source.id}/update?confirm=overwrite_workspace_copy`, { method: "POST", body: { mode: "adopt_org", preconditions: { orgRevision: knowledge.body.knowledge.revision, orgHash: knowledge.body.knowledge.hash, documents: firstDiff.body.readVersions.documents } }, token: f.key });
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
  const workspaceOnly = await f.call(`${ws}/documents/.opencode/skill/demo/workspace-only.md`, { method: "PUT", body: { content: "r".repeat(400_000) }, headers: { "if-match": "0" }, token: f.key });
  assert.equal(workspaceOnly.status, 200);
  const diff = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  assert.equal(diff.body.files.length, 3);
  assert.equal(diff.body.files.some((file: any) => file.path === "workspace-only.md"), true);
  assert.equal(diff.body.files.every((file: any) => file.baseline.truncated === true && file.org.truncated === true && file.workspace.truncated === true), true);
  assert.equal(diff.body.files.every((file: any) => Object.hasOwn(file.baseline, "text") && Object.hasOwn(file.org, "text") && Object.hasOwn(file.workspace, "text")), true);
});

test("detach returns anchor_lost and preserves the active source when its rule anchor is missing", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const source = sourceOf({ sources: (await f.call(`${ws}/sources`, { token: f.key })).body.sources }, f.ruleId);
  const agents = await f.call(`${ws}/documents/AGENTS.md`, { token: f.key });
  const removed = await f.call(`${ws}/documents/AGENTS.md`, { method: "PUT", body: { content: agents.body.content.replace(`<!-- vibe-rule: ${f.ruleId} -->\n`, "") }, headers: { "if-match": String(agents.body.version) }, token: f.key });
  assert.equal(removed.status, 200);
  const result = await f.call(`${ws}/sources/${source.id}/detach?confirm=detach_source`, { method: "POST" });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, "anchor_lost");
  const listed = await f.call(`${ws}/sources`, { token: f.key });
  assert.equal(sourceOf(listed.body, f.ruleId).state, "unlocatable");
});

test("doc diff truncates oversized actual text and reports missing workspace content", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const source = sourceOf({ sources: (await f.call(`${ws}/sources`, { token: f.key })).body.sources }, f.docId);
  const path = `${ws}/documents/.vibe/docs/guide.md`;
  const firstContent = "a".repeat(900_000);
  const first = await f.call(`/api/org/knowledge/${f.docId}`, { method: "PATCH", body: { files: [{ path: "guide.md", content: firstContent }] }, headers: { "if-match": '"1"' } });
  assert.equal(first.status, 200);
  const firstDiff = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  const firstKnowledge = await f.call(`/api/org/knowledge/${f.docId}`);
  const adopted = await f.call(`${ws}/sources/${source.id}/update?confirm=overwrite_workspace_copy`, { method: "POST", body: { mode: "adopt_org", preconditions: { orgRevision: firstKnowledge.body.knowledge.revision, orgHash: firstKnowledge.body.knowledge.hash, documents: firstDiff.body.readVersions.documents } }, token: f.key });
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
  const secondContent = "b".repeat(900_000);
  const second = await f.call(`/api/org/knowledge/${f.docId}`, { method: "PATCH", body: { files: [{ path: "guide.md", content: secondContent }] }, headers: { "if-match": '"2"' } });
  assert.equal(second.status, 200);
  const oversized = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  assert.equal(oversized.status, 200);
  assert.equal(oversized.body.baseline.truncated, true);
  assert.equal(oversized.body.org.truncated, true);
  assert.equal(oversized.body.workspace.truncated, true);
  assert.equal(Object.hasOwn(oversized.body.baseline, "text"), true);
  assert.equal(Object.hasOwn(oversized.body.org, "text"), true);
  assert.equal(Object.hasOwn(oversized.body.workspace, "text"), true);
  assert.equal(typeof oversized.body.baseline.hash, "string");
  assert.equal(typeof oversized.body.org.hash, "string");
  assert.equal(typeof oversized.body.workspace.hash, "string");

  const deleted = await f.call(path, { method: "DELETE", token: f.key, headers: { "if-match": "2" } });
  assert.equal(deleted.status, 200);
  const missing = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  assert.equal(missing.body.workspace.available, false);
  assert.equal(missing.body.workspace.text, null);
  assert.equal(Object.hasOwn(missing.body.workspace, "hash"), true);
});

test("diff reports organization blocks as unavailable after knowledge soft deletion", async (t) => {
  const f = await fixture(t);
  const ws = `/api/workspaces/${f.workspaceId}`;
  const source = sourceOf({ sources: (await f.call(`${ws}/sources`, { token: f.key })).body.sources }, f.docId);
  const deleted = await f.call(`/api/org/knowledge/${f.docId}?confirm=delete_org_knowledge`, { method: "DELETE" });
  assert.equal(deleted.status, 200);
  const diff = await f.call(`${ws}/sources/${source.id}/diff`, { token: f.key });
  assert.equal(diff.status, 200);
  assert.equal(diff.body.org.available, false);
  assert.equal(diff.body.org.text, null);
  assert.equal(diff.body.org.hash, null);
  assert.equal(diff.body.state, "source_deleted");
});

test("T7 full HTTP flow covers preview/create/feed/edit/diff/adopt/detach/import/audience/idempotency", async (t) => {
  const f = await fixture(t);
  const original = `/api/workspaces/${f.workspaceId}`;
  const preview = await f.call("/api/workspaces/preview", { method: "POST", body: { orgNodeId: f.nodeId, knowledgeIds: [f.freshRuleId, f.docId] } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.templatePaths.length, 7);
  assert.deepEqual(preview.body.readVersions.documents, []);
  assert.equal(preview.body.targets.some((target: any) => target.path === ".vibe/docs/guide.md"), true);
  assert.equal((await f.call("/api/workspaces")).body.workspaces.length, 1);

  const created = await f.call("/api/workspaces", { method: "POST", body: { name: "T7 flow", orgNodeId: f.nodeId, knowledgeIds: [f.freshRuleId, f.docId] } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const workspaceId = created.body.workspace.id as string;
  const key = created.body.key as string;
  const flow = `/api/workspaces/${workspaceId}`;
  const feed = (await f.call(`${flow}/changes?since=0&limit=500`, { token: key })).body.changes;
  assert.deepEqual(feed.slice(0, 7).map((change: any) => change.path).sort(), [
    ".vibe/docs/.gitkeep", ".vibe/framework/defects.md", ".vibe/lessons/README.md",
    ".vibe/progress.md", ".vibe/requirements/README.md", ".vibe/tasks/.gitkeep", "AGENTS.md",
  ]);
  assert.deepEqual(feed.slice(7).map((change: any) => change.path), [".vibe/docs/guide.md", "AGENTS.md"]);

  const doc = await f.call(`${flow}/documents/.vibe/docs/guide.md`, { token: key });
  const edited = await f.call(`${flow}/documents/.vibe/docs/guide.md`, { method: "PUT", body: { content: "# Local edit" }, headers: { "if-match": String(doc.body.version) }, token: key });
  assert.equal(edited.status, 200);
  const orgUpdate = await f.call(`/api/org/knowledge/${f.docId}`, { method: "PATCH", body: { files: [{ path: "guide.md", content: "# Organization v2" }] }, headers: { "if-match": '"1"' } });
  assert.equal(orgUpdate.status, 200);
  const sources = (await f.call(`${flow}/sources`, { token: key })).body.sources;
  const docSource = sourceOf({ sources }, f.docId);
  const ruleSource = sourceOf({ sources }, f.freshRuleId);
  const diff = await f.call(`${flow}/sources/${docSource.id}/diff`, { token: key });
  assert.equal(diff.status, 200);
  assert.equal(diff.body.state, "conflict");
  const adopted = await f.call(`${flow}/sources/${docSource.id}/update?confirm=overwrite_workspace_copy`, {
    method: "POST",
    body: { mode: "adopt_org", preconditions: { orgRevision: diff.body.org.revision, orgHash: diff.body.org.hash, documents: diff.body.readVersions.documents } },
    token: key,
  });
  assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
  assert.equal((await f.call(`${flow}/documents/.vibe/docs/guide.md`, { token: key })).body.content, "# Organization v2");
  const detached = await f.call(`${flow}/sources/${ruleSource.id}/detach?confirm=detach_source`, { method: "POST", headers: { "idempotency-key": "t7-detach" } });
  assert.equal(detached.status, 200);
  assert.equal((await f.call(`${flow}/documents/AGENTS.md`, { token: key })).body.content.includes("- fresh rule"), true);
  assert.equal((await f.call(`${flow}/documents/AGENTS.md`, { token: key })).body.content.includes(`<!-- vibe-rule: ${f.freshRuleId} -->`), false);

  const check = await f.call(`${original}/knowledge/check`, { method: "POST", body: { knowledgeIds: [f.freshRuleId] }, token: f.key });
  assert.equal(check.status, 200);
  const imported = await f.call(`${original}/knowledge/import`, { method: "POST", body: { knowledgeIds: [f.freshRuleId], preconditions: check.body.readVersions }, token: f.key });
  assert.equal(imported.status, 200);
  assert.equal(sourceOf(imported.body, f.freshRuleId).state, "current");
  assert.equal((await f.call(`${original}/sources`, { token: key })).status, 403);
  assert.equal((await f.call("/api/org/tree", { token: f.key })).status, 403);

  const idemBody = { name: "T7 idempotent create", orgNodeId: f.nodeId, knowledgeIds: [] };
  const firstCreate = await f.call("/api/workspaces", { method: "POST", body: idemBody, headers: { "idempotency-key": "t7-create" } });
  const replayCreate = await f.call("/api/workspaces", { method: "POST", body: idemBody, headers: { "idempotency-key": "t7-create" } });
  assert.equal(firstCreate.status, 201);
  assert.equal(replayCreate.status, 201);
  assert.equal(replayCreate.body.workspace.id, firstCreate.body.workspace.id);
  assert.equal(replayCreate.body.keyRetrievable, true);
  assert.equal(replayCreate.body.key, "");
  const importBody = { name: "T7 idempotent import", type: "engineering-dev", files: [{ path: "AGENTS.md", content: "rules" }, { path: ".vibe/progress.md", content: "progress" }] };
  const firstImport = await f.call("/api/workspaces/import", { method: "POST", body: importBody, headers: { "idempotency-key": "t7-import" } });
  const replayImport = await f.call("/api/workspaces/import", { method: "POST", body: importBody, headers: { "idempotency-key": "t7-import" } });
  assert.equal(firstImport.status, 201);
  assert.equal(replayImport.status, 201);
  assert.equal(replayImport.body.workspace.id, firstImport.body.workspace.id);
  assert.equal(replayImport.body.keyRetrievable, true);
  assert.equal(replayImport.body.key, "");
});
