# Start Here

## Purpose

This pack defines the personal Vibe Coding V2 framework for OpenCode. It is intentionally small: four first-class Runtime concepts, two primary Agent roles and two bounded subagents. It is not a port of any previous framework.

## Canonical source map

| Topic | Canonical source | Other files may do |
|---|---|---|
| Product behavior and three modes | `01-PRODUCT-CONTRACT.md` | Summarize, never redefine |
| Component boundaries and Agent topology | `02-ARCHITECTURE.md` | Describe implementation only |
| State transitions and invariants | `03-STATE-MACHINE.md` + `runtime/core/task-machine.ts` | Add tests; do not invent a second state machine |
| Task data | `04-DATA-CONTRACTS.md` + `schemas/task.schema.json` | Render/read the same fields |
| Project memory and write triggers | `05-MEMORY-CONTRACT.md` + `runtime/core/memory-policy.ts` | Use the same write conditions |
| Build and Design behavior | `runtime/opencode/agents/vibe-build.md`, `runtime/opencode/agents/vibe-design.md` | Operational summaries only |
| Engineering specification specialist | `runtime/opencode/agents/vibe-engineering-spec.md` | Same engineering-design authority and permission boundary |
| Strict reviewer behavior | `runtime/opencode/agents/vibe-reviewer.md` | Same verdicts and retry cap |
| Agent/Skill ownership and handoff | `docs/06-AGENT-CONTRACT.md`, Agent routing tables and Skill operating rules | Do not create duplicate authority |
| OpenCode APIs and setup | `08-OPENCODE-INTEGRATION.md` | Targeted adapter implementation |
| Acceptance | `09-TEST-MATRIX.md` | Add coverage without weakening invariants |
| Locked choices | `11-DECISIONS.md` | Change only with explicit product approval |

## Build order

1. Verify pure core behavior, package-shape contracts, installer tests and evaluation fixtures.
2. Type-check the core and adapter using the package's pinned development dependencies.
3. Verify discovery and permission behavior for both primary Agents and both subagents in the exact target OpenCode V2 build.
4. Verify Design → Engineering Spec delegation, child model inheritance, bounded file access and specification handoff.
5. Verify Build → Reviewer strict authorization and existing Task/recovery behavior remain unchanged.
6. Run the conservative install/verify/uninstall process against an isolated OpenCode profile before touching a real user profile.

A passing local suite is not a substitute for target-host or real-model acceptance.

## Scope boundary

The current Agent topology is:

- `vibe-build` — primary implementation Agent; owns current Runtime Task lifecycle, implementation and verification.
- `vibe-design` — primary business/design Agent; owns business clarification, baselines, specification alignment and engineering-step planning.
- `vibe-engineering-spec` — Design-delegated subagent; owns repository-grounded task-specific engineering specifications, with no implementation or Task authority.
- `vibe-reviewer` — Build-delegated, strict-only read-only reviewer.

The framework still has only four first-class Runtime concepts: Session, Policy, Task and Project Memory. Agent roles and subagent calls are not additional lifecycle state.

The current Task schema does not yet embed baseline/specification references or a nested step list. Design plans are currently separate artifacts and Build registers the Runtime Task when implementation starts. This remains distinct from the earlier proposed parent Task containing all steps; do not silently conflate the two.

Anything beyond this scope needs a concrete user-facing reason and, where it changes product authority or Task lifecycle, explicit design approval.
