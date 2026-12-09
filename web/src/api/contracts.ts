export type SourceState = 'current' | 'org_updated' | 'workspace_modified' | 'conflict' | 'unlocatable' | 'source_deleted' | 'workspace_deleted';
export type KnowledgeKind = 'skill' | 'rule' | 'doc';
export interface Revision {
    version: number;
    content: string | null;
    at: string;
    seq: number;
    hash: string | null;
}
export interface EngineeringFile {
    path: string;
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
}
export interface Snapshot {
    workspaces: Workspace[];
    nodes: OrgNode[];
    knowledge: Knowledge[];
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
    snapshot(): Promise<Snapshot>;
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
    reset(): Promise<void>;
}
export const latest = (f: EngineeringFile) => f.revisions[f.revisions.length - 1];
export const currentFiles = (w: Workspace) => w.files.filter(f => latest(f).content !== null && !f.path.endsWith('/.gitkeep'));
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
