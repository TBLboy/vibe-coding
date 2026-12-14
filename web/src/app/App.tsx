import { useCallback, useEffect, useRef, useState } from 'react';
import { api, sourceView } from '../api';
import { type Snapshot, type Workspace, currentFiles } from '../api/contracts';
import { Context, type Route, type Page, basename } from './context';
import { Button, Icon, IconButton, Empty, Modal, FolderArt } from '../components/ui';
import { Overview, ReviewQueue } from '../features/Overview';
import { Workspace as WorkspaceView } from '../features/Workspace';
import { Organization } from '../features/Organization';
import { CreateDialog, ReviewDialog } from '../features/Dialogs';
const nav = [{ page: 'overview', label: '工程总览', icon: 'home' }, { page: 'inbox', label: '来源审查', icon: 'inbox' }, { page: 'organization', label: '组织知识', icon: 'org' }, { page: 'settings', label: '连接与安全', icon: 'settings' }] as const;
const safeTheme = () => { try {
    return localStorage.getItem('workbench-theme') === 'dark' ? 'dark' : 'light';
}
catch {
    return 'light';
} };
function getRoute(): Route { try {
    const r = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    if (['overview', 'inbox', 'organization', 'workspace', 'settings'].includes(r.page))
        return r;
}
catch { } return { page: 'overview' }; }
export function App() { const [data, setData] = useState<Snapshot | null>(null); const [route, setRoute] = useState<Route>(getRoute); const [theme, setTheme] = useState(safeTheme); const [drawer, setDrawer] = useState(false); const [modal, setModal] = useState<{
    type: 'create' | 'import' | 'review' | 'search';
    ws?: string;
    source?: string;
} | null>(null); const [toast, setToast] = useState<{
    message: string;
    error: boolean;
} | null>(null); const [query, setQuery] = useState(''); const [wsCollapsed, setWsCollapsed] = useState(false); const [wsSearch, setWsSearch] = useState(false); const [wsQuery, setWsQuery] = useState(''); const [loading, setLoading] = useState(false); const [loadError, setLoadError] = useState(''); const guardRef = useRef<(() => boolean) | null>(null); const timer = useRef<number>(); const guard = useCallback((fn: (() => boolean) | null) => { guardRef.current = fn; }, []); const notify = useCallback((message: string, error = false) => { setToast({ message, error }); clearTimeout(timer.current); timer.current = window.setTimeout(() => setToast(null), 4200); }, []); const refresh = useCallback(async () => { setLoading(true); try {
    setData(await api.overview());
    setLoadError('');
}
catch (e) {
    setLoadError((e as Error).message);
}
finally {
    setLoading(false);
} }, []); useEffect(() => { void refresh(); }, [refresh]); const go = useCallback((r: Route) => { if (guardRef.current && !guardRef.current())
    return; setRoute(r); setDrawer(false); try {
    history.pushState(null, '', '#' + encodeURIComponent(JSON.stringify(r)));
}
catch { } }, []); useEffect(() => { const back = () => { if (guardRef.current && !guardRef.current()) {
    try {
        history.pushState(null, '', '#' + encodeURIComponent(JSON.stringify(route)));
    }
    catch { }
    return;
} setRoute(getRoute()); }; window.addEventListener('popstate', back); return () => window.removeEventListener('popstate', back); }, [route]); useEffect(() => { document.documentElement.dataset.theme = theme; try {
    localStorage.setItem('workbench-theme', theme);
}
catch { } }, [theme]); useEffect(() => { const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    setQuery('');
    setModal({ type: 'search' });
} }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, []); const openCreate = () => setModal({ type: 'create' }); const openReview = (ws: string, source: string) => setModal({ type: 'review', ws, source }); const openImport = (w: Workspace) => setModal({ type: 'import', ws: w.id }); const ws = data?.workspaces.filter(w => !w.archived) ?? []; const wsFilter = wsQuery.trim().toLowerCase(); const wsRows = ws.map((w, i) => ({ w, i })).filter(({ w }) => !wsFilter || w.name.toLowerCase().includes(wsFilter)); const current = ws.find(w => w.id === route.ws); const pending = data ? ws.reduce((n, w) => n + w.sources.filter(s => sourceView(data, w, s).state !== 'current').length, 0) : 0; const title = route.page === 'workspace' ? current?.name ?? '工作空间' : nav.find(n => n.page === route.page)?.label ?? '工程总览'; const commands = [...nav.map(n => ({ label: n.label, sub: '页面', icon: n.icon, route: { page: n.page } as Route })), ...ws.flatMap(w => [{ label: w.name, sub: '工作空间', icon: 'folder', route: { page: 'workspace', ws: w.id, tab: 'files' } as Route }, ...currentFiles(w).map(f => ({ label: basename(f.path), sub: w.name + ' / ' + f.path, icon: 'file', route: { page: 'workspace', ws: w.id, tab: 'files', path: f.path } as Route }))])].filter(x => (x.label + ' ' + x.sub).toLowerCase().includes(query.toLowerCase())).slice(0, 18); const themeToggle = () => setTheme(t => t === 'light' ? 'dark' : 'light'); return <div className="desktop-shell"><aside className={`sidebar ${drawer ? 'drawer-open' : ''}`}><div className="brand"><div className="app-mark"><svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-hidden="true"><path d="m5 10 5 16 8-12 8 12 5-16" stroke="white" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/><path d="M9 6h18" stroke="white" strokeOpacity=".65" strokeWidth="1.8" strokeLinecap="round"/></svg></div><div><strong>Workbench</strong><small>Engineering Library</small></div></div><div className="sidebar-content"><div className="sidebar-section"><div className="nav-label">资料库</div>{nav.slice(0, 3).map(n => <button key={n.page} className={`nav-item ${route.page === n.page ? 'active' : ''}`} onClick={() => go({ page: n.page })}><Icon name={n.icon} size={19}/><span>{n.label}</span>{n.page === 'inbox' && pending > 0 && <span className="nav-count">{pending}</span>}</button>)}</div><div className="sidebar-section"><div className="nav-label"><button type="button" className="nav-label-toggle" aria-expanded={!wsCollapsed} onClick={() => setWsCollapsed(v => !v)}><span>工作空间</span><Icon name={wsCollapsed ? 'chevron' : 'down'} size={12}/></button><span className="nav-label-actions"><IconButton icon="search" label={wsSearch ? '关闭搜索' : '搜索工作空间'} onClick={() => { setWsCollapsed(false); setWsSearch(v => !v); setWsQuery(''); }}/><IconButton icon="plus" label="新建工作空间" onClick={openCreate}/></span></div>{!wsCollapsed && wsSearch && <div className="search-field compact sidebar-search"><Icon name="search" size={14}/><input autoFocus aria-label="搜索工作空间" placeholder="搜索工作空间" value={wsQuery} onChange={e => setWsQuery(e.target.value)}/></div>}{!wsCollapsed && wsRows.map(({ w, i }) => <button className={`nav-item workspace-nav ${route.page === 'workspace' && route.ws === w.id ? 'active' : ''}`} key={w.id} title={w.name} onClick={() => go({ page: 'workspace', ws: w.id, tab: 'files' })}><FolderArt color={['blue', 'purple', 'mint', 'gray'][i % 4]} size={25}/><span>{w.name}</span></button>)}{!wsCollapsed && !wsRows.length && !loading && <p className="nav-empty">{wsFilter ? '没有匹配的空间' : '暂无空间'}</p>}</div><div className="sidebar-section"><div className="nav-label">偏好设置</div><button className={`nav-item ${route.page === 'settings' ? 'active' : ''}`} onClick={() => go({ page: 'settings' })}><Icon name="settings"/><span>连接与安全</span></button></div></div><div className="sidebar-bottom"><div className="environment"><div className="environment-icon"><Icon name="layers" size={21}/></div><div><strong>个人工程库</strong><small><i /> 已连接</small></div><IconButton icon={theme === 'dark' ? 'sun' : 'moon'} label="切换主题" onClick={themeToggle}/></div></div></aside>{drawer && <button className="drawer-backdrop" aria-label="关闭导航" onClick={() => setDrawer(false)}/>}<main className="main-area"><header className="topbar"><div className="breadcrumbs"><IconButton className="mobile-nav" icon="menu" label="打开导航" onClick={() => setDrawer(v => !v)}/><button onClick={() => go({ page: 'overview' })} className="breadcrumb-root">资料库</button><Icon name="chevron" size={13}/><strong>{title}</strong></div><div className="topbar-tools"><button className="global-search" onClick={() => { setQuery(''); setModal({ type: 'search' }); }}><Icon name="search" size={16}/><span>搜索工程资产</span><kbd>⌘ K</kbd></button><IconButton icon="refresh" label="刷新云端数据" disabled={loading} onClick={() => void refresh()}/><div className="toolbar-divider"/><IconButton icon="settings" label="打开设置" onClick={() => go({ page: 'settings' })}/></div></header>{loadError && <div className="error-text" role="alert">读取失败：{loadError}</div>}{!data ? <Empty title={loading ? '正在读取工程库…' : '等待加载'} detail="所有数据来自 Workbench 服务。"/> : <Context.Provider value={{ data, route, go, refresh, notify, openCreate, openReview, openImport, guard }}>{route.page === 'overview' ? <Overview /> : route.page === 'workspace' ? (current ? <WorkspaceView w={current}/> : <div className="page"><Empty title="工作空间不存在或已归档"/><Button onClick={() => go({ page: 'overview' })}>返回总览</Button></div>) : route.page === 'inbox' ? <div className="page inbox-page"><div className="page-heading"><div><div className="overline">REVIEW INBOX</div><h1>来源审查</h1><p>让组织知识的变化保持可见、可解释、可决定。</p></div></div><ReviewQueue all/></div> : route.page === 'organization' ? <Organization /> : <div className="page settings-page"><div className="page-heading"><div><div className="overline">PREFERENCES</div><h1>连接与安全</h1><p>连接状态、访问方式与凭据边界。</p></div></div><section className="settings-section"><h3>运行环境</h3><div className="setting-line"><span>数据源</span><strong>Workbench 真实 API</strong></div><div className="setting-line"><span>协议目标</span><strong>Workbench · Schema {data.schemaVersion ?? 8}</strong></div><div className="setting-line"><span>访问链路</span><strong>同源 HTTPS + BFF</strong></div><p>页面通过同源 BFF 访问 Workbench；Admin Token 不进入浏览器，Workspace Key 仅在服务端注入普通数据请求，页面不会持久化。</p></section><section className="settings-section"><h3>外观</h3><div className="setting-line"><span>主题</span><Button icon={theme === 'dark' ? 'sun' : 'moon'} onClick={themeToggle}>{theme === 'dark' ? '切换浅色' : '切换暗色'}</Button></div></section></div>}{modal?.type === 'review' && <ReviewDialog ws={modal.ws!} source={modal.source!} onClose={() => setModal(null)}/>} {(modal?.type === 'create' || modal?.type === 'import') && <CreateDialog existing={modal.type === 'import' ? ws.find(w => w.id === modal.ws) : undefined} onClose={() => setModal(null)}/>}</Context.Provider>}</main>{modal?.type === 'search' && <Modal title="搜索工程资产" onClose={() => setModal(null)}><div className="search-field command-search"><Icon name="search"/><input autoFocus value={query} placeholder="工作空间、文件路径、页面…" onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && commands[0]) {
    go(commands[0].route);
    setModal(null);
} }}/></div><div className="command-list">{commands.map((c, i) => <button key={i} className="command-row" onClick={() => { go(c.route); setModal(null); }}><Icon name={c.icon}/><span><strong>{c.label}</strong><small>{c.sub}</small></span><Icon name="chevron" size={14}/></button>)}{!commands.length && <Empty title="没有匹配结果"/>}</div></Modal>}{toast && <div className={`toast ${toast.error ? 'error' : ''}`} role="status"><Icon name={toast.error ? 'alert' : 'check'} size={19}/>{toast.message}</div>}</div>; }
