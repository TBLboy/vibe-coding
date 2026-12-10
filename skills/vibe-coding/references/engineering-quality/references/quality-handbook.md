# Engineering quality

Verification is a falsifiable argument about behavior, not a test count. Derive an independent expected result from approved business rules, `doneWhen`, invariants, spec and retained contracts. A green test may observe the wrong subject, oracle, setup or environment.

## Business ↔ code ↔ test alignment

Start with relevant `AGENTS.md`, active requirement baselines via `.vibe/requirements/README.md`, Task acceptance, current decisions, actual production paths, configuration, tests/fixtures and incident evidence. For a whole-project audit, cover all relevant active rules. In forward trace, map every in-scope rule to real ingress, branches, state/effects, errors and observable acceptance. In reverse trace, inventory externally visible behavior, persistence, permissions, defaults, limits, fallbacks and integrations; trace material behavior back to authority, separating internal details.

Classify `missing-implementation`, `implementation-drift`, `missing-test`, `test-drift`, `undocumented-behavior`, `stale-business-logic`, `traceability-gap`, `conflict` and unknowns. Rank by impact/confidence, cite rule and actual file/symbol/test/observation, state the minimal correction or missing evidence. Static match, observed behavior, test coverage and actual-environment validation are different. Missing evidence alone is not proof of a defect. Audit-only requests do not authorize repairs; material semantic conflicts require user approval rather than code becoming business authority.

## Choose evidence by failure mechanism

| Risk/failure | Method |
|---|---|
| Invalid input/constraints | below/at/above boundaries, partitions, malformed/empty inputs, reject without side effects |
| Lifecycle/permissions | legal/illegal, terminal, duplicate and out-of-order transitions through real entrypoint; persisted effects |
| Interfaces/configuration/wiring | consumer/provider contracts, actual route/registration/defaults and retained consumers |
| Refactor/removal | characterize approved old behavior and compare actual new outcomes including errors |
| Retry/concurrency/transactions | deterministic interleaving or fault injection, partial failures, cleanup/recovery; not sleep-only proof |
| Transformation/invariants | independent oracle, known examples, property/metamorphic checks and reproducible seeds |
| Migration/performance/hardware | representative data/environment, compatibility, rollback, workload/threshold and repeated samples when material |

Trace actual production ingress and dependencies. Unit tests prove local logic; integration/contract tests prove wiring; E2E/manual/visual/representative environment tests prove corresponding operational claims. Mock only dependencies not under test. Derive expected outcomes and absence of prohibited effects before looking at implementation output. Inspect test collection/assertions/fixtures/mocks; a non-crash, import or mock invocation is insufficient for a real behavior claim. For consequential claims use a safe known failure/counterexample or reversible isolated fault when feasible. Note uncovered critical interactions and limits.

Risk `quick`: targeted check/readback; `standard`: behavior plus adjacent regression and integration when boundary changes; `strict`: evidence covering consequential contracts/data/security and required representative environment. Fast/balanced can require deep verification; risk is not a policy switch. Only strict policy adds mandatory independent review, including small implementation. No mandatory full suite for every edit.

## Execute and bind actual evidence

Exploratory checks can occur during implementation. Before final registered checks, use `begin_verification` with explicit covered relative artifacts, relevant unchanged dependencies (requirements, config, harness, lockfile), relevant targets and justified exclusions. Use the actual execution root; refer to [Codex operations](../../codex-operations/SKILL.md). Do not assume every Git change is included in an explicitly scoped fingerprint. Code/file work requires real file evidence. For genuinely non-file work declare structured `nonFileChecks` (name, target, revision, status, result, limitations); reconfirm external target/revision/results before claiming completion. Do not substitute a non-file declaration for file verification. A digest proves file freshness, not that tests ran or that external state stayed unchanged.

Record actual command, exit/result, relevant output, acceptance coverage, environment and limitations in existing `verification.checks`, `summary`, `limitations` and `nonFileChecks` when applicable; no new command/evidence objects. Inspect failures, skips/uncollected cases, truncation and flakes. Diagnose implementation, oracle, requirement, harness or environment issues; use the smallest discriminating check. Never fabricate results or weaken checks to pass. If covered inputs change, invalidate and re-run final checks. Essential unverified acceptance requires failure or block. `not_applicable` needs a real reason and valid alternate inspection where appropriate, not missing infrastructure.

## Strict review and completion

After valid verification, use a fresh native child as defined in [reviewer prompt](../../reviewer/SKILL.md). Provide requirements, acceptance, real production paths/diff, scope and evidence. The Reviewer examines failure modes and acceptance independently; main Agent owns implementation, repairs, validation and Task. No special read-only sandbox or custom reviewer runtime; do not use Reviewer for fixes. The child’s findings are not execution evidence. Bind the verdict to the exact Task/evidence, invalidate on detected mutation, and accept only a real successful child result. CLI cannot independently attest child identity or all transient writes. Conditional/no-go repair stays within scope and the existing two-round cap; product decisions immediately block. No downgrade or self-review substitution.

Report per-claim evidence, remaining gaps, impact and next action; pending strict review is not completion. Consult relevant indexed lessons when choosing checks; historical evidence is not proof for current inputs. Persist only future-useful validation facts. An audit can be complete while findings remain unresolved; product completion requires current sufficient verification and the required review.
