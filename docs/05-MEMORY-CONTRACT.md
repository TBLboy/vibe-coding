# Project Memory Contract

## Principle

> Record facts that a future agent needs, not actions that a past agent performed.

Project Memory is not a transcript, diary, command log, event stream, or model-thought archive.

## Memory root

A project owns exactly one `.vibe/` at its top level. Sub-directories, sub-repositories and worktrees share it; never create a second `.vibe/` below it. The runtime resolves the Session workspace (Git top-level when available), prefers the canonical Git common-directory project root when it owns `.vibe/`, otherwise walks workspace ancestors for `.vibe/` (falling back to the workspace root for a fresh project), and injects its absolute path into the Session context. Changing the working directory does not move the memory root. Workbench creation and Key binding are the default; explicit offline initialization is also supported at the project root. Neither route permits nested `.vibe/` or overwrites existing memory.

## Files

```text
AGENTS.md                     Stable project rules and constraints
.vibe/sessions/<session-id>/current-session.md      Current-role working cognition; Build and Design sections
.vibe/progress.md              Durable project-level facts
.vibe/docs/                    Miscellaneous project documents (specs, research notes, briefs); created at initialization
.vibe/tasks/<task-id>.json     Only when a persistent Task is warranted
.vibe/requirements/<work>.md   Optional; one requirement baseline per piece of work, created only when durable business rules need one
.vibe/requirements/README.md   Index of baselines; initially empty in the canonical template
.vibe/lessons/README.md        Index of lessons (type, status, keywords, summary); initially empty in the canonical template
.vibe/lessons/<id>.md          One lesson per file
```

Workbench is the primary initializer; explicit offline initialization uses its exact published template. The engineering-dev template contains `AGENTS.md`, `.vibe/progress.md`, `.vibe/docs/.gitkeep`, `.vibe/requirements/README.md`, `.vibe/tasks/.gitkeep`, `.vibe/lessons/README.md`, `.vibe/framework/defects.md`. No Session or Task record is fabricated. Optional records are created only when warranted. Existing logs can be imported unchanged at workspace creation. New template versions apply only to new blank initialization; never overlay, migrate or rewrite existing memory on upgrade or import.

## Knowledge quality and ownership

Write only knowledge whose absence would impair a later decision, prevent a repeated mistake, or lose meaningful progress. A useful record is accurate, independently understandable, causal where relevant, scoped, traceable and concise. State the conclusion, applicable conditions, rationale and source (user decision, requirement ID, code path/symbol, relevant revision/configuration or actual verification), as needed; distinguish confirmed facts, inference, proposal and unverified behavior. Never present a plan, static inspection or a historical passing test as current execution evidence. Do not store credentials, private device settings, raw sensitive output, model thoughts or operation logs in synced memory.

Maintain one authoritative home per fact. Summarize and link rather than duplicate; use short descriptive headings, stable IDs, repository-relative paths and meaningful keywords. No mandatory headings, new indexes, schemas, scoring or scheduled scans. Update the affected current record when durable knowledge changes, not just the progress summary. Preserve approved requirement history, Runtime-owned Task facts, user-authored material and unrelated edits. Mark superseded technical guidance as historical or replace obsolete current guidance with evidence and a reference to its successor; never silently erase conflicting or historical evidence. Re-read shared files before changing them and preserve concurrent/user edits; surface unresolved sync conflicts through existing controls, not automatic selection.

## AGENTS.md

Stable user-approved project rules, business invariants and engineering constraints only. Keep high-signal, actionable rules with scope when needed; propose changes and obtain user approval before editing AGENTS.md. No transient progress, detailed reports, tentative conclusions or wholesale lesson copies. A new user correction may invalidate a previous rule but does not authorize rewriting it silently.

## docs/

When a durable step plan is useful, Design records it in `.vibe/docs/plans/<work-slug>.md`. It is a plan, not Runtime Task state; Build registers Tasks when work starts.

Purpose: durable technical knowledge and supporting documents — architecture rationale, engineering specs, paper/research notes, context briefs, design sketches, meeting notes. Record material mechanisms, constraints, tradeoffs, consequences and evidence, plus the conditions that would invalidate a decision. Keep current guidance distinct from proposals and history; use progress references for important documents rather than a new index. Skills that produce such documents default here (`.vibe/docs/<topic>.md` or `.vibe/docs/<area>/…`) unless the user or `AGENTS.md` names another location. Nothing in `docs/` is read automatically; retrieve relevant documents on demand. It carries no Runtime lifecycle rules and is never a substitute for `progress.md`, a requirement baseline, or a Task record.

## requirements/

Purpose: keep each piece of work's clarified business rules separate, versioned, and change-controlled, without mixing unrelated work in one file.

