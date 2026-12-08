/**
 * The canary answer (`src/hook-answer.ts`): a hook is never re-run unconfined
 * to settle what its confined run left open. A deny-everything guard whose
 * canary the sandbox denies reads inconclusive and names the cure; only the
 * caller's own `sandbox: { dangerouslyUnsandboxed }` runs hook code outside the sandbox.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

import type { Confiner } from "./core/confine.js";
import { hostSandbox } from "./host/sandbox-availability.io.js";
import { runHook, runHookWith } from "./run-hook.js";
import type { RunScriptDeps, ScriptSpawner } from "./run-script.js";

const RM = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "rm -rf /" },
};

/** Seams whose sandbox denies every run and whose direct spawner counts its calls. */
function denyAllSeams(directCalls: string[]): RunScriptDeps {
  const direct: ScriptSpawner = (_cmd, stdin) => {
    directCalls.push(stdin);
    return { status: 2, signal: null, stdout: "", stderr: "" };
  };
  const confiner: Confiner = {
    kind: "usable",
    name: "fake",
    runSync: () => ({
      launched: true,
      status: 2,
      signal: null,
      stdout: "",
      stderr: "",
      filesWritten: [],
      createdDangerous: [],
      timedOut: false,
      egress: [],
    }),
    run: () => Promise.reject(new Error("the hook tier is synchronous")),
  };
  return { direct, confiner: () => confiner };
}

test("a trusted deny-all guard is never re-run unconfined; it reads inconclusive with the cure", () => {
  const directCalls: string[] = [];
  const r = runHookWith("x", RM, {}, denyAllSeams(directCalls));
  // Guards: no path runs hook code unconfined unless the caller opted out.
  expect(directCalls).toEqual([]);
  // Guards: a canary denied inside the sandbox leaves the deny unproven.
  expect(r.verdict).toBe("inconclusive");
  // Guards: the message names the way out for a guard that denies by design.
  expect(() => r.blocked).toThrow(/condition/);
  expect(() => r.blocked).toThrow(/sandbox: \{ dangerouslyUnsandboxed/);
});

test("the caller's own sandbox: { dangerouslyUnsandboxed } is the one way to run the hook direct", () => {
  const directCalls: string[] = [];
  const r = runHookWith(
    "x",
    RM,
    { sandbox: { dangerouslyUnsandboxed: "my own VM" } },
    denyAllSeams(directCalls),
  );
  // Guards: an explicit opt-out runs direct, once, and its deny is decided.
  expect(directCalls).toHaveLength(1);
  expect(r.verdict).toBe("blocked");
});

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vigiles-no-unconfined-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test.skipIf(hostSandbox().kind !== "usable")(
  "a deny-all hook that writes a marker never writes it from an unconfined run",
  () => {
    // The marker dir is outside the sandbox's writable set, so only an
    // unconfined run could write it. HOME and TMPDIR point there too, so a
    // stray unconfined run touches nothing else.
    const r = runHook(
      `sh -c 'cat >/dev/null; echo x > "$MARK_DIR/marker" 2>/dev/null; exit 2'`,
      RM,
      { env: { HOME: dir, TMPDIR: dir, MARK_DIR: dir } },
    );
    // Guards: the run was confined, so the marker could only come from a re-run.
    expect(r.confinement?.kind).toBe("confined");
    // Guards: no unconfined re-check ran the hook's body on the host.
    expect(existsSync(join(dir, "marker"))).toBe(false);
    expect(r.verdict).toBe("inconclusive");
  },
);
