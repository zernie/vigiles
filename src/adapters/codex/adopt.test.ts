/**
 * Codex: adoption round-trips to a clean lint (#673). Codex reads skills, so an
 * adopted skill must carry `purity` to compile; the adopted
 * `purity: "dangerously-unrestricted"` compiles and lints clean. Codex reads no
 * agent files, so only the skill is adopted here.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { adoptSkill } from "../../core/adopt.js";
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

/** Lint's own finding count, minus the advice that a surface has no test. */
function findings(json: string): number {
  const parsed: unknown = JSON.parse(json);
  const totals: unknown = Reflect.get(Object(parsed), "totals");
  const all: unknown = Reflect.get(Object(totals), "findings");
  const untested: unknown = Reflect.get(Object(parsed), "untestedSurfaces");
  return (
    (typeof all === "number" ? all : Number.NaN) -
    (typeof untested === "number" ? untested : 0)
  );
}

const SKILL_MD =
  "---\nname: greeter\ndescription: Greet the user warmly when they say hello.\n---\n\nSay hello back.\n";

test("adopt → compile → lint is clean for a Codex skill", () => {
  const dir = makeTmpDir("adopt-roundtrip-codex");
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(REPO_ROOT, join(dir, "node_modules", "vigiles"), "dir");
  put(dir, "package.json", '{"name":"fixture","type":"module"}');
  put(dir, ".vigilesrc.json", '{"harnesses":{"codex":{}}}');
  put(dir, ".agents/skills/greeter/SKILL.md", SKILL_MD);
  put(
    dir,
    ".agents/skills/greeter/SKILL.md.spec.ts",
    adoptSkill(SKILL_MD, "greeter").source,
  );
  const compiled = cli(dir, "compile");
  // Guards: the adopted spec satisfies compile's purity requirement on Codex.
  assert.equal(compiled.code, 0, compiled.out);
  // Guards: what compile wrote reads clean in our own lint.
  assert.equal(findings(cli(dir, "lint", "--json").out), 0);
  cleanupTmpDir(dir);
});
