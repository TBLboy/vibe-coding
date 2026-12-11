import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { VibeCliError } from "../runtime/errors.ts";
import { checkRequirementsIndex, evaluateRequirementsIndex } from "../runtime/project.ts";

const HEADER = "| ID | 标题 | 状态 | 版本 | Task |\n|---|---|---|---|---|\n";

async function fixture(t: { after: (fn: () => unknown) => unknown }) {
  const root = await mkdtemp(join(tmpdir(), "vibe-check-index-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, ".vibe", "requirements");
  await mkdir(dir, { recursive: true });
  return { root, dir };
}

test("a matching index and document set is consistent", () => {
  const report = evaluateRequirementsIndex(`${HEADER}| points-core | 积分发放与兑换 | active | 1.0 | — |\n`, ["points-core"]);
  assert.equal(report.consistent, true);
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.rows, ["points-core"]);
  // An empty project is consistent too.
  assert.equal(evaluateRequirementsIndex("# 需求索引\n", []).consistent, true);
});

test("each kind of inconsistency is reported with its id", () => {
  const split = `${HEADER}| a | 标题 | active | 1.0 | — |\n\n| b | 标题 | active | 1.0 | — |\n`;
  assert.deepEqual(evaluateRequirementsIndex(split, ["a", "b"]).issues.map(issue => issue.kind), ["broken_table"]);

  const report = evaluateRequirementsIndex(`${HEADER}| a | 标题 | active | 1.0 | — |\n| a | 标题 | active | 1.0 | — |\n| ghost | 标题 | active | 1.0 | — |\n`, ["a", "missing"]);
  assert.deepEqual(report.issues, [
    { kind: "duplicate_id", id: "a", detail: "Index has more than one row for a" },
    { kind: "missing_row", id: "missing", detail: ".vibe/requirements/missing.md has no index row" },
    { kind: "orphan_row", id: "ghost", detail: "Index row ghost has no .vibe/requirements/ghost.md" },
  ]);

  assert.deepEqual(evaluateRequirementsIndex(null, ["a"]).issues, [{ kind: "missing_index", detail: ".vibe/requirements/README.md is missing" }]);
  assert.equal(evaluateRequirementsIndex("| a | 标题 |\n|---|---|\n|   | 标题 | active |\n", ["a"]).issues[0]!.kind, "broken_table");
});

test("checkRequirementsIndex reads the real files and fails with INDEX_INCONSISTENT", async (t) => {
  const { root, dir } = await fixture(t);
  await writeFile(join(root, ".vibe", "progress.md"), "# 进度\n");
  await writeFile(join(dir, "points-core.md"), "# points-core\n");
  await writeFile(join(dir, "points-expiry.md"), "# points-expiry\n");
  await writeFile(join(dir, "README.md"), "# 需求索引\n\n" + HEADER + "| points-core | 积分发放与兑换 | active | 1.0 | — |\n\n| points-expiry | 积分过期 | draft | 1.0 | — |\n");

  // A subdirectory of the project resolves to the same memory root.
  const consistent = await checkRequirementsIndex(root).then(() => null, (error: VibeCliError) => error);
  assert.ok(consistent instanceof VibeCliError);
  assert.equal(consistent.code, "INDEX_INCONSISTENT");
  assert.equal(consistent.exitCode, 2);
  assert.deepEqual(
    (consistent.details as { issues: Array<{ kind: string }> }).issues.map(issue => issue.kind).sort(),
    ["broken_table"],
  );

  await writeFile(join(dir, "README.md"), "# 需求索引\n\n" + HEADER + "| points-core | 积分发放与兑换 | active | 1.0 | — |\n| points-expiry | 积分过期 | draft | 1.0 | — |\n");
  const report = await checkRequirementsIndex(join(root, "sub", ".."));
  assert.equal(report.consistent, true);
  assert.equal(report.memoryRoot, await import("node:fs/promises").then(fs => fs.realpath(root)));
  assert.deepEqual(report.documents, ["points-core", "points-expiry"]);
});
