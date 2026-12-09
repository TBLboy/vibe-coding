// macOS returns /var/folders from os.tmpdir(); canonicalize it before security-path checks.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

const canonical = realpathSync(tmpdir());
process.env.TMPDIR = canonical;
process.env.TMP = canonical;
process.env.TEMP = canonical;
