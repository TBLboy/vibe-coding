export type SourceState = 'current' | 'org_updated' | 'workspace_modified' | 'conflict' | 'unlocatable' | 'source_deleted' | 'workspace_deleted';
export type KnowledgeKind = 'skill' | 'rule' | 'doc';
export type FileKind = 'document' | 'asset';
export interface Revision {
    version: number;
    content: string | null;
    at: string;
    seq: number;
    hash: string | null;
    op?: 'upsert' | 'delete';
    deletedAt?: string | null;
}
export interface EngineeringFile {
    path: string;
    /** Older snapshots omit this; treat a missing kind as a document. */
    kind?: FileKind;
    size?: number;
    mediaType?: string;
    revisions: Revision[];
}
export interface OrgNode {
    id: string;
    name: string;
    parentId: string | null;
}
export interface Knowledge {
    id: string;
    nodeId: string;
    kind: KnowledgeKind;
    title: string;
    slug: string;
    revision: number;
    files: {
        path: string;
        content: string;
    }[];
    deleted?: boolean;
}
export interface Source {
    id: string;
    knowledgeId: string;
    title: string;
    kind: KnowledgeKind;
    path: string;
    baselineRevision: number;
    baseline: {
        path: string;
        content: string;
    }[];
    /** Present on real-server summaries; Mock computes it from baselines. */
    state?: SourceState;
    orgRevision?: number | null;
}
export interface Workspace {
    id: string;
    name: string;
    orgNodeId: string | null;
    type: 'engineering-dev';
    archived?: boolean;
    files: EngineeringFile[];
    sources: Source[];
    seq: number;
    /** False when the object came from the metadata-only overview. */
    complete?: boolean;
}
export interface Snapshot {
    schemaVersion?: number;
    workspaces: Workspace[];
    nodes: OrgNode[];
    knowledge: Knowledge[];
}
export interface DocumentVersion {
    version: number;
    op: 'upsert' | 'delete';
    at: string;
    seq: number;
    hash: string | null;
}
export interface AssetVersion extends DocumentVersion {
    size: number | null;
    mediaType: string | null;
}
export interface ChangeEvent {
    seq: number;
    path: string;
    op: 'upsert' | 'delete';
    version: number;
    at: string;
    hash?: string;
}
export interface ChangePage {
    changes: ChangeEvent[];
    nextSeq: number;
    hasMore: boolean;
}
export interface SourceView extends Source {
    state: SourceState;
    orgRevision: number | null;
    pairs: {
        path: string;
        baseline: string | null;
        org: string | null;
        workspace: string | null;
    }[];
    readVersions: Record<string, number>;
    orgHash: string | null;
}
export interface Preview {
    targets: {
        knowledgeId: string;
        path: string;
        version: number;
    }[];
    conflicts: {
        knowledgeId: string;
        path: string;
        reason: string;
    }[];
    fingerprint: string;
}
export interface CreateInput {
    name: string;
    orgNodeId: string | null;
    knowledgeIds: string[];
    files?: {
        path: string;
        content: string;
    }[];
}
export interface KnowledgeInput {
    nodeId: string;
    kind: KnowledgeKind;
    title: string;
    slug: string;
    files: {
        path: string;
        content: string;
    }[];
}
export interface WorkbenchApi {
    overview(): Promise<Snapshot>;
    snapshot(): Promise<Snapshot>;
    document(id: string, path: string, version?: number): Promise<Revision>;
    fileHistory(id: string, path: string): Promise<DocumentVersion[]>;
    asset(id: string, path: string, version?: number): Promise<Blob>;
    assetHistory(id: string, path: string): Promise<AssetVersion[]>;
    restoreAsset(id: string, path: string, version: number, expected: number): Promise<AssetVersion>;
    changePage(id: string, since: number, limit?: number): Promise<ChangePage>;
    write(id: string, path: string, content: string | null, expected: number): Promise<Revision>;
    sourceDiff(id: string, source: string): Promise<SourceView>;
    adopt(id: string, source: string, expected: SourceView, confirm: boolean): Promise<void>;
    detach(id: string, source: string, confirm: boolean): Promise<void>;
    preview(id: string | null, input: CreateInput): Promise<Preview>;
    create(input: CreateInput, preview: Preview): Promise<Workspace>;
    inherit(id: string, input: CreateInput, preview: Preview): Promise<void>;
    rename(id: string, name: string, node: string | null): Promise<void>;
    archive(id: string, confirm: boolean): Promise<void>;
    saveKnowledge(input: KnowledgeInput, id?: string, expected?: number): Promise<void>;
    deleteKnowledge(id: string, confirm: boolean): Promise<void>;
    saveNode(name: string, parentId: string | null, id?: string): Promise<void>;
    key(id: string): Promise<string>;
}
export const latest = (f: EngineeringFile) => f.revisions[f.revisions.length - 1];
export const isAsset = (f: EngineeringFile) => f.kind === 'asset';
export const currentFiles = (w: Workspace) => w.files.filter(f => !f.path.endsWith('/.gitkeep') && (isAsset(f) ? latest(f)?.content === null && latest(f)?.deletedAt == null : latest(f)?.content !== null));
export const stateLabel: Record<SourceState, string> = { current: '一致', org_updated: '组织有更新', workspace_modified: '工程已修改', conflict: '需要合并判断', unlocatable: '规则锚点丢失', source_deleted: '来源已删除', workspace_deleted: '工程副本已删除' };
export const kindLabel: Record<KnowledgeKind, string> = { skill: 'Skill', rule: '规则', doc: '文档' };
export const orgPath = (s: Snapshot, id: string | null): string => { const names: string[] = []; const seen = new Set<string>(); while (id && !seen.has(id)) {
    seen.add(id);
    const n = s.nodes.find(x => x.id === id);
    if (!n)
        break;
    names.unshift(n.name);
    id = n.parentId;
} return names.join(' / ') || '未分配组织'; };
export const isTask = (path: string) => path.startsWith('.vibe/tasks/') && path.endsWith('.json');
const marker = (id: string, closing = false) => `<!-- ${closing ? '/' : ''}vibe-rule:${id} -->`;
const ruleBody = (text: string | null, id: string) => { if (text === null)
    return null; const start = marker(id), end = marker(id, true); if (text.split(start).length !== 2 || text.split(end).length !== 2 || text.indexOf(start) > text.indexOf(end))
    return null; return text.split(start)[1].split(end)[0].trim(); };
