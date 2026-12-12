import { type Snapshot, type Workspace, type Knowledge, type Source, type SourceView, type CreateInput, type Preview, type KnowledgeInput, type Revision, type DocumentVersion, type AssetVersion, type WorkbenchApi, type OrgNode, type ChangeEvent, type ChangePage, type EngineeringFile } from './contracts';

class RealApiError extends Error {
    constructor(public status: number, message: string) { super(message); }
}

interface WorkspaceInfo { id: string; name: string; type: string; createdAt: string; orgNodeId: string | null }
interface ChangeItem { seq: number; path: string; op: 'upsert' | 'delete'; version: number; createdAt: string; hash?: string; content?: string }
interface ChangeBatch { changes: ChangeItem[]; nextSeq: number; hasMore: boolean }
interface ServerSource {
    id: string; knowledgeId: string; kind: 'skill' | 'rule' | 'doc'; title: string | null;
    workspacePath: string; baselineRevision: number; state: SourceView['state']; org: { revision: number | null };
}
interface ServerKnowledgeInfo {
    id: string; nodeId: string; kind: 'skill' | 'rule' | 'doc'; title: string; slug: string | null;
    fileName: string | null; revision: number; deletedAt?: string | null;
}
interface ServerKnowledgeFile { path: string; content: string; hash?: string }
interface RawSourceDiff {
    state: SourceView['state'];
    readVersions?: { agentsVersion?: number; documents?: { path: string; version: number }[] };
    baseline?: { text: string | null; available?: boolean };
    org?: { revision?: number | null; text: string | null; hash?: string | null; available?: boolean };
    workspace?: { text: string | null };
    files?: {
        path: string;
        baseline: { text: string | null };
        org: { text: string | null };
        workspace: { text: string | null };
    }[];
}
interface ServerPreview {
    targets?: { knowledgeId: string; path: string; version: number }[];
    conflicts?: { type?: string; path?: string; knowledgeId?: string }[];
    readVersions?: { agentsVersion?: number; documents?: { path: string; version: number }[] };
}
interface PendingPreview { readVersions?: ServerPreview['readVersions']; workspaceId: string | null }
interface OverviewFile { kind?: 'document' | 'asset'; path: string; version: number; updatedAt: string; hash: string | null; seq: number; size?: number; mediaType?: string }

const SEGMENT = (value: string) => encodeURIComponent(value);
const documentPath = (path: string) => path.split('/').map(SEGMENT).join('/');
const idempotencyKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
const normalizeReadVersions = (value: ServerPreview['readVersions']): Record<string, number> => {
    const versions: Record<string, number> = {};
    if (!value) return versions;
    if (typeof value.agentsVersion === 'number') versions['AGENTS.md'] = value.agentsVersion;
    for (const item of value.documents ?? []) versions[item.path] = item.version;
    return versions;
};
const preconditionPayload = (view: SourceView) => {
    const preconditions: Record<string, unknown> = { orgRevision: view.orgRevision, orgHash: view.orgHash, documents: [] };
    const documents: { path: string; version: number }[] = [];
    for (const [path, version] of Object.entries(view.readVersions)) {
        if (path === 'AGENTS.md') preconditions.agentsVersion = version;
        else documents.push({ path, version });
    }
    preconditions.documents = documents;
    return preconditions;
};
const conflictReason = (conflict: { type?: string }) => conflict.type === 'duplicate_rule_content'
    ? '规则内容重复，需要选择锚定已有规则或跳过'
    : conflict.type === 'already_sourced' ? '该知识已经引入' : '目标路径冲突';

export class RealApi implements WorkbenchApi {
    private cached: Snapshot | null = null;
    private pending = new Map<string, PendingPreview>();

