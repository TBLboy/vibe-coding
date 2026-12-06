import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { openTeamDatabase } from "../server/store/sqlite.ts";
import { createTeamServer } from "../server/http/router.ts";

const ADMIN = "a".repeat(40);

test("organization read routes return stable tree, ancestor and scope views", async (t) => {
  const store = openTeamDatabase(":memory:");
  const server = createTeamServer(store, { adminToken: ADMIN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, token: string | null = ADMIN) => {
    const response = await fetch(base + path, { headers: token === null ? {} : { authorization: `Bearer ${token}` } });
    return { status: response.status, body: await response.json() as any };
  };
  store.db.exec(`
    INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES
      ('node_root',NULL,'Root','2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z'),
      ('node_child','node_root','Child','2026-12-05T00:00:01.000Z','2026-12-05T00:00:01.000Z'),
      ('node_other',NULL,'Other','2026-12-05T00:00:02.000Z','2026-12-05T00:00:02.000Z'),
      ('node_deleted',NULL,'Deleted','2026-12-05T00:00:03.000Z','2026-12-05T00:00:03.000Z');
    UPDATE org_node SET deleted_at='2026-12-05T00:00:04.000Z' WHERE id='node_deleted';
    INSERT INTO org_knowledge (id,node_id,kind,title,slug,file_name,content_hash,created_at,updated_at) VALUES
      ('kn_root','node_root','rule','Root rule',NULL,NULL,'h1','2026-12-05T00:00:10.000Z','2026-12-05T00:00:10.000Z'),
      ('kn_child','node_child','doc','Child doc',NULL,'child.md','h2','2026-12-05T00:00:11.000Z','2026-12-05T00:00:11.000Z'),
      ('kn_deleted','node_child','skill','Deleted skill','deleted',NULL,'h3','2026-12-05T00:00:12.000Z','2026-12-05T00:00:12.000Z');
    UPDATE org_knowledge SET deleted_at='2026-12-05T00:00:13.000Z' WHERE id='kn_deleted';
  `);
  assert.equal((await call("/api/org/tree")).status, 200);
  assert.deepEqual((await call("/api/org/tree")).body.nodes.map((node: any) => node.id), ["node_root", "node_child", "node_other"]);
  assert.deepEqual((await call("/api/org/nodes/node_child")).body.ancestorIds, ["node_root"]);
  const scope = await call("/api/org/scope?nodeId=node_child");
  assert.deepEqual(scope.body.nodes.map((node: any) => node.id), ["node_root", "node_child"]);
  assert.deepEqual(scope.body.knowledge, [
    { id: "kn_root", nodeId: "node_root", kind: "rule", title: "Root rule" },
    { id: "kn_child", nodeId: "node_child", kind: "doc", title: "Child doc", fileName: "child.md" },
  ]);
  assert.equal((await call("/api/org/nodes/missing")).status, 404);
  assert.equal((await call("/api/org/scope")).status, 422);
  assert.equal((await call("/api/org/scope?nodeId=missing")).status, 422);
  assert.equal((await call("/api/org/tree", null)).status, 401);
});
