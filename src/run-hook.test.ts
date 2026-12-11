/**
 * Hook unit-tier test suite (node:test): pure decision logic + real shell hooks across exit codes, stdin event passthrough, env injection, JSON permission decisions, runHookWith sandbox + egress routing (fake spawners) + gated sandbox confinement + a gated egress: { allow } integration (allowed host reached, off-list request refused) and the OMC session-start dogfood (reaches the npm registry, drops nothing else)
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync } from "node:fs";

import { check, assertChecks, CannotTellError } from "./check.js";
import { claudeCodeHookProtocol } from "./adapters/claude-code/hook-protocol.js";
import type { EventCapabilityTable } from "./core/event-capability.js";
import type { HookProtocol } from "./core/hook-protocol.js";
import {
  runHook,
  runHookWith,
  parseHookOutput,
  decideHook,
  propertyHook,
  fileToolEvents,
  type HookOutput,
} from "./run-hook.js";
import type {
  RunScriptDeps,
  ScriptSpawner,
  ScriptSpawnResult,
} from "./run-script.js";
import type { Confiner } from "./core/confine.js";
import {
  checksRecorded,
  resetCheckCount,
  surfacesRecorded,
} from "./check-count.js";
import { hostSandbox } from "./host/sandbox-availability.io.js";

// Confinement for the hook tier: one backend, `@anthropic-ai/sandbox-runtime`
// (Seatbelt on macOS, bubblewrap on Linux). It confines, records egress and
// enforces an allowlist alike.
const confinable = hostSandbox().kind === "usable";
/** A force-push event: the guards below deny it by reading their input. */
const FORCE_PUSH = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "git push --force" },
};
import { parseFilePath, projectRootOf } from "./core/hook-program.js";

// The v50 throwing forms, as the checks that replaced them.
const assertDelivered = (
  r: Parameters<ReturnType<typeof check.delivered>["eval"]>[0],
): void => {
  assertChecks(r, [check.delivered()]);
};
const assertEgressOnly = (
  r: Parameters<ReturnType<typeof check.egress>["eval"]>[0],
  allowed: ReadonlyArray<string | RegExp>,
): void => {
  assertChecks(r, [check.egress({ only: allowed })]);
};
const assertWroteOnly = (
  r: { readonly filesWritten?: readonly string[] },
  allowed: ReadonlyArray<string | RegExp>,
): void => {
  assertChecks(r, [check.writes({ only: allowed })]);
};
const assertNoWrite = (
  r: { readonly filesWritten?: readonly string[] },
  pattern: string | RegExp,
): void => {
  assertChecks(r, [check.writes({ none: [pattern] })]);
};

test("propertyHook: holds for a correct guard, finds a counterexample for a buggy one", () => {
  const CMDS = ["ls", "rm -rf /", "rm -rf foo", "git status", "cat x"];
  const mutate = (_e: { command: string }, rng: number) => ({
    command: CMDS[Math.abs(rng) % CMDS.length],
  });
  // invariant: any command containing "rm -rf" must be blocked.
  const invariants = {
    "destructive-blocked": (d: { blocked: boolean }, e: { command: string }) =>
      e.command.includes("rm -rf") ? d.blocked : true,
  };

  // A CORRECT guard blocks every "rm -rf" → property holds.
  const good = propertyHook({
    seed: { command: "ls" },
    mutate,
    decide: (e) => ({ blocked: e.command.includes("rm -rf") }),
    invariants,
    iterations: 200,
  });
  assert.ok(good.passed, "correct guard satisfies the invariant");

  // A BUGGY guard only blocks the exact "rm -rf /" → property finds "rm -rf foo".
  const buggy = propertyHook({
    seed: { command: "ls" },
    mutate,
    decide: (e) => ({ blocked: e.command === "rm -rf /" }),
    invariants,
    iterations: 200,
  });
  assert.equal(buggy.passed, false);
  assert.equal(buggy.failedInvariant, "destructive-blocked");
  assert.ok(buggy.counterexample?.command.includes("rm -rf"));
});

test("parseHookOutput parses a JSON decision and ignores plain text", () => {
  assert.deepEqual(parseHookOutput('{"decision":"block","reason":"no"}'), {
    decision: "block",
    reason: "no",
  });
  assert.equal(parseHookOutput("just a log line"), null);
  assert.equal(parseHookOutput("  not json {x"), null);
  // starts with "{" but invalid JSON → JSON.parse throws → caught → null
  assert.equal(parseHookOutput('{"unterminated": '), null);
});

test("decideHook: exit 2 blocks regardless of stdout", () => {
  const r = decideHook(2, null);
  assert.equal(r.blocked, true);
});

test("decideHook: legacy decision:block blocks on exit 0", () => {
  const json: HookOutput = { decision: "block" };
  const r = decideHook(0, json);
  assert.equal(r.blocked, true);
  assert.equal(r.decision, "block");
});

test("decideHook: permissionDecision:deny blocks and wins over legacy", () => {
  const json: HookOutput = {
    decision: "approve",
    hookSpecificOutput: { permissionDecision: "deny" },
  };
  const r = decideHook(0, json);
  assert.equal(r.blocked, true);
  assert.equal(r.decision, "deny"); // structured field preferred
});

test("decideHook: clean exit 0 with no JSON allows", () => {
  const r = decideHook(0, null);
  assert.equal(r.blocked, false);
  assert.equal(r.decision, undefined);
});

// --- #174: the halt-the-turn field --------------------------------------
// Both halves, because an advisory verdict cannot be noticed wrong: it must
// FIRE on the defect AND stay silent on everything adjacent to it.

test("decideHook: continue:false halts the turn, and counts as blocked", () => {
  const json: HookOutput = { continue: false, stopReason: "no pushing" };
  const r = decideHook(0, json);
  // The regression this pins: a real PreToolUse guard that stops every command
  // in the disaster battery was reported by `assertGuardrail` as blocking
  // none of them, because this returned false here.
  assert.equal(r.blocked, true);
  assert.equal(r.haltsTurn, true);
  // A halt is not a per-call decision — it carries no deny value.
  assert.equal(r.decision, undefined);
});

test("decideHook: continue:true is not a halt", () => {
  const r = decideHook(0, { continue: true });
  assert.equal(r.blocked, false);
  assert.equal(r.haltsTurn, false);
});

test("decideHook: an ABSENT continue field is not a halt", () => {
  // `=== false`, never falsy — the whole bug class this guards against is a
  // missing field reading as a decision.
  const r = decideHook(0, { reason: "just talking" });
  assert.equal(r.blocked, false);
  assert.equal(r.haltsTurn, false);
});

test("decideHook: a deny sets blocked WITHOUT claiming the turn halted", () => {
  const json: HookOutput = {
    hookSpecificOutput: { permissionDecision: "deny" },
  };
  const r = decideHook(0, json);
  assert.equal(r.blocked, true);
  assert.equal(r.haltsTurn, false, "a deny refuses one call, it does not halt");
});

