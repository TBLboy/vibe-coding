import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pluginRoot = join(root, "codex-plugin");
const manifest = JSON.parse(await readFile(join(pluginRoot, ".codex-plugin", "plugin.json"), "utf8"));
const skill = await readFile(join(pluginRoot, "skills", "vibe-coding", "SKILL.md"), "utf8");
const cli = await readFile(join(root, "runtime", "codex", "cli.ts"), "utf8");
if (!skill.includes("name: vibe-coding") || !cli.includes(`const VERSION = "${manifest.version}"`)) {
  throw new Error("Codex plugin version is inconsistent");
}
// Compile the actual import graph only. No OpenCode runtime, TS loader or npm
// dependencies are needed in the installed package.
const dist = join(pluginRoot, "dist");
await rm(dist, { recursive: true, force: true });
await rm(join(pluginRoot, "runtime"), { recursive: true, force: true });
await rm(join(pluginRoot, "shared"), { recursive: true, force: true });
await rm(join(pluginRoot, "hooks"), { recursive: true, force: true });
execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(root, "tsconfig.codex.build.json")], { cwd: root, stdio: "inherit" });
await mkdir(join(dist, "runtime", "codex", "templates"), { recursive: true });
await copyFile(join(root, "shared", "team-contracts", "templates", "engineering-dev.json"), join(dist, "runtime", "codex", "templates", "engineering-dev.json"));
await writeFile(join(dist, "package.json"), '{"type":"module"}\n');
await writeFile(join(pluginRoot, "scripts", "vibe.mjs"), '#!/usr/bin/env node\nimport { main } from "../dist/runtime/codex/cli.js";\nprocess.exitCode = await main(process.argv.slice(2));\n');
const version = JSON.parse(execFileSync(process.execPath, [join(pluginRoot, "scripts", "vibe.mjs"), "--version"], { encoding: "utf8" }));
if (version.version !== manifest.version) throw new Error("Compiled CLI version mismatch");
process.stdout.write(JSON.stringify({ ok: true, pluginRoot, version: manifest.version, compiledJavaScript: true }) + "\n");

