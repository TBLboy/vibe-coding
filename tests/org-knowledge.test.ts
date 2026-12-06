import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { hashContent } from "../shared/team-contracts/manifest.ts";
import { openTeamDatabase } from "../server/store/sqlite.ts";
import { createTeamServer } from "../server/http/router.ts";

const ADMIN = "a".repeat(40);

test("admin can manage organization nodes and knowledge with revision/confirmation guards", async (t) => {
  const store = openTeamDatabase(":memory:");
  const server = createTeamServer(store, { adminToken: ADMIN, now: () => 1_765_000_000_000 });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const response = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${ADMIN}`, ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const root = await call("/api/org/nodes", { method: "POST", body: { name: "Root" }, headers: { "idempotency-key": "node-create" } });
  assert.equal(root.status, 201);
  assert.equal((await call("/api/org/nodes", { method: "POST", body: { name: "Root" }, headers: { "idempotency-key": "node-create" } })).body.node.id, root.body.node.id);
  const keyConflict = await call("/api/org/nodes", { method: "POST", body: { name: "Other" }, headers: { "idempotency-key": "node-create" } });
  assert.equal(keyConflict.status, 409);
  const nodeId = root.body.node.id;
  const workspace = await call("/api/workspaces", { method: "POST", body: { name: "Key audience", orgNodeId: nodeId } });
  assert.equal((await fetch(`${base}/api/org/tree`, { headers: { authorization: `Bearer ${workspace.body.key}` } })).status, 403);
  const child = await call("/api/org/nodes", { method: "POST", body: { parentId: nodeId, name: "Child" } });
  assert.equal(child.status, 201);
  assert.equal((await call("/api/org/nodes", { method: "POST", body: { parentId: "missing", name: "Orphan" } })).body.error.code, "out_of_scope");
  const knowledge = await call(`/api/org/nodes/${nodeId}/knowledge`, { method: "POST", body: { kind: "rule", title: "Rule", body: "- rule text\n  detail" } });
  assert.equal(knowledge.status, 201);
  assert.equal(knowledge.body.knowledge.revision, 1);
  assert.deepEqual(knowledge.body.files.map((file: any) => file.path), ["rule"]);
  assert.equal("content" in knowledge.body.files[0], false);
  const knowledgeId = knowledge.body.knowledge.id;
  const fetched = await call(`/api/org/knowledge/${knowledgeId}`);
  assert.equal(fetched.body.files[0].content, "- rule text\n  detail");
  const stale = await call(`/api/org/knowledge/${knowledgeId}`, { method: "PATCH", body: { body: "- changed" }, headers: { "if-match": '"2"' } });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "precondition_failed");
  const updated = await call(`/api/org/knowledge/${knowledgeId}`, { method: "PATCH", body: { body: "- changed" }, headers: { "if-match": '"1"' } });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.knowledge.revision, 2);
  assert.equal((await call(`/api/org/knowledge/${knowledgeId}?confirm=no`, { method: "DELETE" })).body.error.code, "confirmation_required");
  assert.equal((await call(`/api/org/knowledge/${knowledgeId}?confirm=delete_org_knowledge`, { method: "DELETE" })).status, 200);
  assert.equal((await call(`/api/org/knowledge/${knowledgeId}`)).status, 404);
  const doc = await call(`/api/org/nodes/${nodeId}/knowledge`, { method: "POST", body: { kind: "doc", title: "Guide", fileName: "guide.md", files: [{ path: "guide.md", content: "# Guide" }] } });
  assert.equal(doc.status, 201);
  assert.equal(doc.body.knowledge.hash, doc.body.files[0].hash);
  const skill = await call(`/api/org/nodes/${nodeId}/knowledge`, { method: "POST", body: { kind: "skill", title: "Skill", slug: "demo-skill", files: [{ path: "SKILL.md", content: "# Skill" }, { path: "ref.md", content: "reference" }] } });
  assert.equal(skill.status, 201);
  assert.equal(skill.body.knowledge.hash, hashContent(JSON.stringify([["SKILL.md", hashContent("# Skill")], ["ref.md", hashContent("reference")]])));
  assert.equal((await call(`/api/org/nodes/${nodeId}/knowledge`, { method: "POST", body: { kind: "skill", title: "Bad", slug: "../unsafe", files: [{ path: "SKILL.md", content: "x" }] } })).status, 422);
  const largeRule = await call(`/api/org/nodes/${nodeId}/knowledge`, { method: "POST", body: { kind: "rule", title: "Large", body: `- ${"x".repeat(64 * 1024)}` } });
  assert.equal(largeRule.status, 422);
  assert.equal(largeRule.body.error.code, "rule_too_large");
  assert.equal((await call(`/api/org/nodes/${nodeId}`, { method: "PATCH", body: { name: "Renamed" } })).body.node.name, "Renamed");
});
