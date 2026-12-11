# Engineering delivery

Deliver an approved increment through the actual execution path, with the smallest coherent change and retained behavior. Use native planning, file, terminal and Agent tools as needed; no fixed stage runner.

## Establish the change boundary

- Read `AGENTS.md`, relevant approved baseline/spec/Task, current code, tests, configuration and Git status/diff. Identify user changes, existing interfaces, production ingress and current failure; do not overwrite unrelated work. Recover a known Task with `task get` and its existing frozen policy; do not start a duplicate or take over an external Task. Read [Codex operations](../../codex-operations/SKILL.md) for Task mutations.
- Map affected contracts/capabilities as add, modify, preserve, replace, remove or unknown, with real consumers, defaults, errors, persistence, permissions, cleanup and operational assumptions. Every removed responsibility needs an authorized retirement or replacement. Unknown consumers remain unknown; a reference search alone does not prove absence of a contract.
- For consequential work choose complete slices: rule → behavior → entrypoint/wiring → implementation → test. Prefer existing extension points, characterization checks for fragile behavior and direct changes over wrappers/parallel implementations. Establish compatibility and rollback when necessary; do not preserve known defects as approved rules. A small edit needs only proportionate inline reasoning.

### Worked example: a saved change disappears on refresh

The edit form shows the new value, but the detail view shows the old one. A failed write predicts an old value at the authoritative store. A stale read predicts the new value there. Check the saved revision for the same object and tenant through an authorized read before replaying the write or clearing a cache. If the old value is present, trace validation and commit. If the new value is present, trace the read path and revision served. If the observation comes from a replica, establish its freshness before drawing either conclusion. Verify the eventual fix by saving and reopening through the affected public entry.

## Implement and reconcile

Use native tools and preserve local ownership, dependency direction, input/error contracts and user changes. Verify real registration/configuration/entrypoints, not only a helper or file existence. Implement positive and negative behavior, failure, retries, cancellation and cleanup where relevant. No placeholders posing as success, swallowed failures, fake evidence, hardcoded environment assumptions or secrets in logs. Do not deploy, push, migrate real data or use destructive Git operations without authority.

Run focused checks and inspect the actual diff after meaningful slices. Trace forward from approved rules to production behavior and evidence; backward from old interfaces/duties to preserved consumers/defaults/failure paths. Inspect changes to tests and configuration; unexplained losses remain findings. Do not adjust the oracle merely to turn tests green.

If new evidence creates a product/public-interface/security/data/cost/irreversible choice, stop affected work and obtain user authority. A local reversible choice can proceed; record material recoverable decisions in the existing Task during prepare/implement and reconcile the current specification/knowledge. If decisions invalidate verification, use the existing invalidate/resume lifecycle. Materially changed approved acceptance needs a new authorized Task and baseline supersession, never edits to frozen criteria. Reassess risk without silently changing the user's selected policy.

## Verification and delivery

Use [engineering quality](../../engineering-quality/SKILL.md) to select evidence. For registered work use `begin_verification` with real covered artifacts before final checks, then submit actual `verification_passed` / `verification_failed` through the CLI; invalidate stale inputs and reverify. Use `block` and the exact recovery action when an essential decision or environment is missing. Strict Tasks complete only after a fresh native Reviewer returns a bound `go`; repair and reverify as the state machine requires. Do not edit Task JSON directly, create a parallel task, or claim completion while review/verification is pending.

Report changed behavior, material decisions, tests with actual results/limitations, unresolved findings and next action. Completion requires approved acceptance, production wiring, retained/authorized-retired behavior, current evidence and required review. Update only durable changed facts in existing `.vibe` records, and reconcile relevant technical knowledge when implementation changes its mechanism. Preserve history, baseline authority and unrelated edits.
