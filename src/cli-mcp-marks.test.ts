/**
 * `testbud:mcp server#tool` marks through the REAL built CLI.
 *
 * - `lint` is a deterministic read (#949): it never starts a declared MCP
 *   server, so a mark on a declared server is reported as not checked — its own
 *   bucket, never a pass and never a failure — while a mark on an undeclared
 *   server is still an error, because that needs no server to decide.
 * - A config that does not parse (#742): the marks were silently skipped,
 *   because the file read as "no servers". Now `lint` says they were not
 *   checked and fails; with no marks, the mark check adds nothing.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { ADAPTERS } from "./adapter-registry.js";
import { cleanupTmpDir, humanCliEnv, makeTmpDir } from "./core/test-utils.js";

const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");

let dir: string;

function lint(...args: string[]): { code: number; out: string } {
  const r = spawnSync("node", [CLI, "lint", ...args], {
    cwd: dir,
    encoding: "utf-8",
    env: humanCliEnv(process.env),
  });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  dir = makeTmpDir("cli-mcp-marks");
});
afterEach(() => {
  cleanupTmpDir(dir);
});

describe("lint starts no MCP server (#949)", () => {
  // A server that leaves a file behind the moment it is started: if the file
  // exists after `lint`, lint executed it.
  const marker = (): string => join(dir, "SPAWNED");
  beforeEach(() => {
    writeFileSync(
      join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          gh: {
            command: process.execPath,
            args: [
              "-e",
              `require("node:fs").writeFileSync(${JSON.stringify(marker())}, "x")`,
            ],
          },
        },
      }),
    );
  });

  // Every harness whose MCP config is `.mcp.json`, each through its own
  // instruction file.
  const harnesses = ADAPTERS.filter(
    (a) => a.layout.mcpConfigFile === ".mcp.json",
  ).map((a) => ({ name: a.name, file: a.layout.instructionFile }));

  test("more than one harness is covered", () => {
    // Guards: the cases below run on at least two adapters, not one by default.
    expect(harnesses.length).toBeGreaterThan(1);
  });

  for (const h of harnesses) {
    test(`${h.name}: a mark on a declared server is not checked, and the server never starts`, () => {
      writeFileSync(join(dir, h.file), "# P\n\nUse `testbud:mcp gh#search`.\n");
      const r = lint(`--harness=${h.name}`);
      // Guards: lint is a read — the declared server's command never runs.
      expect(existsSync(marker())).toBe(false);
      // Guards: the mark is visibly unchecked, never a silent pass.
      expect(r.out).toMatch(/\[mcp-refs\].*not checked/);
      // Guards: not checked is not a failure — CI stays green on it.
      expect(r.code).toBe(0);
    });

    test(`${h.name}: the summary line the session-start hook prints starts nothing`, () => {
      writeFileSync(join(dir, h.file), "# P\n\nUse `testbud:mcp gh#search`.\n");
      const r = lint("--summary", `--harness=${h.name}`);
      // Guards: the shipped SessionStart hook runs `lint --summary` every session.
      expect(existsSync(marker())).toBe(false);
      // Guards: an unchecked mark is not counted as a broken reference.
      expect(r.out).not.toMatch(/broken MCP refs/);
    });

    test(`${h.name}: a mark on an undeclared server still fails, without starting anything`, () => {
      writeFileSync(
        join(dir, h.file),
        "# P\n\nUse `testbud:mcp nope#search`.\n",
      );
      const r = lint(`--harness=${h.name}`);
      // Guards: deciding "not declared" reads the config only.
      expect(existsSync(marker())).toBe(false);
      // Guards: the static half of the check still gates.
      expect(r.code).toBe(2);
      expect(r.out).toMatch(/\[mcp-refs\].*"nope"/);
    });
  }
});

describe("a config that does not parse (#742)", () => {
  beforeEach(() => {
    writeFileSync(
      join(dir, ".mcp.json"),
      '{"mcpServers": {"gh": {"command": "x"}},}',
    );
  });

  test("marks next to a config that does not parse fail lint, naming both files", () => {
    writeFileSync(
      join(dir, "CLAUDE.md"),
      "# P\n\nUse `testbud:mcp gh#search`.\n",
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
});
