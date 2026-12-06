/**
 * Tests for `runScript` (src/run-script.ts) — the general program runner that
 * `runHook` specializes.
 *
 * Two properties matter here and nowhere else:
 *
 *  1. **Both streams come back.** The bug that motivated the split: a hand-rolled
 *     `execFileSync` runner returns stdout ALONE on success, so advisory output
 *     (which tools, including vigiles's own compiled-hook `notice()`, write to
 *     stderr) silently disappears and a healthy react hook reports as dead.
 *  2. **A script result has no decision.** A HOOK has a decision; a SCRIPT has
 *     effects. Carrying an always-meaningless `decision` field would teach the
 *     reader the field means nothing, so the type must not have one.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  runScript,
  runScriptWith,
  routeScriptRun,
  type ConfinerAvailability,
  type RunScriptDeps,
} from "./run-script.js";
import type { Confiner } from "./core/confine.js";
import { hostSandbox } from "./host/sandbox-availability.io.js";
import { runHook } from "./run-hook.js";
import { check, assertChecks } from "./check.js";

// The v50 throwing forms, as the checks that replaced them.
const assertNoWrite = (
  r: { readonly filesWritten?: readonly string[] },
  pattern: string | RegExp,
): void => {
  assertChecks(r, [check.writes({ none: [pattern] })]);
};

/** A temp dir holding one script file. */
function scriptDir(name: string, body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "vigiles-runscript-"));
  writeFileSync(join(dir, name), body);
  return dir;
}

test("runs a plain program and returns exit code plus BOTH streams", () => {
  const dir = scriptDir(
    "check.sh",
    'echo "scanning..."\necho "0 broken links" >&2\nexit 0\n',
  );
  const r = runScript("bash check.sh", { cwd: dir });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, "scanning...\n");
  // The load-bearing one: an execFileSync-shaped runner drops exactly this.
  assert.equal(r.stderr, "0 broken links\n");
});

test("a script result carries NO decision — a script has effects, not a verdict", () => {
  const dir = scriptDir("ok.sh", "exit 0\n");
  const r: object = runScript("bash ok.sh", { cwd: dir });
  // These belong to the hook layer. Their absence is the point of the split:
  // a field that is always meaningless is worse than no field.
  assert.equal("decision" in r, false, "no decision on a script result");
  assert.equal("blocked" in r, false, "no blocked on a script result");
  assert.equal("json" in r, false, "no parsed hook JSON on a script result");
});

test("a non-zero exit is a RESULT, not an exception, and keeps both streams", () => {
  const dir = scriptDir("fail.sh", 'echo "partial"\necho "boom" >&2\nexit 3\n');
  const r = runScript("bash fail.sh", { cwd: dir });
  assert.equal(r.exitCode, 3);
  assert.equal(r.stdout, "partial\n");
  assert.equal(r.stderr, "boom\n");
});

test("stdin is optional, and delivered when given", () => {
  const dir = scriptDir("cat.sh", "cat\n");
  // No stdin: the program sees an empty stream and does not hang.
  assert.equal(runScript("bash cat.sh", { cwd: dir }).stdout, "");
  // With stdin: delivered verbatim.
  const r = runScript("bash cat.sh", { cwd: dir, stdin: "hello payload" });
  assert.equal(r.stdout, "hello payload");
});

test("env and cwd reach the program", () => {
  const dir = scriptDir("env.sh", 'echo "$GREETING at $(basename "$PWD")"\n');
  const r = runScript("bash env.sh", { cwd: dir, env: { GREETING: "hi" } });
  assert.match(r.stdout, /^hi at vigiles-runscript-/);
});

test("an unconfined run leaves filesWritten UNDEFINED, and write assertions refuse it", () => {
  // The script really does write. Recording writes requires confinement, so an
  // unconfined run knows nothing — and must say so rather than report a clean
  // bill of health.
  const dir = scriptDir("w.sh", "echo hi > made-a-file.txt\n");
  const r = runScript("bash w.sh", { cwd: dir });
  assert.equal(r.exitCode, 0);
  assert.ok(existsSync(join(dir, "made-a-file.txt")), "it really wrote");
  assert.equal(r.filesWritten, undefined, "unconfined records nothing");
  assert.throws(() => {
    assertNoWrite(r, "made-a-file.txt");
  }, /never recorded/i);
});

