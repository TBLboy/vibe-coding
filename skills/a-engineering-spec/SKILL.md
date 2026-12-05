---
name: a-engineering-spec
description: "工程规格/技术设计/实现方案 | Produce a task-specific engineering specification that maps business logic and architecture to concrete modules, interfaces, data changes, failure behavior, tests, migration, rollout, and rollback."
license: MIT
compatibility: opencode
metadata:
  v2: true
---

# Engineering Spec

## Mental model

Translate approved behavior and architecture into implementable contracts without inventing product rules or prescribing reversible code details. A spec closes consequential implementation ambiguity: another competent engineer should know where behavior lives, how it works and how to prove it, while retaining implementation freedom.

## Design from real paths

Start with objective, non-goals, approved rules/acceptance, current production paths, relevant architecture decisions and constraints. For each changed behavior trace trigger → entrypoint → owner → state/effects → response/failure → acceptance. Identify affected callers, files/modules and existing extension points; record unchanged contracts and necessary integration/config wiring. State the target delta rather than restating all project design.

Choose relevant design dimensions, not thirteen mandatory sections:

| Dimension | Specify when material |
|---|---|
| Responsibilities and interfaces | owner/caller, signatures or data shape, validation, semantic pre/postconditions, existing consumers |
| State and data | source of truth, schema/defaults, transitions, invariants, transaction/atomicity, concurrency/ordering |
| Failure behavior | errors, retries/timeouts, idempotency, partial failure, cancellation and cleanup |
| Security/privacy | authorization, trust boundaries, input handling, secrets, sensitive effects |
| Operations | necessary logs/diagnostics, environment constraints, compatibility, migration, flags/rollout, rollback/data implications |
| Verification | rule → affected path → observable oracle, positive/negative and retained behavior, environment and limitations |

Specify only meaningful decisions and constraints; do not invent flags, metrics, layers or migration when not required. A local UI change might need behavior, component/state boundary and acceptance only; an API change needs semantic error/permission contracts and consumers; a data migration needs integrity, compatible sequence, recovery and representative evidence. Do not require pseudocode or line-by-line instructions unless ambiguity warrants it.

## Decisions, output and completion

Use existing patterns where sound; record material recoverable technical choices in the task-specific spec with rationale, consequences and revisit conditions. Use `a-deep-research` for material technical feasibility uncertainty and `a-architecture-decision` for unresolved structural tradeoffs. A genuine business-semantic ambiguity is not a technical question: return it to parent `vibe-design`; do not load `a-business-clarify`, ask the user directly or invent a default. C decisions require user authority before affected implementation. No silent scope changes or frozen criteria edits.

Return an inline spec for small work or `.vibe/docs/specs/<work-slug>.md` when durable. A durable spec is created only at the approved destination and only when it does not already exist. Never overwrite an existing spec, baseline or project document. Capture scope, acceptance and material technical decisions before substantial implementation. A complete spec connects approved rules to real ownership/wiring and observable acceptance, describes relevant failures and compatibility, and leaves no material product or technical ambiguity hidden. Do not claim the design is implemented or verified.

The specialist's completion report returns the exact spec path, baseline traceability, decisive evidence anchors, fixed engineering contracts, Build's implementation freedom, open items with owners and verification implications to `vibe-design`. VibeDesign performs business/specification alignment and step decomposition; Build owns Task lifecycle, implementation and verification.

## V2 operating rules

This Skill is owned by `vibe-engineering-spec`. The specialist may write only a new Engineering Specification under `.vibe/docs/specs/` when allowed by the Agent permissions. It must not read Session Working Memory, Task lifecycle records or device-private `.vibe/.sync/` metadata; the parent handoff supplies session-specific context. It must not write baselines, `.vibe/progress.md`, Session/Project Memory, Task JSON, implementation, tests or configuration. It must not register Tasks, edit registered Task data, run verification or invoke Reviewer. If a destination already exists or the write is denied, return the spec inline and report the limitation; do not choose another path silently.
