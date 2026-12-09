# Vibe Coding — Shared Engineering Pack

One product, two host implementations, one `.vibe/` asset contract. This repository keeps the existing OpenCode V2 implementation and shared Core, and adds the native-first Codex adapter. There is no second Task Schema, project identity or asset root.

| Location | Responsibility |
|---|---|
| `runtime/core/`, `schemas/`, `shared/team-contracts/` | Shared policy, Task semantics, evidence and asset contracts |
| `runtime/opencode/`, `skills/`, `scripts/vibe_v2_installer.py` | Existing OpenCode implementation |
| `runtime/codex/`, `codex-plugin/` | Codex adapter, generated JavaScript release and on-demand methods |
| `.agents/plugins/marketplace.json` | Local Codex marketplace |

For Codex installation, update, limits and validation see [codex-plugin/README.md](codex-plugin/README.md). For maintainers: `npm ci`, `npm run verify:codex`, then `npm run verify` (the latter also exercises the existing OpenCode/Workbench suite, requiring the sibling Workbench source for two integration tests). The Codex release ships compiled JS, not the OpenCode adapter or its Session tools.

## Existing OpenCode V2 documentation

> OpenCode package: personal V2 framework for OpenCode. It contains two primary Agents (`vibe-build`, `vibe-design`) and two bounded subagents (`vibe-engineering-spec`, `vibe-reviewer`). Local regression results and host-validation limits are recorded separately; this package is not declared production-ready for every OpenCode V2 build.

Vibe Coding V2 is a deliberately small, policy-driven framework for OpenCode. It preserves useful engineering discipline while removing mandatory process ceremony.

## The model

```text
OpenCode Session (select one primary role)
  ├─ vibe-design
  │    └─ when justified → vibe-engineering-spec
  │         repository-grounded engineering design
  │
  └─ vibe-build
       └─ strict Task only → vibe-reviewer
            independent read-only review

Session + Policy
       ↓
Understand what matters
       ↓
Clarify / design / decompose only when useful
       ↓
Implement → Verify → (Strict review only) → Deliver
       ↓
Persist durable facts only
```

Four first-class concepts only:

- **Session** — user-facing context and current mode.
- **Policy** — `fast`, `balanced` or `strict`; controls process depth.
- **Task** — optional persistent work unit; mandatory for strict engineering implementation or engineering work needing durable tracking; ordinary consultation without tracking needs creates none.
- **Project Memory** — project rules and durable facts, not an action transcript.

Agent roles are capabilities, not additional Runtime state concepts.

## Non-negotiable decisions

- No compatibility with, or migration from, any previous framework.
- No independent reviewer toggle. `fast` and `balanced` Task policies never invoke the reviewer; a `strict` Task requires reviewer `go` before completion, regardless of later Session switches. Reviewer can independently locate current files/lines, read bounded pages of authorized artifacts and request fixed-parameter Git diffs using its bounded read-only tools; no arbitrary shell or test execution. Native background reviewer launches stay pending until Runtime reads the bound child's successful terminal result; see the [completion protocol](docs/03-STATE-MACHINE.md).
- `vibe-design` owns business meaning, requirement baselines, business/specification alignment and final engineering-step planning. When a confirmed baseline and material implementation ambiguity justify it, Design may delegate task-specific engineering design to `vibe-engineering-spec`.
- `vibe-engineering-spec` is a bounded, read-only engineering-design subagent except for creating a new task-specific specification under `.vibe/docs/specs/`. It cannot implement code, control Tasks, access Session Working Memory/Task lifecycle records/device-private sync metadata, invoke nested Agents or Reviewer, or perform verification.
- `vibe-build` owns implementation, verification and the current Runtime Task lifecycle. Only it may invoke `vibe-reviewer`, and only through the existing strict authorization mechanism.
- Task policy is frozen when the Task starts; changing Session mode affects new work only.
- No Goal runtime, Run state machine, event-sourced operation ledger, SQLite projection, standalone Evidence model, default MCPs or third-party workflow plugins.
- No logs for file reads, searches, shell commands, ordinary retries or intermediate actions.
- Each Session has one `current-session.md` with Build/Design Working Memory sections, updated through the version-bound `vibe_session_memory` tool when useful cognition changes and retained after completion. Only the current role's bounded historical data is injected. Project-level `progress.md` remains for durable facts; neither is rewritten every action. Template v6 requires the matching plugin; existing projects/files are not silently migrated.
- Context is acquired selectively; native OpenCode compaction and existing Task/Memory recovery are used without a second context service or changes to model/provider configuration. See [context and integration contract](docs/08-OPENCODE-INTEGRATION.md).

