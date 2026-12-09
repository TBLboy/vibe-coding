import { useEffect, useState } from 'react';
import { api } from '../api';
import { orgPath, kindLabel, stateLabel, type Workspace, type SourceView, type CreateInput, type Preview } from '../api/contracts';
import { useWorkbench } from '../app/context';
import { Button, Icon, Modal, State, Segments, Empty, FolderArt } from '../components/ui';
import { DiffPane } from '../components/diff';
export function ReviewDialog({ ws, source, onClose }: {
    ws: string;
    source: string;
    onClose: () => void;
}) { const { data, refresh, notify } = useWorkbench(); const [diff, setDiff] = useState<SourceView | null>(null); const [selected, setSelected] = useState(0); const [confirmation, setConfirmation] = useState<'adopt' | 'detach' | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const load = async () => { setBusy(true); setError(''); try {
    setDiff(await api.sourceDiff(ws, source));
    setSelected(0);
}
catch (e) {
    setError((e as Error).message);
}
finally {
    setBusy(false);
} }; useEffect(() => { void load(); }, [ws, source]); const run = async () => { if (!diff)
    return; setBusy(true); setError(''); try {
    if (confirmation === 'adopt')
        await api.adopt(ws, source, diff, true);
    else
        await api.detach(ws, source, true);
    await refresh();
    notify(confirmation === 'adopt' ? '已采用组织修订，工程记录已产生新版本' : '已解除来源，保留工程内容');
    onClose();
}
catch (e) {
    setError((e as Error).message);
    setConfirmation(null);
}
finally {
    setBusy(false);
} }; const w = data.workspaces.find(w => w.id === ws), p = diff?.pairs[selected]; return <Modal title={diff?.title ?? '三方来源审查'} subtitle={`${w?.name ?? ''} / 知识来源审查`} wide onClose={() => { if (!busy)
    onClose(); }} footer={confirmation ? <><span className="grow muted">{confirmation === 'adopt' ? '采用组织版本将覆盖对应工程副本。' : '解除来源不会删除工程内容。'}</span><Button disabled={busy} onClick={() => setConfirmation(null)}>返回审查</Button><Button disabled={busy} variant="danger" onClick={run}>{confirmation === 'adopt' ? '确认覆盖' : '确认解除'}</Button></> : <><Button icon="refresh" onClick={load} disabled={busy}>重新读取</Button><div className="grow"/><Button disabled={busy} onClick={onClose}>保留工程副本</Button><Button disabled={busy || !diff || diff.state === 'unlocatable'} onClick={() => setConfirmation('detach')}>解除来源</Button><Button variant="primary" disabled={busy || !diff || ['unlocatable', 'source_deleted', 'current'].includes(diff.state)} onClick={() => setConfirmation('adopt')}>采用组织版本</Button></>}>{diff ? <><div className="review-context"><div><div className="overline">SOURCE RELATIONSHIP</div><h3>{diff.path}</h3><State state={diff.state} label={stateLabel[diff.state]}/></div><div className="revision-flow"><span><small>引入基线</small><strong>R{diff.baselineRevision}</strong></span><Icon name="arrow"/><span><small>组织当前</small><strong>R{diff.orgRevision ?? '—'}</strong></span></div></div>{diff.pairs.length > 1 && <select aria-label="选择审查文件" value={selected} onChange={e => setSelected(Number(e.target.value))}>{diff.pairs.map((p, i) => <option key={p.path} value={i}>{p.path}</option>)}</select>}{p && <div className="diff-grid"><DiffPane title="引入基线" meta={`R${diff.baselineRevision} · Reference`} text={p.baseline} compareTo={[p.org, p.workspace]}/><DiffPane title="组织当前" meta={`R${diff.orgRevision ?? '—'} · Organization`} text={p.org} base={p.baseline}/><DiffPane title="工程副本" meta="Workspace · Current" text={p.workspace} base={p.baseline}/></div>}<div className="diff-legend"><span><i className="removed-key"/> 基线中被至少一侧替换或删除的行</span><span><i className="added-key"/> 当前新增或替换的行</span></div><div className="diff-info"><Icon name="shield"/><div><strong>版本前置条件</strong><p>{Object.entries(diff.readVersions).map(([path, v]) => `${path} @ v${v}`).join(' · ')}。确认前重新检查组织修订与工程版本。</p></div></div>{confirmation && <div className="confirm-band"><Icon name="alert"/><div><strong>{confirmation === 'adopt' ? '确认覆盖工程副本？' : '确认解除知识来源？'}</strong><p>{confirmation === 'adopt' ? '这会以组织内容替换相关工程记录。历史版本仍保留。' : '来源关系将移除，工程文件本身会保留。'}</p></div></div>}</> : <Empty title={busy ? '正在读取审查依据…' : '未能读取来源'}/>} {error && <div className="error-text" role="alert">{error}</div>}</Modal>; }
