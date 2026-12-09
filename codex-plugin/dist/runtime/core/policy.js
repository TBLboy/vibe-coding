export const MODES = ["fast", "balanced", "strict"];
export function isMode(value) {
    return typeof value === "string" && MODES.includes(value);
}
export function normalizeMode(value) {
    return isMode(value) ? value : "balanced";
}
