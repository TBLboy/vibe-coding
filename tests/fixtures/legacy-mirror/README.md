# Legacy mirror fixture

Frozen copies of the pre-asset client pipeline, used only as a protocol reference
for compatibility assertions. They are not imported by the runtime or by tests.

- Source commit: `e176cbc09b4fd48eb40c53dc4a46b60eb5b1a9b9`
- Source files: `runtime/workbench/{scan,mirror,client}.ts`
- Frozen at: 2026-12-12, before the asset-sync implementation

Behavior preserved by these snapshots: documents-only scan, document change feed,
and document PUT/GET/DELETE. They have no `/assets` routes, no asset manifest and
no `asset_change` SSE handling.
