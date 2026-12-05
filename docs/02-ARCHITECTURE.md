# Architecture

## 1. Four first-class concepts

### Session

The user-facing OpenCode conversation. Owns the current selected mode and current recovery pointer. Mode is persisted per OpenCode session ID by the plugin. A Session selects one primary Agent role.

### Policy

One of `fast`, `balanced`, or `strict`. Policy determines how much process is required. It does not select a separate workflow implementation.

### Task

An optional durable work unit created only when persistence/recovery is useful, except strict engineering implementation and engineering work needing durable tracking where it is mandatory (not ordinary consultation). A Task snapshots its policy at start and keeps it until completion/cancellation.

### Project Memory

A small set of human-readable project facts: project `AGENTS.md`, requirements, docs, indexed lessons, `.vibe/sessions/<session-id>/current-session.md`, `.vibe/progress.md`, task files when needed, optional durable plans under `.vibe/docs/plans/`, and project Skills under `.opencode/skill/`. It is not a transcript. Agent-owned selective retrieval and knowledge maintenance follow `05-MEMORY-CONTRACT.md`; Runtime injects identifiers and paths plus the bounded current-role Session Working Memory, never all project knowledge.

## 2. Agent and Runtime boundaries

The two primary roles are alternatives selected for a Session. Their subagent paths are intentionally narrow:

```text
OpenCode Session
  └─ selected primary Agent
       ├─ vibe-design
       │    └─ when a confirmed baseline + material implementation ambiguity justify it
       │         └─ vibe-engineering-spec (subagent)
       │              ├─ repository/source/document investigation
       │              ├─ architecture and technical trade-offs
       │              └─ task-specific Engineering Specification
       │
       └─ vibe-build
            ├─ implementation + risk-appropriate verification
            └─ strict Task only
                 └─ vibe-reviewer (read-only subagent)

Project files
  ├─ AGENTS.md
  └─ .vibe/
       ├─ sessions/<session-id>/current-session.md (Build/Design working cognition when useful)
       ├─ docs/specs/             (task-specific Engineering Specifications)
       ├─ docs/plans/             (optional durable Design step plans)
       ├─ progress.md             (only if durable facts changed)
       └─ tasks/<task-id>.json    (one canonical Runtime Task record when needed)
```

`vibe-engineering-spec` is a delegated design capability, not a new Runtime lifecycle concept. It uses a fresh child context and its own deny-first permissions. It cannot invoke nested Agents, control Tasks, access private Session/Task/sync records, implement code or run verification. Its only intended durable write is a new Engineering Specification under `.vibe/docs/specs/`; the current native path permission does not enforce create-only semantics, so collision handling still needs host validation.

`vibe-reviewer` remains independent, read-only and available only through Build's existing strict authorization mechanism. The Engineering Spec child and Reviewer cannot invoke each other.

## 3. What is not a first-class concept

- **Run:** an OpenCode/model invocation is a host/runtime detail, not a project state object.
- **Goal:** product goals are ordinary requirements/project facts, not a runtime object or gate.
- **Evidence:** verification output is a field inside the Task or a concise completion summary; no standalone evidence graph.
- **Reviewer:** a phase available only to strict Tasks, not a global step or independently configurable subsystem.
- **Engineering Spec Agent:** a delegated engineering-design role, not a new Task/Run state machine or project service.
- **Ledger/projection:** no event sourcing, SQLite projection, or dual source of truth.

## 4. Persistence and current step-planning boundary

Use plain files. There is no database in V2 baseline.

- Session mode and active-Task pointer: OpenCode plugin storage keyed by `sessionID`; the Task JSON remains canonical; registered lifecycle writes are Runtime-owned, with a project-scoped integrity/ownership receipt and version-bound verification.
- Task: one JSON file per persistent Task. The current schema stores goal, acceptance, policy, lifecycle, decisions, verification and optional review; it does not yet contain explicit baseline/specification path references or a nested `steps` collection.
- Design plan: when useful, VibeDesign may persist an ordered step plan under `.vibe/docs/plans/<work-slug>.md`. The current plan is separate from Runtime Task state; Build registers a Task from the ready plan when implementation starts. There is no automatic link or step-level Runtime status in the current schema.
- Current session: one Session-specific Markdown file, Build and Design sections; useful cognition is retained after completion. The tool updates only the active role under the sync state lock; context reads after existing sync.
- Progress: one Markdown project-facts summary, updated only on meaningful durable changes.
- Project rules: root `AGENTS.md`.

The separate plan-file model is the current implementation contract. It is not the earlier proposed model of one parent Task embedding all steps and references to its Business Logic Baseline and Engineering Specification. That change requires a separate Task data/lifecycle design; do not infer it from the current implementation.

No fact should be duplicated across several files without a clear reason. If a Task file contains the detailed acceptance criteria and verification, `progress.md` should summarize the durable outcome rather than copy the Task.

## 5. Dependency policy

The default baseline has no third-party runtime integration, MCP, Goal plugin, database, or package dependency beyond the OpenCode plugin API provided by the host. Any later integration is opt-in and requires a concrete use case, version pin, permission review, and integration test.

## 6. Error boundaries

- A mode storage read that is absent or invalid defaults to `balanced`.
- A plugin failure must be visible; do not silently claim mode switching works if storage failed.
- Missing optional project memory is not a fatal error; create it only when useful.
- Invalid Task transitions must fail closed rather than mark the Task complete.
- Reviewer failure or unavailable reviewer in strict mode must not silently bypass the review gate.
- Verification environment failure must be reported; never fabricate a pass.
