# Handoff Brief — Current Vibe Coding V2 Package

This brief describes the current source tree. Older release/repair/verification notes are historical snapshots; use the current contracts and source as the active baseline.

## 1. Read first

1. `AGENTS.md`
2. `docs/00-START-HERE.md`
3. `docs/01-PRODUCT-CONTRACT.md`
4. `docs/11-DECISIONS.md`
5. `docs/02-ARCHITECTURE.md`
6. `docs/03-STATE-MACHINE.md`
7. `docs/04-DATA-CONTRACTS.md`
8. `docs/05-MEMORY-CONTRACT.md`
9. `docs/06-AGENT-CONTRACT.md`
10. `docs/08-OPENCODE-INTEGRATION.md`
11. `docs/09-TEST-MATRIX.md`

## 2. Current Agent topology

There are two primary roles and two bounded subagents:

- `vibe-build` — primary implementation Agent; owns current Runtime Task lifecycle, implementation and verification. It may invoke only `vibe-reviewer`, and only after the existing strict authorization protocol.
- `vibe-design` — primary business/design Agent; owns business clarification, requirement baselines, business/specification alignment and final engineering-step planning. It may invoke only `vibe-engineering-spec` when a confirmed baseline and material implementation ambiguity justify delegation.
- `vibe-engineering-spec` — Design-delegated subagent; owns repository-grounded task-specific architecture and Engineering Specification. It cannot change business meaning, control Tasks, access Session Working Memory/Task records/device-private sync metadata, implement code, run tests, invoke nested Agents or Reviewer. Its native file-write permission is path-scoped but not create-only.
- `vibe-reviewer` — Build-delegated, strict-only read-only reviewer. Its existing permit, child-identity and terminal-result protocol remains unchanged.

Subagents use fresh context and their own permission rules. Do not assume they inherit the parent transcript, Skill permissions or filesystem authority. No model is pinned for `vibe-engineering-spec`; it should inherit the parent Design Session model on supported OpenCode builds.

## 3. Current Skill ownership

The package has 22 managed Skills. See the routing/allowlist tables in the three relevant Agent prompts and the Skill operating rules. The Engineering Spec specialist may load only:

- `a-engineering-spec`
- `a-architecture-decision`
- `a-codebase-onboarding`
- `b-project-structure-survey`
- `a-deep-research` (technical scope only)
- `b-web-research-tooling` (focused technical retrieval)

Do not reassign Skills by editing only a routing table; update the owner/authority text and package-shape tests together.

## 4. Current Task / step-planning boundary — unresolved product alignment

The current Runtime Task lifecycle remains Build-owned. `schemas/task.schema.json` has no explicit fields for Business Logic Baseline path, Engineering Specification path or nested `steps`. `a-task-decompose` currently produces a separate optional plan under `.vibe/docs/plans/<work-slug>.md`; Build registers a Runtime Task from a ready plan when implementation starts.

This is not the same as the previously discussed product flow in which Design completes the full step breakdown and registers one parent Task containing the baseline/specification references and all ordered steps. The implementation does not yet realize that model. Do not silently claim that the plan file is embedded in or linked from Task JSON.

A change here requires a separate product/data/lifecycle design. At minimum, decide Task registration authority, how Task policy is selected/frozen from a Design Session, step state/progress ownership, dependency semantics, failure/retry/skip behavior, and how Runtime validates step updates. Do not implement a partial schema-only `steps` field.

## 5. Required local checks

Run from the package root:

```bash
npm ci
npm run verify
npm run typecheck:core
```

Inspect the full diff and preserve the existing core/installer/evaluation tests. The installer manages four Agent files. Package-shape tests cover Agent/Skill routing and key permission boundaries.

## 6. Required target-host validation

Before claiming the new specialist is production-ready, use a disposable OpenCode profile and the exact supported host build to verify:

1. All four Agent files are discovered; the default Agent remains `vibe-build`.
2. Design can invoke `vibe-engineering-spec` and no other child.
3. Build can invoke Reviewer only through the existing strict permit; Reviewer cannot invoke Engineering Spec.
4. Specialist can load only the six allowlisted Skills and cannot use shell, grep, Task, Memory, workspace or nested-Agent tools.
5. Specialist can read normal project sources while known secret and private-memory paths remain denied.
6. `glob` cannot escape the project through its separate `path` argument. Current permissions do not prove this boundary.
7. A new spec can be written and an existing spec cannot be overwritten. Current `edit` permission covers write/edit/patch and does not enforce create-only; the prompt's collision check is not a hard guarantee.
8. The child inherits the selected Design Session model when no model is configured.
9. Background completion, parent continuation and spec-path inspection work as intended.
10. Existing Build Task/recovery/strict-review behavior remains unchanged.

Run the behavior cases in the Stage 04 checkpoint against real Agent sessions with a fixed model and disposable repositories. Static prompt assertions and fixture self-tests do not prove model behavior.

## 7. Scope discipline

- Keep the four Runtime concepts: Session, Policy, Task and Project Memory.
- Do not add Goal/Run/Evidence graphs, event ledgers, SQLite projections, default MCPs, broad Agent graphs or parallel writers.
- Preserve the existing strict Reviewer authorization contract.
- Do not change Task authority or schema without explicit product design approval.
- Separate source facts, user-approved contracts, technical recommendations and unverified host behavior.
- Do not claim production readiness from local green tests alone.
