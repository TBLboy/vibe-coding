import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyProjectInit, prepareProjectInit } from "../runtime/project.ts";
import { startTask, getTask, transitionTaskCli } from "../runtime/task.ts";
import { createTextFile, jsonText } from "../runtime/paths.ts";
import { createTask } from "../runtime/core/task-machine.ts";
import { validateTaskRecord, validateTaskRecordForWrite } from "../runtime/core/task-record.ts";
import { scanSyncFiles } from "../runtime/workbench/scan.ts";

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), "vibe-release-regression-"));
  const root = join(base, "project"), saved = process.env.VIBE_STATE_HOME;
  await mkdir(root); process.env.VIBE_STATE_HOME = join(base, "home");
  t.after(async () => { if (saved === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = saved; await rm(base, { recursive: true, force: true }); });
  const preview = await prepareProjectInit(root);
  await applyProjectInit({ workspaceRoot: root, previewToken: preview.previewToken, userApproved: true });
  return { base, root };
}
const inputTask = (id: string) => ({ id, title: "Fixture", goal: "Verify contract", doneWhen: ["observable"], policy: "balanced" as const });
const start = (root: string, id: string) => startTask({ workspaceRoot: root, task: inputTask(id) });

test("foreign evidence roots are historical data, not local paths to dereference", async t => {
  const { root } = await fixture(t);
  const external = createTask(inputTask("foreign"));
  external.verification.evidence = { root: "Z:\\missing-device\\repo", memoryRoot: "Z:\\missing-device\\memory", paths: ["src/main.ts"], digest: "a".repeat(64), scope: { kind: "files" } };
  const file = join(root, ".vibe", "tasks", "foreign.json");
  await writeFile(file, jsonText(external));
  const child = join(root, "src"); await mkdir(child);
  const found = await getTask({ workspaceRoot: child, taskId: external.id });
  assert.equal(found.ownership, "external");
  assert.deepEqual(found.task.verification.evidence, external.verification.evidence);
  await assert.rejects(() => transitionTaskCli({ workspaceRoot: child, taskId: external.id, expectedTaskDigest: found.taskDigest, event: { type: "begin_implementation" } }), /ownership receipt/i);
  assert.equal(await readFile(file, "utf8"), jsonText(external));
});

test("owned evidence is readable from a subdirectory; completion requires original execution root", async t => {
  const { root } = await fixture(t);
  const child = join(root, "src"); await mkdir(child);
  let current = await start(root, "nested");
  const step = (event: Record<string, unknown>, workspaceRoot = root) => transitionTaskCli({ workspaceRoot, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event });
  current = await step({ type: "begin_implementation" });
  current = await step({ type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["AGENTS.md"] } });
  const fetched = await getTask({ workspaceRoot: child, taskId: current.task.id });
  assert.equal(fetched.taskDigest, current.taskDigest); assert.equal(fetched.ownership, "claude-owned");
  await assert.rejects(() => step({ type: "verification_passed", summary: "read", checks: ["fixture"] }, child), /stale|execution root/i);
  current = await step({ type: "verification_passed", summary: "read", checks: ["fixture"] });
  assert.equal(current.task.status, "completed");
});

test("invalid public Task shape is rejected before writing and historical non-file forms remain readable", async t => {
  const { root } = await fixture(t);
  for (const doneWhen of [["same", "same", ""], [""]]) {
    await assert.rejects(() => startTask({ workspaceRoot: root, task: { ...inputTask("bad"), doneWhen } }), /unique nonempty/);
  }
  assert.ok(!(await readdir(join(root, ".vibe", "tasks"))).includes("bad.json"));
  const task = createTask(inputTask("shape"));
  assert.match(validateTaskRecord({ ...task, extra: true }).join(), /not allowed/);
  assert.match(validateTaskRecord({ ...task, verification: { ...task.verification, extra: true } }).join(), /not allowed/);
  assert.match(validateTaskRecord({ ...task, policy: "strict", review: { verdict: "no-go", repairRounds: 0, findings: [] } }).join(), /requires findings/);
  const old = { ...task, verification: { ...task.verification, evidence: { root: "D:\\old", paths: [], digest: "a".repeat(64), scope: { kind: "non_file" } } } };
  assert.deepEqual(validateTaskRecord(old), []);
  assert.match(validateTaskRecordForWrite(old).join(), /nonempty verification.evidence.paths/);
  await writeFile(join(root, ".vibe", "tasks", "shape.json"), jsonText(old));
  assert.equal((await getTask({ workspaceRoot: root, taskId: "shape" })).ownership, "external");
});

