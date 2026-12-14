import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type ButtonHTMLAttributes } from 'react';
const paths: Record<string, ReactNode> = { home: <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>, inbox: <><path d="M3 5h18l2 11v4H1v-4z"/><path d="M1 16h6l2 2h6l2-2h6"/></>, org: <><rect x="9" y="2" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="16" y="16" width="6" height="6" rx="1"/><path d="M12 8v4M5 16v-4h14v4"/></>, folder: <path d="M3 5h7l2 3h9v12H3z"/>, file: <><path d="M6 2h8l5 5v15H6z"/><path d="M14 2v6h5M9 12h7M9 16h7"/></>, code: <><path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-2 18"/></>, search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>, plus: <path d="M12 5v14M5 12h14"/>, arrow: <path d="M5 12h14m-6-6 6 6-6 6"/>, chevron: <path d="m9 5 7 7-7 7"/>, down: <path d="m5 9 7 7 7-7"/>, refresh: <><path d="M20 8a8 8 0 1 0 0 9M20 3v6h-6"/></>, settings: <><circle cx="12" cy="12" r="3"/><path d="M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z"/></>, sun: <><circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/></>, moon: <path d="M20 15A9 9 0 0 1 9 4 9 9 0 1 0 20 15Z"/>, clock: <><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></>, check: <path d="m5 12 4 4L19 6"/>, alert: <><path d="M12 3 2 21h20zM12 9v5"/><circle cx="12" cy="17.5" r=".5"/></>, info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.5"/></>, close: <path d="m6 6 12 12M18 6 6 18"/>, panel: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></>, menu: <><path d="M4 6h16M4 12h16M4 18h16"/></>, edit: <><path d="m4 16 12-12 4 4L8 20H4zM14 6l4 4"/></>, key: <><circle cx="8" cy="9" r="4"/><path d="m11 12 9 9m-3-3 3-3m-6 0 3-3"/></>, copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/></>, trash: <><path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></>, branch: <><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="6" r="2"/><path d="M6 7v10m0-5h7a5 5 0 0 0 5-4"/></>, download: <><path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/></>, book: <><path d="M3 4h8a3 3 0 0 1 1 2 3 3 0 0 1 1-2h8v15h-8l-1 2-1-2H3zM12 6v15"/></>, layers: <><path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/></>, shield: <><path d="m12 2 9 4v6c0 5-5 8-9 10-4-2-9-5-9-10V6z"/><path d="m8 12 3 3 5-6"/></>, more: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></> };
export function Icon({ name, size = 18 }: {
    name: string;
    size?: number;
}) { return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.file}</svg>; }
export function Button({ icon, variant = 'secondary', children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
    icon?: string;
    variant?: 'primary' | 'secondary' | 'quiet' | 'danger';
}) { return <button {...rest} className={`button ${variant} ${className}`}>{icon && <Icon name={icon} size={16}/>} {children}</button>; }
export function IconButton({ icon, label, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
    icon: string;
    label: string;
}) { return <button {...rest} className={`icon-button ${rest.className ?? ''}`} title={label} aria-label={label}><Icon name={icon}/></button>; }
export function Empty({ title, detail, icon = 'folder' }: {
    title: string;
    detail?: string;
    icon?: string;
}) { return <div className="empty"><div className="empty-icon"><Icon name={icon} size={30}/></div><strong>{title}</strong>{detail && <p>{detail}</p>}</div>; }
export function Modal({ title, subtitle, children, onClose, wide = false, footer }: {
    title: string;
    subtitle?: string;
    children: ReactNode;
    onClose: () => void;
    wide?: boolean;
    footer?: ReactNode;
}) { const ref = useRef<HTMLDialogElement>(null); useEffect(() => { const el = ref.current; if (el && !el.open)
    el.showModal(); return () => { if (el?.open)
    el.close(); }; }, []); return <dialog ref={ref} className={`sheet ${wide ? 'wide' : ''}`} aria-label={title} onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === ref.current)
    onClose(); }}><div className="sheet-inner"><header className="sheet-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><IconButton icon="close" label="关闭" onClick={onClose}/></header><div className="sheet-body">{children}</div>{footer && <footer className="sheet-footer">{footer}</footer>}</div></dialog>; }
