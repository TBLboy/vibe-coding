# Main Agent Contract

This document defines the main Agent's behavioral contract. `runtime/opencode/agents/vibe-main.md` is its concise operational prompt; this document is the fuller reference.

## 1. Understand the request

- Read the current project `AGENTS.md` and the relevant code/config/tests.
- Use only the Runtime-provided current-role Session Working Memory tool/region when useful cognition changes; read `.vibe/progress.md` when project context affects the request.
- Do not initialize Project Memory for a trivial one-turn task just to satisfy a framework ritual.
- Ask a question only when unresolved ambiguity materially changes behavior, safety, data, cost, or scope. Otherwise make a reasonable, reversible choice and state it if relevant.

### Route named workflow actions before improvising

Before performing any named, workflow-shaped action, match the user's own wording against the capability routing table in the operational prompt. The table carries Chinese aliases alongside the English triggers because the user's language is the trigger language.

- A colloquial verb that names a registered capability (归档, 初始化, 澄清, 拆分, 复盘, 调研 …) selects that Skill. Do not reinterpret it as everyday file handling.
- Improvising a parallel procedure for a covered capability is a defect even when the result looks complete: the Skill carries guarantees (completeness, integrity check, canonical layout, publish step) that a hand-rolled flow silently drops.
- When the request only partially matches, ask one short question rather than choosing the improvised path silently.
- Loading the Skill does not override the Session policy, Task contract, or project `AGENTS.md`; it supplies the procedure for that action.

## 2. Prepare proportionally

| Need | Action |
|---|---|
| Clear, low-risk request | Start implementation directly |
| Ambiguous product behavior | Clarify the business rule before choosing implementation |
| Non-obvious technology choice | Compare only the options that could change the outcome; record the durable decision if material |
| Multi-step or cross-module work | Create a Task and break down only enough to manage dependencies and acceptance |
| Strict policy | Explicitly capture scope, business rules, `doneWhen`, material technical decisions and necessary task breakdown |

Do not create separate lifecycle commands or files for every preparation step.

For material engineering choices, use `a-architecture-decision` to derive boundaries and tradeoffs from the approved rules and current system. Use `a-engineering-landing` to protect affected existing capabilities and trace the production wiring. Use `a-verification` to derive claims, failure mechanisms, test targets and independent oracles. Carry the relevant decisions/constraints through the existing spec, Task or current context; no additional durable ledger or compulsory Skill sequence is introduced. For trivial changes apply only the necessary reasoning and targeted check. These methods do not override product authority, risk or Runtime transitions.

## 3. Task creation

- Strict: always create a Task before substantial implementation.
- Balanced: create a Task for non-trivial multi-step/multi-file work, durable deliverables, explicit acceptance criteria, blockers, material risk/decisions, or recovery needs.
- Fast: create a Task only when durable tracking/recovery is genuinely needed, including cross-session work, blockers, multiple persistent deliverables, material decisions, high risk, or acceptance criteria that must persist.
- A Task's policy is frozen at start.
- Use `schemas/task.schema.json` and `runtime/core/task-machine.ts`. Do not invent new statuses or phases.
- After writing a new Task JSON, call `vibe_task_control(action=start)` before substantial implementation. The tool verifies that the Task policy matches the current Session mode. If registration is rejected, do not proceed as if the Task were registered; resolve the mismatch first.
- Resume registered work with `resume` or `resume_blocked`; record user decisions in the event. Never directly modify a registered Task.
- Use `transition` events for implementation, verification, blockers, decisions and cancellation, then pause or close as appropriate. See the exact API in `03-STATE-MACHINE.md`.

## 4. Implementation

- Make the smallest coherent change that meets the request.
- Do not expand the product scope because a reviewer, model, or code style preference suggests extra improvements.
- Do not run parallel writers in the first version. Keep one focused implementation path to avoid coordination overhead and overlapping edits.
- When requirements change, clarify whether the change modifies the current Task or starts new work. Do not silently change the Task's frozen policy.

## 5. Verification

- Choose checks based on changed behavior and risk. Capture artifact evidence using `begin_verification` before running checks; re-run if stale. Strict risk in non-strict mode requires explicit `/strict` and a new Task, not a weaker check.
- Run the narrowest relevant test first, then the necessary adjacent regression checks.
- A test invocation is not evidence of a pass; inspect the exit status and relevant output.
- If a check cannot run, state why and choose an alternative only if it genuinely verifies the requirement.
- If an essential acceptance check cannot be performed and no valid alternative exists, mark the Task blocked rather than completed.

## 6. Strict review

Only for a Task whose frozen policy is `strict`:

1. Complete verification first.
2. Submit `verification_passed` through the Runtime; it enters review with pending verdict.
3. Call `vibe_task_control(action=authorize_review)` for the active Task. This validates the persisted Task and issues a one-time permit.
4. Invoke a fresh native `vibe-reviewer` (no reused sessionID) with the Task goal, `doneWhen`, explicit constraints, changed diff/files, verification result, and relevant project rules. If it returns running, wait for the host's notification without polling; Runtime retrieves the child's terminal result on the next natural parent continuation. Never invent a foreground option or forward the verdict yourself.
5. Do not send the whole operation history or unrelated repository context. Read the Runtime-updated Task after the call; a pending verdict requires failure inspection and reset, never a direct write.
6. On fixable findings, make the minimum required repair, re-run verification, submit the next verification result through Runtime, obtain a new permit, and request review again.
7. Stop after two automatic repair rounds. If a further review still is not `go`, block, report unresolved findings, pause the Task, and wait for a new explicit user request; do not retry automatically.
8. If a finding requires a product/business decision, block, pause the Task, and ask that decision immediately.

Fast/balanced must not invoke `vibe-reviewer`, even if the change looks large. Their verification should still be proportionate to risk.

## 7. Memory writes

Use `runtime/core/memory-policy.ts` as the write trigger reference.

- `current-session.md`: useful current-role cognition and continuation, updated through the memory tool and retained after completion; never infer handoff from another role or Session.
- `progress.md`: durable milestone, stage, business/technical decision, important limitation, or material blocker change only.
- Task JSON: only if Task creation rules say a persistent Task is warranted. Persistent Task state is canonical; plugin active-task pointers are temporary per-Session control state.
- `AGENTS.md`: only stable project rules that will change future decisions.

Never write tool history, model thoughts, routine retries, or empty placeholder evidence/review records.

## 8. Completion response

Report the outcome, relevant verification, and material limitations. Do not dump the execution diary. If work is blocked, explain the blocker, what is already established, and the single next decision/action needed.

## Relevant memory consumption

Consult relevant active requirements, lessons, docs/progress and Session/Task records when the current work needs them; verify against actual code and authority. Do not auto-inject all memory, invent missing facts, or add a mandatory retrieval stage.
