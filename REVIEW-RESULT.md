# Review Result — Vibe Coding V2 Specialist Integration

**Reviewed upload:** `20261205-175615.zip`  
**Scope:** `team-workspace-plugin` only; the upload does not include the sibling Workbench source.  
**Review basis:** the previously agreed Engineering Spec Stage 04 checkpoint and the user's clarified Design → Engineering Specification → Step Breakdown → Task → Build workflow.  
**Result:** Stage 04 Agent/Skill integration is structurally sound, but the package does not yet implement the complete proposed parent-Task/steps workflow.

## 1. What is implemented correctly

- `vibe-engineering-spec` is registered as a `subagent` and has no pinned model.
- `vibe-design` can invoke only `vibe-engineering-spec`; `vibe-build` retains its Reviewer-only subagent permission; Reviewer cannot invoke nested Agents.
- The specialist has a deny-first permission list, a six-Skill allowlist, no shell/native grep/Task/Memory/workspace/nested-Agent authority, and a narrowly intended specification write path.
- The specialist's prompt separates engineering design from business authority, implementation, Task lifecycle, step decomposition and verification.
- `vibe-design` delegates only after a confirmed baseline and when a repository-grounded specification materially reduces ambiguity; it performs business/specification alignment and owns step planning.
- `a-architecture-decision` and `a-engineering-spec` remain distinct; existing methods are reused rather than duplicated.
- The installer manages four Agent files, and installer/package-shape tests cover the new specialist and role routing.
- The existing Build/Reviewer Runtime contract is not silently changed.

## 2. Documentation and test polish applied

The uploaded implementation had stale top-level documentation that still described one main Agent plus one Reviewer, said the installer owned two Agents, and prohibited a dynamic subagent architecture. This contradicted the actual four-Agent implementation.

The following files were updated to describe the current source accurately:

- `README.md`
- `docs/00-START-HERE.md`
- `docs/02-ARCHITECTURE.md`
- `docs/08-OPENCODE-INTEGRATION.md`
- `docs/09-TEST-MATRIX.md`
- `NEXT_AGENT_BRIEF.md`

A package-shape regression test was added to keep the four-Agent topology and current Task boundary visible.

No Agent prompt, Skill method, Runtime state machine, Task schema or permission policy was changed in this polish pass.

## 3. Material product-flow gap — not silently changed

The user's earlier clarified target flow described one parent Task that records:

- the authoritative Business Logic Baseline reference;
- the Engineering Specification reference;
- the ordered, pre-designed implementation steps.

The current implementation does not yet provide that model:

- `schemas/task.schema.json` has no baseline/specification reference fields or nested `steps`;
- the Runtime Task is still a single lifecycle record without per-step state;
- `a-task-decompose` persists a separate optional plan under `.vibe/docs/plans/`;
- `vibe-build` creates/registers the Runtime Task when implementation begins;
- `vibe-design` is explicitly forbidden from registering or controlling Runtime Tasks;
- Build retains responsibility for determining the implementation path within the current Task contract.

This is not a small prompt wording defect. Moving registration to Design and adding step-aware Task behavior affects Task policy selection/freezing, Session authority, Runtime role checks, Task schema validation, step status ownership, dependency semantics, resume/retry/skip behavior and tests.

The Stage 04 checkpoint had already listed Task registration authority as an open decision. This review therefore does not invent a partial `steps` field or transfer Task authority without an explicit product decision. The updated README, architecture document and handoff brief state this gap clearly.

## 4. Remaining host-security limitations

These were already acknowledged in the Stage 04 permission design and remain unverified:

1. OpenCode permission matching for `glob` uses the requested glob pattern, not the separate `path` argument. The current prompt says to use project-relative paths, but this is not a hard filesystem boundary.
2. The `edit` permission covers native edit/write/patch operations. Allowing `.vibe/docs/specs/*` does not distinguish creating a new file from overwriting an existing one. The prompt's collision check is not a hard create-only guarantee.
3. `grep` is denied because its permission resource is the requested regular expression, not the target path. This limits discovery efficiency; the model behavior cases should establish whether glob + read are sufficient.
4. Actual child discovery, model inheritance, background completion, private-path denial and write-collision behavior must be verified on the exact supported OpenCode build.

Official references:
- https://opencode.ai/docs/agents/
- https://opencode.ai/zh/docs/permissions/

## 5. Local verification performed on the reviewed tree

- `npm run verify` — PASS; 211 core tests, 10 installer tests, evaluation scorer tests and fixture tests passed.
- `npm run typecheck:core` — PASS.
- Python startup emitted an unrelated spreadsheet-runtime warmup warning in this environment; the installer and evaluation test processes still exited successfully.

These are local package checks. This review did not run a real OpenCode host session or provider-backed model evaluation for the new Specialist.

## 6. Final assessment

**Stage 04 implementation:** good and consistent with the accepted Agent/Skill allocation, subject to the documented live-host permission checks.

**Full clarified product workflow:** not yet complete because the parent Task/steps data model and Design-owned Task registration have not been implemented.

The documentation/test polish in this package is safe and source-aligned. The Task/steps gap should be handled as its own business-logic and Runtime design task rather than hidden by a superficial prompt edit.
