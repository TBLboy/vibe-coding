import { Fragment, type ReactNode } from 'react';
import { Icon, State } from './ui';
export function inline(s: string) { return s.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((x, i) => x.startsWith('`') ? <code key={i}>{x.slice(1, -1)}</code> : x.startsWith('**') ? <strong key={i}>{x.slice(2, -2)}</strong> : <Fragment key={i}>{x}</Fragment>); }
export function Markdown({ text }: {
    text: string;
}) { const lines = text.split('\n'); const out: ReactNode[] = []; let i = 0; while (i < lines.length) {
    const line = lines[i], key = i;
    if (!line.trim() || line.startsWith('<!--')) {
        i++;
        continue;
    }
    if (line.startsWith('```')) {
        const lang = line.slice(3);
        let body = '';
        i++;
        while (i < lines.length && !lines[i].startsWith('```'))
            body += lines[i++] + '\n';
        i++;
        out.push(<pre key={key}><small>{lang}</small><code>{body}</code></pre>);
        continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) {
        const H = h[1].length === 1 ? 'h1' : h[1].length === 2 ? 'h2' : 'h3';
        out.push(<H key={key}>{inline(h[2])}</H>);
        i++;
        continue;
    }
    if (line.includes('|') && /^\s*\|?[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) {
        const cells = (s: string) => s.trim().replace(/^\||\|$/g, '').split('|').map(x => x.trim());
        const head = cells(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes('|'))
            rows.push(cells(lines[i++]));
        out.push(<table className="md-table" key={key}><thead><tr>{head.map((x, j) => <th key={j}>{inline(x)}</th>)}</tr></thead><tbody>{rows.map((row, j) => <tr key={j}>{row.map((x, k) => <td key={k}>{inline(x)}</td>)}</tr>)}</tbody></table>);
        continue;
    }
    if (/^\s*[-*] |^\s*\d+\. /.test(line)) {
        const items: ReactNode[] = [];
        const ordered = /^\s*\d+\. /.test(line);
        while (i < lines.length && /^\s*[-*] |^\s*\d+\. /.test(lines[i])) {
            const x = lines[i++].replace(/^\s*(?:[-*]|\d+\.)\s+/, '');
            const check = x.match(/^\[([ xX])\]\s*(.*)/);
            items.push(<li key={i} className={check ? 'check-line' : ''}>{check ? <><span className={`check-square ${check[1] !== ' ' ? 'done' : ''}`}>{check[1] !== ' ' && <Icon name="check" size={12}/>}</span>{inline(check[2])}</> : inline(x)}</li>);
        }
        out.push(ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
        continue;
    }
    if (line.startsWith('> ')) {
        out.push(<blockquote key={key}>{inline(line.slice(2))}</blockquote>);
        i++;
        continue;
    }
    let p = line;
    i++;
    while (i < lines.length && lines[i].trim() && !/^(#|>|```|<!--|\s*[-*] |\s*\d+\. )/.test(lines[i]))
        p += ' ' + lines[i++];
    out.push(<p key={key}>{inline(p)}</p>);
} return <article className="markdown">{out}</article>; }
interface Task {
    id?: string;
    title?: string;
    goal?: string;
    doneWhen?: string[];
    phase?: string;
    status?: string;
    policy?: string;
    decisions?: unknown[];
    verification?: {
        status?: string;
        summary?: string;
        checks?: unknown[];
        limitations?: string[];
    };
    review?: unknown;
    nextAction?: unknown;
    blocker?: unknown;
}
export function TaskRecord({ text }: {
    text: string;
}) { let t: Task; try {
    t = JSON.parse(text);
    if (!t || typeof t !== 'object')
        throw Error();
}
catch {
    return <pre>{text}</pre>;
} const phases = ['prepare', 'implement', 'verify', 'review', 'complete']; return <article className="task-record"><div className="document-kicker"><Icon name="shield"/> 交付契约 · {t.id ?? 'TASK'}</div><h1>{t.title ?? '工程 Task'}</h1><p className="task-goal">{t.goal}</p><div className="task-meta"><State state={t.status === 'completed' ? 'current' : 'org_updated'} label={t.status ?? '未知'}/><span>Policy / {t.policy ?? '—'}</span><span>只读记录</span></div><div className="phase-track">{phases.map((p, i) => <div key={p} className={i <= phases.indexOf(t.phase ?? '') ? 'reached' : ''}><i>{i < phases.indexOf(t.phase ?? '') ? <Icon name="check" size={12}/> : i + 1}</i><span>{p}</span></div>)}</div><h2>验收标准</h2><ul className="plain-list">{Array.isArray(t.doneWhen) && t.doneWhen.map((x, i) => <li key={i}><Icon name="check"/>{String(x)}</li>)}</ul><h2>验证证据</h2><div className="evidence-block"><State state={t.verification?.status === 'passed' ? 'current' : 'workspace_modified'} label={t.verification?.status ?? 'not_run'}/><p>{t.verification?.summary || '尚无验证摘要。'}</p>{t.verification?.checks?.map((x, i) => <pre key={i}>{JSON.stringify(x, null, 2)}</pre>)}</div>{t.verification?.limitations?.length ? <><h2>已知限制</h2><ul>{t.verification.limitations.map((x, i) => <li key={i}>{String(x)}</li>)}</ul></> : null}{t.decisions?.length ? <><h2>决策</h2><pre>{JSON.stringify(t.decisions, null, 2)}</pre></> : null}{t.review !== undefined && <><h2>独立审查</h2><pre>{JSON.stringify(t.review, null, 2)}</pre></>}{t.nextAction !== undefined && <><h2>下一步</h2><pre>{JSON.stringify(t.nextAction, null, 2)}</pre></>}<p className="muted">状态来自插件保存的工程记录，Workbench 不执行或接管 Task。</p></article>; }
