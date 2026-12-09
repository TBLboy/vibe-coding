# Architecture Decision

## Mental model

Architecture allocates responsibility, state, dependencies and failure boundaries to satisfy actual system constraints. Begin with the existing architecture and approved needs, not a preferred pattern. Optimize for the next real change; preserve sound boundaries and avoid hypothetical extensibility.

## Derive the design

- **Reconstruct:** trace relevant production entrypoints, callers, configuration, external effects, state owners and failure paths. Separate intended contracts, observed behavior and unknowns. Read the project knowledge codebase investigation reference only if more system context is needed.
- **Identify drivers:** derive responsibilities and invariants from approved rules (`.vibe/requirements/<work>.md` or confirmed `goal`/`doneWhen`). For material quality attributes specify stimulus, environment, affected component, response and measurable criterion. Separate hard constraints from preferences; do not invent budgets, SLAs or future features.
- **Choose boundaries:** group responsibilities by invariants and reasons for change; hide volatile decisions behind stable contracts. Assign each mutable state/invariant an identifiable owner and write path; callers must not bypass the owner. Trace static dependencies separately from runtime data flow. Expose cycles, transaction boundaries and failure propagation. Add ports/adapters only for concrete dependency isolation or meaningful variation.
- **Compare feasible options:** include the current design/minimal extension and credible alternatives for consequential choices; include doing nothing when sufficient. Reject invariant violations first. If only one option is viable, explain why. Compare each option by driver → mechanism → consequence: correctness, change locality, coupling, resource cost, fault containment, security, operability, testability and reversibility. Identify worst plausible failure and detection. No arbitrary scores or pattern-driven design.
- **Resolve uncertainty:** distinguish evidence from estimates; use the decision-critical research method below or propose a bounded spike for a material feasibility question (hypothesis, test, success criterion, stop condition). When design-only work is authorized, define the evidence target for later implementation rather than executing the spike. A toy POC does not establish production readiness.

## Express and challenge the chosen design

Show the before/after delta, responsibility/ownership, dependency direction and rationale. Cover affected views only: interfaces and semantic guarantees; data flow and persistence; state/concurrency/transactions; failures, retries and cleanup; trust/permissions; diagnostic signals; deployment, compatibility and rollback. For each important boundary identify caller, owner, valid inputs/outputs and relevant failure/lifecycle semantics. Trace critical success and failure paths end-to-end. For public changes identify consumers, compatibility window, migration order and rollback/data consequences; consider expand → migrate → contract where warranted.

Challenge lost capabilities, split invariants, hidden operational costs, undocumented consumer dependencies and abstractions with no real consumer. Identify a minimal independently verifiable slice and evidence that would falsify the design. 

## Decision authority and handoff

A — local reversible choices within approved scope can be made directly. B — material recoverable choices: record rationale, consequences and revisit conditions in the existing specification; reconcile durable project implications in their existing authoritative home. C — product semantics, public contracts, safety, data, cost or irreversible choices require user approval; return options and consequences before affected work. Do not let a design decision silently alter an active requirement or frozen Task criteria.

A design is complete when responsibility, dependency, contract and failure paths are clear, uncertainty is resolved or explicitly blocks work, and the implementer need not invent business behavior. It does not prove implementation. Use the existing specification and [task decomposition](task-decomposition.md) where needed; no new decision ledger, mandatory subagent, or fixed design stage.

## Decision-critical technical research (not a general research Skill)

Define the decision, viable options (including retaining the current design), constraints, decision-critical hypotheses, audience and useful stopping point. Choose quick lookup, standard comparison or deep research according to uncertainty, consequence and reversibility, not number of sources. Check project versions and actual usage first.

- Choose primary documents, upstream source/releases, standards, direct measurements and other suitable evidence. Use native authorized tools; record publisher, date/version, claim and conditions. Distinguish vendor promises, repeated claims, observed local results and target-host results. Do not run experiments unless permitted; define a bounded spike when needed (hypothesis, method, observable success/failure, stop condition).
- Compare only feasible alternatives on common decision-derived dimensions. Normalize baseline, workload, platform, units, cost and time horizon. Mark incomparable measurements instead of fabricating precision, rankings or weighted scores.
- Seek counterexamples, contradictory evidence, failure modes, maintenance/switching costs and facts that would reverse the choice. Separate fact, reasoning, assumption and unknown. Stop when more research cannot materially change the decision or a specific experiment/user decision is required.
- Deliver recommendation, reasons, source applicability, alternatives/tradeoffs, uncertainties, fallback/reversal conditions and smallest useful validation. Never send private source, secrets, endpoints or sensitive identifiers to external services; make generic queries. Research is not implementation or deployment authority.
