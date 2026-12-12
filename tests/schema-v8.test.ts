import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from "../server/store/schema.ts";
import { applyMigrations, openTeamDatabase } from "../server/store/sqlite.ts";
import { createWorkspace } from "../server/domain/workspace.ts";
import { DEFAULT_ASSET_QUOTA_BYTES } from "../shared/team-contracts/limits.ts";

const NOW = Date.parse("2026-12-12T00:00:00.000Z");

function createV7(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL); INSERT INTO schema_meta VALUES (1,0);");
  for (const migration of MIGRATIONS) {
    if (migration.version > 7) break;
    migration.apply(db);
    db.prepare("UPDATE schema_meta SET version=? WHERE id=1").run(migration.version);
  }
  db.exec(`
    INSERT INTO org VALUES ('single','single','2026-12-12T00:00:00.000Z');
    INSERT INTO workspace (id,org_id,name,slug,created_by,created_at,type) VALUES ('ws1','single','W','ws1','admin','2026-12-12T00:00:00.000Z','engineering-dev');
    INSERT INTO workspace_seq VALUES ('ws1',3);
    INSERT INTO workspace_key (workspace_id,secret_hash,secret,created_at) VALUES ('ws1','key-hash','secret','2026-12-12T00:00:00.000Z');
    INSERT INTO document (id,workspace_id,path,version,content_hash,updated_at,deleted_at) VALUES ('doc1','ws1','AGENTS.md',2,'hash','2026-12-12T00:00:00.000Z',NULL);
    INSERT INTO document_version (document_id,version,content,content_hash,created_at) VALUES ('doc1',2,'legacy','hash','2026-12-12T00:00:00.000Z');
    INSERT INTO change (workspace_id,seq,path,op,version,created_at) VALUES ('ws1',3,'AGENTS.md','upsert',2,'2026-12-12T00:00:00.000Z');
  `);
  return db;
}

test("schema v8 upgrades v7 additively and backfills asset sequence", () => {
  const db = createV7();
  try {
    applyMigrations(db);
    assert.equal(CURRENT_SCHEMA_VERSION, 8);
    assert.equal((db.prepare("SELECT version FROM schema_meta WHERE id=1").get() as { version: number }).version, 8);
    assert.equal((db.prepare("SELECT content_hash FROM document WHERE id='doc1'").get() as { content_hash: string }).content_hash, "hash");
    assert.equal((db.prepare("SELECT content FROM document_version WHERE document_id='doc1' AND version=2").get() as { content: string }).content, "legacy");
    assert.equal((db.prepare("SELECT count(*) AS n FROM change WHERE workspace_id='ws1'").get() as { n: number }).n, 1);
    assert.equal((db.prepare("SELECT seq FROM workspace_seq WHERE workspace_id='ws1'").get() as { seq: number }).seq, 3);
    assert.equal((db.prepare("SELECT seq FROM workspace_asset_seq WHERE workspace_id='ws1'").get() as { seq: number }).seq, 0);
    assert.equal((db.prepare("SELECT asset_quota_bytes FROM workspace WHERE id='ws1'").get() as { asset_quota_bytes: number }).asset_quota_bytes, 10_000_000_000);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((row) => row.name);
    for (const table of ["asset_blob", "asset", "asset_version", "asset_change", "workspace_asset_seq"]) assert.ok(tables.includes(table), table);
    for (const table of ["asset_blob", "asset", "asset_version", "asset_change"]) {
      assert.equal((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n, 0, table);
    }
  } finally { db.close(); }
});

test("schema v8 migration rolls back when a table already exists", () => {
  const db = createV7();
  try {
    db.exec("CREATE TABLE asset (x)");
    assert.throws(() => applyMigrations(db), /asset/);
    assert.equal((db.prepare("SELECT version FROM schema_meta WHERE id=1").get() as { version: number }).version, 7);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((row) => row.name);
    assert.ok(tables.includes("asset"));
    assert.equal(tables.includes("asset_blob"), false);
  } finally { db.close(); }
});

test("current code refuses a schema newer than v8", () => {
  const db = createV7();
  try {
    db.exec("UPDATE schema_meta SET version=9");
    assert.throws(() => applyMigrations(db), /unsupported schema version: 9/);
  } finally { db.close(); }
});

test("createWorkspace writes the requested asset quota and its asset sequence row", () => {
  const store = openTeamDatabase(":memory:");
  try {
    store.db.exec("INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES ('node_seed',NULL,'Seed','2026-12-12T00:00:00.000Z','2026-12-12T00:00:00.000Z')");
    const custom = createWorkspace(store, { name: "Custom", orgNodeId: "node_seed" }, NOW, false, 1234);
    const customRow = store.db.prepare("SELECT asset_quota_bytes FROM workspace WHERE id=?").get(custom.workspace.id) as { asset_quota_bytes: number };
    assert.equal(customRow.asset_quota_bytes, 1234);
    assert.equal((store.db.prepare("SELECT seq FROM workspace_asset_seq WHERE workspace_id=?").get(custom.workspace.id) as { seq: number }).seq, 0);
    const standard = createWorkspace(store, { name: "Standard", orgNodeId: "node_seed" }, NOW);
    assert.equal((store.db.prepare("SELECT asset_quota_bytes FROM workspace WHERE id=?").get(standard.workspace.id) as { asset_quota_bytes: number }).asset_quota_bytes, DEFAULT_ASSET_QUOTA_BYTES);
    assert.throws(() => createWorkspace(store, { name: "Bad", orgNodeId: "node_seed" }, NOW, false, 0), /invalid asset quota/);
  } finally { store.close(); }
});
