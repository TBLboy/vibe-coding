# Agent Instructions: Vibe Coding Codex

This repository is a single-host Codex plugin. The branch root is the only plugin root, install root, and build root. Treat this as the product source of truth; do not recreate a nested package or a second runtime adapter.

## Read first

1. `README.md`
2. `docs/ARCHITECTURE.md`
3. `docs/DECISIONS.md`
4. `docs/TEST-MATRIX.md`
5. `docs/VERIFICATION.md`
6. The relevant domain entry under `skills/vibe-coding/references/`

## Hard constraints

- Keep one Codex implementation. Do not add a second host runtime, second plugin entry, compatibility router, extra host-suffixed runtime directory, or package wrapper.
- Keep the plugin manifest at `.codex-plugin/plugin.json`, the route Skill at `skills/vibe-coding/`, and the CLI entry at `scripts/vibe.mjs`.
- Keep `.vibe/` as the single project memory root. Do not create a second memory root in a subrepository or worktree.
- Keep device-private Workbench state under `$CODEX_HOME/vibe-worklog/<root-hash>/`. Do not infer or read old state directories during normal operation. Migration requires explicit `VIBE_WORKBENCH_LEGACY_STATE_DIR`.
- Preserve the existing Task schema, state-machine transitions, evidence rules, reviewer digest binding, and Workbench protocols.
- Do not change provider configuration, model permissions, unrelated credentials, or user-owned project data as a side effect of a code change.
- Do not force Task creation for ordinary one-turn work. Use the recorded policy and durable signals.
- Keep documentation and tests free of obsolete host adapters and nested-package assumptions.

## Working method

- Read the current code, tests, and relevant `.vibe/` records before changing behavior.
- Make the smallest coherent change. Do not reintroduce abstractions solely for hypothetical reuse.
- Keep one canonical source for each rule; update dependent docs and tests when a contract changes.
- Every new behavior needs a test, or an explicit explanation of why the layer cannot test it.
- Run `npm run typecheck`, `npm run test:core`, and `npm run test:codex` before claiming completion. Update `docs/TEST-MATRIX.md` when coverage changes.
- If an unresolved product decision is necessary, ask one focused question and give a recommended option. Otherwise continue with the decisions already recorded in the repository.