test("egress defaults to an empty record rather than undefined", () => {
  const dir = scriptDir("ok.sh", "exit 0\n");
  assert.deepEqual([...runScript("bash ok.sh", { cwd: dir }).egress], []);
});

test("runHook is runScript plus the hook protocol — same effects, plus a decision", () => {
  // Source-compatibility: the hook layer still delivers the event as JSON on
  // stdin and still reports a decision, while inheriting the script fields.
  const dir = scriptDir(
    "hook.sh",
    // Echo back the event it was handed, and deny.
    'cat > event.json\necho "guard ran" >&2\nexit 2\n',
  );
  const r = runHook(
    "bash hook.sh",
    { hook_event_name: "PreToolUse", tool_name: "Bash" },
    { cwd: dir },
  );
  assert.equal(r.blocked, true, "exit 2 is a block");
  assert.equal(r.stderr, "guard ran\n", "script fields are inherited");
  const delivered: unknown = JSON.parse(
    readFileSync(join(dir, "event.json"), "utf-8"),
  );
  assert.deepEqual(delivered, {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
  });
});

// ---------------------------------------------------------------------------
// routeScriptRun — the ONE confinement decision (Codex round 2, P1).
//
// The pre-flight in `experimental_runPluginGuards` must know whether a run
// will be confined BEFORE it runs anything, because a confined run starts in a
// fresh empty directory with a cleared environment. It used to answer with its
// own copy of the mode expression, and the copy did not know `recordEgress`
// confines. These pin the decision itself, so a future option that selects
// confinement cannot be added in one reader and missed in the other.
// ---------------------------------------------------------------------------

const usable = (): ConfinerAvailability => ({ kind: "usable" });
const unusable = (): ConfinerAvailability => ({
  kind: "unusable",
  reason: "NO-SANDBOX",
});

test("recordEgress routes to CONFINEMENT — the term the second copy missed", () => {
  assert.deepEqual(routeScriptRun({ recordEgress: true }, usable), {
    kind: "confined",
    network: { kind: "record" },
  });
});

test("each option picks its route and its network", () => {
  assert.equal(routeScriptRun({}, usable).kind, "direct");
  assert.deepEqual(routeScriptRun({ trusted: false }, usable), {
    kind: "confined",
    network: { kind: "none" },
  });
  assert.deepEqual(routeScriptRun({ sandbox: "strict" }, usable), {
    kind: "confined",
    network: { kind: "none" },
  });
  // Guards: an allowlist confines even with sandbox: false — it cannot run unconfined.
  assert.deepEqual(
    routeScriptRun({ egress: { allow: ["x"] }, sandbox: false }, usable),
    { kind: "confined", network: { kind: "allow", hosts: ["x"] } },
  );
  // An explicit opt-out still wins over the recordEgress default…
  assert.equal(
    routeScriptRun({ recordEgress: true, sandbox: false }, usable).kind,
    "direct",
  );
});

test("an unavailable sandbox REFUSES with its own reason, never runs direct", () => {
  for (const opts of [
    { trusted: false },
    { recordEgress: true },
    { egress: { allow: ["x"] } },
    { sandbox: "auto" as const },
  ]) {
    const r = routeScriptRun(opts, unusable);
    // Guards: the refusal names why the sandbox is missing and both ways forward.
    assert.match(r.kind === "refuse" ? r.reason : r.kind, /NO-SANDBOX/);
    assert.match(r.kind === "refuse" ? r.reason : "", /sandbox: false/);
  }
});

test("a direct run never asks the sandbox", () => {
  // Guards: the probe launches the sandbox (~300 ms); a plain run must not pay it.
  let asked = 0;
  const counting = (): ConfinerAvailability => {
    asked += 1;
    return { kind: "usable" };
  };
  routeScriptRun({}, counting);
  routeScriptRun({ trusted: false, sandbox: false }, counting);
  assert.equal(asked, 0);
});

