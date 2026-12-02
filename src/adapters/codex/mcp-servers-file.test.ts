/**
 * Codex reads `.mcp.json` as strict JSON too, so one that does not parse is one
 * finding naming the file (#742).
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { scanPlugin } from "../../scan.js";
import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";
import { diskView } from "../../host/disk-view.io.js";
import { codexLayout } from "./layout.js";
import { codexDialect } from "./dialect.js";

describe("a Codex .mcp.json that does not parse", () => {
  it("is one config-unread issue naming the file", () => {
    const dir = makeTmpDir("codex-mcp-broken");
    writeFileSync(
      join(dir, ".mcp.json"),
      '{"mcpServers": {"gh": {"command": "x"},}',
    );
    const r = scanPlugin(diskView(dir), codexLayout, codexDialect);
    // Guards: the broken file is reported instead of read as "no servers".
    assert.deepEqual(
      r.mcpIssues.map((i) => [i.kind, "file" in i ? i.file : i.server]),
      [["config-unread", ".mcp.json"]],
    );
    cleanupTmpDir(dir);
  });
});
