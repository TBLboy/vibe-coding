import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("Codex package manifests, Skill routing and version stay consistent", async () => {
  const marketplace = JSON.parse(await readFile(join(root, ".agents", "plugins", "marketplace.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(root, "codex-plugin", ".codex-plugin", "plugin.json"), "utf8"));
  const skill = await readFile(join(root, "codex-plugin", "skills", "vibe-coding", "SKILL.md"), "utf8");
  const cli = await readFile(join(root, "runtime", "codex", "cli.ts"), "utf8");

  assert.equal(marketplace.name, "vibe-coding-local");
  assert.equal(marketplace.plugins[0].name, "vibe-coding");
  assert.equal(marketplace.plugins[0].source.path, "./codex-plugin");
  assert.equal(manifest.name, "vibe-coding");
  assert.equal(manifest.version, "0.1.0");
  assert.match(skill, /^---\nname: vibe-coding/m);
  assert.match(cli, /const VERSION = "0\.1\.0"/);
  assert.ok(!skill.includes(".vibe/v3/"));
  assert.ok(!skill.includes("operationId"));
  assert.ok(!cli.includes("operationId"));
  assert.ok(!skill.includes("<skill-dir>/scripts/vibe.mjs"));
  assert.match(skill, /<plugin-root>\/scripts\/vibe\.mjs/);
});

test("Codex package has one route Skill and on-demand references only", async () => {
  const skill = await readFile(join(root, "codex-plugin", "skills", "vibe-coding", "SKILL.md"), "utf8");
  assert.match(skill, /Read only the reference documents needed/);
  assert.match(skill, /Never preload every reference/);
  assert.match(skill, /Native First/);
  assert.ok(!skill.includes("preload all methods"));
});

test("Reviewer prompt requires task and evidence digest binding", async () => {
  const prompt = await readFile(join(root, "codex-plugin", "skills", "vibe-coding", "references", "reviewer-prompt.md"), "utf8");
  assert.match(prompt, /reviewedTaskDigest/);
  assert.match(prompt, /reviewedEvidenceDigest/);
  assert.match(prompt, /Do not edit files/);
  assert.match(prompt, /Do not call or delegate to another sub-agent/);
  assert.match(prompt, /exactly one JSON object/);
});
