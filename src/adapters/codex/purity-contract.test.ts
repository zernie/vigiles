/**
 * Codex: the purity contract at compile time. Codex reads skills, so a skill
 * compiled to a file must declare `purity` there too; its dialect has no skill
 * fence, so no inline skill is refused for a trifecta the scan never reports;
 * and it has no agent surface, so an agent spec is not held to the requirement.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

import { codexDialect } from "./dialect.js";
import { compileSkill } from "../../core/compile.js";
import { TRIFECTA_DETECTORS } from "../../scan-core.js";
import { experimental_skill, type SkillSpec } from "../../core/spec.js";
import { makeTmpDir, cleanupTmpDir, REPO_ROOT } from "../../core/test-utils.js";

const skill = (over: Partial<Omit<SkillSpec, "harnesses">>): SkillSpec =>
  experimental_skill({
    name: "s",
    description: "Does the work it is given, whenever asked.",
    body: "Do the work.",
    ...over,
  });

async function skillErrors(
  spec: SkillSpec,
): Promise<readonly { type: string; message: string }[]> {
  const { errors } = await compileSkill(spec, {
    basePath: REPO_ROOT,
    specFile: ".agents/skills/s/SKILL.md.spec.ts",
    dialect: codexDialect,
    requirePurity: true,
    trifecta: TRIFECTA_DETECTORS,
  });
  return errors;
}

test("a Codex skill compiled to a file without `purity` is refused", async () => {
  const errors = await skillErrors(skill({}));
  // Guards: the requirement holds on every harness that reads skills.
  assert.equal(errors[0]?.type, "purity-required");
  assert.ok(errors[0]?.message.includes('purity: "dangerously-unrestricted",'));
});

test("an inline pure Codex skill is not refused for a trifecta: its dialect has no fence", async () => {
  // Guards: compile refuses only what the scan would report on this harness.
  assert.deepEqual(await skillErrors(skill({ purity: "pure", tools: [] })), []);
});

test("a pure Codex skill forking into an agent is not refused: Codex lint reads no fork", async () => {
  for (const fork of [
    { context: "fork" },
    { context: "fork", agent: "x" },
  ] as const) {
    const errors = await skillErrors(skill({ purity: "pure", ...fork }));
    // Guards: the fork refusal starts from the same dialect fact the scan's skill grading does.
    assert.ok(
      !errors.some((e) => e.type === "purity-trifecta"),
      JSON.stringify(errors),
    );
  }
});

const CLI = resolve(import.meta.dirname, "..", "..", "..", "dist", "cli.js");
const SPEC_ENTRY = resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "dist",
  "core",
  "spec.js",
);

test("`vigiles compile --harness=codex` does not require `purity` on an agent spec", () => {
  const dir = makeTmpDir("purity-required-codex-agent");
  const rel = "agents/a.md.spec.ts";
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(
    join(dir, rel),
    `import { experimental_agent } from ${JSON.stringify(SPEC_ENTRY)};\n` +
      'export default experimental_agent({ name: "a", description: "Does the work it is given.", body: "b" });\n',
  );
  // Guards: Codex reads no agent files, so the requirement does not apply.
  assert.doesNotThrow(() =>
    execFileSync(process.execPath, [CLI, "compile", "--harness=codex", rel], {
      cwd: dir,
      stdio: "pipe",
    }),
  );
  cleanupTmpDir(dir);
});
