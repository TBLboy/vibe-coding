import { useEffect, useState, useMemo } from 'react';
import { currentFiles, latest, orgPath, stateLabel, kindLabel, isAsset, type Workspace as W, type EngineeringFile, type Revision, type DocumentVersion, type ChangeEvent } from '../api/contracts';
import { api, isTask, sourceView } from '../api';
import { useWorkbench, fmt, basename, type Tab } from '../app/context';
import { Button, Icon, IconButton, Segments, State, Empty, FolderArt, Modal } from '../components/ui';
import { Markdown, TaskRecord } from '../components/Document';
const sizeLabel = (size?: number) => size === undefined ? '' : size >= 1048576 ? `${(size / 1048576).toFixed(1)} MB` : size >= 1024 ? `${Math.round(size / 1024)} KB` : `${size} B`;
const groups = [['工程约定', 'AGENTS.md'], ['进展记录', '.vibe/progress.md'], ['需求基线', '.vibe/requirements/'], ['工程文档', '.vibe/docs/'], ['交付契约', '.vibe/tasks/'], ['经验沉淀', '.vibe/lessons/'], ['框架缺陷', '.vibe/framework/'], ['项目技能', '.agents/skills/'], ['会话记录', '.vibe/sessions/'], ['归档记录', '.vibe/archive/']];
export function Workspace({ w }: {
    w: W;
}) { const { route, go, data, openImport } = useWorkbench(); const tab = route.tab ?? 'files'; return <div className="workspace-page"><div className="workspace-heading"><div className="workspace-identity"><FolderArt size={58}/><div><div className="overline">WORKSPACE / {w.type}</div><h1>{w.name}</h1><p>{orgPath(data, w.orgNodeId)} <span>·</span> {currentFiles(w).length} 份工程资产</p></div></div><div className="workspace-actions"><span className="seq">SEQ {String(w.seq).padStart(3, '0')}</span><Button icon="download" onClick={() => openImport(w)}>引入知识</Button></div></div><div className="workspace-tabs" role="tablist">{([{ id: 'files', label: '工程资产', icon: 'file' }, { id: 'changes', label: '变更记录', icon: 'clock' }, { id: 'sources', label: '知识来源', icon: 'branch' }, { id: 'settings', label: '空间设置', icon: 'settings' }] as {
    id: Tab;
    label: string;
    icon: string;
}[]).map(x => <button key={x.id} role="tab" aria-selected={tab === x.id} className={tab === x.id ? 'selected' : ''} onClick={() => go({ page: 'workspace', ws: w.id, tab: x.id })}><Icon name={x.icon} size={17}/>{x.label}{x.id === 'sources' && <span className="tab-count">{w.sources.length}</span>}</button>)}</div>{tab === 'files' ? <FileView key={w.id} w={w}/> : tab === 'changes' ? <Changes w={w}/> : tab === 'sources' ? <Sources w={w}/> : <WorkspaceSettings key={w.id} w={w}/>}</div>; }
function FileView({ w }: {
    w: W;
}) {
    const { route, go, guard, notify, refresh, openReview } = useWorkbench();
    const [filter, setFilter] = useState('');
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set(['.vibe/sessions/', '.vibe/archive/']));
    const [mode, setMode] = useState<'read' | 'source'>('read');
    const [inspector, setInspector] = useState(() => window.innerWidth > 1000);
    const [mobileTree, setMobileTree] = useState(false);
    const [draft, setDraft] = useState<string | null>(null);
    const [base, setBase] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const [dialog, setDialog] = useState<'new' | 'delete' | 'restore' | 'conflict' | null>(null);
    const [newPath, setNewPath] = useState('.vibe/docs/');
    const [newContent, setNewContent] = useState('# 新工程文档\n');
    const [error, setError] = useState('');
    const [doc, setDoc] = useState<Revision | null>(null);
    const [versions, setVersions] = useState<DocumentVersion[] | null>(null);
    const [docLoading, setDocLoading] = useState(false);
    const [docError, setDocError] = useState('');
    const [assetUrl, setAssetUrl] = useState<string | null>(null);
    const files = currentFiles(w);
    const listed = w.files.find(f => f.path === route.path);
    const file: EngineeringFile | null = listed ?? (route.path ? { path: route.path, revisions: [] } : files.find(f => f.path === '.vibe/progress.md') ?? files[0] ?? null);
    const current = file ? latest(file) ?? null : null;
    const headVersion = current?.version ?? versions?.at(-1)?.version ?? null;
    const missing = !current;
    const assetFile = !!file && isAsset(file);
    const rev = doc;
    const assetSize = (versions?.find(item => item.version === rev?.version) as { size?: number } | undefined)?.size ?? file?.size;
    const historic = !!(rev && (missing || rev.version !== headVersion));
    const readonly = !!file && (assetFile || isTask(file.path) || file.path.startsWith('.vibe/tasks/'));
    const dirty = draft !== null && draft !== (rev?.content ?? '');
    useEffect(() => {
        let cancelled = false;
        let objectUrl: string | null = null;
        setDoc(null); setVersions(null); setDocError(''); setAssetUrl(null);
        if (!file) { setDocLoading(false); return; }
        setDocLoading(true);
        if (assetFile) {
            void Promise.all([api.asset(w.id, file.path, route.version), api.assetHistory(w.id, file.path)])
                .then(([blob, nextVersions]) => {
                    objectUrl = URL.createObjectURL(blob);
                    if (cancelled) { URL.revokeObjectURL(objectUrl); return; }
                    const metadata = nextVersions.find(item => item.version === route.version) ?? nextVersions.at(-1);
                    setDoc({
                        version: metadata?.version ?? 1,
                        content: null,
                        at: metadata?.at ?? '',
                        seq: metadata?.seq ?? 0,
                        hash: metadata?.hash ?? null,
                        op: metadata?.op ?? 'upsert',
                        deletedAt: null,
                    });
                    setVersions(nextVersions);
                    setAssetUrl(objectUrl);
                })
                .catch((e: Error) => { if (!cancelled) setDocError(e.message); })
                .finally(() => { if (!cancelled) setDocLoading(false); });
            return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
        }
        void Promise.all([api.document(w.id, file.path, route.version), api.fileHistory(w.id, file.path)])
            .then(([nextDoc, nextVersions]) => {
                if (cancelled) return;
                const metadata = nextVersions.find(item => item.version === nextDoc.version);
                setDoc(metadata ? { ...nextDoc, seq: metadata.seq, hash: nextDoc.hash ?? metadata.hash } : nextDoc);
                setVersions(nextVersions);
            })
            .catch((e: Error) => { if (!cancelled) setDocError(e.message); })
            .finally(() => { if (!cancelled) setDocLoading(false); });
        return () => { cancelled = true; };
    }, [w.id, file?.path, route.version, current?.version, assetFile]);
    useEffect(() => { setDraft(null); setBase(null); setMode('read'); setMobileTree(false); setError(''); }, [w.id, file?.path, route.version]);
    useEffect(() => { guard(() => !dirty || window.confirm('有未保存的修改，确定离开？')); const warn = (e: BeforeUnloadEvent) => { if (dirty) {
        e.preventDefault();
        e.returnValue = '';
    } }; window.addEventListener('beforeunload', warn); return () => { guard(null); window.removeEventListener('beforeunload', warn); }; }, [dirty, guard]);
    const action = async (fn: () => Promise<void>) => { if (busy)
        return; setBusy(true); setError(''); try {
        await fn();
    }
    catch (e) {
        setError((e as Error).message);
        notify((e as Error).message, true);
    }
    finally {
        setBusy(false);
    } };
    const save = () => action(async () => { if (!file || draft === null || base === null)
        return; try {
        await api.write(w.id, file.path, draft, base);
        setDraft(null);
        setBase(null);
        setMode('read');
        await refresh();
        notify('已保存为新版本');
    }
    catch (e) {
        if ((e as {
            status?: number;
        }).status === 409) {
            await refresh();
            setDialog('conflict');
        }
        else
            throw e;
    } });
    useEffect(() => { const listener = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty && !readonly && !historic)
            void save();
    } }; window.addEventListener('keydown', listener); return () => window.removeEventListener('keydown', listener); }, [dirty, draft, base, readonly, historic, busy]);
    const choose = (f: EngineeringFile) => { go({ page: 'workspace', ws: w.id, tab: 'files', path: f.path }); };
    const history = (r: DocumentVersion) => file && go({ page: 'workspace', ws: w.id, tab: 'files', path: file.path, version: r.version });
    const changeMode = (m: 'read' | 'source') => { if (m === 'read' && dirty && !window.confirm('放弃尚未保存的修改？'))
        return; setMode(m); setDraft(m === 'source' ? rev?.content ?? '' : null); setBase(m === 'source' ? headVersion : null); };
    const sources = file ? w.sources.filter(s => s.path === file.path || s.kind === 'skill' && file.path.startsWith(s.path)) : [];
    const filtered = files.filter(f => f.path.toLowerCase().includes(filter.toLowerCase()));
    const treeList = (g: string, key: string, a: EngineeringFile[]) => {
        if (!a.length) return null;
        const closed = filter === '' && collapsedGroups.has(key);
        return <div className="tree-group" key={key}><button type="button" className="tree-title" aria-expanded={!closed} onClick={() => setCollapsedGroups(previous => { const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next; })}><Icon name={closed ? 'chevron' : 'down'} size={12}/>{g}<span>{a.length}</span></button>{!closed && a.map(f => <button key={f.path} className={`file-row ${f.path === file?.path ? 'active' : ''}`} onClick={() => choose(f)} title={isAsset(f) ? `${f.path} · ${sizeLabel(f.size)}` : f.path}><Icon name={isAsset(f) ? 'download' : isTask(f.path) ? 'shield' : f.path.includes('/skills/') ? 'code' : 'file'} size={16}/><span>{key === '__other__' ? f.path : key.endsWith('/') ? f.path.slice(key.length) : basename(f.path)}</span>{isAsset(f) && <em className="asset-size">{sizeLabel(f.size)}</em>}</button>)}</div>;
    };
    const tree = (g: string, p: string) => treeList(g, p, filtered.filter(f => p.endsWith('/') ? f.path.startsWith(p) : f.path === p));
    const others = filtered.filter(f => !groups.some(([, p]) => p.endsWith('/') ? f.path.startsWith(p) : f.path === p));
    return <div className={`file-workbench ${!inspector ? 'no-inspector' : ''}`}><aside className={`file-browser ${mobileTree ? 'mobile-open' : ''}`}><div className="pane-header"><strong>文件浏览器</strong><IconButton icon="plus" label="新建文件" onClick={() => { setError(''); setNewPath('.vibe/docs/'); setDialog('new'); }}/></div><div className="search-field file-search"><Icon name="search" size={15}/><input aria-label="筛选文件" placeholder="筛选文件" value={filter} onChange={e => setFilter(e.target.value)}/></div><div className="tree-scroll">{groups.map(([g, p]) => tree(g, p))}{treeList('其他资产', '__other__', others)}{!filtered.length && <Empty title="没有匹配的文件"/>}</div><div className="pane-bottom">{files.length} 份文件 · 公共资产</div></aside><section className="document-pane"><div className="document-toolbar"><IconButton icon="folder" label="打开文件列表" className="mobile-file-toggle" onClick={() => setMobileTree(v => !v)}/><div className="doc-path"><Icon name="file" size={17}/><span title={file?.path}>{file?.path ?? '未选择文件'}</span></div><div className="toolbar-actions">{file && rev && (assetFile ? <>{assetUrl && <><a className="button secondary" href={assetUrl} download={basename(file.path)}><Icon name="download" size={16}/> 下载</a><Button onClick={() => assetUrl && window.open(assetUrl, '_blank', 'noopener,noreferrer')}>新标签页预览</Button></>}<IconButton icon="panel" label="显示或隐藏版本详情" aria-pressed={inspector} onClick={() => setInspector(v => !v)}/></> : <><Segments items={[{ id: 'read', label: '阅读' }, { id: 'source', label: readonly ? 'JSON' : '源码' }]} value={mode} onChange={changeMode}/>{mode === 'source' && !readonly && !historic && <Button variant="primary" disabled={!dirty || busy} onClick={save}>保存</Button>}<IconButton icon="panel" label="显示或隐藏版本详情" aria-pressed={inspector} onClick={() => setInspector(v => !v)}/></>)}</div></div>{historic && <div className="version-banner"><Icon name="clock"/> 正在查看历史版本 v{rev?.version}<div className="grow"/>{!!current && <Button variant="quiet" onClick={() => file && choose(file)}>返回当前</Button>}{assetFile ? <Button disabled={!current || !rev} onClick={() => action(async () => { if (!file || !rev || !current) return; await api.restoreAsset(w.id, file.path, rev.version, current.version); await refresh(); go({ page: 'workspace', ws: w.id, tab: 'files', path: file.path }); notify('附件历史版本已恢复为新版本'); })}>恢复此版本</Button> : !readonly && rev?.content !== null && <Button onClick={() => { setError(''); setDialog('restore'); }}>恢复此版本</Button>}</div>}{!file ? <Empty title="选择一份工程记录" detail="从左侧选择文件，或新建工程文档。"/> : docError ? <div className="error-text" role="alert">{docError}</div> : !rev ? <Empty title={docLoading ? '正在读取工程记录…' : '此文件没有可读取的版本'} detail="只加载当前选中的版本正文，其余版本按需读取。"/> : assetFile ? <div className="document-scroll asset-document"><div className="document-paper asset-paper"><div className="document-kicker"><span className="blue-line"/>ATTACHMENT <span className="doc-version">V{rev.version}</span></div><div className="asset-preview">{file.mediaType?.startsWith('image/') && assetUrl ? <img className="asset-image" src={assetUrl} alt={basename(file.path)}/> : <><Icon name="download" size={38}/><h2>{basename(file.path)}</h2><p>{file.mediaType ?? 'application/octet-stream'} · {sizeLabel(assetSize)}</p></>}</div><p className="muted">只读附件：Web 提供下载、新标签页预览与历史恢复，不提供上传或删除。{file.mediaType === 'application/pdf' ? ' PDF 在新标签页中打开。' : ''}</p></div></div> : rev.content === null ? <Empty title="此版本为删除记录" detail="可以查看版本轨迹中的早期内容。" icon="trash"/> : mode === 'source' ? <div className="editor"><div className="editor-gutter" aria-hidden="true">{(draft ?? '').split('\n').map((_, i) => <div key={i}>{i + 1}</div>)}</div><textarea aria-label="文件源码" spellCheck={false} value={draft ?? rev.content} readOnly={readonly || historic} onScroll={e => { const gutter = e.currentTarget.previousElementSibling; if (gutter)
        gutter.scrollTop = e.currentTarget.scrollTop; }} onChange={e => setDraft(e.target.value)}/></div> : <div className="document-scroll"><div className="document-paper"><div className="document-kicker"><span className="blue-line"/>{readonly ? 'TASK RECORD' : 'ENGINEERING RECORD'} <span className="doc-version">V{rev.version}</span></div>{readonly ? <TaskRecord text={rev.content}/> : file.path.endsWith('.md') ? <Markdown text={rev.content}/> : <pre className="raw-content">{rev.content}</pre>}</div></div>}<div className="document-status"><span>{assetFile ? '附件 · 只读' : dirty ? '未保存的草稿' : readonly ? 'Task · 只读' : historic ? '历史版本 · 只读' : '云端记录'}</span><span>{rev ? assetFile ? `v${rev.version} · ${sizeLabel(assetSize)} · ${file.mediaType ?? 'binary'}` : `v${rev.version} · ${new TextEncoder().encode(rev.content ?? '').length} bytes · UTF-8` : ''}</span></div></section>{inspector && <aside className="inspector"><div className="pane-header"><strong>检查器</strong><IconButton icon="close" label="隐藏检查器" onClick={() => setInspector(false)}/></div>{file && rev ? <><div className="inspector-head"><div className="large-file"><Icon name={readonly ? 'shield' : 'file'} size={31}/></div><h3>{basename(file.path)}</h3><State state={historic ? 'workspace_modified' : 'current'} label={historic ? '历史快照' : '当前记录'}/></div><dl className="metadata"><dt>版本</dt><dd>v{rev.version}</dd><dt>修改时间</dt><dd>{fmt(rev.at)}</dd><dt>Change Seq</dt><dd>#{rev.seq}</dd><dt>内容指纹</dt><dd className="mono" title="内容指纹">{rev.hash?.slice(0, 12) ?? '—'}</dd>{assetFile && <><dt>类型</dt><dd>{file.mediaType ?? 'application/octet-stream'}</dd><dt>大小</dt><dd>{sizeLabel(assetSize)}</dd></>}</dl><div className="inspector-section"><h4>版本历史</h4>{(versions ?? []).slice().reverse().map(r => <button className={`revision-row ${r.version === rev.version ? 'active' : ''}`} key={r.version} onClick={() => history(r)}><span className="revision-node"/><div><strong>版本 {r.version}</strong><small>{fmt(r.at)} · {r.op === 'delete' ? '删除' : '写入'}</small></div>{r.version === current?.version && <span className="current-text">当前</span>}</button>)}{!versions && <p className="muted">正在加载版本历史…</p>}{versions && !versions.length && <p className="muted">暂无版本历史</p>}</div>{sources.length > 0 && <div className="inspector-section"><h4>知识来源</h4>{sources.map(s => <Button key={s.id} icon="branch" variant="quiet" onClick={() => openReview(w.id, s.id)}>{s.title}</Button>)}</div>}{!readonly && !historic && !!current && <div className="inspector-section"><Button icon="trash" variant="quiet" onClick={() => { setError(''); setDialog('delete'); }}>删除文件</Button></div>}{assetFile && historic && !!current && <div className="inspector-section"><Button icon="clock" variant="quiet" onClick={() => action(async () => { if (!file || !rev || !current) return; await api.restoreAsset(w.id, file.path, rev.version, current.version); await refresh(); go({ page: 'workspace', ws: w.id, tab: 'files', path: file.path }); notify('附件历史版本已恢复为新版本'); })}>恢复为当前版本</Button></div>}</> : <Empty title="未选择文件"/>}</aside>}
 {dialog && <Modal title={dialog === 'new' ? '新建工程文件' : dialog === 'delete' ? '删除工程文件' : dialog === 'restore' ? '恢复历史版本' : '保存被版本保护拦截'} subtitle={dialog === 'conflict' ? '你的草稿仍保留。请与最新版本人工比较。' : undefined} onClose={() => { if (!busy)
        setDialog(null); }} footer={<><Button onClick={() => setDialog(null)} disabled={busy}>取消</Button>{dialog === 'new' ? <Button variant="primary" disabled={busy} onClick={() => action(async () => { await api.write(w.id, newPath, newContent, 0); setDialog(null); await refresh(); go({ page: 'workspace', ws: w.id, tab: 'files', path: newPath }); notify('已创建工程文件'); })}>创建文件</Button> : dialog === 'delete' ? <Button variant="danger" disabled={busy} onClick={() => action(async () => { if (!file || !current)
        return; await api.write(w.id, file.path, null, current.version); setDialog(null); await refresh(); go({ page: 'workspace', ws: w.id, tab: 'files' }); notify('文件已删除，历史仍保留'); })}>确认删除</Button> : dialog === 'restore' ? <Button variant="primary" disabled={busy} onClick={() => action(async () => { if (!file || headVersion === null || !rev)
        return; await api.write(w.id, file.path, rev.content, headVersion); setDialog(null); await refresh(); go({ page: 'workspace', ws: w.id, tab: 'files', path: file.path }); notify('历史内容已保存为新版本'); })}>确认恢复</Button> : <Button variant="primary" onClick={() => { setBase(headVersion); setDialog(null); notify('保留草稿，已更新编辑基线；请先人工合并'); }}>保留草稿继续编辑</Button>}</>}>{dialog === 'new' ? <div className="form-stack"><label>公共资产路径<input value={newPath} onChange={e => setNewPath(e.target.value)}/></label><label>文件内容<textarea rows={7} value={newContent} onChange={e => setNewContent(e.target.value)}/></label><p className="muted">只允许 AGENTS.md、.vibe/ 和 .agents/skills/ 公共资产；Task 由插件管理。</p></div> : dialog === 'conflict' ? <div className="form-stack"><label>当前草稿<textarea readOnly rows={5} value={draft ?? ''}/></label><label>最新版本 v{headVersion ?? '—'}<textarea readOnly rows={5} value={doc?.version === headVersion ? doc?.content ?? '' : '正在读取最新版本…'}/></label></div> : <p>{dialog === 'delete' ? `删除 ${file?.path} 将产生一条新的删除记录。` : `将版本 v${rev?.version} 的内容写入新版本；不会删除现有历史。`}</p>}{error && <div className="error-text" role="alert">{error}</div>}</Modal>}</div>;
}
function Changes({ w }: {
    w: W;
}) {
    const PAGE = 100;
    const { go } = useWorkbench();
    const [filter, setFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [events, setEvents] = useState<ChangeEvent[] | null>(null);
    const [hasOlder, setHasOlder] = useState(false);
    const [loadingOlder, setLoadingOlder] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        let cancelled = false;
        setEvents(null);
        setError('');
        setHasOlder(false);
        const since = Math.max(0, w.seq - PAGE);
        void api.changePage(w.id, since, PAGE)
            .then(page => {
                if (cancelled) return;
                setEvents(page.changes);
                setHasOlder(page.changes.length > 0 && page.changes[0].seq > 1);
            })
            .catch((e: Error) => { if (!cancelled) setError(e.message); });
        return () => { cancelled = true; };
    }, [w.id, w.seq]);
    const loadOlder = async () => {
        if (!events?.length || loadingOlder) return;
        setLoadingOlder(true);
        setError('');
        try {
            const since = Math.max(0, events[0].seq - 1 - PAGE);
            const page = await api.changePage(w.id, since, PAGE);
            setEvents(previous => {
                const known = new Set((previous ?? []).map(event => event.seq));
                return [...page.changes.filter(event => !known.has(event.seq)), ...(previous ?? [])];
            });
            setHasOlder(page.changes.length > 0 && page.changes[0].seq > 1);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoadingOlder(false);
        }
    };
    const rows = (events ?? []).filter(event => event.path.includes(search) && (filter === 'all' || filter === event.op)).sort((a, b) => b.seq - a.seq);
    return <div className="inner-page"><div className="section-title"><div><h2>变更记录</h2><p>按工作空间序列追溯每一次写入与删除，正文按需读取。</p></div><div className="seq">#{w.seq}</div></div><div className="filter-row"><div className="search-field"><Icon name="search"/><input placeholder="筛选路径" aria-label="筛选变更路径" value={search} onChange={e => setSearch(e.target.value)}/></div><select aria-label="变更类型" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">全部变更</option><option value="upsert">写入</option><option value="delete">删除</option></select></div>{error ? <div className="error-text" role="alert">读取变更记录失败：{error}</div> : events === null ? <Empty title="正在加载变更记录" detail="只读取最近 100 条变更元数据，历史正文不加载。"/> : <><table className="data-table"><thead><tr><th>序列</th><th>工程记录</th><th>操作</th><th>版本</th><th>时间</th></tr></thead><tbody>{rows.map(event => <tr key={event.seq}><td className="mono">#{event.seq}</td><td><button className="path-link" onClick={() => go({ page: 'workspace', ws: w.id, tab: 'files', path: event.path, version: event.version })}>{event.path}</button></td><td><State state={event.op === 'delete' ? 'source_deleted' : 'current'} label={event.op === 'delete' ? '删除' : '写入'}/></td><td className="mono">v{event.version}</td><td>{fmt(event.at)}</td></tr>)}</tbody></table>{!rows.length && <Empty title="暂无变更"/>}<div className="filter-row"><span className="muted">已加载 {events.length} / {w.seq} 条</span><div className="grow"/>{hasOlder && <Button disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? '正在加载…' : '加载更早的变更'}</Button>}</div></>}</div>;
}
function Sources({ w }: {
    w: W;
}) { const { data, openReview, openImport } = useWorkbench(); const [filter, setFilter] = useState('all'); const list = w.sources.map(s => sourceView(data, w, s)).filter(s => filter === 'all' || filter === 'pending' && s.state !== 'current' || s.state === filter); return <div className="inner-page"><div className="section-title"><div><h2>知识来源</h2><p>引入基线、组织修订与当前工程副本之间的关系。</p></div><Button variant="primary" icon="plus" onClick={() => openImport(w)}>引入知识</Button></div><div className="filter-row"><select aria-label="筛选知识来源" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">所有来源</option><option value="pending">待审查</option>{Object.entries(stateLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div><div className="source-list">{list.map(s => <div className="source-row" key={s.id}><div className="review-symbol"><Icon name={s.kind === 'skill' ? 'code' : s.kind === 'rule' ? 'shield' : 'book'}/></div><div className="grow"><strong>{s.title}</strong><small>{kindLabel[s.kind]} · {s.path}</small></div><div className="source-revisions"><span>引入 R{s.baselineRevision}</span><Icon name="arrow" size={15}/><span>组织 R{s.orgRevision ?? '—'}</span></div><State state={s.state} label={stateLabel[s.state]}/><Button onClick={() => openReview(w.id, s.id)}>审查</Button></div>)}</div>{!list.length && <Empty title="没有匹配的知识来源" detail="可以从当前组织作用域引入知识。"/>}</div>; }
function WorkspaceSettings({ w }: {
    w: W;
}) { const { data, refresh, notify, go } = useWorkbench(); const [name, setName] = useState(w.name); const [node, setNode] = useState(w.orgNodeId ?? ''); const [key, setKey] = useState(''); const [confirm, setConfirm] = useState(false); const [busy, setBusy] = useState(false); const run = async (fn: () => Promise<void>) => { setBusy(true); try {
    await fn();
}
catch (e) {
    notify((e as Error).message, true);
}
finally {
    setBusy(false);
} }; return <div className="inner-page settings-page"><h2>空间设置</h2><p className="muted">工作空间元数据、绑定凭据和生命周期。</p><section className="settings-section"><h3>基本信息</h3><div className="form-stack"><label>工作空间名称<input value={name} onChange={e => setName(e.target.value)}/></label><label>组织位置<select value={node} onChange={e => setNode(e.target.value)}><option value="">未分配</option>{data.nodes.map(n => <option key={n.id} value={n.id}>{orgPath(data, n.id)}</option>)}</select></label><div><Button variant="primary" disabled={busy} onClick={() => run(async () => { await api.rename(w.id, name, node || null); await refresh(); notify('设置已保存'); })}>保存设置</Button></div></div></section><section className="settings-section"><h3>Workspace Key</h3><p>本地插件使用 Workspace Key 绑定工程。普通数据请求由 BFF 自动注入，只有本地绑定需要你显式查看和复制。</p><Button icon="key" onClick={() => run(async () => setKey(key ? '' : await api.key(w.id)))}>{key ? '隐藏 Key' : '显示 Key'}</Button>{key && <div className="secret"><code>{key}</code><Button icon="copy" onClick={() => run(async () => { await navigator.clipboard.writeText(key); notify('Workspace Key 已复制'); })}>复制</Button></div>}</section><section className="settings-section"><h3>归档工作空间</h3><p>归档会从活跃空间移除并保留历史，Workspace Key 将失效。</p><Button variant="danger" onClick={() => setConfirm(true)}>归档工作空间</Button></section>{confirm && <Modal title="归档工作空间" subtitle={w.name} onClose={() => setConfirm(false)} footer={<><Button onClick={() => setConfirm(false)}>取消</Button><Button variant="danger" disabled={busy} onClick={() => run(async () => { await api.archive(w.id, true); await refresh(); setConfirm(false); go({ page: 'overview' }); notify('工作空间已归档'); })}>确认归档</Button></>}><p>确认将 {w.name} 从活跃工作空间移除？历史数据会保留。</p></Modal>}</div>; }
