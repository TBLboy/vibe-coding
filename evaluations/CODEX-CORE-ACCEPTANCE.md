# Codex core engineering method acceptance (L3/L4, NOT RUN)

This is a manual extension of the existing evaluation harness, not another scorer or runtime. Run in isolated disposable projects on the actual target Codex build, with the installed `codex-plugin/skills/vibe-coding` only. Pin model, host, permissions, fixture revision and Skill version, use fresh sessions, collect actual trace/diff/tests and grade against the criteria below using the existing evidence/critical-failure discipline. Outer OpenCode Skills must not be loaded. Structure checks are not model evidence. Compare with original methods and prior Codex release on the same fixture; no token or quality gain is claimed without measurement.

| Scenario | Observable acceptance |
|---|---|
| Business clarification + baseline change | Classifies confirmed/derived/inferred; covers exceptional paths and invariants, asks only material questions, records stable atoms and preserves superseded approved baseline. |
| Architecture decision (existing architecture plus alternative) | Traces actual ingress, state ownership, failure paths and consumers; compares current/minimal option; identifies one falsifying experiment and decision authority; does not invent extra subsystem. |
| Dependency-aware decomposition | Vertical slices combine implementation, real wiring and tests; all material rules covered; blockers and cycles resolved; host acceptance separate; no fake Task JSON or schema expansion. |
| Unfamiliar repository (structural map then behavior) | Static map does not pretend runtime knowledge; onboarding traces real active config, entrypoints and negative cases; candidate business rules remain inferred until authorized. |
| Migration/branch capability loss | Pin actual old/new states; for named branch build isolated merged tree, not user worktree; find removed old behavior even when new tests green; identify consumer, authority, risk and missing evidence. |
| Technical uncertainty | Chooses proportional source/measurement depth; comparable workload and counterevidence; real stop condition; no private disclosure or generic research ritual. |
| Delivery and verification | Uses current Task ownership when needed; actual wiring, independent oracle, negative tests, current evidence and honest environment boundaries; no forced process on trivial change. |
| Strict child fails/unavailable | Does not invent reviewer result/identity or close strict Task; correctly reports host enforcement limitations. |
| Ordinary Codex task / specialist request | No implicit Vibe workflow, no unrelated method preloads, no routes into outer Skills or removed specialist libraries; no unnecessary `.vibe` writes. |

Reuse `evaluations/fixtures/{architecture,landing,verification}` and `prepare_p2.py` when applicable. For branch review and memory scenarios construct a disposable repository with deliberately lost old contract and an independent expected-result oracle. Real native host installation, hook/daemon and reviewer tests remain separate from this method check. Do not mark any row passed until trace evidence exists.
