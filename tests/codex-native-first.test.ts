import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the plugin limits host intervention to Workbench auto-sync and declares no MCP server", async () => {
  const manifest = JSON.parse(await readFile(join(root, "codex-plugin", ".codex-plugin", "plugin.json"), "utf8"));
  assert.equal(manifest.mcpServers, undefined);
  assert.equal(manifest.hooks, "./hooks/hooks.json");
  const entries = await readdir(join(root, "codex-plugin", "skills", "vibe-coding", "references"), { withFileTypes: true });
  assert.ok(!entries.some((entry) => entry.isFile() && entry.name.endsWith(".md")));
  assert.equal(entries.filter((entry) => entry.isDirectory()).length, 9);
  const skill = await readFile(join(root, "codex-plugin", "skills", "vibe-coding", "SKILL.md"), "utf8");
  assert.match(skill, /ordinary Codex work/i);
  assert.match(skill, /Do not preload every domain/);
  assert.match(skill, /plugin Hooks register session activity/);
  assert.match(skill, /per-project background sync daemon/);
  assert.match(skill, /native Codex sub-agent/);
  assert.match(skill, /must not call or delegate to another sub-agent/);
});

test("ordinary project read-only inspection does not require a Task or receipt", async () => {
  const operations = await readFile(join(root, "codex-plugin", "skills", "vibe-coding", "references", "codex-operations", "references", "operations.md"), "utf8");
  assert.match(operations, /project inspect/);
  assert.match(operations, /one Task at a time/);
  assert.match(operations, /Do not assume cross-process locking/);
  assert.match(operations, /task get/);
});
