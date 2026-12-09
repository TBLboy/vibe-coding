---
name: engineering-delivery
description: Implement an approved Vibe Coding specification with minimal, architecture-aligned changes, honest verification handoff, and safe project-log synchronization.
---

# Engineering delivery

## Boundary and inputs

Own approved implementation, change boundaries, and the handoff to verification. Do not invent business rules, bypass an active Task policy, rewrite acceptance, or modify unrelated user work. Inputs: `AGENTS.md`, approved requirement/spec/Task, current code, tests, configuration, Git status/diff, and relevant durable knowledge.

## Core method

Read before editing and preserve existing uncommitted changes. Follow the project architecture and conventions; prefer reuse over a parallel structure. Keep changes minimal and scoped. For a registered Task, recover it with `task get`, honor its frozen policy, and mutate only through the CLI with the current digest.

Implement incrementally and verify each material behavior with proportionate real evidence. Distinguish implemented, verified, environment-blocked, and unverified. Do not claim completion while verification or strict review is pending. Workbench sync is automatic for a bound project: do not poll `workbench sync`, do not block local work on the network, and do not create a second binding.

## Secondary routing

Read [the delivery handbook](references/delivery-handbook.md) for the detailed change, Task, verification, sync, and recovery rules. When the approved increment needs dependency-aware slicing, use [task decomposition](../engineering-design/references/task-decomposition.md); do not force a new design phase. Read engineering quality for the evidence design and strict review path; read Codex operations for exact CLI inputs.

## Completion

Report changed paths, behavior, actual checks and results, limitations, remaining risks, Task state, and the next required action. Keep the final answer concise and evidence-based.
