import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const workbenchRoot = resolve(import.meta.dirname, "..");
const projectRoot = resolve(workbenchRoot, "..");
const copies = [
  ["workbench", workbenchRoot],
  ["plunging-claude", resolve(projectRoot, "plunging-claude")],
  ["plunging-opencode", resolve(projectRoot, "plunging-opencode")],
] as const;

// Host-specific files such as layout.ts and README.md are intentionally excluded.
const commonFiles = [
  "asset-change-feed.test.ts",
  "asset-change-feed.ts",
  "binding.test.ts",
  "binding.ts",
  "change-feed.test.ts",
  "change-feed.ts",
  "contracts-sync.test.ts",
  "limits.ts",
  "manifest.test.ts",
  "manifest.ts",
];

function readNormalized(root: string, file: string): string {
  return readFileSync(resolve(root, "shared", "team-contracts", file), "utf8").replace(/\r\n/g, "\n");
}

test("common shared-contract files stay byte-identical across vendored copies", (t) => {
  if (!copies.every(([, root]) => existsSync(resolve(root, "shared", "team-contracts")))) {
    t.skip("sibling contract copies are not present in this checkout");
    return;
  }
  for (const file of commonFiles) {
    const [baseName, baseRoot] = copies[0];
    const expected = readNormalized(baseRoot, file);
    for (const [name, root] of copies.slice(1)) {
      assert.equal(readNormalized(root, file), expected, `${name}/${file} drifted from ${baseName}/${file}`);
    }
  }
});
