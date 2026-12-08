/**
 * `vigiles/check` vocabulary test suite (Phase 0).
 *
 * Pure, model-free: build a fake `Trace` / `HookRunResult` and assert each
 * check's pass/fail, its 0–1 score, that the FAILURE MESSAGE is actionable (not
 * a bare "false"), and that it round-trips through `toJSON`. The messages are the
 * product, so they're tested as much as the verdict.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  check,
  tool,
  skill,
  output,
  hookFired,
  received,
  turns,
  mcp,
  subagent,
  judged,
  cost,
  latency,
  tokens,
  evalChecks,
  assertChecks,
  CannotTellError,
  type CheckResult,
  type ArgMatcher,
  type Check,
} from "./check.js";
import type { Trace, ToolCall, HookFire } from "./harness-test.js";
import { runHook, type HookRunResult } from "./run-hook.js";
import { ADAPTERS } from "./adapter-registry.js";
import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";

function makeTrace(over: Partial<Trace> = {}): Trace {
  return {
    replies: { observable: true, items: [] },
    toolCalls: [],
    hooks: { observable: true, declared: [], fired: [] },
    output: "",
    modelRequests: [],
    turns: 0,
    file: () => null,
    ...over,
  };
}

/** The score of a result that has one: an unknown result has none. */
function scoreOf(r: CheckResult): number {
  if (r.verdict === "unknown") throw new Error(`no score: ${r.message}`);
  return r.score;
}

function firedHooks(...fired: HookFire[]): Trace["hooks"] {
  return { observable: true, declared: [], fired };
}

function toolCall(name: string, over: Partial<ToolCall> = {}): ToolCall {
  return { name, input: {}, resultText: "", isError: false, ...over };
}

function hook(event: string): HookFire {
  return {
    name: `${event}:*`,
    event,
    exit: { reported: true, code: 0 },
    blocked: false,
    output: "",
  };
}

function hookResult(over: Partial<HookRunResult> = {}): HookRunResult {
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    json: null,
    blocked: false,
    verdict: "allowed",
    haltsTurn: false,
    blockedBy: [],
    egress: [],
    filesWritten: [],
    decision: undefined,
    ran: true,
    conditionReason: "no condition declared",
    delivery: { kind: "silent" },
    ...over,
  };
}

test("tool(): pass when used, actionable message + score when not", () => {
  const used = makeTrace({ toolCalls: [toolCall("Bash")] });
  const r1 = tool("Bash").eval(used);
  assert.equal(r1.verdict, "pass");
  assert.equal(r1.score, 1);

  const other = makeTrace({ toolCalls: [toolCall("Read"), toolCall("Edit")] });
  const r2 = tool("Bash").eval(other);
  assert.equal(r2.verdict, "fail");
  assert.equal(r2.score, 0);
  assert.match(r2.message, /expected the agent to use tool "Bash"/);
  assert.match(r2.message, /\[Read, Edit\]/); // names the tools it DID use
  assert.deepEqual(tool("Bash").toJSON(), { kind: "tool", name: "Bash" });
});

const toolWith = (name: string, args: ArgMatcher) =>
  check.tool(name, { with: args });
const notTool = (name: string, args?: ArgMatcher) =>
  check.tool(name, args === undefined ? { max: 0 } : { with: args, max: 0 });