const hash = (text: string) => { let h = 2166136261; for (const ch of text)
    h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h.toString(16).padStart(8, '0'); };
/** Normalizes Mock source facts and passes through real-server source state. */
export function sourceView(s: Snapshot, w: Workspace, source: Source): SourceView {
    if (source.state)
        return { ...source, state: source.state, orgRevision: source.orgRevision ?? null, pairs: [], readVersions: {}, orgHash: null };
    const k = s.knowledge.find(x => x.id === source.knowledgeId && !x.deleted), paths = Array.from(new Set([...source.baseline.map(f => f.path), ...(k?.files.map(f => f.path) ?? [])]));
    const versions: Record<string, number> = {};
    const pairs = paths.map(path => { const dest = source.kind === 'rule' ? 'AGENTS.md' : source.kind === 'skill' ? source.path + path : source.path; const f = w.files.find(x => x.path === dest); versions[dest] = f ? latest(f).version : 0; let content = f ? latest(f).content : null; if (source.kind === 'rule')
        content = ruleBody(content, source.knowledgeId); return { path, baseline: source.baseline.find(x => x.path === path)?.content ?? null, org: k?.files.find(x => x.path === path)?.content ?? null, workspace: content }; });
    const same = (a: string | null, b: string | null) => a === b || (source.kind === 'rule' && a !== null && b !== null && a.trim() === b.trim());
    const ob = pairs.every(p => same(p.org, p.baseline)), wb = pairs.every(p => same(p.workspace, p.baseline)), ow = pairs.every(p => same(p.org, p.workspace));
    const state: SourceState = !k ? 'source_deleted' : pairs.some(p => p.baseline !== null && p.workspace === null) ? source.kind === 'rule' ? 'unlocatable' : 'workspace_deleted' : ow ? 'current' : wb ? 'org_updated' : ob ? 'workspace_modified' : 'conflict';
    return { ...source, state, orgRevision: k?.revision ?? null, pairs, readVersions: versions, orgHash: k ? hash(JSON.stringify(k.files)) : null };
}