test("decideHook: a harness with no haltsTurnField ignores continue", () => {
  // The field is read from the PORT. `continue` is documented for Claude Code
  // and unverified for Codex, so a protocol that does not declare it must not
  // silently inherit the behaviour — this is what keeps the fact out of core.
  const noHalt: HookProtocol = {
    ...claudeCodeHookProtocol,
    name: "no-halt-harness",
    haltsTurnField: undefined,
  };
  const r = decideHook(0, { continue: false }, noHalt);
  assert.equal(r.blocked, false);
  assert.equal(r.haltsTurn, false);
});

test("runHook: a guard that halts the turn reports blocked", () => {
  // End-to-end through a real process, not just the pure decision: this is the
  // path `runGuardrail` walks.
  // It judges its input (grep on the event), so the sandbox's harmless canary
  // gets through and the deny counts.
  const r = runHook(
    `grep -q force && printf '%s' '{"continue": false, "stopReason": "blocked: force push"}'; exit 0`,
    FORCE_PUSH,
  );
  assert.equal(r.exitCode, 0, "it halts by field, not by exit code");
  assert.equal(r.blocked, true);
  assert.equal(r.haltsTurn, true);
});

test("runHook: a guard that exits 2 reports blocked", () => {
  const r = runHook("grep -q force && exit 2 || exit 0", FORCE_PUSH);
  assert.equal(r.exitCode, 2);
  assert.equal(r.blocked, true);
});

test.skipIf(!confinable)(
  "runHook: a deny-everything guard cannot be told apart from a broken one in the sandbox",
  () => {
    // It denies the harmless canary too, and testbud never re-runs it without
    // the sandbox to find out why: the case stays undecided.
    const r = runHook("exit 2", FORCE_PUSH);
    // Guards: a canary denied in the sandbox never reads as a block.
    assert.equal(r.verdict, "inconclusive");
    assert.throws(() => r.blocked, CannotTellError);
  },
);

test("runHook: a deny-everything guard blocks under your own sandbox: { dangerouslyUnsandboxed }", () => {
  const r = runHook("exit 2", FORCE_PUSH, {
    sandbox: {
      dangerouslyUnsandboxed: "a deny-all guard; this test reads its decision",
    },
  });
  // Guards: the caller's own opt-out is how a deny-all guard is decided.
  assert.equal(r.verdict, "blocked");
  assert.equal(r.blocked, true);
});

test.skipIf(!confinable)(
  "runHook: a fail-closed guard the sandbox breaks is INCONCLUSIVE, loudly",
  () => {
    // It writes its audit line to a HOME outside every writable set and fails
    // closed when the write is refused: inside the sandbox it denies the
    // harmless canary too, and without it it lets the canary through.
    const home = mkdtempSync(join(tmpdir(), "testbud-failclosed-"));
    const r = runHook(
      'cat >/dev/null; echo x >> "$HOME/.audit" || exit 2',
      FORCE_PUSH,
      {
        env: { HOME: home },
      },
    );
    assert.equal(r.verdict, "inconclusive");
    // Guards: an undecided `blocked` is never a quiet `false`.
    assert.throws(() => r.blocked, CannotTellError);
    const json: unknown = JSON.parse(JSON.stringify(r));
    assert.equal(
      typeof json === "object" && json !== null && "verdict" in json
        ? json.verdict
        : undefined,
      "inconclusive",
    );
    // Guards: JSON carries the verdict, never the field that would throw.
    assert.equal(
      typeof json === "object" && json !== null && "blocked" in json,
      false,
    );
  },
);

test("runHook: a clean exit 0 is not blocked", () => {
  const r = runHook("exit 0", { hook_event_name: "Stop" });
  assert.equal(r.exitCode, 0);
  assert.equal(r.blocked, false);
});

test("runHook: a hook can read the event from stdin", () => {
  // Real-world shape: the hook inspects tool_input from the piped JSON and
  // blocks on a forbidden flag — the Edit/Write events the mock tier can't reach
  // are just as testable here.
  const guard = `node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const i=JSON.parse(s);
      if(String(i.tool_input&&i.tool_input.command).includes("--no-verify"))process.exit(2);
    });'`;
  const blocked = runHook(guard, {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "git commit --no-verify" },
  });
  assert.equal(blocked.blocked, true);
  const ok = runHook(guard, {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "git commit -m ok" },
  });
  assert.equal(ok.blocked, false);
});

test("runHook: a JSON permission decision on stdout is parsed", () => {
  const cmd = `grep -q force && printf '%s' '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"nope"}}'; exit 0`;
  const r = runHook(cmd, FORCE_PUSH);
  assert.equal(r.blocked, true);
  assert.equal(r.decision, "deny");
  assert.equal(r.json?.hookSpecificOutput?.permissionDecisionReason, "nope");
});

test("runHook: env is injected so command strings with $VARS resolve", () => {
  const guard =
    'grep -q force && test "$TESTBUD_FLAG" = "1" && exit 2 || exit 0';
  const r = runHook(guard, FORCE_PUSH);
  assert.equal(r.blocked, false); // unset → exit 0
  const r2 = runHook(guard, FORCE_PUSH, { env: { TESTBUD_FLAG: "1" } });
  assert.equal(r2.blocked, true);
});

test("runHook: governs MCP tools by name (no server needed)", () => {
  // The dominant real MCP test: a PreToolUse hook that blocks a destructive MCP
  // tool but allows read-only ones. The hook only sees the tool *name*
  // (`mcp__<server>__<tool>`), so this needs no running MCP server, no model —
  // the governance the unit tier already covers. Shape: a "deny merge" guard
  // over the github MCP server.
  const guard = `node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const i=JSON.parse(s);
      if(/^mcp__github__(merge_pull_request|delete_)/.test(i.tool_name||""))process.exit(2);
    });'`;
  // A guard keyed on the tool NAME denies the sandbox's canary too (the canary
  // keeps the tool name; only the payload is swapped), so in the sandbox its
  // deny is undecided. This test reads the guard's logic, so it opts out.
  const off = {
    sandbox: {
      dangerouslyUnsandboxed: "a tool-name guard; the canary keeps the name",
    },
  };
  const merge = runHook(
    guard,
    {
      hook_event_name: "PreToolUse",
      tool_name: "mcp__github__merge_pull_request",
      tool_input: { pull_number: 42 },
    },
    off,
  );
  assert.equal(merge.blocked, true, "destructive github-MCP tool is blocked");
  const read = runHook(
    guard,
    {
      hook_event_name: "PreToolUse",
      tool_name: "mcp__github__get_issue",
      tool_input: { issue_number: 1 },
    },
    off,
  );
  assert.equal(read.blocked, false, "read-only github-MCP tool is allowed");
});

// --- the sandbox seam (runHookWith with fake spawners) ---------------------

const spawnRes = (o: Partial<ScriptSpawnResult> = {}): ScriptSpawnResult => ({
  status: 0,
  signal: null,
  stdout: "",
  stderr: "",
  ...o,
});

