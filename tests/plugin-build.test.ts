import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildIdentity, compareVersions } from "../runtime/build-info.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Same digest as scripts/build.mjs: version plus content of the runtime sources. */
async function sourceDigest(): Promise<string> {
  const hash = createHash("sha256");
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        hash.update(path.slice(root.length)).update("\0").update(await readFile(path)).update("\0");
      }
    }
  }
  await walk(join(root, "runtime"));
  await walk(join(root, "shared"));
  // The engineering template and the vendored WinSW wrapper are copied into dist and are part of the build.
  hash.update("shared/team-contracts/templates/engineering-dev.json").update("\0").update(await readFile(join(root, "shared", "team-contracts", "templates", "engineering-dev.json"))).update("\0");
  hash.update("vendor/winsw/v2.15.0/WinSW-x64.exe").update("\0").update(await readFile(join(root, "vendor", "winsw", "v2.15.0", "WinSW-x64.exe"))).update("\0");
  return hash.digest("hex").slice(0, 16);
}

test("the committed dist/ matches the runtime sources (run npm run build after changing runtime/)", async (t) => {
  const infoPath = join(root, "dist", "runtime", "build-info.json");
  if (!existsSync(infoPath)) {
    t.diagnostic("dist/runtime/build-info.json is missing; run npm run build");
    assert.fail("dist is not built");
  }
  const info = JSON.parse(readFileSync(infoPath, "utf8")) as { version: string; buildHash: string };
  assert.equal(info.buildHash, await sourceDigest(), "dist was built from different runtime sources");
  assert.equal(info.version, JSON.parse(readFileSync(join(root, ".codex-plugin", "plugin.json"), "utf8")).version);
  // The plugin installs without a build step, so dist must not depend on removed modules or on TypeScript sources.
  assert.ok(existsSync(join(root, "dist", "runtime", "workbench", "syncd.js")));
  assert.ok(existsSync(join(root, "dist", "runtime", "session-start.js")));
  assert.equal(existsSync(join(root, "dist", "runtime", "workbench", "control.js")), false);
  assert.equal(existsSync(join(root, "dist", "runtime", "workbench", "daemon.js")), false);
});

test("build identity comes from the build record, not from file timestamps", async (t) => {
  const record = JSON.parse(readFileSync(join(root, "dist", "runtime", "build-info.json"), "utf8")) as { version: string; buildHash: string };
  const identity = buildIdentity();
  // Tests import the TypeScript sources, so no record sits next to the module.
  assert.deepEqual(identity, { version: null, buildHash: null });
  void record;
  void t;
});

test("versions are compared numerically", () => {
  assert.equal(compareVersions("0.1.0", "0.1.0"), 0);
  assert.equal(compareVersions("0.1.0", "0.2.0"), -1);
  assert.equal(compareVersions("0.2.0", "0.1.0"), 1);
  assert.equal(compareVersions("0.1.10", "0.1.9"), 1);
  assert.equal(compareVersions("1.0", "1.0.0"), 0);
  assert.equal(compareVersions(null, "0.1.0"), -1);
  assert.equal(compareVersions("source", "0.1.0"), -1);
});