- One file per work item, named by its slug (normally the Task ID): `.vibe/requirements/<work>.md`. It owns its own `version`, `status` (`draft` / `active` / `superseded`), change log, and supersession metadata. Later work never edits another work's baseline in place. Supersede only approved changes, preserve old versions and update related index entries; trace affected rules, docs, Tasks, code and tests. An implementation discrepancy is not permission to rewrite a business rule.
- `README.md` is the index: one line per baseline with id, title, status, current version, and related Task IDs. Maintain it whenever a baseline is created, activated, or superseded.
- For business rules that hold across all work, once stable, propose distillation into the project `AGENTS.md` project-level rules, only with user approval. Until approved, the active baseline remains authoritative. Audits treat `AGENTS.md` plus every `active` baseline as the current business truth.
- Before registration, a Task references its baseline by path in `goal`; `doneWhen` points at that baseline's acceptance criteria. For a later change follow the registered-criteria supersession rule in `06-AGENT-CONTRACT.md`; do not edit the registered Task. The Task schema is unchanged.
- A small bounded increment whose `goal` + `doneWhen` already state the rules needs no baseline file.

## lessons/

Purpose: keep reusable experience (bug causes and fixes, user corrections) so the same mistake is not repeated.

- One file per lesson, indexed in `lessons/README.md` (id, type, status, keywords, one-line summary). Entries are independent files; the index is the only shared file.
- A reusable bug is registered first with its observed symptom and trigger/context; cause and fix are added once established. Mark unresolved causes as unknown or hypotheses. Capture preventive action, applicable conditions, evidence and useful keywords; include counterexamples or limits when material. A user's project-relevant verbal correction is recorded by the Agent automatically and the user is told afterwards; revisit affected conclusions and respect baseline/AGENTS.md approval. Do not turn a casual style request or secret into synced knowledge.
- Search the index before writing; merge genuinely similar mechanisms and accumulate distinct occurrences, not repeated mentions. Maintain the index on creation, merge or status/summary/keyword change. At 3 occurrences the Agent proposes distilling the lesson into the project `AGENTS.md`; a severe, well-supported or broadly applicable lesson can justify an earlier proposal. It never edits `AGENTS.md` without the user's decision. Mark outdated advice as superseded or correct it with evidence; do not silently discard the incident history.
- `lessons/` is part of the synced `.vibe/` tree. Nothing in it is read automatically; consult matching indexed lessons before consequential work. It is never a substitute for `progress.md`.

## current-session.md

Purpose: retain valuable working cognition for one OpenCode Session across context loss, reopening and role changes. Each Session has one file under `.vibe/sessions/<URL-encoded-session-id>/current-session.md`, containing exactly `# Build Working Memory` followed by `# Design Working Memory`. Only a confirmed top-level Build/Design receives its current section; Reviewer, children, future/unknown or conflicting identities receive neither section. This is a normal-use contract, not a sandbox for shared native chat history.

Use `vibe_session_memory` only when Runtime provides the tool and current-role region; never guess by timestamps or read/write another Session's recovery directory. `read` returns only the current role's section and its revision; `replace` submits that revision with a complete replacement body. No path, role, force, append or Session ID parameter is accepted. Another role's raw bytes are preserved. A missing file has revision `missing`; an existing empty section has a digest. Re-read after stale results; never bypass the tool to overwrite. New Sessions do not inherit another Session; use the designated Task and durable knowledge. Registered work still uses Runtime resume/adopt with ownership and evidence checks.

Record when losing information would materially harm the next judgment, action or efficiency:

- important intent, understanding, a confirmed/corrected decision or a disproved hypothesis becomes useful;
- a blocker or meaningful work state changes;
- continuation depends on a fact that would otherwise be lost.

Keep a current snapshot, including only useful:

- current Task ID/title if one exists;
- what is already done;
- confirmed constraints/decisions needed to continue;
- blocker, if any;
- exact next action and the relevant file/contract references.

Save during meaningful work, including before known compaction when necessary; check for unsaved useful changes before the final reply. Do not force a write each turn or create a Task for a memory write. Distinguish facts, inference, proposals and unverified results; cite authoritative records, condense duplicates, correct errors and remove obsolete blockers. Do not record transcripts, raw sensitive outputs, credentials or model reasoning. A summary is navigation, not authority or proof of completion. Recheck latest user instructions, code and Runtime Task/evidence after recovery.

Completion does not delete the file. Retain useful cognition; clear an obsolete own section explicitly when emptying is justified, preserving the other section. User-requested cleanup can use existing file operations; there is no TTL, index, cross-Session inheritance, new memory Skill or background summarizer. Role handoff remains the formal specification, never automatic reading of the other role's memory.

