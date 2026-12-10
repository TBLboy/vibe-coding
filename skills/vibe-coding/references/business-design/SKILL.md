---
name: business-design
description: Clarify and freeze business meaning, actors, flows, invariants, acceptance, and durable requirement baselines for Vibe Coding work.
---

# Business design

## Boundary and inputs

Own business clarification, business-model analysis, requirement atoms, and durable baselines. Do not choose technical architecture, implement code, or invent product semantics the user has not authorized. Inputs: user goal and constraints, relevant `AGENTS.md`, active requirements, current behavior, production code/configuration/tests, and any existing Task.

## Core method

Separate confirmed, evidence-derived, inferred, unknown, conflicting, and out-of-scope claims. Cover only relevant actors/permissions, triggers, inputs/outputs, normal and exception flows, state transitions, effects, invariants, ownership/retention, and concurrency/idempotency boundaries. Derive necessary implications with their premise; do not turn convenience into a requirement.

Split durable rules into independently implementable, failing, or changeable atoms with stable IDs, authority, and observable acceptance. Resolve local reversible decisions directly; record material recoverable decisions; stop for product semantics, public interfaces, safety, data, cost, or irreversible choices that need user authority. Freeze a `.vibe/requirements/<work>.md` baseline only when the work warrants it and update `.vibe/requirements/README.md` consistently.

## Secondary routing

Read [the business method](references/method.md) for the detailed baseline, atomicity, change-control, and completion method. Read project knowledge only when the request is about maintaining durable records rather than clarifying business meaning.

## Completion

Return the consolidated goal, confirmed/changed/rejected rules, necessary implications, scope, observable acceptance, open questions, authority, and relevant paths. Do not claim implementation or verification from a requirement baseline.
