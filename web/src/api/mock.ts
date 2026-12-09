import raw from './seed.json';
import { latest, type Snapshot, type Workspace, type Knowledge, type Source, type SourceView, type SourceState, type CreateInput, type Preview, type KnowledgeInput, type Revision, type WorkbenchApi } from './contracts';
export class ApiError extends Error {
    constructor(public status: number, message: string) { super(message); }
}
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const hash = (text: string) => { let h = 2166136261; for (const ch of text)
    h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h.toString(16).padStart(8, '0'); };
const uid = (p: string) => p + '_' + (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2));
const template = [{ path: 'AGENTS.md', content: '# 工程约定\n\n- 保持工程资产契约一致。\n' }, { path: '.vibe/progress.md', content: '# 工程进展\n\n## 当前阶段\n尚未建立。\n' }, { path: '.vibe/requirements/README.md', content: '# 需求索引\n' }, { path: '.vibe/lessons/README.md', content: '# 经验索引\n' }, { path: '.vibe/framework/defects.md', content: '# 框架缺陷\n' }];
export const isTask = (path: string) => path.startsWith('.vibe/tasks/') && path.endsWith('.json');
const validPath = (p: string) => (p === 'AGENTS.md' || p.startsWith('.vibe/') || p.startsWith('.agents/skills/')) && p !== '.vibe/.sync' && !p.startsWith('.vibe/.sync/') && !p.includes('\\') && !p.split('/').some(x => !x || x === '.' || x === '..' || x.startsWith('.tmp-')) && !p.includes('task-receipt');
const keyPath = (k: Knowledge, p: string) => k.kind === 'rule' ? 'AGENTS.md' : k.kind === 'doc' ? `.vibe/docs/${k.slug}` : `.agents/skills/${k.slug}/${p}`;
const marker = (id: string, closing = false) => `<!-- ${closing ? '/' : ''}vibe-rule:${id} -->`;
const ruleBody = (text: string | null, id: string) => { if (text === null)
    return null; const start = marker(id), end = marker(id, true); if (text.split(start).length !== 2 || text.split(end).length !== 2 || text.indexOf(start) > text.indexOf(end))
    return null; return text.split(start)[1].split(end)[0].trim(); };
