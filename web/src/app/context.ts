import { createContext, useContext } from 'react';
import type { Snapshot, Workspace } from '../api/contracts';
export type Page = 'overview' | 'workspace' | 'inbox' | 'organization' | 'settings';
export type Tab = 'files' | 'changes' | 'sources' | 'settings';
export interface Route {
    page: Page;
    ws?: string;
    tab?: Tab;
    path?: string;
    version?: number;
}
export interface AppContext {
    data: Snapshot;
    route: Route;
    go: (route: Route) => void;
    refresh: () => Promise<void>;
    notify: (message: string, error?: boolean) => void;
    openCreate: () => void;
    openReview: (id: string, source: string) => void;
    openImport: (w: Workspace) => void;
    guard: (fn: (() => boolean) | null) => void;
}
export const Context = createContext<AppContext | null>(null);
export function useWorkbench() { const c = useContext(Context); if (!c)
    throw new Error('Workbench context missing'); return c; }
export const fmt = (date: string) => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(date));
export const basename = (p: string) => p.split('/').filter(Boolean).at(-1) ?? p;
