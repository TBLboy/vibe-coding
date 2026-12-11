// macOS returns /var/folders from os.tmpdir(); canonicalize it before security-path checks.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const canonical = realpathSync(tmpdir());
process.env.TMPDIR = canonical;
process.env.TMP = canonical;
process.env.TEMP = canonical;

// Every test file runs in its own process and gets a private device state root,
// so no test can ever write receipts or sync state into the real user directory.
if (!process.env.VIBE_STATE_HOME) {
  process.env.VIBE_STATE_HOME = mkdtempSync(join(canonical, "vibe-state-home-"));
  process.on("exit", () => rmSync(process.env.VIBE_STATE_HOME, { recursive: true, force: true }));
}