export function Segments<T extends string>({ items, value, onChange }: {
    items: {
        id: T;
        label: string;
    }[];
    value: T;
    onChange: (v: T) => void;
}) { return <div className="segments" role="group">{items.map(i => <button key={i.id} aria-pressed={i.id === value} className={i.id === value ? 'selected' : ''} onClick={() => { if (i.id !== value)
    onChange(i.id); }}>{i.label}</button>)}</div>; }
export function State({ state, label }: {
    state: string;
    label: string;
}) { return <span className={`state ${state}`}><i />{label}</span>; }
export function FolderArt({ color = 'blue', size = 46 }: {
    color?: string;
    size?: number;
}) { const colors: Record<string, [
    string,
    string,
    string
]> = { blue: ['#95c9ff', '#3f8ded', '#2373d7'], purple: ['#c8c4f6', '#8e87d8', '#756acc'], mint: ['#a7e2cf', '#59bc9d', '#329778'], gray: ['#d0d9e8', '#a1afc8', '#8596b0'] }; const c = colors[color] ?? colors.blue; return <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true"><path d="M6 17a5 5 0 0 1 5-5h17l5 6h20a5 5 0 0 1 5 5v27H6z" fill={c[2]} opacity=".85"/><path d="M9 20h46v31H9z" fill="#fff" opacity=".6"/><path d="M6 25a5 5 0 0 1 5-5h43a5 5 0 0 1 5 6l-3 24a5 5 0 0 1-5 4H11a5 5 0 0 1-5-5z" fill={c[1]}/><path d="M9 23h47" stroke={c[0]} strokeWidth="2.4" strokeLinecap="round"/><path d="M11 48h40" stroke={c[2]} strokeOpacity=".45" strokeWidth="1.5" strokeLinecap="round"/></svg>; }
export function LibraryArt() { return <svg className="library-art" viewBox="0 0 360 188" aria-hidden="true"><defs><linearGradient id="paper" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#fff"/><stop offset="1" stopColor="#dce9f9"/></linearGradient><linearGradient id="bluepaper" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#b8d5ff"/><stop offset="1" stopColor="#74a7f4"/></linearGradient><filter id="shadow" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="9" stdDeviation="10" floodColor="#21539a" floodOpacity=".16"/></filter></defs><path d="M22 151C98 104 204 175 343 108M35 171C175 119 239 178 346 146M20 125C114 79 203 143 340 82" fill="none" stroke="#a6bfe4" strokeOpacity=".42" strokeWidth="1"/><g transform="translate(114 9) rotate(-13 68 80)" filter="url(#shadow)"><rect width="122" height="152" x="0" y="0" rx="10" fill="url(#bluepaper)" stroke="#fff" strokeOpacity=".7"/><path d="M16 22h34m-34 10h88m-88 10h65m-65 75h88" stroke="#fff" strokeOpacity=".7" strokeWidth="3" strokeLinecap="round"/><rect x="16" y="57" width="90" height="43" rx="5" fill="#eaf3ff" opacity=".55"/></g><g transform="translate(176 19) rotate(11 60 74)" filter="url(#shadow)"><rect width="120" height="150" rx="9" fill="url(#paper)" stroke="#fff"/><path d="M17 22h52m-52 15h84m-84 9h60m-60 64h79m-79 10h44" stroke="#7495c2" strokeOpacity=".48" strokeWidth="3" strokeLinecap="round"/><circle cx="28" cy="77" r="10" fill="#d4e8ff"/><circle cx="91" cy="68" r="10" fill="#a9ccfb"/><circle cx="91" cy="91" r="10" fill="#d6e7fc"/><path d="M38 77h21v-9h22M59 77v14h22" fill="none" stroke="#3985e7" strokeWidth="1.8"/><path d="m24 77 3 3 5-6" stroke="#166bcf" fill="none" strokeWidth="1.7"/></g><g transform="translate(72 93)" filter="url(#shadow)"><rect x="0" y="0" width="95" height="59" rx="12" fill="#fff" fillOpacity=".96" stroke="#e4edfa"/><circle cx="20" cy="21" r="7" fill="#dbeafa"/><path d="m17 21 2 2 4-5" fill="none" stroke="#166bcf" strokeWidth="1.6"/><path d="M34 18h44m-44 7h31M15 40h63" stroke="#9cb2cf" strokeWidth="3" strokeLinecap="round" opacity=".7"/></g></svg>; }
export interface SelectOption { value: string; label: string }
export function Select({ value, options, onChange, ariaLabel, disabled = false, className = '' }: {
    value: string;
    options: SelectOption[];
    onChange: (value: string) => void;
    ariaLabel: string;
    disabled?: boolean;
    className?: string;
}) {
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; minWidth: number; maxWidth: number; maxHeight: number } | null>(null);
    const wrap = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const menuId = useId();
    const selected = Math.max(0, options.findIndex(option => option.value === value));
    const current = options.find(option => option.value === value);
    const place = () => {
        const el = trigger.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const maxWidth = Math.max(180, Math.min(360, window.innerWidth - rect.left - 8));
        const wanted = Math.min(260, options.length * 34 + 10);
        const below = window.innerHeight - rect.bottom - 8;
        const above = rect.top - 8;
        const flip = below < wanted && above > below;
        setPos({
            left: Math.max(8, Math.min(rect.left, window.innerWidth - maxWidth - 8)),
            ...(flip ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
            minWidth: rect.width,
            maxWidth,
            maxHeight: Math.max(96, Math.min(wanted, (flip ? above : below) - 6)),
        });
    };
    useEffect(() => {
        if (!open) return;
        const down = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
        const scroll = (e: Event) => { if (e.target instanceof Node && wrap.current?.contains(e.target)) return; place(); };
        const resize = () => place();
        document.addEventListener('pointerdown', down);
        window.addEventListener('scroll', scroll, true);
        window.addEventListener('resize', resize);
        return () => {
            document.removeEventListener('pointerdown', down);
            window.removeEventListener('scroll', scroll, true);
            window.removeEventListener('resize', resize);
        };
    }, [open]);
    const openMenu = () => { setActive(selected); place(); setOpen(true); };
    const choose = (index: number) => {
        const option = options[index];
        if (option) onChange(option.value);
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
    };
    const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) openMenu();
            else setActive(v => Math.max(0, Math.min(options.length - 1, v + (e.key === 'ArrowDown' ? 1 : -1))));
        } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (open) choose(active); else openMenu();
        } else if (e.key === 'Escape') {
            if (open) { e.preventDefault(); setOpen(false); }
        } else if (e.key === 'Home' && open) {
            e.preventDefault(); setActive(0);
        } else if (e.key === 'End' && open) {
            e.preventDefault(); setActive(options.length - 1);
        } else if (e.key === 'Tab') {
            setOpen(false);
        }
    };
    return <div className={`ui-select ${className}`} ref={wrap}>
        <button type="button" ref={trigger} role="combobox" className="ui-select-trigger" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} aria-controls={menuId} aria-activedescendant={open ? `${menuId}-${active}` : undefined} disabled={disabled} onClick={() => open ? setOpen(false) : openMenu()} onKeyDown={onKeyDown}>
            <span className="ui-select-value">{current?.label ?? ''}</span>
            <Icon name="down" size={12}/>
        </button>
        {open && pos && <div className="ui-select-menu" id={menuId} role="listbox" aria-label={ariaLabel} style={{ left: pos.left, top: pos.top, bottom: pos.bottom, minWidth: pos.minWidth, maxWidth: pos.maxWidth, maxHeight: pos.maxHeight }}>
            {options.map((option, index) => <div key={option.value} id={`${menuId}-${index}`} role="option" aria-selected={option.value === value} title={option.label} className={`ui-select-option${index === active ? ' active' : ''}`} onMouseEnter={() => setActive(index)} onClick={() => choose(index)}><span className="ui-select-check">{option.value === value && <Icon name="check" size={14}/>}</span><span className="ui-select-label">{option.label}</span></div>)}
            {!options.length && <p className="ui-select-empty">没有可选项</p>}
        </div>}
    </div>;
}
