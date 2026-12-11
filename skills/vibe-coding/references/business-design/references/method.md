# Business design

Clarify what the product should mean and do, not a questionnaire or a technical solution. Use the user's actual goals, actors, workflows, constraints and non-goals. Inspect relevant user statements, `AGENTS.md`, active requirements (via the index), Task if present, production code/configuration/tests and durable decisions before asking for already discoverable facts.

## Establish the business model

- Distinguish confirmed, evidence-derived, inferred, unknown, conflicting and out-of-scope claims. Code and tests establish observed behavior, not automatic authority for business meaning.
- Cover the relevant actors/permissions, trigger and preconditions, input/output, normal and exception flows, transitions, effects, invariants, ownership/visibility/retention and boundary/repeat/concurrency/idempotency rules. Do not force every dimension onto a trivial request.
- Trace existing behavior from real ingress through owner, state/effects and failure; compare against approved rules. Use engineering quality for a full business/code/test alignment audit. Separate missing implementation, drift, missing tests, constraint conflict and unknowns.
- Derive only necessary implications from confirmed rules and existing constraints, giving the premise. Separate optional convenience or technical alternatives from requirements. Analyze alternatives, benefits, costs and tradeoffs against actual use; check whether existing capabilities solve the need before adding features.

Split rules into independently implementable, failing, changeable or acceptable atoms. Each durable atom has a stable ID, actor/trigger, preconditions, relevant input, rule/effect, material failure/invariant, source/authority and observable acceptance (Given/When/Then when useful). Include preserved behavior, explicit exclusions and material exceptions. Scale to complexity; `goal` and `doneWhen` may suffice for a small bounded increment.

Resolve A (local reversible) decisions directly; record B (material recoverable) decisions with rationale in existing durable knowledge; C (product semantics, public interface, safety, data, cost or irreversible choice) requires user authority. When clarification blocks work, prioritize business impact × uncertainty × rework cost; ask the highest-value question with recommendation and consequences, not a mandatory interview. For holistic review, consolidate questions. If feedback changes the model, retain confirmed rules, replace corrected ones, discard rejected ones and trace affected assumptions/decisions/acceptance. Do not reopen settled decisions without new evidence. Research only material feasibility constraints using native tools; distinguish verified facts from assumptions. If technical uncertainty can change business meaning, use the decision-critical research section of [architecture decisions](../../engineering-design/references/architecture-decisions.md) without granting technical implementation authority.

### Worked example: editing a published document

Assume the owner may edit a draft, and readers keep seeing the last published text until the owner publishes again. A direct implication is that correcting a typo in the draft cannot immediately change what readers see. To test the suggestion “every edit must create a numbered version”, consider a product that holds one mutable draft alongside one published copy. It satisfies both premises without exposing numbered versions. If abandoned corrections matter, propose deciding what happens to the draft when the owner leaves. Auto-save and explicit discard are possible product choices. An acceptance check can compare the reader's text before and after publication while leaving persistence to engineering.

## Freeze a durable requirement baseline only when warranted

One file per work item: `.vibe/requirements/<work>.md` (work slug, normally Task ID). Maintain `.vibe/requirements/README.md` with id, title, status, current version and related Task IDs on create/activate/supersede. Use existing `draft`, `active`, `superseded` states, version, change log and supersession metadata. No alternate index, schema or fixed template for small tasks.

For complex work include metadata, goal/actors/scope, domain-grouped atomic rules and acceptance, constraints, non-goals, assumptions (owner/invalidation condition), open questions (blocking or not), related authority, source/approval, change history and supersession. Check atomicity, completeness, accuracy, derivation, traceability and proportionality. Activate only confirmed/evidence-derived rules without material conflict, or explicitly approved experimental rules. Do not activate inferred material product changes or work with a blocking question. An active baseline is not proof of implementation or verification.

If an active rule conflicts with new information, propose a change candidate; analyze impacted rules, docs, Tasks, code, interfaces, tests, data/migration and delivery risks. Preserve the old version and trace supersession only after approval; never silently overwrite an active rule or mix unrelated work into it. Stable cross-work rules belong in `AGENTS.md` only after user approval. Reference rather than duplicate.

Before registering implementation, reference the baseline path in `goal` and its acceptance in `doneWhen`; align the engineering specification and planned work with those criteria. A material change to registered criteria needs an approved replacement Task under the existing contract, not a direct edit of frozen fields. No implementation is authorized by a draft or an audit alone.

## Completion

Use the [business domain entry](../SKILL.md) for the final rule groups and acceptance scope. When freezing a baseline, verify unique IDs, sources, retained rules, relevant exceptions, versions and accepted changes against the index. Record the owner of each unresolved material decision and which part of the design depends on it. Persist only when durable value exists.
