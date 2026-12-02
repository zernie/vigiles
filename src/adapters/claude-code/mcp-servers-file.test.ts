/**
 * A Claude Code `.mcp.json` that does not parse is one finding naming the file,
 * and it hides no false "server not declared" finding behind it (#742).
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { scanPlugin } from "../../scan.js";
import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";
import { diskView } from "../../host/disk-view.io.js";
import { claudeCodeLayout } from "./layout.js";
import { claudeCodeDialect } from "./dialect.js";

function write(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

describe("a Claude Code .mcp.json that does not parse", () => {
  it("is one config-unread issue and no undeclared-server finding", () => {
    const dir = makeTmpDir("cc-mcp-broken");
    write(dir, ".mcp.json", '{"mcpServers": {"github": {"command": "x"}},}');
    write(
      dir,
      "agents/a.md",
      "---\nname: a\ntools: Read, mcp__github__search\n---\nbody\n",
    );
    const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
    // Guards: the broken file is reported, by name, instead of read as "no servers".
    assert.deepEqual(
      r.mcpIssues.map((i) => [i.kind, "file" in i ? i.file : i.server]),
      [["config-unread", ".mcp.json"]],
    );
    // Guards: the server it hides is not blamed for being undeclared.
    assert.deepEqual(r.agents.find((x) => x.name === "a")?.mcpToolIssues, []);
    cleanupTmpDir(dir);
  });

  it("stays silent for a valid file", () => {
    const dir = makeTmpDir("cc-mcp-ok");
    write(dir, ".mcp.json", '{"mcpServers": {"github": {"command": "x"}}}');
    // Guards: silent on correct input.
    assert.deepEqual(
      scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect).mcpIssues,
      [],
    );
    cleanupTmpDir(dir);
  });
});
