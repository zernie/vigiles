/**
 * #1039: `compile` and `init` write hook rows into a user's existing
 * `.codex/config.toml` without deleting what the user wrote there (a parse →
 * stringify kept no comment). Driven through the built CLI, as a user runs it.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  makeTmpDir,
  cleanupTmpDir,
  initGitRepo,
  REPO_ROOT,
} from "../../core/test-utils.js";

const CLI = resolve(REPO_ROOT, "dist", "cli.js");
const CONFIG = ".codex/config.toml";
const GUARD = ".testbud/hooks/guard.hook.mjs";

const USER_TOML = `# my note about this config
model = "o3" # inline note

[profiles.fast]
# keep me
model_reasoning_effort = "low"
`;

const GATE = `import { experimental_defineHook, deny, allow } from "testbud/hook";
export default experimental_defineHook({
  on: "PreToolUse",
  decide: (e) =>
    e.command.runs("git push", { force: true })
      ? deny("no force-push to a protected branch")
      : allow(),
});`;

function writeUserConfig(dir: string): void {
  mkdirSync(resolve(dir, ".codex"), { recursive: true });
  writeFileSync(resolve(dir, CONFIG), USER_TOML);
}

/** Every line the user wrote is still there, in order. */
function assertUserTextKept(config: string): void {
  const lines = config.split("\n");
  const at = USER_TOML.trimEnd()
    .split("\n")
    .map((line) => lines.indexOf(line));
  assert.ok(
    at.every((i) => i >= 0),
    config,
  );
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
    config,
  );
}

test("compile --harness=codex keeps the comments in an existing config.toml", () => {
  const dir = makeTmpDir();
  try {
    writeFileSync(resolve(dir, "AGENTS.md"), "# Project\n");
    mkdirSync(resolve(dir, "node_modules"), { recursive: true });
    symlinkSync(REPO_ROOT, resolve(dir, "node_modules", "testbud"));
    mkdirSync(resolve(dir, ".testbud/hooks"), { recursive: true });
    writeFileSync(resolve(dir, GUARD), GATE);
    writeUserConfig(dir);
    const r = spawnSync("node", [CLI, "compile", GUARD, "--harness=codex"], {
      cwd: dir,
      encoding: "utf-8",
    });
    assert.equal(r.status, 0, r.stderr);
    const config = readFileSync(resolve(dir, CONFIG), "utf-8");
    // Guards: #1039 — the user's comments and table survive the merge.
    assertUserTextKept(config);
    assert.match(config, /guard\.hook\.mjs/);
  } finally {
    cleanupTmpDir(dir);
  }
});

test("init --harness=codex keeps the comments in an existing config.toml", () => {
  const dir = makeTmpDir();
  try {
    initGitRepo(dir);
    writeFileSync(resolve(dir, "package.json"), '{"name":"x"}\n');
    // `--no-install` skips the npm install (the slow part); the linked package
    // stands in for it, and without it init writes no hook row at all.
    mkdirSync(resolve(dir, "node_modules"), { recursive: true });
    symlinkSync(REPO_ROOT, resolve(dir, "node_modules", "testbud"));
    writeUserConfig(dir);
    const r = spawnSync(
      "node",
      [CLI, "init", "--harness=codex", "--yes", "--no-gha", "--no-install"],
      { cwd: dir, encoding: "utf-8" },
    );
    assert.equal(r.status, 0, r.stderr);
    const config = readFileSync(resolve(dir, CONFIG), "utf-8");
    // Guards: #1039 — init's hook row lands without deleting the user's text.
    assertUserTextKept(config);
    assert.match(config, /hook-entry\.js codex post-edit/);
  } finally {
    cleanupTmpDir(dir);
  }
});
