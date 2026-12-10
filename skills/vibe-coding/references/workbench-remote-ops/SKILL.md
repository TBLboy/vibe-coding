---
name: workbench-remote-ops
description: Administer and troubleshoot the remote Workbench service: workspace lifecycle, Key access, health, deployment/upgrade, backup/restore, and sync diagnosis.
---

# Workbench remote operations

## Boundary and inputs

Own explicit administrator and operational work on the remote Workbench service. Do not use this Skill for ordinary project binding/sync, choose a conflict side, modify the database to bypass an API, or deploy/restart without authorization. Inputs: known server identity, authorized admin credential source, actual service configuration, and the requested operation.

## Core method

Start with the least intrusive evidence: service state, recent redacted logs, health endpoint, listener, disk/memory, version, and the actual configured protocol. Distinguish DNS, TCP, firewall, proxy, TLS, and application failures. Use the administrator credential only from its protected environment source and never print it.

Workspace creation/import, rename, archive, and Key inspection are explicit operations; archive is not purge. Before deployment, identify source/target revisions, service unit, Node/runtime requirements, schema compatibility, and a tested backup/restore path. Verify health and a scoped sync smoke after changes. For sync failures, separate binding, connectivity, authentication, file eligibility, conflicts, client state, and server behavior; never edit private state to force a result.

## Secondary routing

Read [the remote operations guide](references/operations-guide.md) for endpoint details, health/deployment/backup rules, and troubleshooting boundaries. Read [Workspace connect](../workspace-connect/SKILL.md) for local binding and conflict decisions.

## Completion

Report facts, affected scope, action taken, verification, and the next required authorization. Do not expose secrets or claim a destructive recovery without evidence.
