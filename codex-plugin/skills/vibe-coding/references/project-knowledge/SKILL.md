---
name: project-knowledge
description: Maintain durable Vibe Coding project memory: progress, requirements index, lessons, verification evidence, and framework defect records without polluting the shared asset format.
---

# Project knowledge

## Boundary and inputs

Own evidence-grounded codebase understanding and durable, reusable project knowledge in the existing `.vibe/` structure. Do not turn it into a conversation log, duplicate active requirements, record secrets, or use it as a substitute for code and tests. Inputs: current durable state, user decisions, requirements, Task outcomes, observed failures, and only the relevant existing records.

## Core method

Keep one `.vibe/` memory root per project, including subrepositories and worktrees. Update `progress.md` only for durable phase, milestone, decision, limitation, or remaining-work changes. Keep the requirements index synchronized with active/superseded baselines. Record reusable engineering lessons under `.vibe/lessons/`; record failures of the Vibe Coding framework itself under `.vibe/framework/defects.md` with symptom, reproduction, expected/actual, affected files, and status.

Prefer authoritative pointers over copied text. Correct superseded knowledge without silently erasing necessary history. Never persist credentials, raw transcripts, or model reasoning. Keep ordinary business bugs out of the framework-defect ledger.

## Secondary routing

Read [the knowledge guide](references/knowledge-guide.md) for scope, format, defect, progress, and maintenance details. For an unfamiliar repository, use [codebase investigation](references/codebase-investigation.md) to distinguish a lightweight structural survey from real production-path understanding. Do not write memory merely because a survey was requested. Read business design only when the task is to create or revise a requirement baseline.

## Completion

Return the paths updated, the durable fact changed, and any retained history. If nothing durable changed, say so rather than writing a ceremonial entry.
