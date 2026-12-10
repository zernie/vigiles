/**
 * The shipped plugin's hook scripts (`hooks/*.sh`) run vigiles only where the
 * repository installed it (#751). The plugin installs globally, so these
 * scripts fire in every repository a user opens; `npx vigiles` there
 * downloaded the latest release and wrote `.vigiles/` into repositories that
 * never chose vigiles.
 *
 * Each script is run through bash, its real runner, on a sample event. `npx`
 * and the repository's own `vigiles` are stubs that record their arguments, so
 * the test sees which one ran without a network or a build.
 */
import { test, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";

const HOOKS = resolve(import.meta.dirname, "..", "hooks");

/** Every script that runs vigiles, with an event that makes it do so. */
const CASES = [
  { script: "refs-nudge.sh", file: "README.md", args: "hook-runtime refs" },
  {
    script: "eval-lock-nudge.sh",
    file: "README.md",
    args: "hook-runtime eval-lock-nudge",
  },
  { script: "post-edit.sh", file: "package.json", args: "generate types" },
  { script: "post-edit.sh", file: "login.spec.ts", args: "compile" },
  { script: "session-start.sh", file: "README.md", args: "lint --summary" },
] as const;

let dir: string;
let calls: string;

/** An executable that appends its name and arguments to the calls log. */
function stub(path: string, name: string): void {
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "${calls}"\n`);
  chmodSync(path, 0o755);
}

function run(script: string, file: string, cwd: string) {
  const event = JSON.stringify({
    hook_event_name: "PostToolUse",
    tool_name: "Edit",
    tool_input: { file_path: join(cwd, file) },
  });
  return spawnSync("bash", [join(HOOKS, script)], {
    cwd,
    input: event,
    encoding: "utf-8",
    env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` },
  });
}

function logged(): string {
  return existsSync(calls) ? readFileSync(calls, "utf-8") : "";
}

beforeEach(() => {
  dir = makeTmpDir("plugin-hooks-install");
  calls = join(dir, "calls.log");
  stub(join(dir, "bin", "npx"), "npx");
  mkdirSync(join(dir, "repo", "pkg"), { recursive: true });
  writeFileSync(join(dir, "repo", "package.json"), '{"name":"someapp"}');
});

afterEach(() => {
  cleanupTmpDir(dir);
});

for (const c of CASES) {
  test(`${c.script} on ${c.file}: a repository without vigiles runs nothing`, () => {
    // Guards: the hook downloaded and ran the latest vigiles through npx.
    const r = run(c.script, c.file, join(dir, "repo"));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged(), "");
    assert.ok(!existsSync(join(dir, "repo", ".vigiles")));
  });

  test(`${c.script} on ${c.file}: runs the repository's own vigiles, from a subdirectory too`, () => {
    // Guards: the hook must still work where vigiles is installed, and find
    // it from a package below the repository root (a hoisted monorepo).
    stub(join(dir, "repo", "node_modules", ".bin", "vigiles"), "vigiles");
    const r = run(c.script, c.file, join(dir, "repo", "pkg"));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(logged().trim(), `vigiles ${c.args}`);
  });
}
