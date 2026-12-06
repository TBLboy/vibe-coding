import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from "../server/store/schema.ts";
import { applyMigrations } from "../server/store/sqlite.ts";

test("schema v7 upgrades a v6 database additively", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON; CREATE TABLE schema_meta (id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL); INSERT INTO schema_meta VALUES (1,0);");
    for (const migration of MIGRATIONS) {
      if (migration.version > 6) break;
      migration.apply(db);
      db.prepare("UPDATE schema_meta SET version=? WHERE id=1").run(migration.version);
    }
    db.exec("INSERT INTO org VALUES ('single','single','2026-12-05T00:00:00.000Z'); INSERT INTO workspace (id,org_id,name,slug,created_by,created_at,type) VALUES ('ws1','single','W','ws1','admin','2026-12-05T00:00:00.000Z','engineering-dev'); INSERT INTO workspace_seq VALUES ('ws1',1); INSERT INTO workspace_key (workspace_id,secret_hash,secret,created_at) VALUES ('ws1','key-hash','secret','2026-12-05T00:00:00.000Z'); INSERT INTO document (id,workspace_id,path,version,content_hash,updated_at,deleted_at) VALUES ('doc1','ws1','AGENTS.md',1,'hash','2026-12-05T00:00:00.000Z',NULL); INSERT INTO document_version (document_id,version,content,content_hash,created_at) VALUES ('doc1',1,'legacy','hash','2026-12-05T00:00:00.000Z'); INSERT INTO change (workspace_id,seq,path,op,version,created_at) VALUES ('ws1',1,'AGENTS.md','upsert',1,'2026-12-05T00:00:00.000Z');");
    applyMigrations(db);
    assert.equal(CURRENT_SCHEMA_VERSION, 7);
    assert.equal((db.prepare("SELECT version FROM schema_meta WHERE id=1").get() as { version: number }).version, 7);
    assert.equal((db.prepare("SELECT content_hash FROM document WHERE id='doc1'").get() as { content_hash: string }).content_hash, "hash");
    assert.equal((db.prepare("SELECT content FROM document_version WHERE document_id='doc1' AND version=1").get() as { content: string }).content, "legacy");
    assert.equal((db.prepare("SELECT count(*) AS n FROM change WHERE workspace_id='ws1'").get() as { n: number }).n, 1);
    assert.equal((db.prepare("SELECT secret FROM workspace_key WHERE workspace_id='ws1'").get() as { secret: string }).secret, "secret");
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((row) => row.name);
    for (const table of ["org_node", "org_knowledge", "org_knowledge_file", "org_source", "org_source_file", "admin_request"]) assert.ok(tables.includes(table), table);
    const columns = (db.prepare("PRAGMA table_info(workspace)").all() as { name: string }[]).map((row) => row.name);
    assert.ok(columns.includes("org_node_id"));
  } finally { db.close(); }
});
