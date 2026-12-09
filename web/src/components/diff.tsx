// Bounded LCS line comparison. No fabricated differences or merge claims.
export function changedLines(base: string | null, target: string | null): Set<number> | null { const a = (base ?? '').split('\n'), b = (target ?? '').split('\n'); if (a.length * b.length > 600000)
    return null; const cols = b.length + 1, d = new Uint32Array((a.length + 1) * cols); for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
        d[i * cols + j] = a[i] === b[j] ? 1 + d[(i + 1) * cols + j + 1] : Math.max(d[(i + 1) * cols + j], d[i * cols + j + 1]); let i = 0, j = 0; const changed = new Set<number>(); while (j < b.length) {
    if (i < a.length && a[i] === b[j]) {
        i++;
        j++;
    }
    else if (i < a.length && d[(i + 1) * cols + j] >= d[i * cols + j + 1])
        i++;
    else
        changed.add(j++);
} return changed; }
export function DiffPane({ title, meta, text, base, compareTo }: {
    title: string;
    meta: string;
    text: string | null;
    base?: string | null;
    compareTo?: (string | null)[];
}) { const changes = base === undefined ? new Set<number>() : changedLines(base, text); const removed = compareTo ? compareTo.map(t => changedLines(t, text)) : []; return <section className="diff-pane"><header><strong>{title}</strong><span>{meta}</span></header>{text === null ? <div className="missing">内容不存在</div> : <div className="diff-lines">{changes === null && <p className="muted">内容较大，展示原文，不计算逐行差异。</p>}{text.split('\n').map((line, i) => <div key={i} className={removed.some(set => set?.has(i)) ? 'line removed' : changes?.has(i) ? 'line changed' : 'line'}><span>{i + 1}</span><code>{line || ' '}</code></div>)}</div>}</section>; }