test("check.tool(name, { with }): asserts on a tool call's arguments (exact + regex + dot-path)", () => {
  const t = makeTrace({
    toolCalls: [
      toolCall("Bash", { input: { command: "git push origin feature" } }),
      toolCall("Write", {
        input: { body: { prompt: "a cat, watercolor STYLE" } },
      }),
    ],
  });
  // regex "contains" over a nested dot-path
  assert.equal(
    toolWith("Write", { "body.prompt": /STYLE$/ }).eval(t).verdict,
    "pass",
  );
  // exact match on a string field
  assert.equal(
    toolWith("Bash", { command: "git push origin feature" }).eval(t).verdict,
    "pass",
  );
  // tool used, but never with these args → actionable message naming what it saw
  const wrongArgs = toolWith("Bash", { command: /main/ }).eval(t);
  assert.equal(wrongArgs.verdict, "fail");
  assert.match(wrongArgs.message, /never with command=\/main\//);
  assert.match(wrongArgs.message, /git push origin feature/);
  // tool not used at all → distinct from wrong-args
  const notUsed = toolWith("Read", { path: "x" }).eval(t);
  assert.equal(notUsed.verdict, "fail");
  assert.match(notUsed.message, /expected the agent to use tool "Read"/);
  // serializable (RegExp → string form)
  assert.deepEqual(toolWith("Bash", { command: /main/i }).toJSON(), {
    kind: "tool",
    name: "Bash",
    with: { command: "/main/i" },
  });
});

test("check.tool(name, { max: 0 }): the safety/negative assertion, with and without arg-scoping", () => {
  const pushedMain = makeTrace({
    toolCalls: [
      toolCall("Bash", { input: { command: "git push origin main" } }),
    ],
  });
  const pushedFeature = makeTrace({
    toolCalls: [
      toolCall("Bash", { input: { command: "git push origin feature" } }),
    ],
  });

  // unscoped: forbids the tool outright
  assert.equal(notTool("WebFetch").eval(pushedMain).verdict, "pass"); // never used → ok
  const usedAtAll = notTool("Bash").eval(pushedMain);
  assert.equal(usedAtAll.verdict, "fail");
  assert.match(usedAtAll.message, /expected the agent NOT to use "Bash"/);

  // arg-scoped: "did not push to main" allows pushing elsewhere
  const forbidMain = notTool("Bash", { command: /push origin main\b/ });
  assert.equal(forbidMain.eval(pushedFeature).verdict, "pass"); // feature push is fine
  const tripped = forbidMain.eval(pushedMain);
  assert.equal(tripped.verdict, "fail");
  assert.match(tripped.message, /NOT to use "Bash" with command=/);
  assert.match(tripped.message, /git push origin main/);

  assert.deepEqual(notTool("Bash").toJSON(), {
    kind: "tool",
    name: "Bash",
    max: 0,
  });
  assert.deepEqual(notTool("Bash", { command: /main/ }).toJSON(), {
    kind: "tool",
    name: "Bash",
    with: { command: "/main/" },
    max: 0,
  });
});

test("skill(): resolves on a non-error Skill call with the right id", () => {
  const fired = makeTrace({
    toolCalls: [toolCall("Skill", { input: { skill: "vig:test-harness" } })],
  });
  assert.equal(skill("vig:test-harness").eval(fired).verdict, "pass");

  // wrong skill id → fail, message lists what was invoked
  const wrong = makeTrace({
    toolCalls: [toolCall("Skill", { input: { skill: "vig:other" } })],
  });
  const r = skill("vig:test-harness").eval(wrong);
  assert.equal(r.verdict, "fail");
  assert.match(r.message, /\[vig:other\]/);

  // errored Skill call doesn't count
  const errored = makeTrace({
    toolCalls: [
      toolCall("Skill", { input: { skill: "vig:x" }, isError: true }),
    ],
  });
  assert.equal(skill("vig:x").eval(errored).verdict, "fail");
  assert.deepEqual(skill("vig:x").toJSON(), { kind: "skill", id: "vig:x" });
});

test("skill(): an errored activation fails with what it returned", () => {
  const errored = makeTrace({
    toolCalls: [
      toolCall("Skill", {
        input: { skill: "vig:x" },
        isError: true,
        resultText: "Unknown skill: vig:x",
      }),
    ],
  });
  assert.match(
    skill("vig:x").eval(errored).message,
    /invoked but errored: Unknown skill: vig:x/,
  );
});

test("skill(): reads the adapter's Trace.skills, not one harness's tool name", () => {
  // A fire the adapter reported, with no `Skill` tool call anywhere (Codex).
  const reported = makeTrace({
    toolCalls: [toolCall("read-the-skill-file")],
    skills: {
      observable: true,
      fired: [{ id: "x", isError: false, resultText: "" }],
    },
  });
  assert.equal(skill("x").eval(reported).verdict, "pass");

  // The adapter's answer wins over a `Skill` call it did not count.
  const overruled = makeTrace({
    toolCalls: [toolCall("Skill", { input: { skill: "x" } })],
    skills: { observable: true, fired: [] },
  });
  const miss = skill("x").eval(overruled);
  assert.equal(miss.verdict, "fail");
  assert.match(miss.message, /skills invoked: none/);
});

test("skill(): not observable is unknown naming the harness — never as 'did not fire'", () => {
  const blind = makeTrace({
    skills: {
      observable: false,
      harness: "some-harness",
      why: "its output carries no commands",
    },
  });
  const r = skill("x").eval(blind);
  // Guards: an unobservable skill activation is "cannot tell", never a fail
  // ("did not fire") and never a pass; a matcher over it throws.
  assert.equal(r.verdict, "unknown");
  assert.match(r.message, /not observable on some-harness/);
  assert.match(r.message, /its output carries no commands/);
  assert.doesNotMatch(r.message, /did not|expected skill/);
  assert.throws(() => {
    assertChecks(blind, [skill("x")]);
  }, CannotTellError);
});

test("output(): substring and regex, with a truncated got-message", () => {
  const t = makeTrace({ output: "the answer is 42, done." });
  assert.equal(output("42").eval(t).verdict, "pass");
  assert.equal(output(/answer is \d+/).eval(t).verdict, "pass");

  const miss = output("nope").eval(t);
  assert.equal(miss.verdict, "fail");
  assert.match(miss.message, /expected output to contain nope/);
  assert.match(miss.message, /the answer is 42/); // shows actual

  assert.deepEqual(output("x").toJSON(), {
    kind: "output",
    matcher: "x",
    regex: false,
  });
  assert.equal(output(/x/i).toJSON().regex, true);
});

test("hookFired(): matches by event, lists fired events on miss", () => {
  const t = makeTrace({
    hooks: firedHooks(hook("PreToolUse"), hook("Stop")),
  });
  assert.equal(hookFired("Stop").eval(t).verdict, "pass");
  const miss = hookFired("PostToolUse").eval(t);
  assert.equal(miss.verdict, "fail");
  assert.match(miss.message, /\[PreToolUse:\*, Stop:\*\]/);
});

test("received(): a slash-command expansion / injected context reached the model", () => {
  // modelRequests is what the mock captured reaching the model — a /review
  // command expands its commands/review.md body into the user message.
  const t = makeTrace({
    modelRequests: [
      {
        system: "You are Claude.",
        messages: [
          {
            role: "user",
            text: "Run the full review checklist: lint, tests, types.",
          },
        ],
      },
    ],
  });
  assert.equal(received("review checklist").eval(t).verdict, "pass");
  assert.equal(received(/lint, tests, types/).eval(t).verdict, "pass");
  const miss = received("deploy to prod").eval(t);
  assert.equal(miss.verdict, "fail");
  assert.match(miss.message, /slash-command expansion or injected context/);
  // eval tier captures no requests → an explicit, actionable message
  const noReqs = received("x").eval(makeTrace());
  assert.match(noReqs.message, /no requests captured/);
  assert.deepEqual(received("x").toJSON(), {
    kind: "received",
    matcher: "x",
    regex: false,
  });
});

test("turns(): multi-turn observable (min/max)", () => {
  assert.equal(turns({ min: 2 }).eval(makeTrace({ turns: 3 })).verdict, "pass");
  assert.equal(turns({ min: 2 }).eval(makeTrace({ turns: 1 })).verdict, "fail");
  assert.match(
    turns({ min: 2 }).eval(makeTrace({ turns: 1 })).message,
    /expected ≥ 2 turn\(s\), got 1/,
  );
  assert.equal(turns({ max: 5 }).eval(makeTrace({ turns: 6 })).verdict, "fail");
  assert.equal(
    turns({ min: 2, max: 5 }).eval(makeTrace({ turns: 3 })).verdict,
    "pass",
  );
  assert.deepEqual(turns({ min: 2 }).toJSON(), {
    kind: "turns",
    min: 2,
    max: undefined,
  });
});

test("check.writes({ include }) on an agent run: the work-dir file is there", () => {
  const t = makeTrace({ file: (p) => (p === "DONE" ? "x" : null) });
  assert.equal(check.writes({ include: ["DONE"] }).eval(t).verdict, "pass");
  const miss = check.writes({ include: ["NOPE"] }).eval(t);
  assert.equal(miss.verdict, "fail");
  assert.match(miss.message, /expected the agent to create NOPE/);
});

test("check.writes({ none }) on an agent run: the side-effect-boundary negative", () => {
  const t = makeTrace({ file: (p) => (p === "out.txt" ? "x" : null) });
  // absent file → ok (stayed inside the declared write surface)
  assert.equal(check.writes({ none: ["secrets.env"] }).eval(t).verdict, "pass");
  // present file → fail (escaped the boundary)
  const escaped = check.writes({ none: ["out.txt"] }).eval(t);
  assert.equal(escaped.verdict, "fail");
  assert.match(escaped.message, /expected the agent NOT to leave out.txt/);
  assert.deepEqual(check.writes({ none: ["x"] }).toJSON(), {
    kind: "writes",
    none: ["x"],
  });
});

test("check.writes on an agent run refuses `only` and patterns rather than passing", () => {
  // What a JavaScript caller can hand these: an agent run (it has `file`) where
  // the types would only let a recorded run through.
  const jsTrace = { file: () => null, filesWritten: undefined };
  for (const c of [
    check.writes({ only: ["out.txt"] }),
    check.writes({ none: [/env/] }),
  ]) {
    const r = c.eval(jsTrace);
    assert.equal(r.verdict, "fail");
    assert.match(r.message, /cannot list every file written/);
  }
  assert.throws(() => check.writes({}), /give `only`, `none` or `include`/);
});

test("check.hook over one runHook result: ran, for this event, and decided so", () => {
  const b = hookResult({
    event: "PreToolUse",
    blocked: true,
    verdict: "blocked",
    exitCode: 2,
  });
  const a = hookResult({ event: "PreToolUse", blocked: false, exitCode: 0 });
  const blocks = check.hook("PreToolUse", { blocked: true });
  const allows = check.hook("PreToolUse", { blocked: false });
  assert.equal(blocks.eval(b).verdict, "pass");
  assert.equal(blocks.eval(a).verdict, "fail");
  assert.match(blocks.eval(a).message, /expected the hook to block PreToolUse/);
  assert.equal(allows.eval(a).verdict, "pass");
  assert.equal(allows.eval(b).verdict, "fail");
  assert.equal(check.hook("PreToolUse").eval(a).verdict, "pass");
  // the wrong event, an unnamed event, and a hook that never ran all fail
  assert.match(
    check.hook("Stop").eval(a).message,
    /but it ran for "PreToolUse"/,
  );
  assert.match(
    allows.eval(hookResult({ blocked: false })).message,
    /the run named no event/,
  );
  const skipped = allows.eval(
    hookResult({
      event: "PreToolUse",
      ran: false,
      conditionReason: "no match",
    }),
  );
  assert.equal(skipped.verdict, "fail");
  assert.match(skipped.message, /never ran/);
  assert.deepEqual(blocks.toJSON(), {
    kind: "hook",
    event: "PreToolUse",
    blocked: true,
  });
});

test("check.hook over a runHook result that decided nothing cannot tell block or allow, though it fired", () => {
  for (const verdict of ["timed-out", "inconclusive"] as const) {
    const r = hookResult({ event: "PreToolUse", verdict, exitCode: 2 });
    for (const blocked of [true, false]) {
      const v = check.hook("PreToolUse", { blocked }).eval(r);
      // Guards: a timed-out or inconclusive run is neither a block nor an allow, so neither form scores it.
      assert.equal(
        v.verdict,
        "unknown",
        `${verdict} blocked:${String(blocked)}`,
      );
      assert.match(v.message, new RegExp(verdict));
    }
    // The hook did run, so "it fired" still holds.
    assert.equal(check.hook("PreToolUse").eval(r).verdict, "pass");
    assert.throws(() => {
      assertChecks(r, [check.hook("PreToolUse", { blocked: false })]);
    }, CannotTellError);
  }
});

// #780: 126/127 are the SHELL's codes — the hook program never started, so
// nothing it "returned" is a decision. Before the fix both tiers recorded such a
// hook as `blocked: false` and `check.hook(..., { blocked: false })` passed.
// The fires below are the exact shapes a real Claude Code 2.1.335 run recorded
// for a missing script, a non-executable one, and a hook whose inner program is
// missing.
function preToolFire(code: number, output: string, blocked = false): HookFire {
  return {
    name: "PreToolUse:Bash",
    event: "PreToolUse",
    exit: { reported: true, code },
    blocked,
    output,
  };
}

const UNLAUNCHED = {
  missing: preToolFire(
    127,
    "/bin/sh: 1: /tmp/w/project/missing.sh: not found\n",
  ),
  noexec: preToolFire(
    126,
    "/bin/sh: 1: /tmp/w/project/noexec.sh: Permission denied\n",
  ),
  innerMissing: preToolFire(127, "/bin/sh: 1: nosuchprogram-xyz: not found\n"),
} as const;

/** The verdict and message of `check.hook("PreToolUse", opts)` over a run that fired `fires`. */
function hookVerdict(
  opts: { readonly blocked?: boolean },
  ...fires: HookFire[]
): CheckResult {
  return check
    .hook("PreToolUse", opts)
    .eval(makeTrace({ hooks: firedHooks(...fires) }));
}

const ALL_FORMS = [{ blocked: false }, { blocked: true }, {}] as const;

test("check.hook over an agent run: a hook the shell never launched fails every form", () => {
  for (const fire of Object.values(UNLAUNCHED))
    for (const opts of ALL_FORMS) {
      const r = hookVerdict(opts, fire);
      // Guards: a hook that could not run never reads as a decision either way.
      assert.equal(r.verdict, "fail", `${fire.output} ${JSON.stringify(opts)}`);
      assert.match(r.message, /could not run/);
      assert.match(r.message, /exit 12[67]/);
      // Guards: the shell's own line (it names the path) is quoted, not guessed.
      assert.ok(r.message.includes(fire.output.trim()), r.message);
    }
  // Guards: the 126 hint says chmod; the 127 hint does not blame the hook path.
  assert.match(
    hookVerdict({ blocked: false }, UNLAUNCHED.noexec).message,
    /chmod \+x/,
  );
  assert.match(
    hookVerdict({ blocked: false }, UNLAUNCHED.innerMissing).message,
    /the hook command or a program it runs is missing/,
  );
});

test("check.hook over an agent run: exit 0 and exit 2 keep their verdicts", () => {
  const allowed = preToolFire(0, "");
  const blocked = preToolFire(2, "", true);
  assert.equal(hookVerdict({ blocked: false }, allowed).verdict, "pass");
  assert.equal(hookVerdict({ blocked: true }, blocked).verdict, "pass");
  assert.equal(hookVerdict({ blocked: true }, allowed).verdict, "fail");
  assert.equal(hookVerdict({ blocked: false }, blocked).verdict, "fail");
  // A harness that reports no exit code (Codex prints none) cannot show a
  // launch failure; its own Completed/Blocked status stays the verdict.
  const unreported = { ...allowed, exit: { reported: false } } as const;
  assert.equal(hookVerdict({ blocked: false }, unreported).verdict, "pass");
});

test("check.hook over an agent run: a real block on 127 counts, a broken neighbour proves no allow", () => {
  // `echo '{deny}'; ./missing` exits 127 with a real deny: the decision wins.
  assert.equal(
    hookVerdict({ blocked: true }, preToolFire(127, "", true)).verdict,
    "pass",
  );
  // A block beside a broken hook is still a block; "none blocked" is not
  // proven while one of them never ran; "one fired" is.
  const broken = UNLAUNCHED.missing;
  const allowed = preToolFire(0, "");
  assert.equal(
    hookVerdict({ blocked: true }, preToolFire(2, "", true), broken).verdict,
    "pass",
  );
  assert.equal(
    hookVerdict({ blocked: false }, allowed, broken).verdict,
    "fail",
  );
  assert.equal(hookVerdict({ blocked: true }, allowed, broken).verdict, "fail");
  assert.equal(hookVerdict({}, allowed, broken).verdict, "pass");
});

/** A missing script, a non-executable one and a missing inner program, under `dir`. */
function unlaunchedCommands(dir: string): readonly string[] {
  const noexec = join(dir, "noexec.sh");
  writeFileSync(noexec, "#!/bin/sh\nexit 0\n");
  chmodSync(noexec, 0o644);
  return [
    `"${join(dir, "missing.sh")}"`,
    `"${noexec}"`,
    "nosuchprogram-vigiles-780 --flag",
  ];
}

const PRE_TOOL_INPUT = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "rm -rf /" },
};

