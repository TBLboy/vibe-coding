import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { PROJECT_SKILL_ROOT } from "../../../shared/team-contracts/layout.ts";

export type WatcherState = "active" | "degraded" | "closed";

export interface WorkerFileWatcher {
  readonly state: WatcherState;
  start(): void;
  close(): void;
}

export interface FileWatcherOptions {
  root: string;
  onChange: (at?: number) => void;
  onError?: (error: unknown) => void;
  watchFactory?: typeof watch;
}

const normalize = (value: string): string => value.replaceAll("\\", "/");

/** Files owned by the sync engine itself must never feed back as user edits. */
function ignored(relative: string): boolean {
  const path = normalize(relative);
  return path === ".vibe/.sync"
    || path.startsWith(".vibe/.sync/")
    || path.split("/").some((part) => part.startsWith(".tmp-"));
}

/**
 * Low-latency trigger only. The daemon's 10-second periodic sync remains the
 * reliability path when recursive watch is unsupported, drops events, or fails.
 */
export function createFileWatcher(options: FileWatcherOptions): WorkerFileWatcher {
  const { root, onChange, onError } = options;
  const watchFactory = options.watchFactory ?? watch;
  const watchers: FSWatcher[] = [];
  let state: WatcherState = "closed";

  const fail = (error: unknown): void => {
    state = "degraded";
    try { onError?.(error); } catch { /* diagnostics must not stop the worker */ }
  };

  const notify = (): void => {
    try { onChange(Date.now()); } catch (error) { fail(error); }
  };

  const add = (path: string, recursive: boolean, filter?: (name: string) => boolean): void => {
    try {
      const watcher = watchFactory(path, { recursive, persistent: true }, (_event, filename) => {
        if (filename !== null && filter && !filter(normalize(String(filename)))) return;
        if (filename !== null && ignored(String(filename))) return;
        notify();
      });
      watcher.on("error", fail);
      watchers.push(watcher);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") fail(error);
    }
  };

  return {
    get state() { return state; },
    start(): void {
      if (state !== "closed") return;
      state = "active";
      if (existsSync(join(root, ".vibe"))) add(join(root, ".vibe"), true);
      if (existsSync(join(root, PROJECT_SKILL_ROOT))) add(join(root, PROJECT_SKILL_ROOT), true);
      // Watch the project root non-recursively so creation/deletion of AGENTS.md
      // is observed without turning the whole repository into an event source.
      add(root, false, (name) => name === "AGENTS.md");
      if (watchers.length === 0) state = "degraded";
    },
    close(): void {
      state = "closed";
      for (const watcher of watchers.splice(0)) {
        try { watcher.close(); } catch { /* already closed */ }
      }
    },
  };
}
