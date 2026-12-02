/**
 * Every shipped plugin hook that calls vigiles calls `npx --no-install`, so a
 * hook firing where vigiles is not installed never downloads it (#751). Each
 * wrapper runs through `runHook` with a fake `npx` first on PATH that records
 * its arguments; the test reads what the wrapper actually invoked.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import {
  writeFileSync,
  mkdirSync,
  chmodSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { join, resolve, delimiter } from "node:path";

import { runHook } from "../../run-hook.js";
import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";

const HOOKS = resolve(process.cwd(), "hooks");

const edit = (file: string) => ({
  hook_event_name: "PostToolUse" as const,
  tool_name: "Edit",
  tool_input: { file_path: file },
});

const CASES = [
  { script: "refs-nudge.sh", event: edit("CLAUDE.md") },
  { script: "eval-lock-nudge.sh", event: edit("skills/x/SKILL.md") },
  { script: "post-edit.sh", event: edit("package.json") },
  { script: "post-edit.sh", event: edit("CLAUDE.md.spec.ts") },
  {
    script: "session-start.sh",
    event: { hook_event_name: "SessionStart" as const, source: "startup" },
  },
] as const;

for (const { script, event } of CASES) {
  test(`${script} (${JSON.stringify(event.hook_event_name)}) never lets npx download`, () => {
    const dir = makeTmpDir("no-install");
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ devDependencies: { vigiles: "*" } }),
      );
      const bin = join(dir, "fake-bin");
      mkdirSync(bin);
      const log = join(dir, "npx-args.log");
      writeFileSync(
        join(bin, "npx"),
        `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexit 1\n`,
      );
      chmodSync(join(bin, "npx"), 0o755);
      runHook(join(HOOKS, script), event, {
        cwd: dir,
        env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` },
        timeoutMs: 30000,
      });
      // Guards: the wrapper reached npx at all — otherwise the assert below is vacuous.
      assert.ok(existsSync(log), `${script} never called npx`);
      const calls = readFileSync(log, "utf8").trim().split("\n");
      for (const args of calls) {
        // Guards: #751 — a plain `npx vigiles` downloads vigiles into any repo.
        assert.deepEqual(args.split(" ").slice(0, 2), [
          "--no-install",
          "vigiles",
        ]);
      }
    } finally {
      cleanupTmpDir(dir);
    }
  });
}
