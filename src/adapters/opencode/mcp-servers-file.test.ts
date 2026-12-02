/**
 * OpenCode reads `opencode.json` as JSONC, so a valid file with comments or a
 * trailing comma is never reported as not parsing (#742's P0 false finding).
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { scanPlugin } from "../../scan.js";
import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";
import { diskView } from "../../host/disk-view.io.js";
import { opencodeLayout } from "./layout.js";
import { opencodeDialect } from "./dialect.js";

describe("an OpenCode opencode.json with JSONC syntax", () => {
  it("draws no config-unread issue", () => {
    const dir = makeTmpDir("opencode-jsonc");
    writeFileSync(
      join(dir, "opencode.json"),
      '{\n  // servers\n  "mcp": {"gh": {"type": "local", "command": ["x"]}},\n}\n',
    );
    const r = scanPlugin(diskView(dir), opencodeLayout, opencodeDialect);
    // Guards: a valid JSONC config is not called broken.
    assert.deepEqual(
      r.mcpIssues.filter((i) => i.kind === "config-unread"),
      [],
    );
    cleanupTmpDir(dir);
  });
});
