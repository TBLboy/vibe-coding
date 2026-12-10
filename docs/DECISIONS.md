# Decisions

## D-001: Branch root is the plugin root

**Status:** accepted

The branch root is the single source, install, and build root. `.codex-plugin/` holds manifest metadata; it is not a nested project root. `skills/`, `runtime/`, `scripts/`, `tests/`, `schemas/`, `shared/`, and `docs/` sit directly under the branch root.

## D-002: One runtime, no compatibility layer

**Status:** accepted

Only the Codex implementation is maintained here. There is no second host runtime, no adapter namespace, no host-selection router, and no placeholder wrapper for another implementation. Product capabilities that are genuinely shared remain in `runtime/core/`, `shared/team-contracts/`, and `schemas/`; compatibility-only code is removed.

## D-003: Workbench state is Codex-scoped

**Status:** accepted

Device-private state is keyed by the canonical project root and stored under `$CODEX_HOME/vibe-worklog/<root-hash>/`. The default is `~/.codex/vibe-worklog/<root-hash>/`. Binding and credentials are never written into `.vibe/` or another shared asset tree.

## D-004: Legacy migration is explicit

**Status:** accepted

The CLI does not infer an old state directory. An operator must set `VIBE_WORKBENCH_LEGACY_STATE_DIR` to an absolute per-project directory. Migration copies only missing entries, leaves existing Codex state untouched, and records a completion marker.

## D-005: Task and review contracts stay stable

**Status:** accepted

This cleanup changes packaging and host boundaries, not the public Task schema, transition semantics, evidence freshness rules, or reviewer digest binding. Any future change to those contracts requires a new requirement baseline and regression evidence.

## D-006: Release output is generated at the root

**Status:** accepted

`npm run build` compiles `runtime/cli.ts` and its import graph into root-level `dist/`, copies the engineering template, and verifies manifest/Skill/CLI version agreement. The installed release has no runtime npm dependency.