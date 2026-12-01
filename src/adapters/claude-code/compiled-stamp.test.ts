/**
 * Claude Code: what the scan reads off vigiles's stamp on a compiled skill or
 * agent. A hand-edit since compile reads as tampered; the author's
 * `dangerously-unrestricted` opt-out takes the unit out of the trifecta the
 * SESSION supplies, while a leg the unit adds itself stays. Codex's side is in
 * ../codex/compiled-stamp.test.ts.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

import { claudeCodeDialect } from "./dialect.js";
import { claudeCodeLayout } from "./layout.js";
import { compileAgent, compileSkill } from "../../core/compile.js";
import { experimental_agent, experimental_skill } from "../../core/spec.js";
import type { AuthoredPurity } from "../../core/spec.js";
import { scanPlugin } from "../../scan.js";
import { makeTmpDir, cleanupTmpDir, REPO_ROOT } from "../../core/test-utils.js";
import { diskView } from "../../host/disk-view.io.js";

function write(dir: string, rel: string, content: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

async function agentFile(
  purity: AuthoredPurity,
  tools?: readonly string[],
): Promise<string> {
  const { markdown, errors } = await compileAgent(
    experimental_agent({
      name: "a",
      description: "Does the work it is given.",
      purity,
      ...(tools === undefined ? {} : { tools: [...tools] }),
      body: "Do the work.",
    }),
    {
      basePath: REPO_ROOT,
      specFile: "agents/a.md.spec.ts",
      dialect: claudeCodeDialect,
    },
  );
  assert.deepEqual(errors, []);
  return markdown;
}

async function skillFile(tools?: readonly string[]): Promise<string> {
  const { markdown, errors } = await compileSkill(
    experimental_skill({
      name: "s",
      description: "Does the work it is given, whenever asked.",
      purity: "dangerously-unrestricted",
      ...(tools === undefined ? {} : { tools: [...tools] }),
      body: "Do the work.",
    }),
    {
      basePath: REPO_ROOT,
      specFile: "skills/s/SKILL.md.spec.ts",
      dialect: claudeCodeDialect,
    },
  );
  assert.deepEqual(errors, []);
  return markdown;
}

test("a compiled agent hand-edited since compile reads as tampered", async () => {
  const dir = makeTmpDir("stamp-agent-tamper");
  write(dir, "agents/a.md", `${await agentFile("bounded", ["Read"])}edited\n`);
  write(dir, "agents/a.md.spec.ts", "");
  const agent = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)
    .agents[0];
  // Guards: a hand-edit under the stamp is read as such by the one scan.
  assert.equal(agent.stamp?.integrity.kind, "tampered");
  cleanupTmpDir(dir);
});

test("an unrestricted agent whose spec exists is accepted, out of the session trifecta", async () => {
  const dir = makeTmpDir("stamp-agent-accepted");
  write(dir, "agents/a.md", await agentFile("dangerously-unrestricted"));
  const before = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)
    .agents[0];
  // Guards: without the spec the stamp names, the marker vouches for nothing.
  assert.equal(before.trifecta?.cause, "session");
  write(dir, "agents/a.md.spec.ts", "");
  const after = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)
    .agents[0];
  // Guards: the author's opt-out is read and the session-caused finding is not reported.
  assert.equal(after.stamp?.optOut.kind, "accepted");
  assert.equal(after.trifecta, null);
  cleanupTmpDir(dir);
});

test("an unrestricted skill drops the session trifecta but keeps a leg it pre-approves", async () => {
  const dir = makeTmpDir("stamp-skill-accepted");
  write(dir, "skills/s/SKILL.md", await skillFile());
  write(dir, "skills/s/SKILL.md.spec.ts", "");
  write(dir, "skills/t/SKILL.md", await skillFile(["WebFetch"]));
  write(dir, "skills/t/SKILL.md.spec.ts", "");
  const skills = scanPlugin(
    diskView(dir),
    claudeCodeLayout,
    claudeCodeDialect,
  ).skills;
  // Guards: an accepted session-caused finding leaves the Safety ring.
  assert.equal(skills.find((s) => s.path.includes("/s/"))?.trifecta, null);
  // Guards: a leg the unit adds itself (`cause: "unit"`) is never waived.
  assert.equal(
    skills.find((s) => s.path.includes("/t/"))?.trifecta?.cause,
    "unit",
  );
  cleanupTmpDir(dir);
});

const CLI = resolve(import.meta.dirname, "..", "..", "..", "dist", "cli.js");

/** `vigiles lint --json` in `cwd`: the integrity error count it reports. */
function lintIntegrityErrors(cwd: string): number {
  let out: string;
  try {
    out = execFileSync(process.execPath, [CLI, "lint", "--json"], {
      cwd,
      // A person's terminal: under GitHub Actions `lint` also prints workflow
      // annotations to stdout, which is not the JSON report.
      env: { ...process.env, GITHUB_ACTIONS: "" },
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 60_000,
    });
  } catch (e) {
    // A non-zero exit still printed the report.
    const stdout: unknown = Reflect.get(Object(e), "stdout");
    out = typeof stdout === "string" ? stdout : "";
  }
  const report: unknown = JSON.parse(out);
  assert.ok(typeof report === "object" && report !== null, out);
  return Number(Reflect.get(report, "integrityErrors"));
}

test("lint reports a hand-edited compiled skill and agent under .claude/, once each", async () => {
  const dir = makeTmpDir("stamp-lint-dot-dirs");
  write(
    dir,
    ".vigilesrc.json",
    JSON.stringify({ rules: { integrity: "error" } }),
  );
  write(dir, ".claude/agents/a.md", await agentFile("bounded", ["Read"]));
  write(dir, ".claude/skills/s/SKILL.md", await skillFile());
  // Guards: intact compiled units raise no integrity finding.
  assert.equal(lintIntegrityErrors(dir), 0);
  write(
    dir,
    ".claude/agents/a.md",
    `${await agentFile("bounded", ["Read"])}x\n`,
  );
  write(dir, ".claude/skills/s/SKILL.md", `${await skillFile()}x\n`);
  // Guards: both hand-edits are integrity findings, each counted once.
  assert.equal(lintIntegrityErrors(dir), 2);
  cleanupTmpDir(dir);
});
