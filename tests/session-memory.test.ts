import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SECTION_BYTES,
  MISSING_REVISION,
  SessionMemoryFormatError,
  createSessionMemory,
  parseSessionMemory,
  replaceSection,
  revisionFor,
} from "../runtime/core/session-memory.ts";

test("creates and parses an empty two-section memory", () => {
  const source = createSessionMemory();
  const parsed = parseSessionMemory(source);
  assert.equal(parsed.sections.build.content, "");
  assert.equal(parsed.sections.design.content, "");
  assert.equal(revisionFor(null, "ses-a", "build"), MISSING_REVISION);
});

test("replaces one section while preserving the other section bytes", () => {
  const source = replaceSection(createSessionMemory(), "design", "decision\nwith detail");
  const before = parseSessionMemory(source);
  const next = replaceSection(source, "build", "root cause");
  const after = parseSessionMemory(next);
  assert.equal(after.sections.build.content, "root cause");
  assert.equal(after.sections.design.rawBody, before.sections.design.rawBody);
  assert.equal(after.sections.design.content, "decision\nwith detail");
});

test("revision binds the Session and role, not only the body", () => {
  const source = replaceSection(createSessionMemory(), "build", "same");
  assert.notEqual(revisionFor(source, "ses-a", "build"), revisionFor(source, "ses-b", "build"));
  assert.notEqual(revisionFor(source, "ses-a", "build"), revisionFor(source, "ses-a", "design"));
});

test("accepts BOM, CRLF, Unicode and blank padding without rewriting on no semantic change", () => {
  const source = `\ufeff# Build Working Memory\r\n\r\n# Design Working Memory\r\n\r\n设计 🧭\r\n`;
  const parsed = parseSessionMemory(source);
  assert.equal(parsed.sections.design.content, "设计 🧭");
  const updated = replaceSection(source, "design", "设计 🧭");
  assert.equal(parseSessionMemory(updated).sections.design.content, parsed.sections.design.content);
});

test("rejects malformed structure, reserved headings and invalid text", () => {
  assert.throws(() => parseSessionMemory("notes\n# Build Working Memory\n# Design Working Memory"), SessionMemoryFormatError);
  assert.throws(() => parseSessionMemory("# Build Working Memory\n# Other\n# Design Working Memory"), SessionMemoryFormatError);
  assert.throws(() => parseSessionMemory("# Design Working Memory\n# Build Working Memory"), SessionMemoryFormatError);
  assert.throws(() => parseSessionMemory("# Build Working Memory\n# Design Working Memory\n\0"), SessionMemoryFormatError);
});

test("enforces the UTF-8 byte limit without truncation", () => {
  const source = createSessionMemory();
  assert.throws(() => replaceSection(source, "build", "🧭".repeat(DEFAULT_SECTION_BYTES), DEFAULT_SECTION_BYTES), /exceeds/);
  assert.equal(parseSessionMemory(source).sections.build.content, "");
});

test("rejects an exact reserved line in a fenced body", () => {
  assert.throws(() => replaceSection(createSessionMemory(), "build", "```md\n# Build Working Memory\n```"), SessionMemoryFormatError);
});

test("invalid trailing surrogate, lone heading and prefixed legacy text are rejected",()=>{
 assert.throws(()=>replaceSection(createSessionMemory(),"build","\ud800"),/surrogate/);
 assert.throws(()=>replaceSection(createSessionMemory(),"build","#"),/heading/);
 assert.throws(()=>parseSessionMemory("x# Build Working Memory\n# Design Working Memory\n"),/titles/);
});

test("UTF-8 limit includes stored newline; unrelated section can exceed its limit",()=>{
 const exact="a".repeat(DEFAULT_SECTION_BYTES-1);
 const full=replaceSection(createSessionMemory(),"build",exact);
 assert.equal(Buffer.byteLength(parseSessionMemory(full).sections.build.rawBody),DEFAULT_SECTION_BYTES);
 assert.throws(()=>replaceSection(full,"build",exact+"a"),/exceeds/);
 const large="# Build Working Memory\n# Design Working Memory\n"+"x".repeat(DEFAULT_SECTION_BYTES+1)+"\n";
 const changed=replaceSection(large,"build","valid");
 assert.equal(parseSessionMemory(changed).sections.design.rawBody,parseSessionMemory(large).sections.design.rawBody);
});

test("last empty title without a newline can acquire its own body without changing Build",()=>{
 const source="# Build Working Memory\nkept\n# Design Working Memory";
 assert.equal(replaceSection(source,"design","new"),source+"\nnew\n");
});

