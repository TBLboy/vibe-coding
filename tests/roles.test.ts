import assert from "node:assert/strict";
import test from "node:test";
import { isImplementationAgent, isImplementationSession, isPrimarySession } from "../runtime/core/roles.ts";

test("implementation privileges use an allow-list, never a role guess", () => {
  assert.equal(isImplementationAgent("vibe-build"), true);
  assert.equal(isImplementationAgent("vibe-design"), false);
  assert.equal(isImplementationAgent("vibe-reviewer"), false);
  assert.equal(isImplementationAgent("future-primary"), false);
  assert.equal(isImplementationAgent(undefined), false);
});

test("workspace-sync eligibility uses a deny-list so a future primary Agent needs no edit", () => {
  assert.equal(isPrimarySession({ agent: "vibe-build" }), true);
  assert.equal(isPrimarySession({ agent: "vibe-design" }), true);
  assert.equal(isPrimarySession({ agent: "future-primary" }), true);
  assert.equal(isPrimarySession({}), true, "host omitting Agent metadata keeps the existing top-level fallback");
  assert.equal(isPrimarySession(undefined), false);
  assert.equal(isPrimarySession(null), false);
  assert.equal(isPrimarySession({ agent: "vibe-reviewer" }), false);
  assert.equal(isPrimarySession({ agent: "vibe-build", parentID: "parent" }), false);
});

test("implementation Sessions require the allowed Agent at top level", () => {
  assert.equal(isImplementationSession({ agent: "vibe-build" }), true);
  assert.equal(isImplementationSession({ agent: "vibe-build", parentID: "parent" }), false);
  assert.equal(isImplementationSession({ agent: "vibe-design" }), false);
  assert.equal(isImplementationSession({}), false);
  assert.equal(isImplementationSession(undefined, "vibe-build"), false);
  assert.equal(isImplementationSession(null, "vibe-build"), false);
  assert.equal(isImplementationSession({}, "vibe-build"), true, "tool event supplies omitted Agent metadata");
  assert.equal(isImplementationSession({agent:"vibe-design"}, "vibe-build"), false);
  assert.equal(isImplementationSession({agent:"vibe-build"}, "vibe-design"), false);
  assert.equal(isImplementationSession({parentID:"main"}, "vibe-build"), false);
});
