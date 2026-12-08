# Business design

Use this when the user's intent, actors, states, exceptions, boundaries, or acceptance criteria are not clear enough to implement honestly.

Clarify one decision at a time when a missing answer would change behavior. Separate:

- what the system should do;
- what the current system actually does;
- what remains unknown or conflicting.

When the result must survive the session, write a versioned requirement baseline under `.vibe/requirements/`. Include scope, non-goals, invariants, edge cases, and observable acceptance. Do not turn a technical preference into a product requirement. Get user approval before freezing a material ambiguity.
