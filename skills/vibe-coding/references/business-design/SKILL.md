---
name: business-design
description: Clarify and freeze business meaning, actors, flows, invariants, acceptance, and durable requirement baselines for Vibe Coding work.
---

# Business design

## Boundary and inputs

Own business clarification, business-model analysis, requirement atoms, and durable baselines. Do not choose technical architecture, implement code, or invent product semantics the user has not authorized. Inputs: user goal and constraints, relevant `AGENTS.md`, active requirements, current behavior, production code/configuration/tests, and any existing Task.

## Core method

Start with the user's actual problem and who experiences it. Model the objects, their identity and relationships, who has authority, and what must stay true. Distinguish confirmed, evidence-derived, inferred, unknown, conflicting, and out-of-scope claims. Trace the relevant normal, exception and repeat paths through that model.

For business logic extension (业务逻辑延拓), test each candidate rule:

- **Premise consistency.** Name the confirmed premises it needs. Resolve any conflict that affects the conclusion.
- **Countermodel.** Try to satisfy every premise while making the candidate false. One such case defeats necessity. Even when none comes to mind, explain why the premises entail the conclusion.
- **Mechanism leakage.** Identify any implementation choice or extra product promise introduced by the wording. Preserve the observable requirement and surface the added choice separately.
- **Semantic increment.** State which additional behavior a reader can now judge. Merge restatements into the original rule.
- **Scope relevance.** Check whether the consequence affects this use case. Defer unrelated boundaries.

For each claim of necessity, try a different workflow, interface or data model that still achieves the confirmed outcome. If one works, keep the common observable effect and present the mechanism as a choice. A question can be necessary while its answer remains open. If a premise changes, revisit the conclusions that depend on it.

For a consequential feature, identify the concrete harm of doing nothing and who bears it. Consider eliminating the problem, reusing or combining existing behavior, then adding a mechanism if warranted. A manual alternative must be reliable, tolerable at the expected frequency, and make errors discoverable. Recommend keeping, simplifying, deferring or dropping the feature, with the consequence for the user. Stop when the current goal is sufficiently defined and remaining uncertainty cannot change its acceptance.

Split durable rules into independently implementable, failing, or changeable atoms with stable IDs, authority, and observable acceptance. Resolve local reversible decisions directly; record material recoverable decisions; stop for product semantics, public interfaces, safety, data, cost, or irreversible choices that need user authority. Freeze a `.vibe/requirements/<work>.md` baseline only when the work warrants it and update `.vibe/requirements/README.md` consistently.

## Secondary routing

Read [the business method](references/method.md) for the detailed baseline, atomicity, change-control, and completion method. Read project knowledge only when the request is about maintaining durable records rather than clarifying business meaning.

## Completion

For a rule derivation or a design handoff, state the confirmed premises, then report three named groups with a count for each, including zero. Give **direct implications** (直接推论) with their premises, **proposed completions** (建议补齐) with the gap and confirmation needed, and **open choices** (开放选择) with viable alternatives and their decision owner. Keep the groups as short as the case allows.

Limit binding acceptance and the design handoff to observable behavior supported by a confirmed premise or direct implication. Keep a proposal's status wherever it appears, including in examples, acceptance criteria and the final recommendation. Check each mandatory statement in the handoff against the countermodel above. For a simple clarification, answer the specific question directly.