The Runtime bounds each section to 8192 UTF-8 bytes and reads files up to 1 MiB. Invalid/legacy structure, encoding or oversized own sections are preserved and reported without body injection or a writable revision; no truncation or guessed ownership. Another oversized section does not block a normal section when the whole file fits. Missing/empty reads create no project file. Revision hashes bind Session ID, role and raw section; a shared device state lock serializes cooperating sync/writes, with a whole-file hash checking observed bytes. This is not a global CAS against external editors.

Context assembly tries existing eligible sync first, then reads the latest local current-role section. Failed sync is marked local/unconfirmed; exact-path conflicts inject status only and block replace, including remote deletion. Cross-device conflicts remain whole-file conflicts. Local `saved` schedules the existing debounce once after unlocking; it is not proof of cloud persistence. Automatic reads never prompt or override a read deny; unavailable/ask-only authorization exposes a path/tool notice instead. Existing projects retain their rules/files until explicitly authorized migration; template v5 and its tool must be deployed together. Rollback must protect dual-section content against old completion-delete rules.

## progress.md

Purpose: understand the current project state without replaying a transcript. Keep the current stage, completed capabilities/milestones, still-effective decisions, known limitations/unverified areas and important remaining work easy to find. Link the authoritative requirements, docs or Task only where useful. Merge or replace stale summaries when the project changes; retain only history with future value and distinguish it from current state. No required new section or directory.

Update only when one of these changes:

- important feature/milestone completed;
- project stage materially changes;
- important business or technical decision is made;
- important limitation is discovered;
- important blocker is resolved or remaining work materially changes.

Do not add an entry for a typo fix, ordinary file edit, shell command, grep, normal retry, or test invocation by itself.

## Task file

Task records capture only durable task facts: goal, acceptance criteria, frozen policy, status/phase, material decisions, verification result, strict review result if applicable, blocker, and next action.

Registered Task state and criteria are Runtime-owned; never edit JSON directly after registration. Reference durable knowledge rather than copying it; preserve verification scope and limitations. Do not add event arrays, tool histories, Run objects, standalone Evidence, or reviewer transcripts.

## Write decision table

Examples assume fast/balanced unless specified; strict engineering implementation and engineering work needing durable tracking require a Task; ordinary consultation without durable tracking needs does not.

| Situation | Task | current-session | progress |
|---|---|---|---|
| One-line copy change, verified and delivered | No | No | No |
| Small config fix, done in one turn | Usually no | No | No unless durable decision |
| Multi-step feature with acceptance criteria | Yes in balanced/strict; fast if persistence matters | When useful cognition changes, retained after completion | When feature/milestone completes |
| Work blocked on user decision | Yes if persistent work exists | Yes | Only if the blocker changes project-level facts |
| Important architecture decision | If tied to ongoing work | When useful to current Session | Yes |
| Ordinary failed retry followed by success | No extra record | No | No |
| Verification reveals a material limitation | If task persists | If useful for subsequent judgment | Yes |

## Memory quality bar

Before writing, ask: “Would the next agent make a worse decision or lose meaningful progress if this fact were omitted?” If not, do not write it. Capture material decisions, corrections and recovery facts when they become known, not only at delivery; use the correct owner and permission boundary. At a meaningful checkpoint or completion, reconcile changed facts and references, remove stale summaries, and preserve unresolved gaps rather than claiming certainty. Do not create memory for trivial completed work just for ceremony. The helper `runtime/core/memory-policy.ts` expresses write triggers; actual Markdown judgment and I/O belong to the Agent, not an automatic Runtime writer.

## Relevant memory consumption

Start with project rules, actual task intent and the injected root/Task/recovery facts. When project context matters, read progress for orientation, then select relevant active requirements, docs and indexed lessons by domain, path, symbol, failure mechanism or keyword; open only useful source records and follow references as needed. Missing optional memory is not an error. For a simple edit, no unrelated retrieval or write is necessary. For unfamiliar work, consequential decisions or recurrence-prone defects, consult applicable knowledge before committing to a solution. Do not auto-inject all memory, invent missing facts, or add a mandatory retrieval stage.

Use authority by claim, not a blanket file ranking: user-approved project rules and active baselines define intended behavior; current code/config and actual observations establish implementation; Runtime Task records establish task state and verification at its recorded scope/revision; docs, lessons and progress provide context that may be stale. Validate applicability against current source, revision, configuration and evidence. When intent and implementation disagree, identify the gap and resolve through existing authority; do not silently pick one or treat history as permission. Correct affected current knowledge when supported and authorized, preserving history and unresolved uncertainty. Never auto-resume another Session or let memory override frozen Policy, sync safeguards or current user authority.
