# Project Memory Contract

## Principle

> Record facts that a future agent needs, not actions that a past agent performed.

Project Memory is not a transcript, diary, command log, event stream, or model-thought archive.

## Memory root

A project owns exactly one `.vibe/` at its top level. Sub-directories, sub-repositories and worktrees share it; never create a second `.vibe/` below it. The runtime resolves the memory root as the nearest ancestor of the Session directory that already contains `.vibe/` (falling back to the Session directory for a fresh project) and injects its absolute path into the Session context. Changing the working directory does not move the memory root. `a-project-init` refuses to create a nested `.vibe/` unless explicitly told the directory is a separate project.

## Files

```text
AGENTS.md                     Stable project rules and constraints
.vibe/sessions/<session-id>/current-session.md      Current-role working cognition; Build and Design sections
.vibe/progress.md              Durable project-level facts
.vibe/docs/                    Miscellaneous project documents (specs, research notes, briefs); created at initialization
.vibe/tasks/<task-id>.json     Only when a persistent Task is warranted
.vibe/requirements/<work>.md   Optional; one requirement baseline per piece of work, created only when durable business rules need one
.vibe/requirements/README.md   Index of baselines; exists only while at least one baseline exists
.vibe/lessons/README.md        Index of lessons (type, status, keywords, summary); created by a Workbench workspace template
.vibe/lessons/<id>.md          One lesson per file
```

Workbench is the primary initializer; explicit offline initialization uses its exact published template. The engineering-dev template contains `AGENTS.md`, `.vibe/progress.md`, `.vibe/docs/.gitkeep`, `.vibe/requirements/README.md`, `.vibe/tasks/.gitkeep`, `.vibe/lessons/README.md`. No Session or Task record is fabricated. Optional records are created only when warranted. Existing logs can be imported unchanged at workspace creation.

## docs/

Purpose: one predictable place for project documents that are not memory contracts — engineering specs, paper/research notes, context briefs, design sketches, meeting notes. Skills that produce such documents default here (`.vibe/docs/<topic>.md` or `.vibe/docs/<area>/…`) unless the user or `AGENTS.md` names another location. Nothing in `docs/` is read automatically; it carries no lifecycle rules and is never a substitute for `progress.md`, a requirement baseline, or a Task record.

## requirements/

Purpose: keep each piece of work's clarified business rules separate, versioned, and change-controlled, without mixing unrelated work in one file.

- One file per work item, named by its slug (normally the Task ID): `.vibe/requirements/<work>.md`. It owns its own `version`, `status` (`draft` / `active` / `superseded`), change log, and supersession metadata. Later work never edits another work's baseline in place.
- `README.md` is the index: one line per baseline with id, title, status, current version, and related Task IDs. Maintain it whenever a baseline is created, activated, or superseded.
- Business rules that hold across all work are not left inside a baseline; once stable, distill them into the project `AGENTS.md` project-level rules. Audits treat `AGENTS.md` plus every `active` baseline as the current business truth.
- A Task references its baseline by path in `goal`; `doneWhen` points at that baseline's acceptance criteria. The Task schema is unchanged.
- A small bounded increment whose `goal` + `doneWhen` already state the rules needs no baseline file.

## lessons/

Purpose: keep reusable experience (bug causes and fixes, user corrections) so the same mistake is not repeated.

- One file per lesson, indexed in `lessons/README.md` (id, type, status, keywords, one-line summary). Entries are independent files; the index is the only shared file.
- A bug is registered first with its symptom; cause and fix are added once it is solved. A user's verbal correction is recorded by the Agent automatically and the user is told afterwards.
- Similar lessons are merged and their count accumulated. At 3 occurrences the Agent proposes distilling the lesson into the project `AGENTS.md`; it never edits `AGENTS.md` without the user's decision.
- `lessons/` is part of the synced `.vibe/` tree. Nothing in it is read automatically and it is never a substitute for `progress.md`.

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

Context assembly tries existing eligible sync first, then reads the latest local current-role section. Failed sync is marked local/unconfirmed; exact-path conflicts inject status only and block replace, including remote deletion. Cross-device conflicts remain whole-file conflicts. Local `saved` schedules the existing debounce once after unlocking; it is not proof of cloud persistence. Automatic reads never prompt or override a read deny; unavailable/ask-only authorization exposes a path/tool notice instead. Existing projects retain their rules/files until explicitly authorized migration; template v6 and its tool must be deployed together. Rollback must protect dual-section content against old completion-delete rules.

## progress.md

Purpose: understand durable project progress without replaying a transcript.

Update only when one of these changes:

- important feature/milestone completed;
- project stage materially changes;
- important business or technical decision is made;
- important limitation is discovered;
- important blocker is resolved or remaining work materially changes.

Do not add an entry for a typo fix, ordinary file edit, shell command, grep, normal retry, or test invocation by itself.

## Task file

Task records capture only durable task facts: goal, acceptance criteria, frozen policy, status/phase, material decisions, verification result, strict review result if applicable, blocker, and next action.

Do not add event arrays, tool histories, Run objects, standalone Evidence, or reviewer transcripts.

## Write decision table

| Situation | Task | current-session | progress |
|---|---|---|---|
| One-line copy change, verified and delivered | No | No | No |
| Small config fix, done in one turn | Usually no | No | No unless durable decision |
| Multi-step feature with acceptance criteria | Yes in balanced/strict; fast if persistence matters | When useful cognition changes; retained after completion | When feature/milestone completes |
| Work blocked on user decision | Yes if persistent work exists | Yes | Only if the blocker changes project-level facts |
| Important architecture decision | If tied to ongoing work | When useful to the current Session | Yes |
| Ordinary failed retry followed by success | No extra record | No | No |
| Verification reveals a material limitation | If task persists | When useful for subsequent judgment | Yes |

## Memory quality bar

Before writing, ask: “Would the next agent make a worse decision or lose meaningful progress if this fact were omitted?” If not, do not write it.

## Relevant memory consumption

Consult relevant active requirements, lessons, docs/progress and Session/Task records when the current work needs them; verify against actual code and authority. Do not auto-inject all memory, invent missing facts, or add a mandatory retrieval stage.
