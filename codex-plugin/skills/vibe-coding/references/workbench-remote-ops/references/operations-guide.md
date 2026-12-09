# Workbench remote operations

Codex adaptation of the OpenCode `b-workbench-remote-ops` Skill. Read this only for explicit workspace lifecycle, administrator Key operations, server health, deployment/upgrade, or sync-troubleshooting requests. Local binding belongs to [Workspace connect](../../workspace-connect/SKILL.md).

## Scope and authority

- These operations are explicit-only. Read-only inspection does not authorize credential disclosure, creation, import, archive, restart, migration, restore, or deployment.
- Confirm destructive or availability-affecting actions before executing and obey the effective policy. Do not change provider, user configuration, or SSH settings as a side effect.
- Administrator credentials are `WORKBENCH_ADMIN_TOKEN` from the private process environment. Never print or dump it. A workspace Key may be disclosed only to the authorized user when explicitly requested or when returned by an approved creation; redact it elsewhere.
- Workspace Keys are scoped to one workspace; the administrator token has broader authority.

## Resolve the actual environment

- Read `WORKBENCH_URL` from the private environment or from an existing binding. Do not hardcode it in source or memory.
- Obtain the authorized SSH host, service account, tunnel/proxy details and credential source from the actual private deployment configuration or the user. A loopback tunnel endpoint may reach the remote service; it does not imply a local Workbench server. Do not hardcode deployment identifiers or assume a port, provider, or service user.
- Server settings are `TEAM_HOST`, `TEAM_PORT`, `TEAM_DB_PATH`, and paired `TEAM_TLS_CERT`/`TEAM_TLS_KEY`. Confirm the actual service unit, code/data paths, and Node version; treat previous deployment details as hints, not authority.
- Prefer SSH agent or an existing approved key. Use verified HTTPS for public credentials; do not bypass TLS validation or send real credentials to public legacy HTTP.

## Health and diagnosis

- Start with the least intrusive evidence: known host identity, service state, recent redacted journal, disk/memory, Node version, configured listener (`ss -lnt`), then local and public `/api/healthz` using the actual protocol and address.
- A loopback listener behind a reverse proxy can be intentional. For local-success/public-failure, test DNS, TCP, firewall/cloud security group, proxy, routing, and TLS separately; do not assert one cause or change network rules without evidence and authorization.
- Check the authenticated workspace list only when needed and authorized. Never dump environment, secret-bearing config, or full document bodies to diagnose health.

## Workspace management

Administrator routes use `Authorization: Bearer` from the environment, not a workspace Key. Confirm the workspace ID (names may repeat), operation, scope, and supported type. Use the actual server response and redact credentials.

| Operation | Request | Result / boundary |
|---|---|---|
| List | `GET /api/workspaces` | `{workspaces:[...]}` active only |
| Create blank | `POST /api/workspaces` `{name,type?}` | `201 {workspace,key}`; default `engineering-dev` |
| Import | `POST /api/workspaces/import` `{name,type,files}` | Atomic creation, no template overlay |
| View Key | `GET /api/workspaces/{id}/key` | `{key}` current; archived not available |
| Rename | `PATCH /api/workspaces/{id}` `{name}` | `{workspace}` |
| Archive | `DELETE /api/workspaces/{id}` | `{archived:true}`; retained data, Key rejected with `410` |

- Distinguish blank creation from importing existing logs. Import only the authorized root and approved eligible files; check for sensitive content before transfer. Import requires `AGENTS.md` and `.vibe/progress.md`; invalid, unsafe, oversized, or changing sources may be rejected. Never fall back to blank creation.
- Both creation routes lack idempotency keys. If a response is lost, inspect the workspace list and resolve ambiguity before retrying.
- Archive requires explicit confirmation and is not a purge. Key rotation is not exposed by the current public API; do not invent an endpoint or modify database records to rotate it.

## Deployment and recovery

- For an authorized upgrade, identify source/target commits, the actual unit/config, required Node version, database/schema compatibility, and a backup/restore plan. Validate code and paired template compatibility in isolation before changing the live service.
- Use a database-native consistent online backup (for example `VACUUM INTO` to an unused destination), verify integrity and isolated restore, and protect backup permissions. Never copy a live WAL database as independent files.
- Preserve service configuration and environment secrets (owner-only files) unless approved changes are necessary. Deploy only the intended commit; do not reset unrelated changes.
- Confirm restart/downtime, then check the running service, listener, local and public health, authenticated list, and a scoped sync smoke using disposable test data only when authorized. A health response alone is not end-to-end acceptance.
- On migration/startup failure, stop further changes and preserve diagnostics; do not retry blindly. Restore only with user approval and a consistent backup, considering writes since the backup. Do not delete the database, WAL files, environment, or backups to force startup.

## Sync troubleshooting

- Distinguish binding, connectivity, authentication, file eligibility, conflicts, client state, and server behavior. Use actual `workbench status`/sync results, redacted logs, and server health; do not poll or edit private state.
- `401` suggests credentials; `403` wrong audience/scope; `410 workspace_archived` means the binding cannot sync; `409` is a version conflict; timeouts may be transient.
- The change feed `GET /api/workspaces/{id}/changes?since=<cursor>&limit=<n>` requires that workspace's Key, not the administrator token. Compare cursor and response metadata only when authorized; do not export document contents.
- A pending count alone does not identify the cause. Conflicts require the user's choice through [Workspace connect](../../workspace-connect/SKILL.md); do not choose a side. Database lock or corruption requires non-destructive diagnosis and approval before stop/restore.
- Report facts, affected scope, action taken, verification, and the next step; do not create a new operations panel.
