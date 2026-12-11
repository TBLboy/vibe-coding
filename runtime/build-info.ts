import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface BuildIdentity {
  /** Plugin version, for example "0.1.0"; null when running from source without a build. */
  version: string | null;
  /** Content hash of the compiled runtime; identifies a build of the same version. */
  buildHash: string | null;
}

let cached: BuildIdentity | undefined;

/**
 * Identity of the running build, written to `dist/runtime/build-info.json` by
 * `npm run build`. It replaces size/mtime fingerprints: copying a file or
 * touching it never changes the identity, so two copies of one build agree.
 */
export function buildIdentity(): BuildIdentity {
  if (cached) return cached;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, "build-info.json"), join(here, "..", "build-info.json")];
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(readFileSync(candidate, "utf8")) as Record<string, unknown>;
      cached = { version: typeof value.version === "string" ? value.version : null, buildHash: typeof value.buildHash === "string" ? value.buildHash : null };
      return cached;
    } catch { /* try the next location */ }
  }
  cached = { version: null, buildHash: null };
  return cached;
}

/** -1 when `a` is older than `b`, 0 when equal, 1 when newer; non-version strings sort lowest. */
export function compareVersions(a: string | null, b: string | null): number {
  const parse = (value: string | null): number[] | null => {
    if (!value || !/^\d+(\.\d+)*$/u.test(value)) return null;
    return value.split(".").map(Number);
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return !left && !right ? 0 : left ? 1 : -1;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}