    private async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
        const response = await fetch(path, {
            method,
            credentials: 'same-origin',
            headers: {
                'X-Workbench-Request': '1',
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                ...headers,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        let payload: unknown = null;
        try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
        if (!response.ok) {
            const message = payload && typeof payload === 'object' && 'error' in payload
                ? String((payload as { error?: { message?: string } }).error?.message ?? response.statusText)
                : response.statusText || `HTTP ${response.status}`;
            throw new RealApiError(response.status, message);
        }
        return payload as T;
    }

    private async workspaceKey(id: string): Promise<string> {
        const result = await this.request<{ key: string }>('GET', `/bff/proxy/admin/workspaces/${SEGMENT(id)}/key`);
        return result.key;
    }

    private async keyed<T>(id: string, method: string, suffix: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
        return this.request<T>(method, `/bff/proxy/ws/${SEGMENT(id)}${suffix}`, body, headers);
    }

    private async changes(id: string, includeContent = true): Promise<ChangeItem[]> {
        const all: ChangeItem[] = [];
        let since = 0;
        for (;;) {
            const batch = await this.keyed<ChangeBatch>(id, 'GET', `/changes?since=${since}&limit=500&includeContent=${includeContent ? 1 : 0}`);
            all.push(...batch.changes);
            if (!batch.hasMore || batch.nextSeq === since) break;
            since = batch.nextSeq;
        }
        return all;
    }

    private toKnowledge(item: { id: string; nodeId: string; kind: 'skill' | 'rule' | 'doc'; title: string; slug: string | null; fileName: string | null; revision: number; files: ServerKnowledgeFile[] }): Knowledge {
        return {
            id: item.id,
            nodeId: item.nodeId,
            kind: item.kind,
            title: item.title,
            slug: item.fileName ?? item.slug ?? '',
            revision: item.revision,
            files: item.files.map((file) => ({ path: file.path, content: file.content })),
        };
    }

    private toSources(sources: ServerSource[]): Source[] {
        return sources.map((source) => ({
            id: source.id,
            knowledgeId: source.knowledgeId,
            title: source.title ?? source.knowledgeId,
            kind: source.kind,
            path: source.workspacePath,
            baselineRevision: source.baselineRevision,
            baseline: [],
            state: source.state,
            orgRevision: source.org.revision,
        }));
    }

    private fromFullWorkspace(info: WorkspaceInfo, changes: ChangeItem[], sources: ServerSource[], assets: OverviewFile[] = []): Workspace {
        const byPath = new Map<string, Map<number, Revision>>();
        let seq = 0;
        for (const change of changes) {
            seq = Math.max(seq, change.seq);
            const revisions = byPath.get(change.path) ?? new Map<number, Revision>();
            revisions.set(change.version, {
                version: change.version,
                content: change.op === 'delete' ? null : change.content ?? null,
                at: change.createdAt,
                seq: change.seq,
                hash: change.hash ?? null,
            });
            byPath.set(change.path, revisions);
        }
        const documents: EngineeringFile[] = [...byPath.entries()].map(([path, revisions]) => ({
            path,
            kind: 'document' as const,
            revisions: [...revisions.values()].sort((a, b) => a.version - b.version || a.seq - b.seq),
        })).filter((file) => file.revisions.length > 0);
        const assetFiles: EngineeringFile[] = assets.filter((file) => file.kind === 'asset').map((file) => ({
            path: file.path,
            kind: 'asset',
            size: file.size,
            mediaType: file.mediaType,
            revisions: [{ version: file.version, content: null, at: file.updatedAt, seq: file.seq, hash: file.hash, op: 'upsert', deletedAt: null }],
        }));
        const files = [...documents, ...assetFiles].sort((a, b) => a.path.localeCompare(b.path));
        return {
            id: info.id,
            name: info.name,
            orgNodeId: info.orgNodeId,
            type: 'engineering-dev',
            files,
            sources: this.toSources(sources),
            seq,
            complete: true,
        };
    }

    /** Metadata-only first paint. Contents and history load per workspace on demand. */
    async overview(): Promise<Snapshot> {
        const payload = await this.request<{
            schemaVersion?: number;
            workspaces: (WorkspaceInfo & { seq: number; files: OverviewFile[]; sources: ServerSource[] })[];
            nodes: OrgNode[];
            knowledge: { id: string; nodeId: string; kind: 'skill' | 'rule' | 'doc'; title: string; slug: string | null; fileName: string | null; revision: number; files: ServerKnowledgeFile[] }[];
        }>('GET', '/bff/proxy/admin/overview');
        const snapshot: Snapshot = {
            schemaVersion: payload.schemaVersion,
            workspaces: payload.workspaces.map((workspace) => ({
                id: workspace.id,
                name: workspace.name,
                orgNodeId: workspace.orgNodeId,
                type: 'engineering-dev',
                files: workspace.files.map((file) => ({
                    path: file.path,
                    kind: file.kind ?? 'document',
                    ...(file.kind === 'asset' ? { size: file.size, mediaType: file.mediaType } : {}),
                    revisions: [{
                        version: file.version,
                        content: file.kind === 'asset' ? null : '',
                        at: file.updatedAt,
                        seq: file.seq,
                        hash: file.hash,
                        op: 'upsert' as const,
                        ...(file.kind === 'asset' ? { deletedAt: null } : {}),
                    }],
                })),
                sources: this.toSources(workspace.sources),
                seq: workspace.seq,
                complete: false,
            })),
            nodes: payload.nodes.map((node) => ({ id: node.id, name: node.name, parentId: node.parentId })),
            knowledge: payload.knowledge.map((item) => this.toKnowledge(item)),
        };
        this.cached = snapshot;
        return snapshot;
    }

    async document(id: string, path: string, version?: number): Promise<Revision> {
        const suffix = `/documents/${documentPath(path)}${version === undefined ? '' : `?version=${version}`}`;
        const doc = await this.keyed<{ version: number; content: string | null; hash: string | null; updatedAt: string }>(id, 'GET', suffix);
        return { version: doc.version, content: doc.content, at: doc.updatedAt, seq: 0, hash: doc.hash };
    }

    async fileHistory(id: string, path: string): Promise<DocumentVersion[]> {
        const result = await this.keyed<{ versions: DocumentVersion[] }>(
            id, 'GET', `/documents/${documentPath(path)}?history=1`,
        );
        return result.versions;
    }

    private async rawAsset(path: string, suffix: string): Promise<Response> {
        const response = await fetch(`/bff/proxy/ws/${SEGMENT(path)}${suffix}`, {
            credentials: 'same-origin',
            headers: { 'X-Workbench-Request': '1' },
        });
        if (!response.ok) {
            let message = response.statusText || `HTTP ${response.status}`;
            try {
                const payload = await response.clone().json() as { error?: { message?: string } };
                message = payload.error?.message ?? message;
            } catch { /* binary or empty error body */ }
            throw new RealApiError(response.status, message);
        }
        return response;
    }

    async asset(id: string, path: string, version?: number): Promise<Blob> {
        const query = new URLSearchParams({ inline: '1' });
        if (version !== undefined) query.set('version', String(version));
        const response = await this.rawAsset(id, `/assets/${SEGMENT(path)}?${query.toString()}`);
        return response.blob();
    }

    async assetHistory(id: string, path: string): Promise<AssetVersion[]> {
        const result = await this.keyed<{ versions: AssetVersion[] }>(
            id, 'GET', `/assets/${SEGMENT(path)}?history=1`,
        );
        return result.versions;
    }

    async restoreAsset(id: string, path: string, version: number, expected: number): Promise<AssetVersion> {
        await this.keyed<{ version: number; seq: number }>(
            id, 'POST', `/assets/${SEGMENT(path)}/restore`, { version }, { 'If-Match': String(expected) },
        );
        const versions = await this.assetHistory(id, path);
        const restored = versions.find((item) => item.version === expected + 1) ?? versions.at(-1);
        if (!restored) throw new RealApiError(502, '恢复后未找到新版本');
        return restored;
    }

    async changePage(id: string, since: number, limit = 100): Promise<ChangePage> {
        const batch = await this.keyed<ChangeBatch>(id, 'GET', `/changes?since=${since}&limit=${limit}&includeContent=0`);
        return {
            changes: batch.changes.map((change) => ({
                seq: change.seq,
                path: change.path,
                op: change.op,
                version: change.version,
                at: change.createdAt,
                ...(change.hash === undefined ? {} : { hash: change.hash }),
            })),
            nextSeq: batch.nextSeq,
            hasMore: batch.hasMore,
        };
    }

    async snapshot(): Promise<Snapshot> {
        const [workspaceResult, treeResult, overview] = await Promise.all([
            this.request<{ workspaces: WorkspaceInfo[] }>('GET', '/bff/proxy/admin/workspaces'),
            this.request<{ nodes: OrgNode[] }>('GET', '/bff/proxy/admin/org/tree'),
            this.overview(),
        ]);
        const nodes: OrgNode[] = treeResult.nodes.map((node) => ({ id: node.id, name: node.name, parentId: node.parentId }));
        const workspaces = await Promise.all(workspaceResult.workspaces.map(async (info) => {
            const [changes, sourceResult] = await Promise.all([
                this.changes(info.id),
                this.keyed<{ sources: ServerSource[] }>(info.id, 'GET', '/sources'),
            ]);
            const assets = overview.workspaces.find((workspace) => workspace.id === info.id)?.files
                .filter((file) => file.kind === 'asset')
                .map((file): OverviewFile => {
                    const revision = file.revisions.at(-1)!;
                    return { kind: 'asset', path: file.path, version: revision.version, updatedAt: revision.at, hash: revision.hash, seq: revision.seq, size: file.size, mediaType: file.mediaType };
                }) ?? [];
            return this.fromFullWorkspace(info, changes, sourceResult.sources, assets);
        }));

        const summaries = new Map<string, ServerKnowledgeInfo>();
        await Promise.all(nodes.map(async (node) => {
            const scope = await this.request<{ knowledge: ServerKnowledgeInfo[] }>('GET', `/bff/proxy/admin/org/scope?nodeId=${SEGMENT(node.id)}`);
            for (const item of scope.knowledge) summaries.set(item.id, item);
        }));
        const knowledge = await Promise.all([...summaries.values()].map(async (summary) => {
            const detail = await this.request<{ knowledge: ServerKnowledgeInfo; files: ServerKnowledgeFile[] }>('GET', `/bff/proxy/admin/org/knowledge/${SEGMENT(summary.id)}`);
            return this.toKnowledge({ ...detail.knowledge, fileName: detail.knowledge.fileName ?? null, files: detail.files });
        }));
        const snapshot = { schemaVersion: overview.schemaVersion, workspaces, nodes, knowledge };
        this.cached = snapshot;
        return snapshot;
    }

    async write(id: string, path: string, content: string | null, expected: number): Promise<Revision> {
        const headers = { 'If-Match': String(expected), 'Idempotency-Key': idempotencyKey() };
        const change = content === null
            ? await this.keyed<{ seq: number }>(id, 'DELETE', `/documents/${documentPath(path)}`, undefined, headers)
            : await this.keyed<{ seq: number }>(id, 'PUT', `/documents/${documentPath(path)}`, { content }, headers);
        const doc = await this.keyed<{ version: number; content: string | null; hash: string | null; updatedAt: string }>(id, 'GET', `/documents/${documentPath(path)}`);
        return { version: doc.version, content: doc.content, at: doc.updatedAt, seq: change.seq, hash: doc.hash };
    }

    private async sourceSummary(id: string, sourceId: string): Promise<Source | undefined> {
        if (!this.cached) await this.snapshot();
        return this.cached?.workspaces.find((workspace) => workspace.id === id)?.sources.find((source) => source.id === sourceId);
    }

    async sourceDiff(id: string, sourceId: string): Promise<SourceView> {
        const [source, raw] = await Promise.all([
            this.sourceSummary(id, sourceId),
            this.keyed<RawSourceDiff>(id, 'GET', `/sources/${SEGMENT(sourceId)}/diff`),
        ]);
        if (!source) throw new RealApiError(404, '来源不存在');
        const pairs = raw.files?.map((file) => ({ path: file.path, baseline: file.baseline.text, org: file.org.text, workspace: file.workspace.text }))
            ?? [{ path: source.kind === 'rule' ? 'AGENTS.md' : source.path, baseline: raw.baseline?.text ?? null, org: raw.org?.text ?? null, workspace: raw.workspace?.text ?? null }];
        return {
            ...source,
            title: source.title,
            state: raw.state,
            orgRevision: raw.org?.revision ?? source.orgRevision ?? null,
            pairs,
            readVersions: normalizeReadVersions(raw.readVersions),
            orgHash: raw.org?.hash ?? null,
        };
    }

    async adopt(id: string, sourceId: string, expected: SourceView, confirm: boolean): Promise<void> {
        if (!confirm) throw new RealApiError(422, '需要确认采用组织版本');
        await this.keyed(id, 'POST', `/sources/${SEGMENT(sourceId)}/update?confirm=overwrite_workspace_copy`, {
            mode: 'adopt_org',
            confirm: 'overwrite_workspace_copy',
            preconditions: preconditionPayload(expected),
        }, { 'Idempotency-Key': idempotencyKey() });
    }

    async detach(id: string, sourceId: string, confirm: boolean): Promise<void> {
        if (!confirm) throw new RealApiError(422, '需要确认解除来源');
        await this.request('POST', `/bff/proxy/admin/workspaces/${SEGMENT(id)}/sources/${SEGMENT(sourceId)}/detach?confirm=detach_source`, undefined, { 'Idempotency-Key': idempotencyKey() });
    }

    async preview(id: string | null, input: CreateInput): Promise<Preview> {
        if (!input.name.trim()) throw new RealApiError(422, '请输入工作空间名称');
        if (!id && input.files) {
            if (input.knowledgeIds.length) throw new RealApiError(422, '导入已有工程时不能同时继承组织知识');
            if (!input.files.some((file) => file.path === 'AGENTS.md') || !input.files.some((file) => file.path === '.vibe/progress.md')) {
                throw new RealApiError(422, '导入需要 AGENTS.md 和 .vibe/progress.md');
            }
            const fingerprint = await this.fingerprint({ kind: 'import', input });
            this.pending.set(fingerprint, { workspaceId: null });
            return { targets: input.files.map((file) => ({ knowledgeId: '', path: file.path, version: 0 })), conflicts: [], fingerprint };
        }
        const path = id ? `/bff/proxy/ws/${SEGMENT(id)}/knowledge/check` : '/bff/proxy/admin/workspaces/preview';
        const body = id
            ? { knowledgeIds: input.knowledgeIds }
            : { name: input.name, type: 'engineering-dev', orgNodeId: input.orgNodeId, knowledgeIds: input.knowledgeIds };
        const result = await this.request<ServerPreview>('POST', path, body);
        const preview = {
            targets: result.targets ?? [],
            conflicts: (result.conflicts ?? []).map((conflict) => ({ knowledgeId: conflict.knowledgeId ?? '', path: conflict.path ?? '', reason: conflictReason(conflict) })),
        };
        const fingerprint = await this.fingerprint({ id, body, preview });
        this.pending.set(fingerprint, { readVersions: result.readVersions, workspaceId: id });
        return { ...preview, fingerprint };
    }

    async create(input: CreateInput, preview: Preview): Promise<Workspace> {
        if (!this.pending.has(preview.fingerprint)) throw new RealApiError(409, '创建预检已失效，请重新检查');
        const headers = { 'Idempotency-Key': idempotencyKey() };
        const result = input.files
            ? await this.request<{ workspace: WorkspaceInfo }>('POST', '/bff/proxy/admin/workspaces/import', {
                name: input.name, type: 'engineering-dev', orgNodeId: input.orgNodeId, files: input.files,
            }, headers)
            : await this.request<{ workspace: WorkspaceInfo }>('POST', '/bff/proxy/admin/workspaces', {
                name: input.name, type: 'engineering-dev', orgNodeId: input.orgNodeId, knowledgeIds: input.knowledgeIds,
            }, headers);
        this.pending.delete(preview.fingerprint);
        return {
            id: result.workspace.id,
            name: result.workspace.name,
            orgNodeId: result.workspace.orgNodeId,
            type: 'engineering-dev',
            files: [],
            sources: [],
            seq: 0,
            complete: false,
        };
    }

    async inherit(id: string, input: CreateInput, preview: Preview): Promise<void> {
        const pending = this.pending.get(preview.fingerprint);
        if (!pending || pending.workspaceId !== id) throw new RealApiError(409, '引入预检已失效，请重新检查');
        await this.keyed(id, 'POST', '/knowledge/import', {
            knowledgeIds: input.knowledgeIds,
            preconditions: pending.readVersions ?? { documents: [] },
        }, { 'Idempotency-Key': idempotencyKey() });
        this.pending.delete(preview.fingerprint);
    }

    async rename(id: string, name: string, node: string | null): Promise<void> {
        if (!name.trim()) throw new RealApiError(422, '请输入名称');
        await this.request('PATCH', `/bff/proxy/admin/workspaces/${SEGMENT(id)}`, { name: name.trim(), orgNodeId: node });
    }

    async archive(id: string, confirm: boolean): Promise<void> {
        if (!confirm) throw new RealApiError(422, '需要确认归档');
        await this.request('DELETE', `/bff/proxy/admin/workspaces/${SEGMENT(id)}?confirm=archive_workspace`);
    }

    private knowledgeBody(input: KnowledgeInput, existing?: Knowledge): Record<string, unknown> {
        const kind = existing?.kind ?? input.kind;
        if (kind === 'rule') return { title: input.title, body: input.files[0]?.content ?? '' };
        if (kind === 'doc') {
            const fileName = existing?.slug ?? input.slug;
            return { title: input.title, fileName, files: [{ path: fileName, content: input.files[0]?.content ?? '' }] };
        }
        return { title: input.title, slug: existing?.slug ?? input.slug, files: input.files };
    }

    async saveKnowledge(input: KnowledgeInput, id?: string, expected?: number): Promise<void> {
        const existing = id ? this.cached?.knowledge.find((item) => item.id === id) : undefined;
        const body = this.knowledgeBody(input, existing);
        if (id) {
            if (expected === undefined) throw new RealApiError(409, '缺少知识修订版本');
            await this.request('PATCH', `/bff/proxy/admin/org/knowledge/${SEGMENT(id)}`, body, {
                'If-Match': String(expected), 'Idempotency-Key': idempotencyKey(),
            });
        } else {
            const kind = input.kind;
            await this.request('POST', `/bff/proxy/admin/org/nodes/${SEGMENT(input.nodeId)}/knowledge`, {
                ...body, kind, ...(kind === 'skill' ? { slug: input.slug } : {}),
            }, { 'Idempotency-Key': idempotencyKey() });
        }
    }

    async deleteKnowledge(id: string, confirm: boolean): Promise<void> {
        if (!confirm) throw new RealApiError(422, '需要确认删除');
        await this.request('DELETE', `/bff/proxy/admin/org/knowledge/${SEGMENT(id)}?confirm=delete_org_knowledge`, undefined, { 'Idempotency-Key': idempotencyKey() });
    }

    async saveNode(name: string, parentId: string | null, id?: string): Promise<void> {
        if (!name.trim()) throw new RealApiError(422, '请输入组织名称');
        if (id) await this.request('PATCH', `/bff/proxy/admin/org/nodes/${SEGMENT(id)}`, { name: name.trim() }, { 'Idempotency-Key': idempotencyKey() });
        else await this.request('POST', '/bff/proxy/admin/org/nodes', { name: name.trim(), parentId }, { 'Idempotency-Key': idempotencyKey() });
    }

    async key(id: string): Promise<string> {
        return this.workspaceKey(id);
    }

    private async fingerprint(value: unknown): Promise<string> {
        const text = JSON.stringify(value);
        if (!globalThis.crypto?.subtle) return text.length.toString(16);
        const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }
}

export const api = new RealApi();
export { RealApiError };




