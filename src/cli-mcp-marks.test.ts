/**
 * `vigiles:mcp server#tool` marks when the harness's MCP config file does not
 * parse, through the REAL built CLI (#742): the marks were silently skipped,
 * because the file read as "no servers". Now `lint` says they were not checked
 * and fails; with no marks, the mark check adds nothing.
 */
import { afterEach, beforeEach, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { cleanupTmpDir, humanCliEnv, makeTmpDir } from "./core/test-utils.js";

const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");

let dir: string;

function lint(): { code: number; out: string } {
  const r = spawnSync("node", [CLI, "lint"], {
    cwd: dir,
    encoding: "utf-8",
    env: humanCliEnv(process.env),
  });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  dir = makeTmpDir("cli-mcp-marks");
  writeFileSync(
    join(dir, ".mcp.json"),
    '{"mcpServers": {"gh": {"command": "x"}},}',
  );
});
afterEach(() => {
  cleanupTmpDir(dir);
});

test("marks next to a config that does not parse fail lint, naming both files", () => {
  writeFileSync(
    join(dir, "CLAUDE.md"),
    "# P\n\nUse `vigiles:mcp gh#search`.\n",
  );
  const r = lint();
  // Guards: an unchecked mark is a loud failure, never a silent pass.
  expect(r.code).toBe(2);
  // Guards: the line names the marked file and the config that hid the servers.
  expect(r.out).toMatch(/marks in CLAUDE\.md were not checked: \.mcp\.json/);
});

test("without marks the mark check adds no error", () => {
  writeFileSync(join(dir, "CLAUDE.md"), "# P\n\nNo marks here.\n");
  const r = lint();
  // Guards: silent on a file with nothing to check (the config finding alone warns).
  expect(r.code).toBe(0);
  // Guards: the "not checked" line is tied to marks, not to the broken file.
  expect(r.out).not.toMatch(/were not checked/);
});
