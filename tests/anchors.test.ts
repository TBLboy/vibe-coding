import assert from "node:assert/strict";
import test from "node:test";
import { anchorExistingRule, detachRule, findUnanchoredRuleBlocks, insertRule, locateRule, normalizeRuleBody, replaceRule } from "../server/domain/anchors.ts";

test("rule anchors locate exactly one list block with indented continuation lines", () => {
  const document = "## 项目级规则\r\n\r\n<!-- vibe-rule: kn_rule -->\r\n- first\r\n  continuation\r\n\r\n## Next\r\n";
  const result = locateRule(document, "kn_rule");
  assert.equal(result.status, "found");
  if (result.status === "found") assert.equal(result.location.block, "- first\r\n  continuation");
  assert.equal(locateRule(document.replace("<!-- vibe-rule: kn_rule -->", " <!-- vibe-rule: kn_rule -->"), "kn_rule").status, "anchor_lost");
});

test("rule insertion preserves CRLF and replacement preserves prefix/suffix", () => {
  const original = "# Rules\r\n\r\n## 项目级规则\r\n\r\n（暂无，可在此补充项目级规则。）\r\n## Tail\r\n";
  const inserted = insertRule(original, "kn_rule", "- old\n  detail");
  assert.match(inserted, /<!-- vibe-rule: kn_rule -->\r\n- old\r\n  detail/u);
  const updated = replaceRule(inserted, "kn_rule", "- new\n  detail");
  assert.match(updated, /# Rules\r\n\r\n## 项目级规则/u);
  assert.match(updated, /<!-- vibe-rule: kn_rule -->\r\n- new\r\n  detail/u);
  assert.match(updated, /\r\n## Tail\r\n$/u);
  assert.equal(detachRule(updated, "kn_rule").includes("vibe-rule: kn_rule"), false);
  assert.match(detachRule(updated, "kn_rule"), /- new\r\n  detail/u);
});

test("rule replacement preserves LF for multiline bodies", () => {
  const original = "## 项目级规则\n\n<!-- vibe-rule: kn_rule -->\n- old\n  detail\n\n## Tail\n";
  const updated = replaceRule(original, "kn_rule", "- new\n  detail\n  more");
  assert.equal(updated, "## 项目级规则\n\n<!-- vibe-rule: kn_rule -->\n- new\n  detail\n  more\n\n## Tail\n");
  assert.equal(updated.includes("\r"), false);
});

test("duplicate or malformed anchors are reported without guessing", () => {
  const duplicate = "<!-- vibe-rule: kn_rule -->\n- one\n\n<!-- vibe-rule: kn_rule -->\n- two\n";
  assert.equal(locateRule(duplicate, "kn_rule").status, "anchor_lost");
  assert.equal(normalizeRuleBody("- item\r\n"), "- item");
  assert.throws(() => insertRule("## 项目级规则\n", "kn_rule", "plain paragraph"), /invalid rule body/);
  assert.throws(() => insertRule("## 项目级规则\n", "kn_rule", "- first\nsecond"), /invalid rule body/);
  assert.throws(() => replaceRule("<!-- vibe-rule: kn_rule -->\nplain paragraph\n", "kn_rule", "- replacement"), /anchor lost/);
  assert.throws(() => insertRule("## 项目级规则\n## 项目级规则\n", "kn_rule", "- item"), /not unique/);
});

test("rule insertion creates a unique project section and preserves existing root documents", () => {
  const inserted = insertRule("# Legacy file\r\nkept bytes\r\n", "kn_rule", "- rule");
  assert.equal(inserted, "# Legacy file\r\nkept bytes\r\n## 项目级规则\r\n\r\n<!-- vibe-rule: kn_rule -->\r\n- rule\r\n");
});

test("unanchored blocks are found separately from anchored ones and can be anchored (CRLF-safe)", () => {
  const document = "# H\r\n\r\n## 项目级规则\r\n\r\n<!-- vibe-rule: kn_a -->\r\n- managed\r\n  cont\r\n\r\n- unmanaged\r\n  cont\r\n";
  const blocks = findUnanchoredRuleBlocks(document);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].body, "- unmanaged\n  cont");
  const anchored = anchorExistingRule(document, "kn_b", blocks[0]);
  assert.ok(anchored.includes("<!-- vibe-rule: kn_b -->\r\n- unmanaged"));
  assert.ok(anchored.includes("<!-- vibe-rule: kn_a -->\r\n- managed"));
  assert.equal(findUnanchoredRuleBlocks(anchored).length, 0);
  // Ambiguity: two identical unanchored blocks are both reported, never merged.
  const twin = "# H\n\n## 项目级规则\n\n- twin\n\n- twin\n";
  assert.equal(findUnanchoredRuleBlocks(twin).length, 2);
  assert.deepEqual(findUnanchoredRuleBlocks(twin).map((block) => block.body), ["- twin", "- twin"]);
});
