/**
 * Claude Code: adoption round-trips to a clean lint (#673). A hand-written
 * skill and an agent that inherits every tool are adopted into specs, compiled
 * by the real CLI, and linted: the adopted `purity: "dangerously-unrestricted"`
 * compiles, and its stamped opt-out answers the inherits-all trifecta. Codex's
 * side is in ../codex/adopt.test.ts.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { z } from "zod";

import { adoptAgent, adoptSkill } from "../../core/adopt.js";
import { RULES } from "../../rules/index.js";
import { makeTmpDir, cleanupTmpDir, REPO_ROOT } from "../../core/test-utils.js";

const CLI = resolve(REPO_ROOT, "dist", "cli.js");

function cli(cwd: string, ...args: readonly string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf-8",
  });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

function put(dir: string, rel: string, text: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

const LintJson = z.object({
  findings: z.array(
    z.object({ rule: z.string(), kind: z.string(), count: z.number() }),
  ),
  totals: z.object({ findings: z.number(), fatal: z.number() }),
});

/** The rules that say a surface has no test. */
const UNTESTED: ReadonlySet<string> = new Set(
  RULES.filter((r) => r.detector === "findUntestedSurfaces").map((r) => r.id),
);

/**
 * Lint's own finding count plus its fatal results, minus the advice that a
 * surface has no test.
 */
function findings(json: string): number {
  const { findings: list, totals } = LintJson.parse(JSON.parse(json));
  const untested = list
    .filter((f) => f.kind !== "unchecked" && UNTESTED.has(f.rule))
    .reduce((n, f) => n + f.count, 0);
  return totals.findings + totals.fatal - untested;
}

const SKILL_MD =
  "---\nname: greeter\ndescription: Greet the user warmly when they say hello.\n---\n\nSay hello back.\n";
const AGENT_MD =
  "---\nname: reviewer\ndescription: Reviews code for correctness.\n---\n\nYou review code.\n";

test("adopt → compile → lint is clean for a skill and an agent that inherit every tool", () => {
  const dir = makeTmpDir("adopt-roundtrip-cc");
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(REPO_ROOT, join(dir, "node_modules", "testbud"), "dir");
  put(dir, "package.json", '{"name":"fixture","type":"module"}');
  put(dir, ".testbudrc.json", '{"harnesses":{"claude-code":{}}}');
  put(dir, ".claude/skills/greeter/SKILL.md", SKILL_MD);
  put(dir, ".claude/agents/reviewer.md", AGENT_MD);
  const before = findings(cli(dir, "lint", "--json").out);
  put(
    dir,
    ".claude/skills/greeter/SKILL.md.spec.ts",
    adoptSkill(SKILL_MD, "greeter").source,
  );
  put(
    dir,
    ".claude/agents/reviewer.md.spec.ts",
    adoptAgent(AGENT_MD, "reviewer").source,
  );
  const compiled = cli(dir, "compile");
  // Guards: the adopted specs satisfy compile's purity requirement.
  assert.equal(compiled.code, 0, compiled.out);
  // Guards: the hand-written pair was flagged, so a clean lint after is the round-trip's doing.
  assert.ok(before > 0, String(before));
  // Guards: the compiled, stamped opt-out reads clean in our own lint.
  assert.equal(findings(cli(dir, "lint", "--json").out), 0);
  cleanupTmpDir(dir);
});
