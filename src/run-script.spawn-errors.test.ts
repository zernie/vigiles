/**
 * `runScript` (src/run-script.ts) on a spawn that went wrong: one that never
 * started has no exit status and no signal, and is refused naming its error
 * rather than read as exit 0 (testbud#743); one whose output passed the
 * spawn's buffer stays the `signalled` run it is. Kept beside
 * `run-script.test.ts`, which is at its size limit.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { REAL_DEPS, runScriptWith, type RunScriptDeps } from "./run-script.js";

/** Run `command` directly, on the caller's opt-out, with `deps`. */
const direct = (
  command: string,
  opts: { readonly cwd?: string; readonly timeoutMs?: number },
  deps: RunScriptDeps,
): ReturnType<typeof runScriptWith> =>
  runScriptWith(
    command,
    "",
    { sandbox: { dangerouslyUnsandboxed: "spawn errors" }, ...opts },
    deps,
  );

test("a spawn with no exit status and no signal is refused naming its error, whichever spawner reported it", () => {
  const error = "spawnSync /bin/sh ENOENT";
  const deps: RunScriptDeps = {
    direct: () => ({
      status: null,
      signal: null,
      stdout: "",
      stderr: "",
      error,
    }),
    confiner: () => {
      throw new Error("an opt-out never probes the sandbox");
    },
  };
  assert.throws(
    () => direct("x", {}, deps),
    // Guards: testbud#743 — the refusal is in the assembly, not in one spawner.
    (e: unknown) => e instanceof Error && e.message.includes(error),
  );
});

test("your own command in a missing cwd is refused naming ENOENT, not exit 0", () => {
  // A missing command is exit 127 under the shell; a missing cwd is the spawn
  // that never starts, so it has no status and no signal.
  const cwd = join(mkdtempSync(join(tmpdir(), "testbud-runscript-")), "gone");
  assert.throws(
    () => direct("true", { cwd }, REAL_DEPS),
    // Guards: testbud#743 — `runOwnCommand` carries the spawn's error.
    (e: unknown) => e instanceof Error && e.message.includes("ENOENT"),
  );
});

test("output past the spawn's buffer stays a signalled run with exit 1, not a refusal", () => {
  const write = "process.stdout.write('x'.repeat(4 * 1024 * 1024))";
  const command = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(write)}`;
  const r = direct(command, { timeoutMs: 30_000 }, REAL_DEPS);
  // Guards: ENOBUFS comes with SIGTERM: the honest `signalled` it always was,
  // never thrown at the caller.
  assert.deepEqual(r.termination, { kind: "signalled", signal: "SIGTERM" });
  assert.equal(r.exitCode, 1);
});