/** Fake deps: a direct spawner and a fake sandbox, counted. */
function fakeDeps(sandbox: "usable" | "unusable" | "never-launched"): {
  readonly deps: RunScriptDeps;
  readonly probes: () => number;
} {
  let probes = 0;
  const confiner: Confiner =
    sandbox === "unusable"
      ? { kind: "unusable", reason: "NO-SANDBOX" }
      : {
          kind: "usable",
          name: "fake",
          runSync: (req) =>
            sandbox === "never-launched"
              ? { launched: false, stderr: "srt: could not start" }
              : {
                  launched: true,
                  status: 0,
                  signal: null,
                  stdout: `confined:${req.network.kind}`,
                  stderr: "",
                  filesWritten: [],
                  createdDangerous: [],
                  timedOut: false,
                  egress: [
                    { host: "a", port: 443, ts: 1, allowed: true },
                    { host: "b", port: 443, ts: 2, allowed: false },
                  ],
                },
          run: () => Promise.reject(new Error("unused")),
        };
  const deps: RunScriptDeps = {
    direct: () => ({ status: 0, signal: null, stdout: "direct", stderr: "" }),
    confiner: () => {
      probes += 1;
      return confiner;
    },
  };
  return { deps, probes: () => probes };
}

test("runScriptWith runs an untrusted command in the sandbox", () => {
  const { deps } = fakeDeps("usable");
  const r = runScriptWith("x", "", { trusted: false }, deps);
  assert.equal(r.stdout, "confined:none");
  assert.deepEqual(r.filesWritten, []);
  assert.equal(r.egressDropped, undefined);
});

test("an allowlist run reports what the proxy refused as dropped", () => {
  const { deps } = fakeDeps("usable");
  const r = runScriptWith("x", "", { egress: { allow: ["a"] } }, deps);
  assert.equal(r.stdout, "confined:allow");
  // Guards: refused requests are counted, and named in `egress` with allowed: false.
  assert.deepEqual(r.egressDropped, { packets: 1, bytes: 0 });
  assert.deepEqual(
    r.egress.map((e) => [e.host, e.allowed]),
    [
      ["a", true],
      ["b", false],
    ],
  );
});

test("a trusted run never probes the sandbox", () => {
  const { deps, probes } = fakeDeps("usable");
  assert.equal(runScriptWith("x", "", {}, deps).stdout, "direct");
  assert.equal(probes(), 0);
});

test("an unusable sandbox refuses an untrusted run", () => {
  const { deps } = fakeDeps("unusable");
  assert.throws(
    () => runScriptWith("x", "", { trusted: false }, deps),
    /NO-SANDBOX/,
  );
});

test("a sandbox that never launches throws, never reads as the command's exit", () => {
  // Guards: srt's own exit 1 is not a hook that exited 1.
  const { deps } = fakeDeps("never-launched");
  assert.throws(
    () => runScriptWith("x", "", { trusted: false }, deps),
    /failed before the command ran: srt: could not start/,
  );
});

test("a sandbox that goes away between the route and the run throws its reason", () => {
  // `runScriptWith` asks the confiner once to route and again to run; the
  // second answer is the one the run gets.
  const usable = fakeDeps("usable").deps.confiner();
  const answers: readonly Confiner[] = [
    usable,
    { kind: "unusable", reason: "SANDBOX-GONE" },
  ];
  let asked = 0;
  const deps: RunScriptDeps = {
    direct: () => ({ status: 0, signal: null, stdout: "direct", stderr: "" }),
    confiner: () => answers[Math.min(asked++, 1)] ?? usable,
  };
  // Guards: a sandbox lost after routing never falls through to a direct run.
  assert.throws(
    () => runScriptWith("x", "", { trusted: false }, deps),
    /SANDBOX-GONE/,
  );
});

test.skipIf(hostSandbox().kind !== "usable")(
  "the real sandbox confines a run, records its writes and clears the env",
  () => {
    process.env.VIG_FAKE_SECRET = "leaked";
    try {
      const cwd = mkdtempSync(join(tmpdir(), "vigiles-srt-run-"));
      const r = runScript(
        'echo hi > a.txt; printf "[%s]" "$VIG_FAKE_SECRET"; exit 4',
        { trusted: false, cwd },
      );
      assert.equal(r.exitCode, 4);
      // Guards: a host secret never reaches the confined command.
      assert.equal(r.stdout, "[]");
      // Guards: a confined run records its writes, so write checks look at something.
      assert.deepEqual(r.filesWritten, ["a.txt"]);
    } finally {
      delete process.env.VIG_FAKE_SECRET;
    }
  },
);
