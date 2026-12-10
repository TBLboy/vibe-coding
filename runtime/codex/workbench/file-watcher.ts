import { existsSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { PROJECT_SKILL_ROOT } from "../../../shared/team-contracts/layout.ts";

export type WatcherState = "active" | "degraded" | "closed";

export interface WorkerFileWatcher {
  readonly state: WatcherState;
  start(): void;
  close(): void;
  /** Remounts missing or failed watches; cheap and idempotent. */
  recheck?(): void;
}

export interface FileWatcherOptions {
  root: string;
  onChange: (at?: number) => void;
  onError?: (error: unknown) => void;
  watchFactory?: typeof watch;
}

interface WatchTarget {
  path: string;
  recursive: boolean;
  filter?: (name: string) => boolean;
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
 * recheck() lets the daemon remount watches after a transient failure or after
 * .vibe / .agents/skills is deleted and recreated.
 */
export function createFileWatcher(options: FileWatcherOptions): WorkerFileWatcher {
  const { root, onChange, onError } = options;
  const watchFactory = options.watchFactory ?? watch;
  const watched = new Map<string, FSWatcher>();
  let state: WatcherState = "closed";
  let desired = false;

  const targets = (): WatchTarget[] => [
    { path: join(root, ".vibe"), recursive: true },
    { path: join(root, PROJECT_SKILL_ROOT), recursive: true },
    // Watch the project root non-recursively so creation/deletion of AGENTS.md
    // is observed without turning the whole repository into an event source.
    { path: root, recursive: false, filter: (name) => name === "AGENTS.md" },
  ];

  const degrade = (path: string | null, error: unknown): void => {
    if (path) {
      const watcher = watched.get(path);
      watched.delete(path);
      try { watcher?.close(); } catch { /* already closed */ }
    }
    state = "degraded";
    try { onError?.(error); } catch { /* diagnostics must not stop the worker */ }
  };

  const notify = (): void => {
    try { onChange(Date.now()); } catch (error) { degrade(null, error); }
  };

  const mount = (): void => {
    if (!desired) return;
    let failed = false;
    for (const target of targets()) {
      if (watched.has(target.path) || !existsSync(target.path)) continue;
      try {
        const watcher = watchFactory(target.path, { recursive: target.recursive, persistent: true }, (_event, filename) => {
          if (filename !== null && target.filter && !target.filter(normalize(String(filename)))) return;
          if (filename !== null && ignored(String(filename))) return;
          notify();
        });
        watcher.on("error", (error) => degrade(target.path, error));
        watched.set(target.path, watcher);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
          failed = true;
          try { onError?.(error); } catch { /* diagnostics must not stop the worker */ }
        }
      }
    }
    state = failed ? "degraded" : (watched.size > 0 ? "active" : "degraded");
  };

  return {
    get state() { return state; },
    start(): void {
      if (state !== "closed") return;
      desired = true;
      mount();
    },
    recheck(): void {
      if (!desired) return;
      mount();
    },
    close(): void {
      desired = false;
      state = "closed";
      for (const watcher of watched.values()) {
        try { watcher.close(); } catch { /* already closed */ }
      }
      watched.clear();
    },
  };
}