export function sourceView(s: Snapshot, w: Workspace, source: Source): SourceView {
    const k = s.knowledge.find(x => x.id === source.knowledgeId && !x.deleted), paths = Array.from(new Set([...source.baseline.map(f => f.path), ...(k?.files.map(f => f.path) ?? [])]));
    const versions: Record<string, number> = {};
    const pairs = paths.map(path => { const dest = source.kind === 'rule' ? 'AGENTS.md' : source.kind === 'skill' ? source.path + path : source.path; const f = w.files.find(x => x.path === dest); versions[dest] = f ? latest(f).version : 0; let content = f ? latest(f).content : null; if (source.kind === 'rule')
        content = ruleBody(content, source.knowledgeId); return { path, baseline: source.baseline.find(x => x.path === path)?.content ?? null, org: k?.files.find(x => x.path === path)?.content ?? null, workspace: content }; });
    const same = (a: string | null, b: string | null) => a === b || (source.kind === 'rule' && a !== null && b !== null && a.trim() === b.trim());
    const ob = pairs.every(p => same(p.org, p.baseline)), wb = pairs.every(p => same(p.workspace, p.baseline)), ow = pairs.every(p => same(p.org, p.workspace));
    const state: SourceState = !k ? 'source_deleted' : pairs.some(p => p.baseline !== null && p.workspace === null) ? source.kind === 'rule' ? 'unlocatable' : 'workspace_deleted' : ow ? 'current' : wb ? 'org_updated' : ob ? 'workspace_modified' : 'conflict';
    return { ...source, title: k?.title ?? source.title, state, orgRevision: k?.revision ?? null, pairs, readVersions: versions, orgHash: k ? hash(JSON.stringify(k.files)) : null };
}
export class MockApi implements WorkbenchApi {
    private data: Snapshot = clone(raw as Snapshot);
    private delay = 90;
    constructor(private storage?: Storage) { try {
        const saved = storage?.getItem('workbench-react-mock-v2');
        if (saved)
            this.data = JSON.parse(saved);
    }
    catch { /* unavailable */ } }
    private async wait() { await new Promise(r => setTimeout(r, this.delay)); }
    private persist() { try {
        this.storage?.setItem('workbench-react-mock-v2', JSON.stringify(this.data));
    }
    catch { /* memory remains authoritative */ } }
    private workspace(id: string) { const w = this.data.workspaces.find(w => w.id === id && !w.archived); if (!w)
        throw new ApiError(404, '工作空间不存在或已归档'); return w; }
    private know(id: string) { const k = this.data.knowledge.find(k => k.id === id && !k.deleted); if (!k)
        throw new ApiError(404, '知识来源不存在'); return k; }
    private org(id: string | null) { if (id && !this.data.nodes.some(n => n.id === id))
        throw new ApiError(422, '组织位置不存在'); }
    private setFile(w: Workspace, path: string, content: string | null, expected: number): Revision { if (!validPath(path))
        throw new ApiError(422, '路径不属于公共同步资产'); let f = w.files.find(f => f.path === path); const old = f ? latest(f).version : 0; if (old !== expected)
        throw new ApiError(409, '版本已变化，请保留草稿并审查最新版本。'); if (content !== null && new TextEncoder().encode(content).length > 1048576)
        throw new ApiError(422, '文件超过 1 MiB'); if (!f) {
        f = { path, revisions: [] };
        w.files.push(f);
    } const r = { version: old + 1, content, hash: content === null ? null : hash(content), at: new Date().toISOString(), seq: ++w.seq }; f.revisions.push(r); return r; }
    async snapshot() { await this.wait(); return clone(this.data); }
    async write(id: string, path: string, content: string | null, expected: number) { await this.wait(); if (isTask(path) || path.startsWith('.vibe/tasks/'))
        throw new ApiError(403, 'Task 由插件 Runtime 管理，只读'); const result = this.setFile(this.workspace(id), path, content, expected); this.persist(); return clone(result); }
    async sourceDiff(id: string, source: string) { await this.wait(); const w = this.workspace(id), s = w.sources.find(s => s.id === source); if (!s)
        throw new ApiError(404, '来源不存在'); return clone(sourceView(this.data, w, s)); }
    async adopt(id: string, source: string, expected: SourceView, confirm: boolean) { await this.wait(); const w = this.workspace(id), s = w.sources.find(s => s.id === source); if (!s || !confirm)
        throw new ApiError(422, '需要明确确认'); const d = sourceView(this.data, w, s); if (d.orgHash !== expected.orgHash || d.orgRevision !== expected.orgRevision || JSON.stringify(d.readVersions) !== JSON.stringify(expected.readVersions))
        throw new ApiError(409, '审查依据已失效，请重新打开三方比较'); if (['unlocatable', 'source_deleted'].includes(d.state))
        throw new ApiError(409, '当前来源不可直接采用'); const k = this.know(s.knowledgeId); if (s.kind === 'rule') {
        const f = w.files.find(f => f.path === 'AGENTS.md')!, r = latest(f), start = marker(k.id), end = marker(k.id, true);
        if (ruleBody(r.content, k.id) === null)
            throw new ApiError(409, '规则锚点不存在');
        const text = r.content!.split(start)[0] + start + '\n' + k.files[0].content + '\n' + end + r.content!.split(end)[1];
        this.setFile(w, f.path, text, r.version);
    }
    else {
        for (const p of d.pairs) {
            const dest = keyPath(k, p.path);
            this.setFile(w, dest, p.org, d.readVersions[dest] ?? 0);
        }
    } s.baseline = clone(k.files); s.baselineRevision = k.revision; this.persist(); }
    async detach(id: string, source: string, confirm: boolean) { await this.wait(); const w = this.workspace(id), s = w.sources.find(s => s.id === source); if (!s || !confirm)
        throw new ApiError(422, '需要明确确认'); if (s.kind === 'rule') {
        const f = w.files.find(f => f.path === 'AGENTS.md');
        if (!f || ruleBody(latest(f).content, s.knowledgeId) === null)
            throw new ApiError(409, '规则锚点不可定位');
        const r = latest(f);
        this.setFile(w, f.path, r.content!.replace(marker(s.knowledgeId), '').replace(marker(s.knowledgeId, true), ''), r.version);
    } w.sources = w.sources.filter(x => x !== s); this.persist(); }
    private scope(id: string | null) { const out: string[] = []; while (id && !out.includes(id)) {
        out.push(id);
        id = this.data.nodes.find(n => n.id === id)?.parentId ?? null;
    } return out; }
    private inspect(w: Workspace | null, input: CreateInput): Preview { this.org(input.orgNodeId); const targets: Preview['targets'] = [], conflicts: Preview['conflicts'] = []; const revs: unknown[] = []; for (const id of input.knowledgeIds) {
        const k = this.know(id);
        revs.push([k.id, k.revision, k.files]);
        if (!this.scope(w ? w.orgNodeId : input.orgNodeId).includes(k.nodeId)) {
            conflicts.push({ knowledgeId: id, path: k.title, reason: '不在组织作用域' });
            continue;
        }
        if (w?.sources.some(s => s.knowledgeId === id)) {
            conflicts.push({ knowledgeId: id, path: k.title, reason: '已引入' });
            continue;
        }
        for (const f of k.files) {
            const p = keyPath(k, f.path), file = w?.files.find(f => f.path === p), version = file ? latest(file).version : 0;
            if (k.kind !== 'rule' && ((file && latest(file).content !== null) || targets.some(t => t.path === p) || input.files?.some(f => f.path === p) || (!w && template.some(t => t.path === p))))
                conflicts.push({ knowledgeId: id, path: p, reason: '路径已存在' });
            targets.push({ knowledgeId: id, path: p, version });
        }
    } return { targets, conflicts, fingerprint: hash(JSON.stringify([input, revs, targets, conflicts, w?.orgNodeId])) }; }
    async preview(id: string | null, input: CreateInput) { await this.wait(); return this.inspect(id ? this.workspace(id) : null, input); }
    private apply(w: Workspace, input: CreateInput) { for (const id of input.knowledgeIds) {
        const k = this.know(id);
        for (const f of k.files) {
            const path = keyPath(k, f.path), prev = w.files.find(x => x.path === path), r = prev ? latest(prev) : null;
            const text = k.kind === 'rule' ? (r?.content ?? '') + '\n' + marker(id) + '\n' + f.content + '\n' + marker(id, true) + '\n' : f.content;
            this.setFile(w, path, text, r?.version ?? 0);
        }
        w.sources.push({ id: uid('src'), knowledgeId: id, title: k.title, kind: k.kind, path: k.kind === 'skill' ? `.agents/skills/${k.slug}/` : keyPath(k, k.files[0].path), baseline: clone(k.files), baselineRevision: k.revision });
    } }
    async create(input: CreateInput, preview: Preview) { await this.wait(); const name = input.name.trim(); if (!name || name.length > 80 || (!input.files && !input.orgNodeId))
        throw new ApiError(422, '需要名称与组织位置'); if (this.data.workspaces.some(w => !w.archived && w.name === name))
        throw new ApiError(409, '工作空间名称重复'); const p = this.inspect(null, input); if (p.conflicts.length || p.fingerprint !== preview.fingerprint)
        throw new ApiError(409, '创建预检已失效或有冲突'); if (input.files && (!input.files.some(f => f.path === 'AGENTS.md') || !input.files.some(f => f.path === '.vibe/progress.md')))
        throw new ApiError(422, '导入需要 AGENTS.md 和 .vibe/progress.md'); const w: Workspace = { id: uid('ws'), name, type: 'engineering-dev', orgNodeId: input.orgNodeId, files: [], sources: [], seq: 0 }; for (const f of input.files ?? template) {
        if (w.files.some(x => x.path === f.path))
            throw new ApiError(422, '重复文件路径');
        this.setFile(w, f.path, f.content, 0);
    } this.apply(w, input); this.data.workspaces.push(w); this.persist(); return clone(w); }
    async inherit(id: string, input: CreateInput, preview: Preview) { await this.wait(); const w = this.workspace(id), p = this.inspect(w, input); if (p.conflicts.length || p.fingerprint !== preview.fingerprint)
        throw new ApiError(409, '引入预检已失效或有冲突'); this.apply(w, input); this.persist(); }
    async rename(id: string, name: string, node: string | null) { await this.wait(); this.org(node); if (!name.trim())
        throw new ApiError(422, '请输入名称'); if (this.data.workspaces.some(w => !w.archived && w.id !== id && w.name === name.trim()))
        throw new ApiError(409, '工作空间名称重复'); Object.assign(this.workspace(id), { name: name.trim(), orgNodeId: node }); this.persist(); }
    async archive(id: string, confirm: boolean) { await this.wait(); if (!confirm)
        throw new ApiError(422, '需要确认归档'); this.workspace(id).archived = true; this.persist(); }
    async saveKnowledge(input: KnowledgeInput, id?: string, expected?: number) { await this.wait(); this.org(input.nodeId); if (!input.title.trim() || !input.files.length || !input.files.every(f => f.content.length > 0) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(input.slug) || input.slug === '..' || input.kind === 'doc' && !input.slug.endsWith('.md') || input.kind === 'skill' && !input.files.some(f => f.path === 'SKILL.md') || input.files.some(f => f.path.split('/').some(x => !x || x === '..' || x === '.') || f.path.includes('\\') || new TextEncoder().encode(f.content).length > 1048576))
        throw new ApiError(422, '请检查标题、路径和知识内容'); if (id) {
        const k = this.know(id);
        if (k.revision !== expected)
            throw new ApiError(409, '知识版本已变化');
        Object.assign(k, { title: input.title, files: clone(input.files), revision: k.revision + 1 });
    }
    else
        this.data.knowledge.push({ ...clone(input), id: uid('kn'), revision: 1 }); this.persist(); }
    async deleteKnowledge(id: string, confirm: boolean) { await this.wait(); if (!confirm)
        throw new ApiError(422, '需要确认删除'); this.know(id).deleted = true; this.persist(); }
    async saveNode(name: string, parentId: string | null, id?: string) { await this.wait(); if (!name.trim())
        throw new ApiError(422, '请输入组织名称'); this.org(parentId); if (id) {
        const n = this.data.nodes.find(n => n.id === id);
        if (!n)
            throw new ApiError(404, '组织不存在');
        n.name = name.trim();
    }
    else
        this.data.nodes.push({ id: uid('node'), name: name.trim(), parentId }); this.persist(); }
    async key(id: string) { await this.wait(); this.workspace(id); return 'mock_only_' + id + '_not_a_real_key'; }
    async reset() { await this.wait(); this.data = clone(raw as Snapshot); this.persist(); }
}
const getStorage = () => { try {
    return typeof window !== 'undefined' ? window.localStorage : undefined;
}
catch {
    return undefined;
} };
export const api: WorkbenchApi = new MockApi(getStorage());
