import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const manifest = JSON.parse(await readFile(join(root, ".codex-plugin", "plugin.json"), "utf8"));
const skill = await readFile(join(root, "skills", "vibe-coding", "SKILL.md"), "utf8");
const cli = await readFile(join(root, "runtime", "cli.ts"), "utf8");
if (!skill.includes("name: vibe-coding") || !cli.includes(`const VERSION = "${manifest.version}"`)) {
  throw new Error("Codex plugin version is inconsistent");
}
// Compile the actual import graph only. The installed package is self-contained
// and contains no TypeScript source, extra host adapter, or npm dependency.
await rm(dist, { recursive: true, force: true });
execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(root, "tsconfig.codex.build.json")], { cwd: root, stdio: "inherit" });
await mkdir(join(dist, "runtime", "templates"), { recursive: true });
await copyFile(join(root, "shared", "team-contracts", "templates", "engineering-dev.json"), join(dist, "runtime", "templates", "engineering-dev.json"));
await writeFile(join(dist, "package.json"), '{"type":"module"}\n');
const version = JSON.parse(execFileSync(process.execPath, [join(root, "scripts", "vibe.mjs"), "--version"], { encoding: "utf8" }));
if (version.version !== manifest.version) throw new Error("Compiled CLI version mismatch");
process.stdout.write(JSON.stringify({ ok: true, pluginRoot: root, version: manifest.version, compiledJavaScript: true }) + "\n");