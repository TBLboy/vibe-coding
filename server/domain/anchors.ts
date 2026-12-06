import { validText } from "../../shared/team-contracts/limits.ts";

const ANCHOR = /^<!-- vibe-rule: ([A-Za-z0-9][A-Za-z0-9_-]{0,127}) -->$/u;
const LIST_ITEM = /^(?:[-*+]|[0-9]+[.)]) /u;
const RULE_SECTION = /^##\s+项目级规则\s*$/u;

export interface AnchorLocation {
  ruleId: string;
  anchorLine: number;
  blockStart: number;
  blockEnd: number;
  block: string;
}

export type AnchorLookup = { status: "found"; location: AnchorLocation } | { status: "anchor_lost" };

function cleanLine(line: string): string { return line.endsWith("\r") ? line.slice(0, -1) : line; }
function linesOf(document: string): string[] { return document.split("\n"); }
function eolOf(document: string): string { return document.includes("\r\n") ? "\r\n" : "\n"; }
function isBlank(line: string): boolean { return cleanLine(line).trim() === ""; }
function isContinuation(line: string): boolean { return !isBlank(line) && /^[ \t]/u.test(cleanLine(line)); }

function readLocation(lines: string[], ruleId: string, anchorLine: number): AnchorLocation | undefined {
  let first = anchorLine + 1;
  while (first < lines.length && isBlank(lines[first])) first += 1;
  if (first >= lines.length || !LIST_ITEM.test(cleanLine(lines[first]))) return undefined;
  const end = blockExtent(lines, first);
  const blockLines = lines.slice(first, end);
  if (blockLines.at(-1)?.endsWith("\r")) blockLines[blockLines.length - 1] = blockLines.at(-1)!.slice(0, -1);
  return { ruleId, anchorLine, blockStart: first, blockEnd: end, block: blockLines.join("\n") };
}

/** A block = one top-level list item plus indented continuation lines (§3.1); returns the exclusive end index. */
function blockExtent(lines: string[], start: number): number {
  let end = start + 1;
  while (end < lines.length) {
    if (isBlank(lines[end])) {
      let next = end + 1;
      while (next < lines.length && isBlank(lines[next])) next += 1;
      if (next < lines.length && isContinuation(lines[next])) { end = next + 1; continue; }
      break;
    }
    if (!isContinuation(lines[end])) break;
    end += 1;
  }
  return end;
}

export function locateRule(document: string, ruleId: string): AnchorLookup {
  const lines = linesOf(document), matches: AnchorLocation[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = ANCHOR.exec(cleanLine(lines[i]));
    if (!match || match[1] !== ruleId) continue;
    const location = readLocation(lines, ruleId, i);
    if (location) matches.push(location);
    else return { status: "anchor_lost" };
  }
  return matches.length === 1 ? { status: "found", location: matches[0] } : { status: "anchor_lost" };
}

function assertRuleBody(body: string): void {
  if (!validText(body) || Buffer.byteLength(body, "utf8") > 64 * 1024 || body.includes("<!-- vibe-rule:")) {
    throw new Error("invalid rule body");
  }
  const lines = body.replace(/\r\n/g, "\n").replace(/\n+$/u, "").split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first < 0 || !LIST_ITEM.test(lines[first])) throw new Error("invalid rule body");
  if (lines.slice(first + 1).some((line) => line.trim() !== "" && !/^[ \t]/u.test(line))) throw new Error("invalid rule body");
}

