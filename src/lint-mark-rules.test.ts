/**
 * The three mark checks of a hand-written instruction file — `testbud:file` /
 * `testbud:enforce` marks, `testbud:symbol` and `testbud:mcp` — each under its
 * own rule id: at "error" the broken reference is a finding of THAT rule and
 * gates; at "off" the check does not run.
 *
 * Driven through the REAL built CLI: the contract is what `lint` returns.
 */
import { test, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { z } from "zod";

import { makeTmpDir, cleanupTmpDir, humanCliEnv } from "./core/test-utils.js";
import { RULES } from "./rules/index.js";

const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");

let dir: string;

beforeEach(() => {
  dir = makeTmpDir();
});

afterEach(() => {
  cleanupTmpDir(dir);
});

/** A rule's id, read off the rule set by its detector. */
function ruleOf(detector: string): string {
  const rule = RULES.find((r) => r.detector === detector);
  assert.ok(rule, detector);
  return rule.id;
}

/** A run with its two streams kept apart: the JSON is stdout alone. */
function runStreams(args: readonly string[]): {
  code: number;
  stdout: string;
  stderr: string;
} {
  const r = spawnSync("node", [CLI, ...args], {
    cwd: dir,
    encoding: "utf-8",
    env: humanCliEnv(process.env),
  });
  return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
}

const LintJson = z.object({
  findings: z.array(z.object({ rule: z.string() })),
  totals: z.object({ errors: z.number() }),
});

/** A `lint --json` run: its exit code and parsed report. */
function lintJson(): { code: number } & z.infer<typeof LintJson> {
  const r = runStreams(["lint", ".", "--json"]);
  return { code: r.code, ...LintJson.parse(JSON.parse(r.stdout)) };
}

/**
 * One broken reference per mark check, each in its own hand-written file, so a
 * level set for one check moves only that check's finding.
 */
const MARK_FIXTURES: ReadonlyArray<{
  readonly detector: string;
  readonly files: Readonly<Record<string, string>>;
}> = [
  {
    detector: "verifyMarkdownModeRules",
    files: {
      "CLAUDE.md": "# Rules\n\n<!-- testbud:file docs/nowhere.md -->\n",
    },
  },
  {
    detector: "verifySymbolRefs",
    files: {
      "CLAUDE.md": "# Rules\n\nSee `testbud:symbol src/a.ts#missingSymbol`.\n",
      "src/a.ts": "export const present = 1;\n",
    },
  },
  {
    detector: "verifyMcpRefs",
    files: {
      "CLAUDE.md": "# Rules\n\nUse `testbud:mcp db#query`.\n",
      ".mcp.json": "{ not json",
    },
  },
];

test.each(MARK_FIXTURES)(
  "$detector: its rule id gates at error and is silent when off",
  ({ detector, files }) => {
    const id = ruleOf(detector);
    const plant = (level: "off" | "error"): void => {
      Object.entries(files).forEach(([path, text]) => {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        writeFileSync(join(dir, path), text);
      });
      writeFileSync(
        join(dir, ".testbudrc.json"),
        JSON.stringify({ rules: { [id]: level } }),
      );
    };
    const mine = (json: z.infer<typeof LintJson>): number =>
      json.findings.filter((f) => f.rule === id).length;

    plant("error");
    const on = lintJson();
    // Guards: the broken reference is a finding of THIS rule, and it gates.
    assert.equal(on.code, 2);
    assert.equal(mine(on), 1);
    assert.equal(on.totals.errors, 1);

    plant("off");
    const off = lintJson();
    const human = runStreams(["lint", "."]);
    // Guards: off means the check does not run — no finding, no line, exit 0.
    assert.equal(off.code, 0);
    assert.equal(mine(off), 0);
    assert.doesNotMatch(human.stdout + human.stderr, new RegExp(`\\[${id}\\]`));
  },
);
