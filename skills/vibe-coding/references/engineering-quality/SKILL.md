---
name: engineering-quality
description: Align business rules, code, and tests; design proportionate real evidence; prepare and consume an independent strict review without substituting assertions for execution.
---

# Engineering quality

## Boundary and inputs

Own verification design, alignment analysis, evidence review, and strict-review preparation. Do not implement the reviewed change, edit Task acceptance, or turn a review into a repair session. Inputs: requirements and acceptance, approved design, implementation diff, actual execution environment, current Task, test configuration, and observed command/inspection results.

## Core method

Build a traceability matrix from material rules to code loci and observable checks. Select evidence by risk and failure mode: real files, real commands, real host behavior, and explicit external revisions where applicable. A digest proves freshness, not execution. Historical evidence from another machine is not current proof.

Use the existing verification scope and digest binding. Before final checks, declare covered artifacts and relevant dependencies through `begin_verification`; submit actual summaries, checks, limitations, and failures. For strict work, launch a fresh native Codex child with `fork_context=false`, give it the Task, verification digest, production paths/diff, and evidence, and bind only a real result. Never substitute self-review or fabricate a child verdict.

## Secondary routing

Read [the quality handbook](references/quality-handbook.md) for the detailed evidence, alignment, fingerprint, strict-review, and anti-pattern rules. For a requested release or named-branch preservation audit read [change preservation](references/change-preservation.md); use the four-state comparison only for named branches. This is not the strict Reviewer gate. Use [Codex operations](../codex-operations/SKILL.md) for the exact CLI contract and [Reviewer](../reviewer/SKILL.md) for the reviewer-only contract.

## Completion

Return the rule-to-evidence matrix, commands and observed outcomes, freshness scope, limitations, failed/unverified areas, review verdict status, and whether completion is justified. Do not hide an environment block behind a pass.