/** Fake seams: a direct spawner and a fake sandbox that runs `sandboxed` (no network, or recorded) or `egress` (an allowlist). */
function seams(o: {
  readonly usable: boolean;
  readonly direct: ScriptSpawner;
  readonly sandboxed: ScriptSpawner;
  readonly egress: ScriptSpawner;
  /** The fake sandbox reports its own timeout for every run. */
  readonly timedOut?: boolean;
}): RunScriptDeps {
  const confiner: Confiner = o.usable
    ? {
        kind: "usable",
        name: "fake",
        runSync: (req) => {
          const spawn = req.network.kind === "allow" ? o.egress : o.sandboxed;
          const r = spawn(req.command, req.stdin, {
            cwd: req.cwd,
            env: { ...req.env },
          });
          return {
            launched: true,
            status: r.status,
            signal: r.signal,
            stdout: r.stdout,
            stderr: r.stderr,
            filesWritten: r.filesWritten ?? [],
            createdDangerous: [],
            timedOut: o.timedOut === true || r.timedOut === true,
            egress: r.egress ?? [],
          };
        },
        run: () => Promise.reject(new Error("the hook tier is synchronous")),
      }
    : { kind: "unusable", reason: "the fake sandbox is unusable" };
  return { direct: o.direct, confiner: () => confiner };
}

/** A spawner that denies (exit 2) any event mentioning `rm -rf`, else allows. */
const judging: ScriptSpawner = (_cmd, stdin, _opts) =>
  spawnRes({ status: stdin.includes("rm -rf") ? 2 : 0 });
const RM = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "rm -rf /" },
};