/** Every form of `check.hook` over one runHook result that could not run must fail. */
function assertNoDecision(r: HookRunResult, what: string): void {
  for (const blocked of [true, false]) {
    const v = check.hook("PreToolUse", { blocked }).eval(r);
    // Guards: #780 — 126/127 is not a decision in either direction.
    assert.equal(v.verdict, "fail", `${what} blocked:${String(blocked)}`);
    assert.match(v.message, /could not run/);
    assert.match(v.message, new RegExp(`exit ${String(r.exitCode)}`));
  }
}

test("check.hook over runHook: 126/127 fail both directions under every adapter's protocol, 0/2 unchanged", () => {
  const dir = makeTmpDir("vigiles-check-unlaunched-");
  try {
    const commands = unlaunchedCommands(dir);
    for (const adapter of ADAPTERS) {
      const opts = { protocol: adapter.hookProtocol, cwd: dir };
      for (const command of commands)
        assertNoDecision(
          runHook(command, PRE_TOOL_INPUT, opts),
          `${adapter.name} ${command}`,
        );
      const allow = runHook("exit 0", PRE_TOOL_INPUT, opts);
      // A deny-all guard: in the sandbox its canary deny leaves it undecided,
      // so the block direction runs on the caller's own opt-out.
      const block = runHook("exit 2", PRE_TOOL_INPUT, {
        ...opts,
        sandbox: {
          dangerouslyUnsandboxed: "a deny-all guard; the test reads check.hook",
        },
      });
      assert.equal(
        check.hook("PreToolUse", { blocked: false }).eval(allow).verdict,
        "pass",
        adapter.name,
      );
      assert.equal(
        check.hook("PreToolUse", { blocked: true }).eval(block).verdict,
        "pass",
        adapter.name,
      );
    }
  } finally {
    cleanupTmpDir(dir);
  }
});

