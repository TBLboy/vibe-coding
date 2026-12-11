# Test Matrix

## Commands

| Command | Scope | Notes |
|---|---|---|
| `npm run typecheck` | Core and Codex TypeScript | Runs `tsc --noEmit` over the runtime and Codex tests |
| `npm run test:core` | Product rules, shared contracts, Workbench, e2e | Includes Task, evidence, memory, team, and Workbench tests |
| `npm run test:codex` | Codex package and plugin regressions | Includes package layout, Skill routing, Task lifecycle, reviewer, and worker tests |
| `npm run verify` | Build plus typecheck plus both test groups | Required release gate |
| `python scripts/verify-codex-schema.py` | Optional independent Draft 2020-12 schema oracle | Requires Python `jsonschema`; no host or network credentials |

The build test uses an isolated temporary plugin copy containing only `.codex-plugin/`, `dist/`, `scripts/`, and `skills/`. It proves the branch-root package can initialize a project and complete a Task without a second runtime tree.

## Coverage map

| Area | Representative tests |
|---|---|
| Task state machine | `tests/task-machine.test.ts`, `tests/task-policy.test.ts`, `tests/codex-task.test.ts` |
| Task records and evidence | `tests/task-record.test.ts`, `tests/artifact-evidence.test.ts` |
| Project memory | `tests/memory-root.test.ts`, `tests/memory-policy.test.ts`, `tests/codex-project.test.ts` |
| Package and Skill layout | `tests/codex-package.test.ts`, `tests/codex-skill-layout.test.ts`, `tests/codex-boundaries.test.ts` |
| Engineering judgment in routed domain entries | `tests/codex-skill-layout.test.ts` checks that the business inference tests, counted conclusions, behavior-only acceptance, value criteria, change impact, fault diagnosis and reviewer verdict criteria are reachable in the packaged entry text. Assess application separately with matched before/after user scenarios and a held-out case. |
| Strict reviewer binding | `tests/codex-review-binding.test.ts` |
| Workbench state and sync | `tests/team-device-state.test.ts`, `tests/team-sync-plan.test.ts`, `tests/team-mirror.test.ts` (bounded pages, budget resume, backlog, batch resolve, converged-conflict cleanup), `tests/team-scan.test.ts`, `tests/team-conflicts.test.ts` |
| Worker lifecycle and resilience | `tests/codex-workbench.test.ts`, `tests/codex-worker-resilience.test.ts` |
| Codex CLI plus worker with a real server | `tests/workbench-e2e.test.ts` |
| Shared protocol bytes | `shared/team-contracts/contracts-sync.test.ts` |

## Environment limits

`tests/workbench-e2e.test.ts` starts a real Workbench server only when it can locate one. Set `VIBE_WORKBENCH_SERVER` to the absolute server entry path to run it explicitly. If no server is available, that test is skipped and must be reported as an unverified environment boundary, not a pass.

A complete release check also needs an isolated `CODEX_HOME` with no old state directory, a marketplace install from the repository root, and a CLI version/init/Task smoke test. Host-level permission and marketplace behavior are outside a TypeScript unit test and must be recorded separately.
macOS lifecycle acceptance (2026-12-11): tested the managed marketplace install, same-version update, and uninstall in a temporary Codex profile with a real launchd job and a loopback Workbench using its own SQLite store. Checked SSE download, filesystem-triggered upload, SIGKILL recovery with a change written during downtime, update followed by another download, and byte preservation of binding, credentials, registry and project logs after removal. Desktop exit, full machine reboot and Windows are not covered by this run.
