# Vibe Coding for Codex

This branch is a **single-host Codex plugin**. The repository root is the plugin root, the install root, and the build root. There is no nested package root and no second runtime adapter.

## What it provides

- A single routing Skill at `skills/vibe-coding/`, with on-demand domain references under `skills/vibe-coding/references/`.
- A deterministic CLI at `scripts/vibe.mjs` for project initialization, Task lifecycle, evidence, strict-review binding, and Workbench operations.
- A plugin-owned Workbench worker with a 10-second periodic sync cycle and a 2-second file-change debounce.
- Shared `.vibe/` project memory and the existing Task schema, state machine, and verification contracts.
- A local Codex marketplace descriptor at `.agents/plugins/marketplace.json`; its plugin source is the repository root (`"."`).

## Repository layout

```text
.codex-plugin/           Codex plugin metadata (not a second project root)
.agents/plugins/         Local marketplace descriptor
runtime/                 Codex CLI, Task, project, and Workbench implementation
runtime/core/            Retained product rules and Task semantics
skills/vibe-coding/      The installed Codex Skill and its domain references
shared/team-contracts/   Workbench and project asset contracts
schemas/                 Public Task schema
scripts/                 Build, CLI entry points, and schema oracle
tests/                   Core, Codex, Workbench, and end-to-end tests
docs/                    Architecture, test matrix, decisions, and verification notes
dist/                    Generated JavaScript release output (not source)
```

Runtime code lives directly under `runtime/`, with no host-suffixed subdirectory or nested plugin package. `.codex-plugin/` is only the Codex metadata directory required by the plugin manifest.

## Install and run

Requirements: Node.js 22.6 or newer and npm.

```powershell
npm ci
npm run build
node scripts/vibe.mjs --version
```

The build compiles the actual runtime import graph into root-level `dist/`, copies the engineering template, and checks that the manifest, Skill, and CLI versions agree. The installed plugin needs only `.codex-plugin/`, `dist/`, `scripts/`, and `skills/`; it has no runtime npm dependency.

The local marketplace descriptor points at this repository root. In a clean Codex profile, install the plugin from that local marketplace and run the CLI smoke test before relying on automatic Workbench sync.

## Workbench state

Project files and `.vibe/` remain inside the project. Device-private binding, credentials, conflict recovery, and worker state live under:

```text
$CODEX_HOME/vibe-worklog/<root-hash>/
```

When `CODEX_HOME` is unset, the default is `~/.codex/vibe-worklog/<root-hash>/`.

If an existing installation has private state in an old per-project directory, set `VIBE_WORKBENCH_LEGACY_STATE_DIR` to that directory's absolute path. The CLI copies only missing entries once and records a completion marker. It never guesses an old location or overwrites current state.

## Verification

```powershell
npm run typecheck
npm run test:core
npm run test:codex
npm run verify
```

`npm run test:core` covers the retained product rules, shared contracts, Workbench behavior, and the Workbench end-to-end test. `npm run test:codex` covers Codex package, Skill, Task, reviewer, and worker regressions. See [docs/TEST-MATRIX.md](docs/TEST-MATRIX.md) for the coverage map and environment limits.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Test matrix](docs/TEST-MATRIX.md)
- [Decisions](docs/DECISIONS.md)
- [Verification notes](docs/VERIFICATION.md)