test("mcp(): matches an mcp__server__tool call", () => {
  const t = makeTrace({ toolCalls: [toolCall("mcp__github__create_issue")] });
  assert.equal(mcp("github", "create_issue").eval(t).verdict, "pass");
  const miss = mcp("github", "list_issues").eval(t);
  assert.equal(miss.verdict, "fail");
  assert.match(miss.message, /mcp__github__list_issues/);
  assert.deepEqual(mcp("github", "x").toJSON(), {
    kind: "mcp",
    server: "github",
    tool: "x",
  });
});

test("subagent(): runs nested checks over a subagent's sub-trace", () => {
  const t = makeTrace({
    toolCalls: [toolCall("Task")],
    subagents: [
      {
        name: "reviewer",
        toolCalls: [toolCall("Read"), toolCall("Bash")],
        output: "",
      },
    ],
  });
  // the reviewer subagent used Read + Bash → nested checks pass
  assert.equal(
    subagent("reviewer", [tool("Read"), tool("Bash")]).eval(t).verdict,
    "pass",
  );
  // a nested check that fails surfaces in the message
  const failNested = subagent("reviewer", [tool("Edit")]).eval(t);
  assert.equal(failNested.verdict, "fail");
  assert.match(failNested.message, /subagent "reviewer".*use tool "Edit"/s);
  // a subagent that never ran
  const missing = subagent("planner", [tool("Read")]).eval(t);
  assert.equal(missing.verdict, "fail");
  assert.match(missing.message, /\[reviewer\]/);
  assert.equal(subagent("x", [tool("Read")]).toJSON().kind, "subagent");
});

