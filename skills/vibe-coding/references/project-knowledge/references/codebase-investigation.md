# Codebase Onboarding

## Mental model and scope

Build an evidence map of how the system currently works so another engineer can reason about it. Start with the user's intended work, not a directory inventory. A static structural survey answers where things live; onboarding connects real entry points to behavior, state, integrations and risks. No automatic handoff or code repair.

## Investigate the system

- Establish the actual package/workspace roots, stack, build/configuration, deployment assumptions, entry points, tests and external dependencies. Find which profiles, flags, registrations and defaults select the live implementation; distinguish available code from enabled code.
- Trace a few representative use cases from trigger through authorization/validation, domain decisions, state owners and persistence, external calls, result and failure handling. Include material alternate paths (retry, cancellation, duplicate request, recovery) when relevant. Identify the boundaries between observed code, mocks, generated wiring and external systems. Do not equate an import graph with runtime execution.
- Reconcile data models, lifecycle transitions, invariants, configuration and actual consumers. Check how existing tests exercise the entry points and what they omit. Execute safe, isolated checks only when authorized and useful; do not start external services, write production data or modify product code as part of onboarding.
- Compare relevant `AGENTS.md`, indexed active requirements and durable progress/decisions against implementation. Use progress as navigation, selectively follow relevant technical docs and lessons, and check their scope/revision before relying on them. Report stale guidance and correct only authorized current knowledge; do not rewrite approved rules from observed behavior. Distinguish normative rules from observations: explicit user-approved contract, actual execution evidence, test assertions, static code/configuration, comments and inference. A test or current code is not automatically business authority; record conflicts, do not silently choose a winner.
- Derive candidate business atoms from material behaviors, with source, trigger, condition, effect and exception. Label them `evidence-derived`, `inferred` or `unknown`; keep any proposed baseline `draft` until authorized. When the scope includes alignment, consult engineering quality for a requested full audit and business design for unresolved semantics. For a delegated read-only investigation return semantic conflicts to the delegating Agent; do not make or activate new business rules. Direct authorized implementation does not require a separate design phase.
- Ask the user only for material unresolved authority when the current scope permits it.

## Deliver a usable map

Provide system boundaries and key paths with source anchors; observed behavior and candidate business rules; known constraints, risks, contradictory evidence and important gaps; and the smallest useful next investigation or authorized work. Scale coverage to the goal; do not claim whole-system knowledge from a sampled path or successful build. Distinguish static understanding, executed checks and unverified external behavior.

Default to a concise report. Persist a useful onboarding document under `.vibe/docs/` when warranted, and only durable project facts in `.vibe/progress.md` when the current task authorizes that write. Propose stable project-level rules for `AGENTS.md` and require user approval before editing it. Use the existing requirement baseline and lesson rules for those knowledge types; do not auto-activate inferred business rules. A follow-up list is a plan, not registered Task state. Do not create placeholder Tasks for findings.

## Lightweight structural survey (when a map is enough)

Use breadth first, limited depth: identify repository/package/workspace roots, stack, manifests, declared entrypoints, config and test locations; exclude generated output, caches and irrelevant vendored code. Read representative modules, exports/imports and registration lines to infer static directions and conventions; distinguish observed references from enforced boundaries. Do not follow full runtime logic when only a map is requested. A static import graph is not a runtime or change-impact graph. Unknown external/generated/dynamic relationships remain unknown.

Stop when major modules, relations and extension conventions can be explained. Return a compact project overview, module map, observed static relationships and conventions, with evidence and limits. Do not list every file, run builds or recommend refactors by default. A survey is read-only; persist it only when explicitly requested. Full onboarding is needed only if actual behavior, dependencies or risk must be understood.
