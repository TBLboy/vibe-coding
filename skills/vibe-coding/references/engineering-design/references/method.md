# Engineering design

Translate approved behavior into implementable engineering contracts without inventing product rules or prescribing reversible code details. Use this for material technical ambiguity, cross-module coordination, data/interface risk or consequential design choices; a clear small edit can proceed directly.

## Investigate and decide

Start from approved rules, `doneWhen`, existing architecture and actual production paths. Trace trigger → entrypoint/registration → owner → dependency/state/effects → response/failure → acceptance. Inspect callers, contracts, code, configuration, tests, data and relevant existing decisions. Distinguish current implementation, intended behavior, assumptions and unverified external constraints. Do not treat filenames, static wiring or a green test as proof of runtime behavior.

Prefer existing extension points. Compare viable alternatives (including keeping the current design) by fit to requirements, responsibilities and coupling, data integrity, compatibility, failure modes, operational/verification cost and reversibility. Explain why the chosen design is sufficient, what it deliberately does not solve and what evidence would change it. Research material platform/API constraints using native tools when necessary; record source/version and gaps. A decision is not a new subsystem just because it is expressible as one.

Separate A local reversible implementation details from B material recoverable architecture decisions (record rationale, consequence and revisit condition) and C product/public-contract, security, data, cost or irreversible decisions (obtain user approval before affected implementation). Escalate business ambiguity back to clarification; never redefine scope or acceptance through a technical choice.

## Specify only material dimensions

| Dimension | Contract when relevant |
|---|---|
| Ownership/interfaces | module/caller, dependency direction, signatures/data shape, validation, pre/postconditions, real integration paths and retained consumers |
| State/data | authoritative source, defaults, invariants, legal transitions, ordering/concurrency, persistence, atomicity and partial failure |
| Failure/recovery | error categories, retry/timeout/cancellation, duplicate effects, cleanup, rollback/roll-forward |
| Trust/permissions | authorization, boundaries, untrusted inputs, secrets, sensitive/irreversible effects |
| Operations | environment, compatibility, configuration, diagnostic needs, rollout and data implications |
| Verification | rule → actual production path → observable oracle, negative/boundary/regression cases, representative environment, limitations |

Specify meaningful constraints rather than inventing flags, metrics, layers, migration or background processes. Record the target delta and unchanged responsibilities, not the entire project design. Identify existing capabilities being preserved, replaced or retired; no responsibility silently disappears. Avoid arbitrary pseudocode or excessive low-level details unless needed to remove ambiguity.

## Deliver an executable design

A small specification can be inline. For durable work use `.vibe/docs/specs/<work-slug>.md` at an agreed path, preserving existing user documents and approved baseline history. Include explicit baseline/acceptance links and scope, concrete module and file anchors, decisive evidence, interfaces/failure/compatibility/verification as applicable, material decisions and unresolved items with owners. Map the business atoms to specification coverage and acceptance before implementation; gaps must not become implicit permission.

When useful, decompose the approved work into coherent, testable slices with expected outcomes, dependencies, integration checkpoints, retained behavior, verification and handoff. Sequence foundations before consumers; surface blockers, expensive reversals and uncertain estimates. Use native plans for current execution; a durable step plan, when needed, lives in `.vibe/docs/plans/<work-slug>.md`. A plan is not Task state, an execution scheduler or a new public field. Small work needs no separate plan. The registered Task remains the existing `goal`, `doneWhen`, policy, decisions and lifecycle.

Complete when another competent implementer knows where behavior lives, how it works, what is fixed versus implementation freedom, and how to prove it. Report open material issues rather than prescribing speculative solutions. A spec does not mean implemented or verified. Do not add compatibility layers, alternate asset formats, hooks, MCP servers or background execution to Vibe itself.