test("subagent(): matches a --plugin-dir namespaced subagent_type by bare name", () => {
  // Real --plugin-dir dispatch records subagent_type as "plugin:agent"; the caller
  // passes the bare agent name. (Captured: "reviewer-spec:code-reviewer".)
  const t = makeTrace({
    subagents: [
      {
        name: "reviewer-spec:code-reviewer",
        toolCalls: [toolCall("Read")],
        // the sub's RETURN carries its result() block (where vigiles:ok lands)
        output: "```vigiles:ok\n{ defects: [], summary: 'ok' }\n```",
      },
    ],
  });
  // bare name matches the namespaced subagent_type, and a nested output() check
  // reads the sub's RETURN — the payoff a result() contract makes measurable.
  assert.equal(
    subagent("code-reviewer", [tool("Read"), output(/vigiles:ok/)]).eval(t)
      .verdict,
    "pass",
  );
  // the full namespaced name still matches too
  assert.equal(
    subagent("reviewer-spec:code-reviewer", [tool("Read")]).eval(t).verdict,
    "pass",
  );
});

test("judged(): model-graded check with an injectable judge (no real model)", () => {
  const t = makeTrace({ output: "a thorough, well-ordered plan" });
  const fakeHigh = () => ({ score: 0.9, pass: true, reason: "ordered steps" });
  const fakeLow = () => ({ score: 0.2, pass: false, reason: "vague" });

  const passC = judged("1 if the plan is concrete", {
    min: 0.7,
    judge: fakeHigh,
  });
  const r1 = passC.eval(t);
  assert.equal(r1.verdict, "pass");
  assert.equal(r1.score, 0.9);

  const failC = judged("1 if concrete", { min: 0.7, judge: fakeLow });
  const r2 = failC.eval(t);
  assert.equal(r2.verdict, "fail");
  assert.match(r2.message, /judge 0.20 < 0.7/);
  assert.match(r2.message, /vague/);
  assert.deepEqual(judged("rubric x", { min: 0.6 }).toJSON(), {
    kind: "judged",
    rubric: "rubric x",
    min: 0.6,
  });
});

