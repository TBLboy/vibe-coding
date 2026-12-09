# Task Decompose

## Mental model

Decompose by independently valuable engineering outcomes and uncertainty, not directories, commands or required workflow stages. A good slice connects behavior to real integration and verification; it leaves the system coherent at each boundary.

## Plan the slices

- Start from approved goals, non-goals, acceptance criteria, existing contracts and material design decisions. Map every affected rule to an outcome or explicit no-change disposition; infrastructure/research items state their purpose instead of inventing business IDs.
- Prefer vertical slices: implementation, real wiring and relevant tests together. Keep tightly coupled invariants in one slice rather than delivering unsafe intermediate states. Split independent outcomes, distinct risk/authority, separate environments or uncertainties that need their own proof.
- Separate discovery/spikes from production changes: hypothesis, evidence to collect, stop condition, conditional repair only if justified. Separate final host/deployment acceptance when environment or authorization differs; do not let passing local tests imply those gates passed.
- Order by dependencies, not document order. Identify blocking decisions and prerequisites; check for cycles and missing producers/consumers. Protect data/safety and shared contracts before work depending on them. Avoid tasks for individual edits, artificial phases or parallel writers. Use clarification, research, architecture, specification, implementation, verification, alignment and retrospective only where useful; strict review remains the existing gate, not a separate invented Task phase.

## Plan item vs registered Task

For each planned item capture title, goal (observable outcome), scope/non-goals, rule/decision references, dependencies/blockers, `doneWhen`, verification strategy (not fabricated results), and optional suggested mode/risk. Keep dependencies in the plan, not new JSON schema fields. An item is too big if unrelated completion claims cannot be isolated, or unresolved semantics make implementation guesswork; too small if it has no independent outcome.

A plan is not Runtime state. When a durable plan is useful, save it at `.vibe/docs/plans/<work-slug>.md`, including the scope, rule references, dependencies, blockers, completion criteria and verification strategy for each item. Do not pre-create registered-looking Task JSON for future work. When work starts and warrants persistence, start a fresh schema-valid Task through the bundled Codex `task start` CLI only if the existing policy requires persistence. Carry `goal`, `doneWhen`, policy and justified risk; keep verification strategy in the plan. Material decisions and actual verification belong to the implementing Agent. Never add dependency/strategy fields to Task JSON, change a frozen policy, create placeholder Tasks, or take over another host's Task. Recover an existing owned Task instead of duplicating it.

## Output and completion

Return an ordered plan of independently verifiable outcomes with dependency/authority boundaries. For strict substantial implementation capture the necessary breakdown before execution; a small clear change does not require a separate plan document. Complete when every in-scope rule is mapped, dependencies have no unresolved cycle, blockers and conditional work are explicit, each item has credible acceptance, and the next ready item is clear. Preserve remaining plan items as plans; do not manufacture Task completion.
