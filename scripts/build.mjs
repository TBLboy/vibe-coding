import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");

// The plugin version lives in three places; a mismatch means one of them was forgotten.
const manifest = JSON.parse(await readFile(join(root, ".codex-plugin", "plugin.json"), "utf8"));
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const cli = await readFile(join(root, "runtime", "cli.ts"), "utf8");
if (pkg.version !== manifest.version || !cli.includes(`const VERSION = "${manifest.version}"`)) {
  throw new Error("Plugin version is inconsistent between .codex-plugin/plugin.json, package.json and runtime/cli.ts");
}

// Compile the actual import graph only. The installed plugin is self-contained:
// compiled JavaScript, no TypeScript source and no npm dependency.
await rm(dist, { recursive: true, force: true });
execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(root, "tsconfig.plugin.build.json")], { cwd: root, stdio: "inherit" });
await mkdir(join(dist, "runtime", "templates"), { recursive: true });
await copyFile(join(root, "shared", "team-contracts", "templates", "engineering-dev.json"), join(dist, "runtime", "templates", "engineering-dev.json"));
// WinSW is vendored at a fixed version so Windows service installation is self-contained.
const winSwSource = join(root, "vendor", "winsw", "v2.15.0", "WinSW-x64.exe");
const winSwDestination = join(dist, "runtime", "workbench", "VibeCodingCodexSyncd.exe");
await copyFile(winSwSource, winSwDestination);
await writeFile(join(dist, "package.json"), '{"type":"module"}\n');

// Build identity: the version plus a content hash of the runtime sources. Two copies of
// one build share it, so the sync service can be compared by version instead of by file mtime.
async function sourceDigest() {
  const hash = createHash("sha256");
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        hash.update(relative(root, path)).update("\0").update(await readFile(path)).update("\0");
      }
    }
  }
  await walk(join(root, "runtime"));
  await walk(join(root, "shared"));
  // The engineering template is copied into dist/ and read at run time; it is part of the build.
  hash.update("shared/team-contracts/templates/engineering-dev.json").update("\0").update(await readFile(join(root, "shared", "team-contracts", "templates", "engineering-dev.json"))).update("\0");
  hash.update("vendor/winsw/v2.15.0/WinSW-x64.exe").update("\0").update(await readFile(join(root, "vendor", "winsw", "v2.15.0", "WinSW-x64.exe"))).update("\0");
  return hash.digest("hex").slice(0, 16);
}
const buildHash = await sourceDigest();
await writeFile(join(dist, "runtime", "build-info.json"), `${JSON.stringify({ version: manifest.version, buildHash })}\n`);

const version = JSON.parse(execFileSync(process.execPath, [join(root, "scripts", "vibe.mjs"), "--version"], { encoding: "utf8" }));
if (version.version !== manifest.version) throw new Error("Compiled CLI version mismatch");
process.stdout.write(JSON.stringify({ ok: true, pluginRoot: root, version: manifest.version, buildHash, compiledJavaScript: true }) + "\n");