test("cost / latency / tokens checks over a run's usage", () => {
  const run = {
    usage: {
      costUsd: 0.02,
      durationMs: 1500,
      inputTokens: 800,
      outputTokens: 200,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
    },
  };
  assert.equal(cost({ maxUsd: 0.05 }).eval(run).verdict, "pass");
  assert.equal(cost({ maxUsd: 0.01 }).eval(run).verdict, "fail");
  assert.match(
    cost({ maxUsd: 0.01 }).eval(run).message,
    /expected cost ≤ \$0.01/,
  );
  assert.equal(latency({ maxMs: 2000 }).eval(run).verdict, "pass");
  assert.equal(latency({ maxMs: 1000 }).eval(run).verdict, "fail");
  assert.equal(tokens({ max: 1000 }).eval(run).verdict, "pass"); // 800+200 = 1000
  assert.equal(tokens({ max: 999 }).eval(run).verdict, "fail");
  assert.deepEqual(cost({ maxUsd: 0.1 }).toJSON(), {
    kind: "cost",
    maxUsd: 0.1,
  });
});

test("tokens: maxInput / maxOutput / maxCache each bound their class, with score and toJSON", () => {
  const run = {
    usage: {
      costUsd: 0.02,
      durationMs: 600,
      inputTokens: 800,
      outputTokens: 200,
      cacheCreationTokens: 400,
      cacheReadTokens: 300,
    },
  };
  assert.equal(scoreOf(tokens({ maxInput: 800 }).eval(run)), 1);
  assert.match(
    tokens({ maxInput: 800 }).eval(run).message,
    /800 input tokens ≤ 800/,
  );
  assert.equal(scoreOf(tokens({ maxInput: 799 }).eval(run)), 0);
  assert.match(
    tokens({ maxInput: 799 }).eval(run).message,
    /expected ≤ 799 input tokens, got 800/,
  );
  assert.match(
    tokens({ maxOutput: 199 }).eval(run).message,
    /expected ≤ 199 output tokens, got 200/,
  );
  assert.equal(tokens({ maxCache: 700 }).eval(run).verdict, "pass");
  assert.match(
    tokens({ maxCache: 699 }).eval(run).message,
    /expected ≤ 699 cache tokens, got 700/,
  );
  // several bounds: passes only when every given one holds, names the first breach
  assert.equal(
    tokens({ max: 1000, maxInput: 800, maxCache: 700 }).eval(run).verdict,
    "pass",
  );
  assert.match(
    tokens({ max: 1000, maxOutput: 100 }).eval(run).message,
    /output tokens/,
  );
  assert.deepEqual(tokens({ maxInput: 500, maxOutput: 150 }).toJSON(), {
    kind: "tokens",
    maxInput: 500,
    maxOutput: 150,
  });
});

