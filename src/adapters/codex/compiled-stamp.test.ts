/**
 * Codex: the scan reads vigiles's stamp on a compiled skill the same way it
 * does on Claude Code — a hand-edit reads as tampered and the author's
 * `dangerously-unrestricted` opt-out is read only under a verified stamp of an
 * existing spec. Codex has no agent surface, so only skills are covered.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { codexDialect } from "./dialect.js";
import { codexLayout } from "./layout.js";
import { compileSkill } from "../../core/compile.js";
import { experimental_skill } from "../../core/spec.js";
import { scanPlugin } from "../../scan.js";
import { makeTmpDir, cleanupTmpDir, REPO_ROOT } from "../../core/test-utils.js";
import { diskView } from "../../host/disk-view.io.js";

const SKILL = ".agents/skills/s/SKILL.md";

function write(dir: string, rel: string, content: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

async function skillFile(): Promise<string> {
  const { markdown, errors } = await compileSkill(
    experimental_skill({
      name: "s",
      description: "Does the work it is given, whenever asked.",
      purity: "dangerously-unrestricted",
      body: "Do the work.",
    }),
    {
      basePath: REPO_ROOT,
      specFile: `${SKILL}.spec.ts`,
      dialect: codexDialect,
    },
  );
  assert.deepEqual(errors, []);
  return markdown;
}

test("a compiled Codex skill reads as tampered after a hand-edit, accepted when intact", async () => {
  const dir = makeTmpDir("stamp-codex-skill");
  const compiled = await skillFile();
  write(dir, SKILL, compiled);
  write(dir, `${SKILL}.spec.ts`, "");
  const intact = scanPlugin(diskView(dir), codexLayout, codexDialect).skills[0];
  // Guards: the opt-out is read on the Codex skill surface too.
  assert.equal(intact.stamp?.optOut.kind, "accepted");
  write(dir, SKILL, `${compiled}edited\n`);
  const edited = scanPlugin(diskView(dir), codexLayout, codexDialect).skills[0];
  // Guards: a hand-edit is a tamper, and a tampered stamp vouches for no opt-out.
  assert.equal(edited.stamp?.integrity.kind, "tampered");
  assert.equal(edited.stamp?.optOut.kind, "not-verified");
  cleanupTmpDir(dir);
});