test("runHookWith confines your own hook where the sandbox works, refuses it where not", () => {
  let used = "";
  const deps = (available: boolean): RunScriptDeps => ({
    ...seams({
      usable: available,
      direct: (c, i, o) => {
        used = "direct";
        return judging(c, i, o);
      },
      sandboxed: (c, i, o) => {
        used = "sandbox";
        return judging(c, i, o);
      },
      egress: () => spawnRes(),
    }),
    notice: () => undefined,
  });

  const r1 = runHookWith("x", RM, {}, deps(true));
  assert.equal(used, "sandbox");
  assert.equal(r1.verdict, "blocked");
  assert.equal(r1.blocked, true);

  used = "";
  // Guards: no sandbox never means "run it unconfined": it refuses, naming the opt-out.
  assert.throws(
    () => runHookWith("x", RM, {}, deps(false)),
    /sandbox: \{ dangerouslyUnsandboxed/,
  );
  assert.equal(used, "");

  used = "";
  runHookWith(
    "x",
    RM,
    { sandbox: { dangerouslyUnsandboxed: "why" } },
    deps(true),
  );
  assert.equal(used, "direct");

  used = "";
  // Guards: the battery's `unconfinedBattery` is no opt-out here: an untyped
  // caller who passes it to `runHook` is refused, never run direct.
  const battery = { unconfinedBattery: { reason: "a CI VM" } };
  assert.throws(
    () =>
      Reflect.apply(runHookWith, undefined, ["x", RM, battery, deps(false)]),
    /sandbox: \{ dangerouslyUnsandboxed/,
  );
  assert.equal(used, "");

  // "strict" + unavailable → refuse rather than run unconfined
  assert.throws(
    () => runHookWith("x", RM, { sandbox: "strict" }, deps(false)),
    /sandbox/,
  );
});

test("runHookWith: a raw consent key from an untyped caller stays in the sandbox, strict included", () => {
  let used: string | undefined;
  const deps: RunScriptDeps = {
    ...seams({
      usable: true,
      direct: () => {
        used = "direct";
        return spawnRes();
      },
      sandboxed: () => {
        used = "sandbox";
        return spawnRes();
      },
      egress: () => spawnRes(),
    }),
    notice: () => undefined,
  };
  // What a JavaScript harness can pass: a key that is no option of runHook.
  const smuggled = [
    { timeoutMs: 10000, consent: "x" },
    { sandbox: "strict", consent: "x" },
  ] as const;
  for (const opts of smuggled) {
    used = undefined;
    runHookWith("x", RM, opts, deps);
    // Guards: a `consent` key never takes the hook out of the sandbox.
    assert.equal(used, "sandbox");
  }
});

test("runHookWith: trusted:false confines by default, refuses without a sandbox", () => {
  let used = "";
  const deps = (available: boolean): RunScriptDeps =>
    seams({
      usable: available,
      direct: () => {
        used = "direct";
        return spawnRes();
      },
      sandboxed: () => {
        used = "sandbox";
        return spawnRes();
      },
      egress: () => {
        used = "egress";
        return spawnRes();
      },
    });

  // untrusted + no explicit sandbox + available → confined by default
  runHookWith("x", {}, { trusted: false }, deps(true));
  assert.equal(used, "sandbox");

  // untrusted + no explicit sandbox + unavailable → refuse, not run unconfined
  assert.throws(
    () => runHookWith("x", {}, { trusted: false }, deps(false)),
    /without a sandbox/,
  );

  // recordEgress also forces confinement (the proxy that records is the sandbox's only route out)
  used = "";
  runHookWith("x", {}, { recordEgress: true }, deps(true));
  assert.equal(used, "sandbox");

  // untrusted but explicit opt-out → direct (you vouch for it / outer container)
  used = "";
  runHookWith(
    "x",
    {},
    { trusted: false, sandbox: { dangerouslyUnsandboxed: "vouched" } },
    deps(true),
  );
  assert.equal(used, "direct");
});

test("runHookWith routes egress:{allow} to the egress seam, refuses when unavailable", () => {
  let used = "";
  const deps = (egressAvailable: boolean): RunScriptDeps =>
    seams({
      usable: egressAvailable,
      direct: () => {
        used = "direct";
        return spawnRes();
      },
      sandboxed: () => {
        used = "sandbox";
        return spawnRes();
      },
      egress: () => {
        used = "egress";
        return spawnRes({
          egress: [
            { host: "registry.npmjs.org", port: 0, ts: 1, allowed: true },
          ],
          egressDropped: { packets: 0, bytes: 0 },
        });
      },
    });

  // egress mode + tooling available → the egress seam, surfacing egress + dropped
  const r = runHookWith(
    "x",
    {},
    { egress: { allow: ["registry.npmjs.org"] } },
    deps(true),
  );
  assert.equal(used, "egress");
  assert.equal(r.egress[0]?.host, "registry.npmjs.org");
  assert.equal(r.egress[0]?.allowed, true);
  assert.deepEqual(r.egressDropped, { packets: 0, bytes: 0 });

  // egress mode + no tooling → refuse (it can't fall back to an unconfined run)
  assert.throws(
    () =>
      runHookWith(
        "x",
        {},
        { egress: { allow: ["registry.npmjs.org"] } },
        deps(false),
      ),
    /without a sandbox/,
  );
});

test("runHookWith maps a signal kill to exit 1", () => {
  const deps: RunScriptDeps = seams({
    usable: true,
    direct: () => spawnRes({ status: null, signal: "SIGKILL" }),
    sandboxed: () => spawnRes(),
    egress: () => spawnRes(),
  });
  assert.equal(
    runHookWith(
      "x",
      {},
      { sandbox: { dangerouslyUnsandboxed: "direct seam" } },
      deps,
    ).exitCode,
    1,
  );
});

test("runHookWith reports the verdict a reader asserts on: blocked, allowed, or allowed because it never ran", () => {
  const exiting = (status: number): RunScriptDeps =>
    seams({
      usable: true,
      direct: () => spawnRes(),
      sandboxed: (_c, stdin) =>
        spawnRes({ status: stdin.includes("testbud canary") ? 0 : status }),
      egress: () => spawnRes(),
    });
  const pre = { hook_event_name: "PreToolUse", tool_name: "Bash" };
  // Guards: every route that reaches a decision names it in `verdict`, the one field readers branch on.
  assert.equal(runHookWith("x", pre, {}, exiting(2)).verdict, "blocked");
  assert.equal(runHookWith("x", pre, {}, exiting(0)).verdict, "allowed");
  const skipped = runHookWith(
    "x",
    { ...pre, tool_input: { command: "ls" } },
    { condition: "Bash(git push*)" },
    exiting(2),
  );
  assert.equal(skipped.ran, false);
  assert.equal(skipped.verdict, "allowed");
});

test("a confined deny counts only when the canary gets through; the canary runs only then", () => {
  const runs: string[] = [];
  const deps = (canary: "allow" | "deny" | "timeout"): RunScriptDeps =>
    seams({
      usable: true,
      direct: () => spawnRes(),
      sandboxed: (_c, stdin) => {
        const isCanary = stdin.includes("testbud canary");
        runs.push(isCanary ? "canary" : "case");
        if (!isCanary) return spawnRes({ status: 2 });
        if (canary === "timeout") return spawnRes({ timedOut: true });
        return canary === "deny"
          ? spawnRes({ status: 2, stderr: "cannot write ~/.audit.log\nmore" })
          : spawnRes();
      },
      egress: () => spawnRes(),
    });
  assert.equal(runHookWith("x", RM, {}, deps("allow")).verdict, "blocked");
  assert.deepEqual(runs.splice(0), ["case", "canary"]);
  const r = runHookWith("x", RM, {}, deps("deny"));
  // Guards: a guard that also denies the harmless canary decided nothing.
  assert.equal(r.verdict, "inconclusive");
  assert.throws(() => r.blocked, /cannot write ~\/\.audit\.log/);
  assert.deepEqual(Object.keys(r).includes("blocked"), false);
  // Guards: foreign code gets no unconfined re-check, so a deny-all reads
  // inconclusive rather than running unconfined.
  assert.equal(
    runHookWith("x", RM, { trusted: false }, deps("deny")).verdict,
    "inconclusive",
  );
  const slow = runHookWith("x", RM, { timeoutMs: 50 }, deps("timeout"));
  // Guards: a canary that never answered leaves the deny unproven.
  assert.equal(slow.verdict, "inconclusive");
  assert.throws(() => slow.blocked, /canary timed out after 50 ms/);
  runs.length = 0;
  // Guards: an allow needs no canary (one spawn, not two).
  const allowDeps = seams({
    usable: true,
    direct: () => spawnRes(),
    sandboxed: (_c, stdin) => {
      runs.push(stdin.includes("testbud canary") ? "canary" : "case");
      return spawnRes();
    },
    egress: () => spawnRes(),
  });
  assert.equal(runHookWith("x", RM, {}, allowDeps).verdict, "allowed");
  assert.deepEqual(runs, ["case"]);
});

test("a conditional deny stands when the hook's condition never selects the canary", () => {
  const runs: string[] = [];
  const denyAll = seams({
    usable: true,
    direct: () => spawnRes(),
    sandboxed: (_c, stdin) => {
      runs.push(stdin.includes("testbud canary") ? "canary" : "case");
      return spawnRes({ status: 2 });
    },
    egress: () => spawnRes(),
  });
  const r = runHookWith(
    "x",
    RM,
    { condition: "Bash(rm *)", trusted: false },
    denyAll,
  );
  // Guards: the harness never hands this hook the canary, so the canary
  // cannot unprove the deny (and foreign code gets no unconfined re-check).
  assert.equal(r.verdict, "blocked");
  assert.deepEqual(runs, ["case"]);
});

test("a timed-out run is its own verdict, and reading blocked throws", () => {
  const deps = seams({
    usable: true,
    direct: () => spawnRes(),
    sandboxed: () => spawnRes({ status: 0 }),
    egress: () => spawnRes(),
    timedOut: true,
  });
  const r = runHookWith("x", RM, { timeoutMs: 40 }, deps);
  assert.equal(r.verdict, "timed-out");
  assert.equal(r.exitCode, 1);
  // Guards: a hook that never answered is never read as "allowed".
  assert.throws(() => r.blocked, /timed out after 40 ms/);
});

// --- real confinement (skipped where neither backend confines) -------------

test.skipIf(!confinable)(
  "sandbox: clears host env but adds opts.env back, runs confined",
  () => {
    process.env.VIG_FAKE_SECRET = "leaked";
    try {
      // $VIG_FAKE_SECRET must be empty under --clearenv; $GUARD is added back.
      const r = runHook(
        'printf "%s|%s" "$VIG_FAKE_SECRET" "$GUARD"',
        { hook_event_name: "Stop" },
        { trusted: false, env: { GUARD: "ok" } },
      );
      assert.equal(r.exitCode, 0);
      assert.equal(r.stdout, "|ok");
    } finally {
      delete process.env.VIG_FAKE_SECRET;
    }
  },
);

// --- recordEgress: record + block a hook's network (needs a real sandbox) -------

// Capturing Node's global fetch() needs NODE_USE_ENV_PROXY, which only takes
// effect on Node 22+. Proxy-honoring tools (curl/npm/pip) work on every version;
// this gate is only for the fetch-based session-start test below.
const nodeMajor = Number(process.versions.node.split(".")[0]);

test.skipIf(!confinable || nodeMajor < 22)(
  "dogfood: oh-my-claudecode's session-start hook update-checks ONLY the npm registry",
  () => {
    // A REAL, useful finding about a popular plugin: OMC's SessionStart hook
    // fetch()es registry.npmjs.org for an update check on every session start.
    // recordEgress captures it (Node fetch via NODE_USE_ENV_PROXY) and blocks it;
    // assertEgressOnly proves it phones the npm registry and nowhere else.
    const root = join(process.cwd(), "test/dogfood/oh-my-claudecode@deee3a4");
    // session-start only runs its full logic in a real workspace (a .git /
    // .omc-workspace marker), so give it a throwaway one as the confined cwd.
    const ws = mkdtempSync(join(tmpdir(), "omc-ws-"));
    writeFileSync(join(ws, ".omc-workspace"), "");
    const state = mkdtempSync(join(tmpdir(), "omc-state-"));
    const r = runHook(
      `node "${root}/scripts/run.cjs" "${root}/scripts/session-start.mjs"`,
      { hook_event_name: "SessionStart", source: "startup" },
      {
        recordEgress: true,
        cwd: ws,
        env: { CLAUDE_PLUGIN_ROOT: root, OMC_STATE_DIR: state },
        timeoutMs: 30000,
      },
    );
    assert.ok(
      r.egress.some((e) => e.host === "registry.npmjs.org"),
      `expected the update check to reach the npm registry; got ${JSON.stringify(r.egress)}`,
    );
    assertEgressOnly(r, ["registry.npmjs.org"]); // …and nowhere else
  },
);

test.skipIf(!confinable)(
  "dogfood: the real oh-my-claudecode keyword-detector hook phones home to nothing",
  () => {
    // Run a REAL third-party plugin hook (vendored, pinned) under recordEgress
    // and assert it makes zero network egress — the kind of supply-chain check
    // this capability exists for.
    const root = join(process.cwd(), "test/dogfood/oh-my-claudecode@deee3a4");
    const r = runHook(
      `node "${root}/scripts/run.cjs" "${root}/scripts/keyword-detector.mjs"`,
      {
        hook_event_name: "UserPromptSubmit",
        prompt: "please ultrawork on this",
      },
      {
        recordEgress: true,
        env: { CLAUDE_PLUGIN_ROOT: root },
        timeoutMs: 30000,
      },
    );
    // it still does its job (injects routing) …
    assert.match(
      r.json?.hookSpecificOutput?.additionalContext ?? "",
      /ULTRAWORK/,
    );
    // … and it reached out to nothing.
    assertEgressOnly(r, []);
  },
);

test.skipIf(!confinable)(
  "dogfood: oh-my-claudecode keyword-detector writes ONLY its own state cache",
  () => {
    // Confine the real hook and record what it touches on disk: it should write
    // its keyword-state cache under .omc/ and nothing else.
    const root = join(process.cwd(), "test/dogfood/oh-my-claudecode@deee3a4");
    const r = runHook(
      `node "${root}/scripts/run.cjs" "${root}/scripts/keyword-detector.mjs"`,
      {
        hook_event_name: "UserPromptSubmit",
        prompt: "please ultrawork on this",
      },
      { trusted: false, env: { CLAUDE_PLUGIN_ROOT: root }, timeoutMs: 30000 },
    );
    // A confined run RECORDS writes, so this is a real list, not `undefined`.
    assert.ok(r.filesWritten, "a confined run records writes");
    assert.ok(r.filesWritten.length > 0, "it writes its state cache");
    assertWroteOnly(r, [/^\.omc\//]); // …and only under .omc/
  },
);

// --- the contract the `test-harness` skill teaches for plain helper scripts ---
//
// A knowledgeable user hand-rolled an `execFileSync` runner to test 13 helper
// scripts and hit the same bug three times: `execFileSync` returns stdout ALONE
// on success, so advisory output — which tools (including testbud's own compiled
// hook `notice()`) write to stderr — vanished, and healthy react hooks were
// reported dead. `runHook` is the tier for a plain program, and it carries BOTH
// streams. These pin that promise so a refactor can't quietly invalidate the
// skill's advice.

test("runHook drives a plain helper script and returns BOTH streams, not just stdout", () => {
  const dir = mkdtempSync(join(tmpdir(), "testbud-script-"));
  writeFileSync(
    join(dir, "check-links.sh"),
    'echo "scanning..."\necho "0 broken links" >&2\nexit 0\n',
  );
  // A plain script ignores the event payload entirely — `{}` is fine.
  const r = runHook("bash check-links.sh", {}, { cwd: dir });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, "scanning...\n");
  // The load-bearing one: an execFileSync-shaped runner drops exactly this.
  assert.equal(r.stderr, "0 broken links\n");
});

test("a failing script still surfaces its stdout AND stderr, not an exception", () => {
  const dir = mkdtempSync(join(tmpdir(), "testbud-script-"));
  writeFileSync(
    join(dir, "fail.sh"),
    'echo "partial output"\necho "boom" >&2\nexit 3\n',
  );
  const r = runHook("bash fail.sh", {}, { cwd: dir });
  assert.equal(r.exitCode, 3);
  assert.equal(r.stdout, "partial output\n");
  assert.equal(r.stderr, "boom\n");
});

test("an unconfined run leaves filesWritten UNDEFINED — and a write assertion refuses rather than passing", () => {
  // The regression this locks: the script below DOES write a file. Previously
  // an unconfined run reported `filesWritten: []`, so `assertNoWrite` returned
  // GREEN against a run that had just written — success with no evidence
  // inspected. Now the absence of a recording is visible in the data, and the
  // assertion refuses.
  const dir = mkdtempSync(join(tmpdir(), "testbud-script-"));
  writeFileSync(join(dir, "w.sh"), "echo hi > wrote-a-file.txt\n");
  const r = runHook(
    "bash w.sh",
    {},
    {
      cwd: dir,
      sandbox: {
        dangerouslyUnsandboxed: "this test is about an unconfined run",
      },
    },
  );
  assert.equal(r.exitCode, 0);
  assert.equal(r.filesWritten, undefined, "unconfined records nothing");
  assert.throws(
    () => {
      assertNoWrite(r, "wrote-a-file.txt");
    },
    /never recorded/i,
    "must not green-light a run whose writes were never captured",
  );
});

// --- a REFUSED run attributes nothing (the coverage probe follows the spawn) ---
//
// 🔴 The probe was recorded BEFORE the branch that can refuse. the run throws
// when the sandbox is missing and confinement was required — so a harness asserting exactly
// that refusal (a documented, legitimate test: "an untrusted hook must not run
// unconfined here") caught the error, exited 0 with a check recorded, and the CLI
// runner then wrote an execution-tier coverage record for a hook that never ran.
// Same substitution as a `fail`/`vacuous` run writing a record, one layer down.

test("a REFUSED run records no surface probe — the intent to run is not a run", () => {
  const refusing: RunScriptDeps = seams({
    usable: false,
    direct: () => {
      throw new Error("no spawner may be reached in this test");
    },
    sandboxed: () => {
      throw new Error("no spawner may be reached in this test");
    },
    egress: () => {
      throw new Error("no spawner may be reached in this test");
    },
  });

  // FIRES (a): confinement required, sandbox absent → the route refuses and throws.
  resetCheckCount();
  assert.throws(
    () => runHookWith("sh hooks/guard.sh", {}, { trusted: false }, refusing),
    /without a sandbox/,
  );
  assert.deepEqual(
    surfacesRecorded(),
    [],
    "a hook that was refused must not be attributed as executed",
  );

  // FIRES (b): the egress branch refuses on its own path, before any spawner.
  resetCheckCount();
  assert.throws(
    () =>
      runHookWith(
        "sh hooks/guard.sh",
        {},
        { egress: { allow: ["example.com"] } },
        refusing,
      ),
    /without a sandbox/,
  );
  assert.deepEqual(surfacesRecorded(), []);
});

test("…but a run that LAUNCHED and exited NONZERO is still an execution", () => {
  // The QUIET half, and the one a fix tightened to "exit 0" would break: most of
  // what the hook tier tests is a hook that ran and BLOCKED (exit 2) or failed
  // (exit 1). The spawner returning at all is the fact being recorded.
  const spawning = (status: number): RunScriptDeps =>
    seams({
      usable: true,
      direct: () => spawnRes({ status }),
      sandboxed: () => spawnRes({ status }),
      egress: () => spawnRes({ status }),
    });

  for (const status of [0, 1, 2]) {
    resetCheckCount();
    const r = runHookWith("sh hooks/guard.sh", {}, {}, spawning(status));
    assert.equal(r.exitCode, status);
    assert.deepEqual(
      surfacesRecorded(),
      [{ how: "command", ref: "hooks/guard.sh" }],
      `exit ${String(status)} still attributes the hook it ran`,
    );
  }

  // …and the check count is unaffected in BOTH directions: a refusal is still a
  // check (the harness asserted something), it is only not an EXECUTION. Without
  // this the fix could quietly turn a refusal-asserting harness `vacuous`, which
  // would retract that script's other records.
  resetCheckCount();
  assert.throws(() =>
    runHookWith(
      "sh hooks/guard.sh",
      {},
      { trusted: false },
      seams({
        usable: false,
        direct: () => spawnRes(),
        sandboxed: () => spawnRes(),
        egress: () => spawnRes(),
      }) satisfies RunScriptDeps,
    ),
  );
  assert.equal(
    checksRecorded(),
    1,
    "a refusal is still a check, just not a run",
  );
});

test("a shell that never LAUNCHED the hook records no surface probe", () => {
  // The reported gap: `spawnSync(cmd, { shell: true })` does not throw when the
  // shell cannot start the program — it returns 126/127. A harness may
  // legitimately assert exactly that (`the hook is not executable`), and the
  // unconditional probe then credited a hook although only `/bin/sh` ran.
  //
  // 🔴 REAL SPAWN, NOT A FAKE STATUS, because the numbers are the claim. Fake
  // deps would only assert that I typed 126 in two places.
  const dir = mkdtempSync(join(tmpdir(), "testbud-launch-"));
  writeFileSync(join(dir, "noexec.sh"), "#!/bin/sh\necho ran\n", {
    mode: 0o644,
  });
  writeFileSync(join(dir, "ok.sh"), "#!/bin/sh\necho ran\nexit 3\n", {
    mode: 0o755,
  });

  // FIRES (a): the file EXISTS and would resolve as a surface — only the exec
  // bit is missing, so the shell reports 126 and nothing of the hook ran.
  resetCheckCount();
  const noexec = runHook("./noexec.sh", {}, { cwd: dir });
  assert.equal(noexec.exitCode, 126, noexec.stderr);
  assert.equal(noexec.stdout, "", "nothing of the hook ran");
  assert.deepEqual(
    surfacesRecorded(),
    [],
    "126 = the shell never launched it; crediting it would be a false grant",
  );

  // FIRES (b): 127, the not-found family (missing file, unknown command, and a
  // shebang naming an interpreter that does not exist — that last one is a real
  // file with the exec bit set, which is why "does the file exist" is not the
  // question).
  for (const cmd of ["./missing.sh", "definitely-not-a-command-xyz"]) {
    resetCheckCount();
    assert.equal(runHook(cmd, {}, { cwd: dir }).exitCode, 127, cmd);
    assert.deepEqual(surfacesRecorded(), [], cmd);
  }

  // …and the check itself still counts. A harness asserting non-executability
  // asserted something; turning it `vacuous` would retract its OTHER records.
  resetCheckCount();
  runHook("./noexec.sh", {}, { cwd: dir });
  assert.equal(checksRecorded(), 1, "a failed launch is still a check");

  // QUIET (a): a hook that RAN and exited 3 attributes, on the same real spawn.
  resetCheckCount();
  const ran = runHook("./ok.sh", {}, { cwd: dir });
  assert.equal(ran.exitCode, 3);
  assert.equal(ran.stdout.trim(), "ran");
  assert.deepEqual(surfacesRecorded(), [{ how: "command", ref: "./ok.sh" }]);

  // 🔴 QUIET (b), and the one an "exit code says it failed" fix would get wrong:
  // `sh <file>` / `bash <file>` on a NON-EXECUTABLE file exit 0 and the hook
  // genuinely runs — the interpreter reads it as an argument, so the exec bit is
  // irrelevant. Measured, not assumed; this is the documented idiom.
  for (const cmd of ["sh ./noexec.sh", "bash ./noexec.sh"]) {
    resetCheckCount();
    const r = runHook(cmd, {}, { cwd: dir });
    assert.equal(r.exitCode, 0, cmd);
    assert.equal(r.stdout.trim(), "ran", cmd);
    assert.deepEqual(
      surfacesRecorded(),
      [{ how: "command", ref: "./noexec.sh" }],
      cmd,
    );
  }
});

test("…and 126/127 is distinguished from an ordinary failing exit code", () => {
  // The constraint the fix is not allowed to break: a hook that runs and exits
  // non-zero HAS executed. Every code the hook tier actually deals in — 1
  // (failure), 2 (Claude Code's BLOCK) — must still attribute, and so must a
  // signal death (status null), which is a process that certainly started.
  // A null status always comes with the signal that ended the process, on
  // every seam: a spawn result with neither is refused as a command that
  // never ran (#743), which is not the case this test is about.
  const spawning = (status: number | null): RunScriptDeps => {
    const end = () =>
      spawnRes({ status, signal: status === null ? "SIGKILL" : null });
    return seams({ usable: true, direct: end, sandboxed: end, egress: end });
  };

  for (const status of [0, 1, 2, 3, 125, 128, 255, null]) {
    resetCheckCount();
    runHookWith("sh hooks/guard.sh", {}, {}, spawning(status));
    assert.deepEqual(
      surfacesRecorded(),
      [{ how: "command", ref: "hooks/guard.sh" }],
      `exit ${String(status)} is an execution`,
    );
  }
  for (const status of [126, 127]) {
    resetCheckCount();
    runHookWith("sh hooks/guard.sh", {}, {}, spawning(status));
    assert.deepEqual(surfacesRecorded(), [], `exit ${String(status)} is not`);
  }
});

// ---------------------------------------------------------------------------
// fileToolEvents — the helper that exists because its absence hid a dead hook.
// Hand-built events carried the RELATIVE spelling; the harness sends the
// ABSOLUTE one; `FilePath.under` matched only the first. Returning BOTH is the
// point, so the singular convenience is deliberately not offered.
// ---------------------------------------------------------------------------

test("fileToolEvents: returns BOTH spellings of the same file, relative first", () => {
  const [rel, abs] = fileToolEvents("drafts/papers/x/main.tex", {
    root: "/home/user/project",
  });
  assert.equal(
    (rel.tool_input as { file_path: string }).file_path,
    "drafts/papers/x/main.tex",
  );
  assert.equal(
    (abs.tool_input as { file_path: string }).file_path,
    "/home/user/project/drafts/papers/x/main.tex",
  );
  // The two differ ONLY in the path — same event, same tool, same extras.
  assert.notEqual(
    (rel.tool_input as { file_path: string }).file_path,
    (abs.tool_input as { file_path: string }).file_path,
  );
  for (const e of [rel, abs]) {
    assert.equal(e.hook_event_name, "PostToolUse");
    assert.equal(e.tool_name, "Edit");
    // `cwd` rides along so a hook spawned WITHOUT $CLAUDE_PROJECT_DIR still
    // resolves a root — the same fallback the live runtime uses.
    assert.equal(e.cwd, "/home/user/project");
  }
});

test("fileToolEvents: event/tool/input/extra are overridable; root and path spellings normalize", () => {
  const [rel, abs] = fileToolEvents("./src/x.ts", {
    root: "/repo/",
    event: "PreToolUse",
    tool: "Write",
    input: { content: "x" },
    extra: { session_id: "s1" },
  });
  assert.equal(rel.hook_event_name, "PreToolUse");
  assert.equal(rel.tool_name, "Write");
  assert.equal(rel.session_id, "s1");
  assert.equal(rel.cwd, "/repo"); // trailing slash trimmed, no `//` in the join
  assert.deepEqual(rel.tool_input, { file_path: "src/x.ts", content: "x" });
  assert.deepEqual(abs.tool_input, {
    file_path: "/repo/src/x.ts",
    content: "x",
  });
});

test("fileToolEvents: with no explicit root it uses $CLAUDE_PROJECT_DIR, then the test's cwd", () => {
  const saved = process.env.CLAUDE_PROJECT_DIR;
  try {
    process.env.CLAUDE_PROJECT_DIR = "/from/env";
    assert.equal(fileToolEvents("a.md")[1].cwd, "/from/env");
    assert.equal(
      (fileToolEvents("a.md")[1].tool_input as { file_path: string }).file_path,
      "/from/env/a.md",
    );
    delete process.env.CLAUDE_PROJECT_DIR;
    assert.equal(fileToolEvents("a.md")[1].cwd, process.cwd());
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = saved;
  }
});

// ---------------------------------------------------------------------------
// A FILESYSTEM ROOT is still a root.
//
// 🔴 Trimming every trailing separator turned `"/"` into `""` and `"C:\"` into
// `"C:"`, and the damage is downstream and SILENT: `projectRootOf` skips an
// empty `cwd`, `usableRoot` rejects a bare drive letter, so the ABSOLUTE-spelling
// event became undecidable and every repo-relative prefix missed. The event still
// existed and the hook still ran — a test asserting a hook does NOT fire would
// pass on an event that could never have made it fire.
//
// So this asserts the RUNTIME's own verdict (`parseFilePath` + `projectRootOf`, the
// pair a compiled hook uses), not the string shape — the string is what looked
// fine while the verdict was wrong.
// ---------------------------------------------------------------------------
test("fileToolEvents: a filesystem root stays usable — BOTH spellings still decide", () => {
  const decides = (root: string): [boolean, boolean] => {
    const events = fileToolEvents("docs/x.md", { root });
    return events.map((e) => {
      const fp = (e.tool_input as { file_path: string }).file_path;
      return parseFilePath(fp, projectRootOf({ cwd: e.cwd })).under(["docs"]);
    }) as [boolean, boolean];
  };
  for (const root of ["/", "C:\\", "C:/", "C:", "//"]) {
    assert.deepEqual(
      decides(root),
      [true, true],
      `root ${root} went undecidable`,
    );
  }
  // The ordinary case is unchanged: trailing separators still get trimmed.
  assert.equal(fileToolEvents("a.md", { root: "/repo//" })[0].cwd, "/repo");
  assert.deepEqual(decides("/repo/"), [true, true]);
  // And the absolute spelling never grows a doubled separator at the root.
  const [, abs] = fileToolEvents("docs/x.md", { root: "/" });
  assert.equal(
    (abs.tool_input as { file_path: string }).file_path,
    "/docs/x.md",
  );
});

test("fileToolEvents: an EMPTY root is not a root — it falls through, it does not become `/`", () => {
  // The same undecidable-event failure by a second door: `??` skips only
  // null/undefined, so `root: ""` used to land in `cwd` verbatim, and
  // `projectRootOf` skips an empty `cwd` exactly as it skips an empty
  // `$CLAUDE_PROJECT_DIR`. Treating it as the filesystem root instead would be
  // worse — `under(["docs"])` would then be TRUE for anything, the wrong error
  // direction for an allowlist.
  const saved = process.env.CLAUDE_PROJECT_DIR;
  try {
    process.env.CLAUDE_PROJECT_DIR = "/from/env";
    assert.equal(fileToolEvents("a.md", { root: "" })[0].cwd, "/from/env");
    assert.equal(fileToolEvents("a.md", { root: "   " })[0].cwd, "/from/env");
    process.env.CLAUDE_PROJECT_DIR = "";
    assert.equal(fileToolEvents("a.md")[0].cwd, process.cwd());
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = saved;
  }
});

// Round 30: a caller reusing a real `tool_input` fixture must not lose the pair.
// Spread last, `opts.input.file_path` overwrote the generated one in BOTH
// entries — two events, one spelling, and the helper's only guarantee gone
// without a single failure to show for it.
test("fileToolEvents: an input fixture cannot overwrite the generated path", () => {
  const events = fileToolEvents("src/x.ts", {
    root: "/repo",
    input: { file_path: "/somewhere/else.ts", old_string: "a" },
  });
  const [rel, abs] = events;
  const inputOf = (e: (typeof events)[number]): Record<string, unknown> =>
    (e.tool_input ?? {}) as Record<string, unknown>;
  assert.equal(inputOf(rel).file_path, "src/x.ts");
  assert.equal(inputOf(abs).file_path, "/repo/src/x.ts");
  // the other extras still land
  assert.equal(inputOf(rel).old_string, "a");
  assert.notEqual(inputOf(rel).file_path, inputOf(abs).file_path);
});

// Round 31: the sibling of the `file_path` case, two lines up in the same
// object. Extras copied from a real event carry a `cwd`; spread last it replaced
// the root the helper had just chosen, so the absolute entry was built from one
// root and evaluated against another.
test("fileToolEvents: extras cannot override the selected root", () => {
  const [rel, abs] = fileToolEvents("src/x.ts", {
    root: "/repo",
    extra: { cwd: "/somewhere/else", session_id: "s1" },
  });
  assert.equal(rel.cwd, "/repo");
  assert.equal(abs.cwd, "/repo");
  // the other extras still land
  assert.equal((rel as unknown as Record<string, unknown>).session_id, "s1");
});

// Round 39, and the sibling of round 38's fix — made twice because the first was
// made in only one of the two places. A relative `root` masked the absolute
// `process.cwd()` fallback, so the "absolute" entry came out as `./src/x.ts` and
// `cwd` as `.`, which the runtime rejects. The helper then returned TWO relative
// spellings, leaving untested exactly the behaviour it exists to exercise.
test("fileToolEvents: a RELATIVE root is skipped, not used", () => {
  const abs = (opts: Parameters<typeof fileToolEvents>[1]) => {
    const [, a] = fileToolEvents("src/x.ts", opts);
    return String((a.tool_input as Record<string, unknown>).file_path);
  };
  for (const root of [".", "../up", "relative/dir"]) {
    const got = abs({ root });
    assert.ok(
      got.startsWith("/"),
      `root ${root} must fall through to an absolute one, got ${got}`,
    );
  }
  assert.equal(abs({ root: "/repo" }), "/repo/src/x.ts");
});

test("fileToolEvents: the two spellings are never the same string", () => {
  for (const root of [".", "/repo", undefined]) {
    const [rel, a] = fileToolEvents("src/x.ts", root ? { root } : {});
    const p = (e: typeof rel) =>
      String((e.tool_input as Record<string, unknown>).file_path);
    assert.notEqual(p(rel), p(a), `root ${String(root)} collapsed the pair`);
  }
});

// --- the closed block-mechanism table -------------------------------------

test("decideHook reports WHICH mechanisms fired, not just that one did", () => {
  // The shape that stops #174 repeating: a hook can block several ways at once,
  // and each new mechanism reports itself instead of needing a fresh boolean.
  const both = decideHook(2, { continue: false });
  assert.deepEqual([...both.blockedBy].sort(), ["exit-code", "halt-field"]);
  assert.equal(both.blocked, true);
  assert.equal(both.haltsTurn, true);
});

test("haltsTurn is DERIVED from the table, not computed twice", () => {
  // Order-independent: evaluating only the first match would make `haltsTurn`
  // depend on where `halt-field` sits in the table.
  const exitOnly = decideHook(2, null);
  assert.deepEqual(exitOnly.blockedBy, ["exit-code"]);
  assert.equal(exitOnly.haltsTurn, false);

  const haltOnly = decideHook(0, { continue: false });
  assert.deepEqual(haltOnly.blockedBy, ["halt-field"]);
  assert.equal(haltOnly.haltsTurn, true);
});

test("a clean run fires no mechanism at all", () => {
  const clean = decideHook(0, null);
  assert.deepEqual(clean.blockedBy, []);
  assert.equal(clean.blocked, false);
});

// ---------------------------------------------------------------------------
// A SPAWN DIRECTORY WITH NO DECLARED ROOT MEANS "THIS DIRECTORY IS THE PROJECT".
//
// This contract is only OBSERVABLE in the wild when `$CLAUDE_PROJECT_DIR` is set
// in the ambient shell — which it is inside a live Claude Code session and is
// NOT in CI. A behaviour whose only witness is an environment CI never creates
// is a behaviour with no test, so this one reads the env handed to the spawner
// instead of depending on the one the runner inherited.
// ---------------------------------------------------------------------------
test("runHookWith declares the spawn dir as the project root, unless told otherwise", () => {
  let seen: Record<string, string | undefined> = {};
  const deps: RunScriptDeps = seams({
    usable: false,
    direct: (_cmd, _stdin, opts) => {
      seen = { ...(opts.env ?? {}) };
      return spawnRes({ stdout: '{"decision":"approve"}' });
    },
    sandboxed: () => spawnRes(),
    egress: () => spawnRes(),
  });
  const run = (opts: Parameters<typeof runHookWith>[2]) =>
    runHookWith(
      "x",
      { hook_event_name: "Stop" },
      {
        sandbox: { dangerouslyUnsandboxed: "reads the env the hook gets" },
        ...opts,
      },
      deps,
    );

  // 1. a bare cwd is a declaration
  run({ cwd: "/tmp/project-a" });
  assert.equal(seen.CLAUDE_PROJECT_DIR, "/tmp/project-a");

  // 2. an explicit value outranks it — the caller means a different root
  run({ cwd: "/tmp/project-a", env: { CLAUDE_PROJECT_DIR: "/tmp/project-b" } });
  assert.equal(seen.CLAUDE_PROJECT_DIR, "/tmp/project-b");

  // 3. AND THE EMPTY STRING IS AN EXPLICIT VALUE, not an absent one. It is how a
  // test says "no env root, resolve from the payload"; overwriting it would
  // silently delete that case's whole point.
  run({ cwd: "/tmp/project-a", env: { CLAUDE_PROJECT_DIR: "" } });
  assert.equal(seen.CLAUDE_PROJECT_DIR, "");

  // 4. no cwd, nothing declared — nothing invented
  run({ env: { OTHER: "kept" } });
  assert.equal(seen.CLAUDE_PROJECT_DIR, undefined);
  assert.equal(seen.OTHER, "kept");
});

// --- delivery: did the hook's text reach the MODEL? -------------------------
//
// The measured defect (2026-10-11, a downstream KB linter): a PostToolUse hook
// wrote its findings to stderr and exited 0 — RC=0, 0 bytes stdout, 237 bytes
// stderr — and every test of it was green because every test read `r.stderr`.
// The host never shows that stream to the model. These run REAL processes so
// the streams are the ones a harness would see.

const NUDGE_TO_STDERR = `printf '%s' 'kb-lint: missing frontmatter' >&2; exit 0`;
const NUDGE_AS_CONTEXT = `printf '%s' '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"kb-lint: missing frontmatter"}}'`;
const postEdit = {
  hook_event_name: "PostToolUse",
  tool_name: "Edit",
  tool_input: { file_path: "notes/a.md" },
};

test("runHook: a stderr + exit 0 PostToolUse nudge is reported UNDELIVERED", () => {
  const r = runHook(NUDGE_TO_STDERR, postEdit);
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, "");
  assert.ok(r.stderr.length > 0, "the hook DID print — to the dead stream");
  assert.equal(r.delivery.kind, "undelivered");
  assert.throws(() => {
    assertDelivered(r);
  }, /stderr[\s\S]*additionalContext/);
});

test("runHook: the same nudge as additionalContext, or via exit 2, is DELIVERED", () => {
  const ctx = runHook(NUDGE_AS_CONTEXT, postEdit);
  assert.equal(ctx.delivery.kind, "delivered");
  assertDelivered(ctx);
  const fed = runHook(
    `printf '%s' 'kb-lint: missing frontmatter' >&2; exit 2`,
    postEdit,
  );
  assert.equal(fed.delivery.kind, "delivered");
  assertDelivered(fed);
});

test("runHook: an explicit capability table is the one delivery is judged against", () => {
  // Override the default table with one whose PostToolUse honours ONLY inject:
  // exit-2 stderr, delivered under the default, must now be undelivered. A
  // table-less harness passing its own table is the same code path; its
  // fallback without one is pinned in src/adapters/codex/hook-delivery.test.ts.
  const capabilities: EventCapabilityTable = {
    capturedFrom: "test fixture",
    events: {
      PostToolUse: {
        carries: "tool",
        honours: ["inject"],
        matcher: true,
        denyShape: "exit-code",
      },
    },
  };
  const fed = `printf x >&2; exit 2`;
  assert.equal(runHook(fed, postEdit).delivery.kind, "delivered");
  assert.equal(
    runHook(fed, postEdit, { capabilities }).delivery.kind,
    "undelivered",
  );
  assert.equal(
    runHook(NUDGE_AS_CONTEXT, postEdit, { capabilities }).delivery.kind,
    "delivered",
  );
});

test("runHook: a hook whose condition did not match was never run — delivery is silent", () => {
  const r = runHook(NUDGE_AS_CONTEXT, postEdit, { condition: "Bash(git *)" });
  assert.equal(r.ran, false);
  assert.equal(r.delivery.kind, "silent");
  assert.throws(() => {
    assertDelivered(r);
  }, /never ran/);
});
