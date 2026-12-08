# Engineering design

Use this when an approved goal has material technical ambiguity, cross-module coordination, data or interface risk, or a choice that needs evidence before implementation.

Read the existing code, configuration, tests, and relevant `.vibe/` records. Reuse existing interfaces and runtime behavior where possible. Record concrete boundaries, data flow, failure behavior, compatibility, tests, rollout, and rollback in `.vibe/docs/specs/<id>.md` only when durable tracking is useful.

The design is not a new scheduler. It must not add public formats, compatibility layers, hooks, MCP servers, or background execution unless the user explicitly requests them.
