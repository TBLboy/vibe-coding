# Locked Decisions

These decisions are approved for the first V2 implementation. Do not reopen them during routine implementation.

| ID | Decision | Reason |
|---|---|---|
| D-01 | Clean-room rewrite; no old-framework compatibility or migration | Prevent legacy architecture from contaminating the new core |
| D-02 | Four concepts only: Session, Policy, Task, Project Memory | Keep the mental model small |
| D-03 | New Session defaults to balanced | Efficient default for everyday development |
| D-04 | Only explicit `/fast`, `/balanced`, `/strict` commands change mode | No keyword/agent-output mode switching |
| D-05 | No independent reviewer toggle | Review depth is bound to Session/Task policy |
| D-06 | Fast and balanced Task policies never invoke reviewer | Avoid review overhead and scope expansion on ordinary tasks |
| D-07 | Strict engineering implementation and engineering work needing durable tracking require a Task and reviewer `go` after verification; ordinary consultation without durable tracking does not | Strict is the explicit high-discipline path; user-approved mode experience clarification, no gate changes for registered Tasks |
| D-08 | Task policy is frozen when the Task starts | Session mode changes must not bypass or mutate in-flight rules |
| D-09 | Task creation is conditional in fast/balanced | Do not create tracking artifacts for trivial one-turn work |
| D-10 | Verification is required and risk-proportionate; automated tests are conditional on applicability | Correctness without test ritual |
| D-11 | Project Memory stores durable facts, never action logs | Future usefulness over historical completeness |
| D-12 | `current-session.md` and `progress.md` have distinct purposes and conditional write triggers | Avoid duplicate summaries and unnecessary writes |
| D-13 | Task JSON is the only persistent Task record; review is nested in strict Task | No Run/Evidence/Review record graph |
| D-14 | No Goal runtime, event ledger, SQLite projection, or third-party MCP/plugin bundle | Remove duplicate state and unnecessary dependencies |
| D-15 | Strict review gets at most two automatic repair rounds | Prevent unbounded loops |
| D-16 | No parallel writer orchestration in the first version | Reduce coordination and state complexity |
| D-17 | Reviewer invocation is hard-gated by a one-time permit validated against the active Task JSON | Prevent accidental review in fast/balanced and preserve strict review after a Session mode switch |
| D-18 | Recovery snapshots are per Session; `progress.md` is project-wide | Avoid multiple Sessions overwriting each other’s current-work context |

## Not decided yet (engineering validation, not product ambiguity)

- Exact minimum OpenCode V2 version. Pin after live plugin/permission smoke tests.
- Exact installer implementation. Build only after runtime acceptance; it must preserve unrelated user configuration.
- Whether a later release needs automated cleanup of old plugin-storage mode keys. Not required for core behavior.

