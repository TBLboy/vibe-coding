import assert from "node:assert/strict";
import test from "node:test";
import { validateWorkspacePath } from "../server/domain/paths.ts";

test("workspace paths allow AGENTS.md, .vibe/ and .agents/skills/ only", () => {
  for (const p of ["AGENTS.md", ".vibe/progress.md", ".vibe/tasks/t1.json", ".vibe/docs/specs/a.md", ".agents/skills/demo/SKILL.md", ".agents/skills/demo/references/a.md"]) {
    assert.equal(validateWorkspacePath(p).ok, true, p);
  }
  for (const p of [".opencode/skill/demo/SKILL.md", ".opencode/skills/demo/SKILL.md", ".codex/skills/demo/SKILL.md", ".agents/other/demo.md", ".agents/skills", ".AGENTS/skills/demo/SKILL.md", "agents.md", "README.md", "src/a.ts", ".vibe", ".vibe/.sync/manifest.json", ".vibe/../x", "/AGENTS.md", "index.json", "members/a/b.md", ".agents/skills", ".opencode/memory/project.md", ".opencode/opencode.json", ".agents/skills/../x"]) {
    assert.equal(validateWorkspacePath(p).ok, false, p);
  }
  assert.equal(validateWorkspacePath(42).ok, false);
});


test('refinement: exact private and Windows unsafe names rejected',()=>{
 for(const p of ['.vibe/.sync','.vibe/.SYNC/x','.vibe/docs/CON.txt','.vibe/docs/a:stream','.vibe/docs/a.','.vibe/docs/x ',' .vibe/x','.vibe/docs/LPT¹.txt'])assert.equal(validateWorkspacePath(p).ok,false,p);
});
