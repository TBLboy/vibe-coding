import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the plugin declares no hooks, MCP server or background service", async () => {
  const manifest = JSON.parse(await readFile(join(root, "codex-plugin", ".codex-plugin", "plugin.json"), "utf8"));
  assert.equal(manifest.mcpServers, undefined);
  assert.equal(manifest.hooks, undefined);
  const skillFiles = await readdir(join(root, "codex-plugin", "skills", "vibe-coding", "references"));
  assert.equal(skillFiles.filter((name) => name.endsWith(".md")).length, 7);
  const skill = await readFile(join(root, "codex-plugin", "skills", "vibe-coding", "SKILL.md"), "utf8");
  assert.match(skill, /ordinary Codex work/i);
  assert.match(skill, /Never preload every reference/);
  assert.match(skill, /native Codex sub-agent/);
  assert.match(skill, /must not call or delegate to another sub-agent/);
});

test("ordinary project read-only inspection does not require a Task or receipt", async () => {
  const operations = await readFile(join(root, "codex-plugin", "skills", "vibe-coding", "references", "codex-operations.md"), "utf8");
  assert.match(operations, /project inspect/);
  assert.match(operations, /one Task at a time/);
  assert.match(operations, /Do not assume cross-process locking/);
  assert.match(operations, /task get/);
});