These open items do not authorize adding new workflow concepts or external dependencies.
| D-19 | User-approved V2-compatible capability Skills are installed as a managed optional pack and routed by the primary Agents according to role | Preserve high-value specialist techniques without restoring the legacy lifecycle architecture |
| D-20 | Superseded by D-28: retire the independent Git-based project memory archive Skill | Workbench provides routine log persistence and synchronization; historical archives remain untouched and independent database backups remain necessary |
| D-22 | The runtime resolves one memory root per project (nearest ancestor owning `.vibe/`) and injects its absolute path plus the registered Task into every Session context | Sub-repositories and worktrees must share the project memory; recovery after compaction must not depend on the Agent remembering the active Task |
| D-23 | A strict Task can close only after Runtime accepts the successful reviewer result correlated to that Task's consumed permit | Admission, a running launch or a hand-written `review.verdict: go` must not satisfy the strict gate |
| D-24 | The reviewer stays read-only with no shell; independent investigation uses native read plus the bounded `vibe_review_search` locator, whose `read` kind serves authorized artifact pages and whose `diff` kind serves fixed-parameter Git output for authorized artifacts, all under the existing strict review authorization | User-approved independent evidence acquisition; no broad shell/grep grant, no caller-supplied Git parameters and no independent test execution. Main records exact commands and results in `verification.checks` |
| D-25 | Superseded by D-33: previously deleted Session recovery files when no resumable work remained | Historical deletion rule; must not run against dual-role Working Memory |
| D-26 | Skill routing triggers and Skill `description`s carry the user's own-language aliases first (Chinese now), and the main Agent must match a named workflow action against the routing table before improvising | VIBE-FW-ROUTE-001: English-only triggers let a Chinese request (归档) bypass the registered Skill and produce a silently degraded parallel flow; the alias layer preserves explicit routing and is guarded by a package test |
| D-27 | Strict review adapts to native background subagents by binding the child at launch and retrieving its successful terminal result on natural parent continuation | User-approved repair for OpenCode 2.3.0's background-only tool; preserve the authorization/identity/freshness gates without timers, polling or parent-authored verdicts. Canonical protocol: `03-STATE-MACHINE.md` |
| D-21 | Requirement baselines are per work item under `.vibe/requirements/<work>.md` with a `README.md` index; cross-work rules are distilled into `AGENTS.md` | A project runs many pieces of work; one shared requirements file mixes unrelated rules, versions, and change control |
| D-28 | Retire six managed Skills: `a-project-archive`, `b-multi-role-ux-audit`, `b-concise-communication`, `b-plan-stress-test`, `b-jetson-robot-policy-deployment`, `b-opencode-model-config`. Keep 22; concise/direct/efficient/focused communication is the Main Agent default, and `b-web-research-tooling` remains an independent online retrieval Skill | User-approved scope reduction; preserve historical archives, user-edited files and unrelated configuration; no Runtime or Workbench changes |
| D-29 | Declared engineering risk is recorded on the Task (`engineeringRisk`) and never gated: fast/balanced may implement strict-risk work, the Agent states the concrete category and reason once and suggests `/strict`, and mode alone decides whether the reviewer runs | The user is the final observer of risk; a model-judged risk gate blocked ordinary work. Replaces the `begin_implementation` rejection; verification depth still follows risk and every strict review rule is unchanged |
| D-30 | Superseded by D-34: project-scoped Skills previously used `<project>/.opencode/skill/<id>/SKILL.md` | Historical host-specific path; do not restore it as a Workbench public sync standard |
| D-31 | The installer trims superseded built-in agents: `plan` is disabled, `build`, `general` and `explore` are hidden, user fields inside those entries are preserved, and uninstall restores the prior values | `plan` duplicates the Session-mode concept without editing files, and the other three are superseded by vibe-build/vibe-reviewer. `build` stays loadable as the host's fallback when `default_agent` is unusable; hidden is visibility, not a security boundary |
| D-32 | Role checks split by purpose: implementation privileges (Task control, workspace tools, Session mode) use the allow-list `vibe-build`; workspace-sync eligibility uses the deny-list "top-level and not `vibe-reviewer`"; context injection gives Task/Strict/reviewer policy only to `vibe-build` and shared memory facts to everyone else | `agent-role-split` AUTH-01, AUTH-03 and AUTH-06 pull in different directions: a privilege must be explicitly granted, a future primary Agent must sync without a role-list edit, and a design Session must never be told to run implementation lifecycle. Unknown top-level Sessions therefore sync but gain no privilege; identity lookup failures and conflicting tool/Session identities cannot grant implementation authority |

## Product refinement

| D-33 | Session Working Memory is one Session-bound file with fixed Build/Design sections; read/replace has identity-bound revisions, 8 KiB sections, shared sync state lock and current-role injection after sync; completion retains useful cognition | Approved Session Working Memory v1.1 replaces D-25 without adding a fifth Runtime concept. Local saved schedules existing debounce once; cross-device conflicts remain whole-file; legacy projects/files require explicit migration authority |
| D-34 | Project-scoped Skills use the host-neutral `<project>/.agents/skills/<id>/SKILL.md` path shared by Codex and OpenCode; `.opencode/skill/` is not a public sync path and no dual-directory or host-specific sync protocol is allowed | Latest Workbench server contract and both native hosts converge on `.agents/skills`; one canonical path preserves host neutrality and avoids duplicate discovery or sync |

Keep the four concepts and three modes. Workbench owns the canonical template; distribute the generated offline pack in the companion plugin. Import uses a separate atomic admin endpoint. Device sync state is isolated by normalized server URL + Workspace ID, and repeated conflict recovery remains private. Existing invalid history is retained; no silent destructive cleanup.
