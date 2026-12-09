# Project knowledge

Record facts a future Agent needs, not actions a past Agent performed. There is one authoritative `.vibe/` root, including relevant subdirectories/subrepositories/worktrees. Use `project inspect` when uncertain. Do not initialize nested memory, migrate, or create another store. Use native context for current work; do not create, edit or recover another host's Session records.

## Read on demand and reconcile authority

Start with user intent and `AGENTS.md`; when durable context matters, read `.vibe/progress.md` for orientation, then select relevant active requirements, docs and indexed lessons by domain/path/symbol/failure mechanism/keyword. Read only matching source records; missing optional memory is normal. For unfamiliar or consequential work, trace real entrypoints, configuration, data transitions and consumers, inspect the relevant test paths and distinguish static understanding, executed checks and unknown external behavior. Derive candidate rules from observed behavior with source and uncertainty; never auto-activate them.

Authority is by claim: confirmed project rules and active baselines define intended behavior; actual code/config and observation establish implementation; Task records establish recorded lifecycle/evidence at their scope/revision; docs, progress and lessons may be stale. Resolve contradictions through user authority and current evidence, not a universal file ranking. Do not treat old results or plans as current proof or historical context as execution permission. Re-read shared files before updating and preserve user edits/conflicts; do not silently choose a sync winner.

## Existing durable asset homes

| Asset | Purpose / maintenance |
|---|---|
| `AGENTS.md` | Stable approved rules/business invariants/engineering constraints only. Propose exact changes and obtain user approval before editing. No transient progress or lesson dump. |
| `.vibe/progress.md` | Current stage, milestones, effective material decisions, significant limitations and remaining work. Update on durable changes, merge stale summaries, reference source records. Not a command/operation log. |
| `.vibe/requirements/<work>.md` | One versioned baseline per work item; existing draft/active/superseded, preserved history and supersession. Maintain `requirements/README.md` with id/title/status/version/Task IDs; see business design. |
| `.vibe/docs/` | Durable technical knowledge, rationale, specs, plans, research or briefs. Record mechanisms, evidence, tradeoffs, limitations and revisit conditions. No mandatory new index; use progress links when useful. |
| `.vibe/tasks/<id>.json` | Existing durable Task facts. Read through CLI for ownership and digest; mutate owned Tasks only through the CLI; external Tasks remain readable historical records, not executable authority. |
| `.vibe/lessons/` | Reusable causal lessons, one per file; maintain `lessons/README.md` index (id, type, status, keywords, summary). |
| `.vibe/framework/defects.md` | Vibe framework defects, not unrelated project bugs. Surface them to the user. |

Each useful record should stand alone: conclusion, scope, applicable conditions, rationale and source (user decision, requirement ID, path/symbol, revision/config or actual verification). Distinguish fact, inference, proposal and unknown. One authoritative home per fact; link instead of duplicating. Correct affected current technical knowledge and summaries when facts change, mark obsolete guidance/supersession and retain approved or historically useful records. No arbitrary headings, added status words, new formats or automatic scans. Do not store raw sensitive output, credentials, device state, operation transcripts or model reasoning. Keep text UTF-8 and shared files within existing Workbench path/size limits.

## Lessons and retrospective

Register a reusable bug first with observed symptom/trigger; add established cause/fix, context, prevention, applicable conditions, evidence and keywords as they become known. Unknown cause is a hypothesis, not fact. Record project-relevant verbal corrections automatically and tell the user, then revisit affected conclusions without silently rewriting baselines or rules. Exclude casual style preferences and secrets. Search the existing index first, merge genuinely similar mechanisms, count distinct occurrences (not repeated mentions), update index on create/merge/status/keywords/summary changes. At three occurrences propose distillation into `AGENTS.md`; severe/broad evidence can warrant an earlier proposal. Never auto-edit it. Preserve prior incident evidence and mark superseded advice.

For a retrospective compare intended result and constraints with actual behavior, validation, feedback, defects/rework, decision timing and workflow overhead. Trace symptom → trigger → causal mechanism → contributing conditions; consider alternatives and confidence. Identify practices that worked as well as failures; propose small causal improvements with trigger/owner and observable outcome. Retrospective alone does not authorize changes. Persist only reusable lessons, durable progress or framework defects in their existing homes.

For handoff/context briefing, establish revision/environment, exact expected vs actual, authority, reproducible evidence, prior attempts, scope/constraints, unresolved questions and next action. Use a concise independent brief (`.vibe/docs/briefs/<topic>.md` only if durable). Minimize/redact external disclosures; preparing a brief does not authorize sending it. Do not create fake Tasks/Session records or paste the entire brief into progress.

Before writing ask whether absence would impair a later judgment or recovery. For simple completed work without durable change, do not write by ceremony. On recovery/meaningful checkpoints, reconcile actual Task ownership, current inputs, changed facts and exact next action. Project knowledge remains usable even when the plugin is disabled.
