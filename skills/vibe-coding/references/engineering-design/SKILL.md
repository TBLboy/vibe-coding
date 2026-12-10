---
name: engineering-design
description: Turn frozen business requirements into an executable technical design with architecture decisions, interfaces, data flow, failure handling, and testable acceptance.
---

# Engineering design

## Boundary and inputs

Own the technical design and engineering specification for approved business intent. Do not reopen settled product semantics, implement production code, or replace verification evidence with prose. Inputs: active requirement baseline, existing architecture and interfaces, code/configuration/tests, constraints, prior decisions, and the target Task.

## Core method

Trace the real ingress, ownership, state, effects, failure paths, and recovery. Compare reusable existing capabilities before adding a parallel structure. Specify interfaces, data ownership, concurrency, idempotency, security, compatibility, migration, observability, and rollback where material. Make decisions explicit with alternatives, tradeoffs, and consequences; choose the smallest design consistent with existing conventions.

Map every material rule to an implementation locus and observable acceptance. Separate verified host facts from assumptions. Produce a specification that another Agent can implement without inventing interfaces, plus an ordered plan with independent verification gates.

## Secondary routing

Read [the design method](references/method.md) for the specification contract. For material architectural decisions or technical uncertainty use [architecture decisions](references/architecture-decisions.md); for substantial multi-slice work or explicit task decomposition use [task decomposition](references/task-decomposition.md). Load only the needed detail, not all references. Read engineering quality when designing the evidence matrix or strict-review path; read Codex operations only for host CLI/Task mechanics.

## Completion

Return scope/non-goals, decisions, module boundaries, contracts, failure behavior, migration/rollback, test matrix, unresolved risks, and exact paths. Do not claim the design is implemented.