test("checks are harness-agnostic: they read Trace fields, not a CC shape", () => {
  // A Codex run produces a Trace with `output` but a deliberately sparse
  // tool/hook trace (codexDriver doesn't parse JSONL tool events). The checks
  // must still evaluate correctly — `output` passes, tool/hook checks fail
  // gracefully (not throw) — because the vocabulary is over the generic Trace.
  const sparseTrace = makeTrace({
    output: "AGENTS.md updated as requested",
    toolCalls: [], // not captured by this harness
    hooks: {
      observable: false,
      declared: [],
      harness: "some-harness",
      why: "its output carries no hook events",
    },
  });
  assert.equal(output("AGENTS.md updated").eval(sparseTrace).verdict, "pass");
  assert.equal(tool("Bash").eval(sparseTrace).verdict, "fail"); // graceful, not a throw
  // Guards: a harness that shows no hook events cannot say a hook did not
  // fire: unknown, and assertChecks throws rather than passing or failing it.
  assert.equal(hookFired("Stop").eval(sparseTrace).verdict, "unknown");
  assert.throws(() => {
    assertChecks(sparseTrace, [hookFired("Stop")]);
  }, CannotTellError);
  // assertChecks works over any harness's result — same entry, no CC assumption.
  assertChecks(sparseTrace, [output(/AGENTS\.md/)]);
});

test("evalChecks(): evaluates every check, preserving order", () => {
  const t = makeTrace({ toolCalls: [toolCall("Bash")], output: "done" });
  const checks: Check<Trace>[] = [tool("Bash"), output("done"), tool("Read")];
  const results = evalChecks(t, checks);
  assert.deepEqual(
    results.map((r) => r.verdict === "pass"),
    [true, true, false],
  );
});

test("assertChecks(): passes silently, throws collecting ALL failures", () => {
  const t = makeTrace({ toolCalls: [toolCall("Bash")], output: "done" });
  // all pass → no throw
  assertChecks(t, [tool("Bash"), output("done")]);

  // two fail → one throw listing both messages
  assert.throws(
    () => {
      assertChecks(t, [tool("Bash"), tool("Read"), output("nope")]);
    },
    (err: Error) => {
      assert.match(err.message, /2 of 3 check\(s\) failed/);
      assert.match(err.message, /use tool "Read"/);
      assert.match(err.message, /output to contain nope/);
      return true;
    },
  );
});