test("pure non-file verification requires declared structured checks and persists Schema-compatible results", async t => {
  const { root } = await fixture(t);
  let current = await start(root, "non-file");
  const step = (event: Record<string, unknown>) => transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event });
  current = await step({ type: "begin_implementation" });
  await assert.rejects(() => step({ type: "begin_verification", scope: { kind: "non_file" } }), /declared non-file check/);
  const planned = { name: "manual review", target: "fixture", revision: "r1", status: "not_run", result: "", limitations: [] };
  current = await step({ type: "begin_verification", scope: { kind: "non_file" }, nonFileChecks: [planned] });
  assert.equal(current.task.verification.evidence, undefined);
  await assert.rejects(() => step({ type: "verification_passed", summary: "wrong revision", nonFileChecks: [{ ...planned, revision: "r2", status: "passed", result: "ok" }] }), /match the declared checks/);
  current = await step({ type: "verification_passed", summary: "observed fixture", nonFileChecks: [{ ...planned, status: "passed", result: "observed expected output" }] });
  assert.equal(current.task.status, "completed");
  assert.deepEqual(current.task.verification.checks, ["manual review: observed expected output"]);
  assert.deepEqual(validateTaskRecordForWrite(current.task), []);
});

test("shared scanner ignores the actual temporary-file convention; private receipt stays outside both shared asset roots", async t => {
  const { root } = await fixture(t);
  const current = await start(root, "sync-safe");
  await writeFile(join(root, ".vibe", "tasks", ".tmp-interrupted"), "partial fixture");
  const scan = await scanSyncFiles(root);
  assert.ok(scan.files.includes(`.vibe/tasks/${current.task.id}.json`));
  assert.ok(!scan.files.some(path => path.includes(".tmp-") || path.includes("receipt")));
  process.env.VIBE_STATE_HOME = join(root, ".vibe", "private");
  await assert.rejects(() => start(root, "private"), /shared asset tree/);
  assert.ok(!(await readdir(join(root, ".vibe"))).includes("private"));
  process.env.VIBE_STATE_HOME = join(root, ".agents", "skills", "private");
  await assert.rejects(() => start(root, "private-skill"), /shared asset tree/);
  const skillEntries = await readdir(join(root, ".agents", "skills")).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  assert.ok(!(skillEntries as string[]).includes("private"));
});

test("create-only publication refuses a racing creator without overwriting either winner", async t => {
  const { root } = await fixture(t);
  const path = join(root, ".vibe", "docs", "race.md");
  const outcomes = await Promise.allSettled([createTextFile(path, "A"), createTextFile(path, "B")]);
  assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(await readFile(path, "utf8"), outcomes[0].status === "fulfilled" ? "A" : "B");
  assert.ok(!(await readdir(join(root, ".vibe", "docs"))).some(x => x.startsWith(".tmp-")));
});

test("initialization approval is bound to the previewed root", async t => {
  const { base } = await fixture(t);
  const a = join(base, "a"), b = join(base, "b"); await mkdir(a); await mkdir(b);
  const preview = await prepareProjectInit(a);
  await assert.rejects(() => applyProjectInit({ workspaceRoot: b, previewToken: preview.previewToken, userApproved: true }), /stale/);
  assert.deepEqual(await readdir(b), []);
});

test("malformed UTF-8 and reserved public Task filenames fail without mutation", async t => {
  const { root } = await fixture(t);
  await assert.rejects(() => start(root, "CON"), /taskId/);
  const path = join(root, ".vibe", "tasks", "bad-bytes.json");
  await writeFile(path, Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]));
  await assert.rejects(() => getTask({ workspaceRoot: root, taskId: "bad-bytes" }), /Invalid UTF-8 JSON/);
});