export function CreateDialog({ existing, onClose }: {
    existing?: Workspace;
    onClose: () => void;
}) { const { data, refresh, notify, go } = useWorkbench(); const [mode, setMode] = useState<'new' | 'import'>('new'); const [name, setName] = useState(existing?.name ?? ''); const [node, setNode] = useState(existing?.orgNodeId ?? 'node_client'); const [ids, setIds] = useState<string[]>([]); const [raw, setRaw] = useState(''); const [step, setStep] = useState(0); const [preview, setPreview] = useState<Preview | null>(null); const [input, setInput] = useState<CreateInput | null>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [created, setCreated] = useState<Workspace | null>(null); const scope: string[] = []; let n: string | null = existing ? existing.orgNodeId : node || null; while (n && !scope.includes(n)) {
    scope.push(n);
    n = data.nodes.find(x => x.id === n)?.parentId ?? null;
} const choices = data.knowledge.filter(k => !k.deleted && scope.includes(k.nodeId) && !existing?.sources.some(s => s.knowledgeId === k.id)); const run = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try {
    await fn();
}
catch (e) {
    setError((e as Error).message);
}
finally {
    setBusy(false);
} }; const check = () => run(async () => { let files: CreateInput['files']; if (!existing && mode === 'import') {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every(x => x && typeof x.path === 'string' && typeof x.content === 'string'))
        throw Error('请提供 [{path, content}] 格式的 JSON 数组');
    files = parsed;
} if (!name.trim() || (!existing && mode === 'new' && !node))
    throw Error('请填写名称与组织位置'); const b: CreateInput = { name, orgNodeId: existing ? existing.orgNodeId : node || null, knowledgeIds: !existing && mode === 'import' ? [] : ids, files }; const p = await api.preview(existing?.id ?? null, b); setInput(b); setPreview(p); setStep(1); }); const submit = () => run(async () => { if (!input || !preview)
    return; if (existing) {
    await api.inherit(existing.id, input, preview);
    await refresh();
    notify('知识已引入');
    onClose();
}
else {
    const w = await api.create(input, preview);
    await refresh();
    setCreated(w);
    setStep(2);
} }); return <Modal title={existing ? '引入组织知识' : created ? '工作空间已创建' : '新建工作空间'} subtitle={existing ? existing.name : 'Workbench 工程资产'} onClose={() => { if (!busy)
    onClose(); }} footer={step === 2 ? <><Button onClick={onClose}>完成</Button><Button variant="primary" onClick={() => { onClose(); go({ page: 'workspace', ws: created!.id, tab: 'settings' }); }}>打开空间设置</Button></> : <><Button disabled={busy} onClick={() => step ? setStep(0) : onClose()}>{step ? '上一步' : '取消'}</Button><div className="grow"/><Button variant="primary" disabled={busy || (step === 1 && !!preview?.conflicts.length) || !!existing && !ids.length} onClick={step === 0 ? check : submit}>{busy ? '处理中…' : step === 0 ? '检查写入目标' : existing ? '确认引入' : '创建工作空间'}</Button></>}>{step === 2 ? <div className="created-success"><FolderArt size={88}/><h2>{created?.name}</h2><p>工程资产已经初始化。Workspace Key 可以在空间设置中主动查看。</p></div> : <><div className="wizard-steps"><span className={step === 0 ? 'active' : 'done'}><i>{step === 0 ? '1' : '✓'}</i>基本信息与知识</span><span className={step === 1 ? 'active' : ''}><i>2</i>预览与确认</span></div>{step === 0 ? <div className="form-stack">{!existing && <><Segments items={[{ id: 'new', label: '新建工程' }, { id: 'import', label: '导入已有工程' }]} value={mode} onChange={setMode}/><label>工作空间名称<input autoFocus placeholder="例如：my-project" value={name} onChange={e => setName(e.target.value)}/></label><label>组织位置<select value={node} onChange={e => { setNode(e.target.value); setIds([]); }}><option value="">未分配组织</option>{data.nodes.map(n => <option key={n.id} value={n.id}>{orgPath(data, n.id)}</option>)}</select></label>{mode === 'import' && <label>工程文件 JSON<textarea rows={5} placeholder='[{"path":"AGENTS.md","content":"# 工程约定"}, ...]' value={raw} onChange={e => setRaw(e.target.value)}/></label>}</>}{!existing && mode === 'import' ? <p className="muted">导入已有工程不继承组织知识；创建后可单独引入。</p> : <><div className="choice-title"><strong>显式选择组织知识</strong><small>不会自动引入祖先节点的所有内容。</small></div><div className="choice-list">{choices.map(k => <label key={k.id} className="choice"><input type="checkbox" checked={ids.includes(k.id)} onChange={e => setIds(v => e.target.checked ? [...v, k.id] : v.filter(x => x !== k.id))}/><span><strong>{k.title}</strong><small>{kindLabel[k.kind]} · R{k.revision} · {orgPath(data, k.nodeId)}</small></span></label>)}{!choices.length && <p className="muted">当前作用域没有可引入的知识。</p>}</div></>}</div> : <div className="preview-section"><h3>预检结果</h3><p>{preview?.conflicts.length ? '检测到冲突，返回调整选择。' : '写入目标无冲突，提交时将重新校验。'}</p>{!existing && mode === 'new' && <div className="preview-row"><Icon name="folder"/><span>标准工程模板 · AGENTS.md / .vibe/</span></div>}{preview?.targets.map((t, i) => <div className="preview-row" key={i}><Icon name="file"/><code>{t.path}</code><span>v{t.version}</span></div>)}{preview?.conflicts.map((c, i) => <div key={i} className="error-text">{c.path} — {c.reason}</div>)}{!preview?.targets.length && existing && <Empty title="无写入目标"/>}</div>}</>}{error && <div className="error-text" role="alert">{error}</div>}</Modal>; }
