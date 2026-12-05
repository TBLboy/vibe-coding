import { createHash } from "node:crypto";

export type WorkingMemoryRole = "build" | "design";

export const WORKING_MEMORY_TITLES: Record<WorkingMemoryRole, string> = {
  build: "# Build Working Memory",
  design: "# Design Working Memory",
};

export const MISSING_REVISION = "missing";
export const DEFAULT_SECTION_BYTES = 8 * 1024;

interface TitleLine {
  role: WorkingMemoryRole;
  start: number;
  bodyStart: number;
  end: number;
  ending: string;
}

export interface SessionMemorySection {
  role: WorkingMemoryRole;
  title: string;
  rawBody: string;
  content: string;
  bodyStart: number;
  bodyEnd: number;
}

export interface ParsedSessionMemory {
  source: string;
  bom: string;
  lineEnding: "\n" | "\r\n" | "\r";
  sections: Record<WorkingMemoryRole, SessionMemorySection>;
}

export class SessionMemoryFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionMemoryFormatError";
  }
}

function assertText(text: string): void {
  if (text.includes("\0")) throw new SessionMemoryFormatError("Session memory contains NUL");
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new SessionMemoryFormatError("Session memory contains an unpaired surrogate");
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new SessionMemoryFormatError("Session memory contains an unpaired surrogate");
    }
  }
}

function visibleBody(rawBody: string): string {
  const ending = rawBody.includes("\r\n") ? "\r\n" : rawBody.includes("\r") ? "\r" : "\n";
  const lines = rawBody.split(/\r\n|\r|\n/u);
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  return lines.join(ending).replace(/\r\n|\r/gu, "\n");
}

export function normalizeSectionContent(content: string): string {
  assertText(content);
  return visibleBody(content);
}

function parseLines(text: string): TitleLine[] {
  const titles: TitleLine[] = [];
  const line = /([^\r\n]*)(\r\n|\r|\n|$)/gu;
  let match: RegExpExecArray | null;
  while ((match = line.exec(text)) !== null) {
    const content = match[1];
    const ending = match[2];
    const start = match.index;
    if (content === WORKING_MEMORY_TITLES.build) titles.push({ role: "build", start, bodyStart: start + content.length + ending.length, end: start + content.length, ending });
    if (content === WORKING_MEMORY_TITLES.design) titles.push({ role: "design", start, bodyStart: start + content.length + ending.length, end: start + content.length, ending });
    if (!ending) break;
  }
  return titles;
}

function assertStructure(text: string, titles: TitleLine[]): void {
  if (titles.length !== 2 || titles[0].role !== "build" || titles[1].role !== "design") {
    throw new SessionMemoryFormatError("Session memory must contain Build then Design titles exactly once");
  }
  if (text.slice(0, titles[0].start).trim()) throw new SessionMemoryFormatError("Session memory has content before the Build title");
  const firstLevelHeading = /^(#(?:[\t ].*)?)$/gmu;
  let heading: RegExpExecArray | null;
  while ((heading = firstLevelHeading.exec(text)) !== null) {
    const value = heading[1];
    if (value !== WORKING_MEMORY_TITLES.build && value !== WORKING_MEMORY_TITLES.design) {
      throw new SessionMemoryFormatError("Session memory contains an unexpected level-one heading");
    }
  }
}

export function parseSessionMemory(source: string): ParsedSessionMemory {
  assertText(source);
  const bom = source.startsWith("\ufeff") ? "\ufeff" : "";
  const text = source.slice(bom.length);
  const titles = parseLines(text);
  assertStructure(text, titles);
  const build = titles[0];
  const design = titles[1];
  const lineEnding = source.match(/\r\n|\r|\n/u)?.[0] as ParsedSessionMemory["lineEnding"] ?? "\n";
  const sections = {
    build: {
      role: "build" as const,
      title: WORKING_MEMORY_TITLES.build,
      rawBody: text.slice(build.bodyStart, design.start),
      content: visibleBody(text.slice(build.bodyStart, design.start)),
      bodyStart: bom.length + build.bodyStart,
      bodyEnd: bom.length + design.start,
    },
    design: {
      role: "design" as const,
      title: WORKING_MEMORY_TITLES.design,
      rawBody: text.slice(design.bodyStart),
      content: visibleBody(text.slice(design.bodyStart)),
      bodyStart: bom.length + design.bodyStart,
      bodyEnd: source.length,
    },
  };
  return { source, bom, lineEnding, sections };
}

export function sectionRevision(sessionID: string, role: WorkingMemoryRole, rawBody: string): string {
  if (!sessionID.trim()) throw new Error("sessionID must not be empty");
  return createHash("sha256").update(JSON.stringify([sessionID, role, rawBody])).digest("hex");
}

export function revisionFor(source: string | null, sessionID: string, role: WorkingMemoryRole): string {
  if (source === null) return MISSING_REVISION;
  return sectionRevision(sessionID, role, parseSessionMemory(source).sections[role].rawBody);
}

export function normalizeSectionBody(content: string, lineEnding: "\n" | "\r\n" | "\r" = "\n"): string {
  assertText(content);
  const normalized = content.replace(/\r\n|\r|\n/gu, "\n").replace(/\n+$/u, "");
  return normalized ? `${normalized.replace(/\n/gu, lineEnding)}${lineEnding}` : "";
}

export function replaceSection(source: string, role: WorkingMemoryRole, content: string, maxBytes = DEFAULT_SECTION_BYTES): string {
  const parsed = parseSessionMemory(source);
  const nextBody = normalizeSectionBody(content, parsed.lineEnding);
  if (Buffer.byteLength(nextBody, "utf8") > maxBytes) throw new RangeError(`Session memory ${role} section exceeds ${maxBytes} bytes`);
  const current = parsed.sections[role];
  if (normalizeSectionContent(content) === current.content) return source;
  const terminator = current.bodyStart > 0 && !/[\r\n]/u.test(source[current.bodyStart - 1]) ? parsed.lineEnding : "";
  const next = source.slice(0, current.bodyStart) + terminator + nextBody + source.slice(current.bodyEnd);
  const reparsed = parseSessionMemory(next);
  if (reparsed.sections[role === "build" ? "design" : "build"].rawBody !== parsed.sections[role === "build" ? "design" : "build"].rawBody) {
    throw new SessionMemoryFormatError("Replacing a Session memory section changed the other section");
  }
  return next;
}

export function createSessionMemory(): string {
  return `${WORKING_MEMORY_TITLES.build}\n${WORKING_MEMORY_TITLES.design}\n`;
}

