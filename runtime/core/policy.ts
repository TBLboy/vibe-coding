export const MODES = ["fast", "balanced", "strict"] as const;

export type Mode = (typeof MODES)[number];

export function isMode(value: unknown): value is Mode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

export function normalizeMode(value: unknown): Mode {
  return isMode(value) ? value : "balanced";
}