## Current Task / step-planning boundary

The current Runtime Task remains one JSON lifecycle record. It does **not** yet contain explicit Business Logic Baseline references, Engineering Specification references or a nested `steps` collection.

`vibe-design` can produce an ordered durable plan under `.vibe/docs/plans/`; the current `a-task-decompose` contract treats plan items as future work and `vibe-build` creates/registers the Task when implementation starts. This is the current implementation contract, not a resolution of the earlier product proposal for one parent Task containing all implementation steps and links to its baseline/specification.

That proposed parent-Task/step model remains a separate design decision. Do not silently treat the current plan file as if it were embedded in or automatically linked from Task JSON.

## Start here

Release status and verified boundaries: [`RELEASE_NOTES.md`](RELEASE_NOTES.md).

1. Read [`AGENTS.md`](AGENTS.md) before modifying this package.
2. Read [`docs/00-START-HERE.md`](docs/00-START-HERE.md).
3. Treat [`docs/01-PRODUCT-CONTRACT.md`](docs/01-PRODUCT-CONTRACT.md) and [`docs/11-DECISIONS.md`](docs/11-DECISIONS.md) as the approved product baseline.
4. Read the Agent contracts in `runtime/opencode/agents/` and the role-specific Skill routing before changing delegation or authority.
5. Use the state/data/memory/prompt/test documents as implementation contracts.
6. Do not claim production readiness until the exact target OpenCode host passes the specialist permission, delegation, model-inheritance and existing Build/Reviewer smoke tests.

## Layout

```text
AGENTS.md                         Instructions for the Agent refining this package
README.md                         Overview and handoff entry point
docs/                             Canonical product and engineering contracts
schemas/task.schema.json          Current minimal persisted Task shape
runtime/core/                     Small pure TypeScript reference logic
runtime/opencode/agents/          Two primary Agents + two bounded subagents
runtime/opencode/plugins/vibe-v2/ OpenCode plugin adapter
skills/                           22 managed V2 capability Skills
tests/                            Core behavior and package-shape tests
evaluations/                      Reusable evaluation cases and fixtures
scripts/                          Conservative installer and installer tests
```

## Run tests

Requires Node.js 22.6 or newer for built-in TypeScript type stripping, Python 3 and the project dependencies installed from `package-lock.json`.

```bash
npm ci
npm run verify
npm run typecheck:core
```

`npm run verify` runs core, installer and evaluation tests. `npm run typecheck:core` uses the package's TypeScript development dependency. These checks do **not** prove that the plugin or Agent permissions work in your exact OpenCode build. Follow [`docs/08-OPENCODE-INTEGRATION.md`](docs/08-OPENCODE-INTEGRATION.md) and the host smoke-test matrix.

## Install V2

The bundled installer manages four V2 Agent files, the V2 runtime files, the V2 plugin entry, managed Skills/docs/schemas and its own installation state. It preserves existing model, provider, MCP, credential and unrelated plugin configuration. It creates a timestamped backup beneath the target OpenCode config directory before every write.

```powershell
python scripts/vibe_v2_installer.py install --root .
python scripts/vibe_v2_installer.py verify --root .
python scripts/vibe_v2_installer.py uninstall
```

Use `--opencode-home <path>` to test against an isolated profile. `uninstall` removes only unchanged files whose hashes still match V2 ownership; modified files are preserved. It restores plugin/default-agent configuration only when V2 originally added or replaced it.

The installer tests cover four managed Agent files. Actual specialist discovery, permissions, child model inheritance, background handoff and create-only collision behavior still require live validation on the exact target OpenCode build.

## Managed V2 capability Skills

The installer includes 22 managed Skills. `vibe-build`, `vibe-design` and `vibe-engineering-spec` have role-specific routing/allowlists; shared Skills do not transfer authority. The specialist receives only its six approved engineering/research Skills. See `docs/06-AGENT-CONTRACT.md`, `docs/08-OPENCODE-INTEGRATION.md` and the Agent files for canonical boundaries.

No parallel-writer orchestration or unrestricted Agent graph is introduced. The only intended subagent paths are Design → Engineering Spec (when justified) and Build → Reviewer (strict Task authorization).

## Current verification boundary

The local package test suite and typecheck should be rerun against the exact delivered tree. The historical `VERIFICATION.md` and `RELEASE_NOTES.md` retain earlier snapshots and must not be read as proof that the newly added specialist has passed live host or real-model evaluation.
