import { copyFile, cp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pluginRoot = join(root, "codex-plugin");
const copiedRuntime = join(pluginRoot, "runtime");

// The Codex package carries a build-time copy of the existing core. The source
// of truth remains runtime/core and runtime/codex; the plugin does not fork it.
await rm(copiedRuntime, { recursive: true, force: true });
await mkdir(copiedRuntime, { recursive: true });
await cp(join(root, "runtime", "core"), join(copiedRuntime, "core"), { recursive: true });
await cp(join(root, "runtime", "codex"), join(copiedRuntime, "codex"), { recursive: true });
await mkdir(join(copiedRuntime, "codex", "templates"), { recursive: true });
await copyFile(
  join(root, "shared", "team-contracts", "templates", "engineering-dev.json"),
  join(copiedRuntime, "codex", "templates", "engineering-dev.json"),
);
await mkdir(join(pluginRoot, "shared", "team-contracts"), { recursive: true });
await copyFile(
  join(root, "shared", "team-contracts", "limits.ts"),
  join(pluginRoot, "shared", "team-contracts", "limits.ts"),
);

const manifest = JSON.parse(await readFile(join(pluginRoot, ".codex-plugin", "plugin.json"), "utf8"));
const skill = await readFile(join(pluginRoot, "skills", "vibe-coding", "SKILL.md"), "utf8");
const cli = await readFile(join(copiedRuntime, "codex", "cli.ts"), "utf8");
if (manifest.version !== "0.1.0" || !skill.includes("name: vibe-coding") || !cli.includes('const VERSION = "0.1.0"')) {
  throw new Error("Codex plugin version is inconsistent across manifest, Skill and CLI");
}

process.stdout.write(JSON.stringify({ ok: true, pluginRoot, version: manifest.version, coreCopied: true }) + "\n");