function sectionRange(lines: string[]): { start: number; end: number; duplicate: boolean } {
  const starts = lines.flatMap((line, index) => RULE_SECTION.test(cleanLine(line)) ? [index] : []);
  const start = starts[0] ?? -1;
  if (start < 0) return { start: -1, end: lines.length, duplicate: false };
  let end = start + 1;
  while (end < lines.length && !/^##\s+/u.test(cleanLine(lines[end]))) end += 1;
  return { start, end, duplicate: starts.length !== 1 };
}

export function insertRule(document: string, ruleId: string, body: string): string {
  assertRuleBody(body);
  const eol = eolOf(document), lines = linesOf(document);
  const anchorMatches = lines.filter((line) => ANCHOR.exec(cleanLine(line))?.[1] === ruleId).length;
  if (anchorMatches > 0) throw new Error("rule anchor already exists or is lost");
  let { start, end, duplicate } = sectionRange(lines);
  if (duplicate) throw new Error("project rules section is not unique");
  if (start < 0) {
    const suffix = document.length === 0 || document.endsWith("\n") ? "" : eol;
    return `${document}${suffix}## 项目级规则${eol}${eol}<!-- vibe-rule: ${ruleId} -->${eol}${body.replace(/\r?\n/g, eol).replace(/\r?\n*$/u, "")}${eol}`;
  }
  let insertAt = end;
  for (let i = start + 1; i < end; i += 1) {
    const match = ANCHOR.exec(cleanLine(lines[i]));
    if (!match) continue;
    const location = readLocation(lines, match[1], i);
    if (location) insertAt = location.blockEnd;
  }
  const lineEnding = eol === "\r\n" ? "\r" : "";
  const blockLines = [`<!-- vibe-rule: ${ruleId} -->`, ...body.replace(/\r\n/g, "\n").replace(/\n+$/u, "").split("\n")].map((line) => `${line}${lineEnding}`);
  const blank = lineEnding;
  lines.splice(insertAt, 0, blank, ...blockLines, blank);
  return lines.join("\n");
}

export function replaceRule(document: string, ruleId: string, body: string): string {
  assertRuleBody(body);
  const found = locateRule(document, ruleId);
  if (found.status !== "found") throw new Error("anchor lost");
  const lines = linesOf(document), replacementLines = body.replace(/\r\n/g, "\n").replace(/\n+$/u, "").split("\n");
  const eol = eolOf(document);
  const lineEnding = eol === "\r\n" ? "\r" : "";
  const hasTrailingCr = lines[found.location.blockEnd - 1]?.endsWith("\r") ?? false;
  const replacement = replacementLines.map((line, index) => index < replacementLines.length - 1 || hasTrailingCr ? `${line}${lineEnding}` : line);
  const result = [...lines.slice(0, found.location.blockStart), ...replacement, ...lines.slice(found.location.blockEnd)].join("\n");
  const prefix = lines.slice(0, found.location.blockStart).join("\n");
  const suffix = lines.slice(found.location.blockEnd).join("\n");
  if (!result.startsWith(prefix) || !result.endsWith(suffix)) throw new Error("rule replacement boundary changed");
  return result;
}

export function detachRule(document: string, ruleId: string): string {
  const found = locateRule(document, ruleId);
  if (found.status !== "found") return document;
  const lines = linesOf(document);
  lines.splice(found.location.anchorLine, 1);
  return lines.join("\n");
}

export function normalizeRuleBody(body: string): string {
  return body.replace(/\r\n/g, "\n").replace(/\n+$/u, "");
}

/** Whether any anchor line in the document carries this ruleId (§3.4 already-sourced detection). */
export function hasRuleAnchor(document: string, ruleId: string): boolean {
  return linesOf(document).some((line) => ANCHOR.exec(cleanLine(line))?.[1] === ruleId);
}

export interface RuleBlock { start: number; end: number; body: string }

/** Top-level list blocks in the rules section that have no anchor above them (RUL-05: unmanaged content). */
export function findUnanchoredRuleBlocks(document: string): RuleBlock[] {
  const lines = linesOf(document);
  const { start: sectionStart, end: sectionEnd, duplicate } = sectionRange(lines);
  if (sectionStart < 0 || duplicate) return [];
  const blocks: RuleBlock[] = [];
  let i = sectionStart + 1;
  while (i < sectionEnd) {
    const line = cleanLine(lines[i]);
    if (line === "" || !LIST_ITEM.test(line) || /^[ \t]/u.test(line)) { i += 1; continue; }
    let j = i - 1;
    while (j >= 0 && isBlank(lines[j])) j -= 1;
    const anchored = j >= 0 && ANCHOR.exec(cleanLine(lines[j])) !== null;
    const end = blockExtent(lines, i);
    if (!anchored) {
      const blockLines = lines.slice(i, end);
      if (blockLines.at(-1)?.endsWith("\r")) blockLines[blockLines.length - 1] = blockLines.at(-1)!.slice(0, -1);
      blocks.push({ start: i, end, body: normalizeRuleBody(blockLines.join("\n")) });
    }
    i = end;
  }
  return blocks;
}

/** anchor_existing (§3.4/A5): insert the anchor line directly above the matched unanchored block. */
export function anchorExistingRule(document: string, ruleId: string, block: RuleBlock): string {
  if (hasRuleAnchor(document, ruleId)) throw new Error("rule anchor already exists");
  const lines = linesOf(document);
  const lineEnding = eolOf(document) === "\r\n" ? "\r" : "";
  lines.splice(block.start, 0, `<!-- vibe-rule: ${ruleId} -->${lineEnding}`);
  return lines.join("\n");
}
