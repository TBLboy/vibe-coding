import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { VibeCliError } from "../runtime/errors.ts";
import { applyReview } from "../runtime/task.ts";

const reviewer = await readFile(new URL("../agents/reviewer.md", import.meta.url), "utf8");

/** The output example published in agents/reviewer.md, with its placeholders filled. */
function publishedSample(): Record<string, unknown> {
  const block = reviewer.match(/```json\s*\n([\s\S]*?)```/u)?.[1];
  assert.ok(block, "reviewer.md publishes a JSON example");
  const filled = block
    .replace(/"go \| conditional \| no-go"/gu, '"go"')
    .replace(/"critical \| major \| minor"/gu, '"minor"')
    .replace(/"<[^>]*>"/gu, '"x"');
  return JSON.parse(filled) as Record<string, unknown>;
}

async function reviewWith(review: unknown): Promise<VibeCliError> {
  return await applyReview({
    workspaceRoot: join(tmpdir(), "vibe-reviewer-contract-missing"),
    taskId: "vibe-demo-1",
    expectedTaskDigest: "x",
    reviewerAgentId: "vibe:reviewer",
    reviewedTaskDigest: "x",
    reviewedEvidenceDigest: null,
    review: review as never,
  }).then(() => { throw new Error("expected a failure: the project does not exist"); }, (error: unknown) => {
    assert.ok(error instanceof VibeCliError);
    return error;
  });
}

test("reviewer.md restricts the reviewer to read-only tools", () => {
  const frontmatter = reviewer.match(/^---\n([\s\S]*?)\n---/u)?.[1] ?? "";
  assert.match(frontmatter, /^tools: Read, Grep, Glob$/mu);
  assert.doesNotMatch(frontmatter, /disallowedTools/u);
});

test("the published reviewer output passes the shape validation of task apply-review", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "vibe-reviewer-contract-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  // The project has no such Vibe Task, so a well-shaped review must get past the shape checks
  // and fail later on the Task lookup, never with INVALID_REVIEW.
  const error = await reviewWith(publishedSample());
  assert.notEqual(error.code, "INVALID_REVIEW");
  assert.notEqual(error.code, "REVIEWER_ID_REQUIRED");
});

test("outputs that violate the published contract are rejected before any Task is read", async () => {
  const finding = { severity: "minor", requirement: "r", location: "l", problem: "p", requiredChange: "c" };
  const withFindings = (findings: unknown[]) => ({ ...publishedSample(), verdict: "conditional", findings });

  // "go with findings" is enforced after the Task is loaded (runtime/task.ts) and is covered by the review-binding tests.
  assert.equal((await reviewWith(withFindings([{ ...finding, severity: "high" }]))).code, "INVALID_REVIEW");
  assert.equal((await reviewWith(withFindings([{ ...finding, location: "" }]))).code, "INVALID_REVIEW");
  assert.equal((await reviewWith(withFindings([{ severity: "minor", issue: "p", minimalFix: "c" }]))).code, "INVALID_REVIEW");
});
