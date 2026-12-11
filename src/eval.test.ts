/**
 * Tests for the eval aggregation/formatting + orchestration (deterministic, no
 * model). `runEval` itself spawns the real `claude` CLI (bench/ exercises that);
 * `runEvalWith` takes an injected runner, so the loop / `measure` context /
 * aggregation are tested here against canned stream-json — no model.
 */
import { test } from "vitest";
import { omit } from "remeda";
import type { EvalHost } from "./core/eval-host.js";
import { evalHost } from "./host/workspace-host.io.js";
import { withTestbudRunner } from "./core/eval-load-phase.js";
import { foreignRunnerRefusal } from "./core/foreign-runner.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

import {
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  lstatSync,
  statSync,
  cpSync as cpSyncForTest,
} from "node:fs";
import { tmpdir } from "node:os";
import { ContainerRefusalError } from "./eval-container.js";
import { claudeCodeLiveDriver } from "./eval.js";
import { experimental_verdict } from "./stats.js";
import type { Trace } from "./core/eval-driver.js";
import { delimiter, join } from "node:path";

import {
  parseUsage,
  runEvalWith,
  runPool,
  killOnAbort,
  refuseCancelled,
  measureTriggerRateWith,
  measureTriggerRate,
  packageSkillsDir,
  packageInstallSet,
  stubbedPluginDir,
  isDatedModel,
  modelTier,
  belowModelFloor,
  runSkillSelectionTrial,
  ephemeralRunEnv,
  seedEphemeralHome,
  resolveSpawnEnv,
  type AgentRunArgs,
  type AgentRunner,
  type RunOut,
  type ParsedModelRun,
  type ModelOutputParser,
  spawnAgent,
  closedRun,
  startFailure,
  buildAgentArgs,
  parseClaudeRun,
} from "./eval.js";
import {
  aggregate,
  aggregateStats,
  aggregateUsage,
} from "./core/eval-aggregate.js";
import { formatEvalReport, formatTriggerRateReport } from "./eval-format.js";
import {
  checkLabel,
  checkMetricKeys,
  skillZeroNote,
} from "./eval-check-report.js";
import { compare } from "./eval-readers.js";
import type { EvalReport } from "./core/eval-report.js";
import { assertRates } from "./eval-rate-gate.js";
import { stubSkillBody } from "./core/eval-skill-files.js";
import {
  promptDistance,
  checkPromptDiversity,
  assertPromptDiversity,
} from "./core/prompt-diversity.js";
import { type Project } from "./core/project.js";
import { check } from "./check.js";

// The removed predicates, as the checks that replaced them.
const usedTool = (t: Trace, name: string): boolean =>
  check.tool(name).eval(t).verdict === "pass";
const skillResolved = (t: Trace, id: string): boolean =>
  check.skill(id).eval(t).verdict === "pass";
const outputContains = (t: Trace, needle: string): boolean =>
  check.output(needle).eval(t).verdict === "pass";
import { tool, output, turns, judged } from "./check.js";
import { parseIntercepts } from "./tool-intercept.js";
import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import { ARGV_REST } from "./core/stub-rules.js";
import { whilePolluted } from "./polluted-prototype.test-support.js";

/**
 * The trigger core on a fake runner. testbud cannot confine a runner passed
 * in, so it runs only on the spec's opt-out; each test here is about what the
 * measurement does with the runs, not where they run.
 */
const fakeTrigger = (
  ...[spec, ...rest]: Parameters<typeof measureTriggerRateWith>
): ReturnType<typeof measureTriggerRateWith> =>
  measureTriggerRateWith(
    {
      sandbox: { dangerouslyUnsandboxed: "unit test: a fake runner" },
      ...spec,
    },
    ...rest,
  );

/** These specs drive a fake runner, so nothing is inherited by a real child. */
/** Make `dir` a git work tree, as an extension snapshot requires; returns it. */
function asWorkTree(dir: string): string {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

const INHERIT = {
  kind: "local",
  inherit: "all",
  reason: "unit test: a fake runner",
} as const;

/** A zero ArmUsage for TriggerRateReport fixtures (cost isn't what these assert). */
const zeroUsage = {
  totalCostUsd: 0,
  meanCostUsd: 0,
  meanDurationMs: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCacheCreationTokens: 0,
  totalCacheReadTokens: 0,
};

test("aggregateStats reports mean, sample std, se, and n", () => {
  const s = aggregateStats([{ x: 2 }, { x: 4 }, { x: 6 }]);
  assert.equal(s.x.mean, 4);
  assert.equal(s.x.n, 3);
  // sample std of [2,4,6] = 2
  assert.ok(Math.abs(s.x.std - 2) < 1e-9);
  assert.ok(Math.abs(s.x.se - 2 / Math.sqrt(3)) < 1e-9);
});

test("aggregateStats gives std 0 for a single observation", () => {
  const s = aggregateStats([{ x: 5 }]);
  assert.equal(s.x.std, 0);
  assert.equal(s.x.se, 0);
});

test("aggregateStats reports pass^k: 1 only when every trial succeeds", () => {
  // booleans: all true → passK 1; any false → 0
  const all = aggregateStats([{ ok: true }, { ok: true }]);
  assert.equal(all.ok.passK, 1);
  const some = aggregateStats([{ ok: true }, { ok: false }]);
  assert.equal(some.ok.passK, 0);
  // counts: a trial succeeds when > 0
  const counts = aggregateStats([{ marks: 2 }, { marks: 0 }]);
  assert.equal(counts.marks.passK, 0);
  assert.equal(aggregateStats([{ marks: 1 }, { marks: 3 }]).marks.passK, 1);
});

test("aggregate averages numbers and takes the true-fraction of booleans", () => {
  const agg = aggregate([
    { marks: 2, caught: true },
    { marks: 0, caught: false },
    { marks: 4, caught: true },
  ]);
  assert.equal(agg.marks, 2); // (2+0+4)/3
  assert.ok(Math.abs(agg.caught - 2 / 3) < 1e-9); // 2 of 3 true
});

test("aggregate tolerates missing keys across rows", () => {
  const agg = aggregate([{ a: 1 }, { b: true }]);
  assert.equal(agg.a, 1); // averaged over the 1 row that has it
  assert.equal(agg.b, 1);
});

/** The `on` arm's canned stream: a Skill tool_use, a hook firing, a result with turns + answer. */
const ON_STREAM = [
  JSON.stringify({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: "t1", name: "Skill", input: {} }],
    },
  }),
  JSON.stringify({
    type: "system",
    subtype: "hook_response",
    hook_name: "Stop",
    hook_event: "Stop",
    exit_code: 0,
    outcome: "success",
    output: "",
  }),
  JSON.stringify({ type: "result", result: "answer is on", num_turns: 2 }),
].join("\n");

test("runEvalWith drives arms × trials via an injected runner (no model)", async () => {
  // Canned stream-json: the `on` arm reports a Skill tool_use, a hook firing,
  // and a result with num_turns + answer; the `off` arm reports a bare result
  // (no tool / hook / num_turns / answer) — exercising both makeContext branches.
  const offStream = JSON.stringify({ type: "result" }); // no num_turns/result
  const seen: AgentRunArgs[] = [];
  const fakeRunner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: a.settingsFile !== undefined ? ON_STREAM : offStream,
    });
  };
  const project: Project = { files: { "a.txt": "hi" } };

  const report = await runEvalWith(
    {
      env: INHERIT,
      arms: {
        off: { project },
        on: {
          project,
          settings: {
            hooks: {
              Stop: [{ hooks: [{ type: "command", command: "true" }] }],
            },
          },
        },
      },
      task: "do it",
      trials: 2,
      spacingSec: 0,
      // This trial has no sandbox: ctx.sh runs on the host only on request.
      unconfinedSh: { reason: "the test's own commands" },
      measure: (ctx) => ({
        used: usedTool(ctx, "Skill"),
        turns: ctx.turns,
        sawFile: ctx.file("a.txt") !== null,
        missing: ctx.file("nope.txt") === null,
        shOk: ctx.sh("echo hi") === "hi",
        // failing command WITH stdout → catch returns the partial stdout
        shPartial: ctx.sh("echo part; exit 1") === "part",
        // failing command WITHOUT stdout → catch returns ""
        shEmpty: ctx.sh("exit 7") === "",
        onArm: outputContains(ctx, "answer is on"),
      }),
    },
    fakeRunner,
  );

  assert.equal(seen.length, 4); // 2 arms × 2 trials
  assert.equal(report.arms.off?.runs, 2);
  assert.equal(report.arms.on?.runs, 2);
  // `on` arm: Skill used, 2 turns, answer present → all true (pass^k = 1)
  assert.equal(report.arms.on?.metrics.used, 1);
  assert.equal(report.arms.on?.metrics.turns, 2);
  assert.equal(report.arms.on?.stats.used?.passK, 1);
  // `off` arm: no Skill, 0 turns, no answer
  assert.equal(report.arms.off?.metrics.used, 0);
  assert.equal(report.arms.off?.metrics.turns, 0);
  // both arms: the fixture file is present, sh try/catch all hold
  assert.equal(report.arms.off?.metrics.sawFile, 1);
  assert.equal(report.arms.off?.metrics.shOk, 1);
  assert.equal(report.arms.off?.metrics.shPartial, 1);
  assert.equal(report.arms.off?.metrics.shEmpty, 1);
});

test("runEvalWith honors provided optionals (name/model/tools/timeout, arm.project)", async () => {
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", result: "r", num_turns: 1 }),
    });
  const report = await runEvalWith(
    {
      env: INHERIT,
      name: "custom",
      arms: {
        a: { project: { files: { "base.txt": "b", "extra.txt": "e" } } },
      },
      task: "t",
      trials: 1,
      model: "sonnet",
      allowedTools: ["Read"],
      timeoutMs: 1000,
      spacingSec: 0,
      measure: (ctx) => ({
        both: ctx.file("base.txt") !== null && ctx.file("extra.txt") !== null,
      }),
    },
    runner,
  );
  assert.equal(report.name, "custom"); // spec.name provided
  assert.equal(report.arms.a?.metrics.both, 1);
});

test("measureTriggerRateWith aggregates per-prompt and overall trigger rate", async () => {
  const skillStream =
    JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t1", name: "Skill", input: {} }],
      },
    }) +
    "\n" +
    JSON.stringify({ type: "result", num_turns: 1 });
  const plainStream = JSON.stringify({ type: "result", num_turns: 1 });

  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    // prompts containing "fire" trigger the Skill; the rest don't
    return Promise.resolve({
      code: 0,
      stdout: a.task.includes("fire") ? skillStream : plainStream,
    });
  };

  const report = await fakeTrigger(
    {
      pluginDir: "/some/plugin",
      stubSkillBodies: false, // fake dir + fake runner — use the passthrough, no FS
      prompts: ["fire one", "ignore this", "fire two"],
      minPrompts: 1,
      minDistance: 0,
      fired: (t) => usedTool(t, "Skill"),
      trials: 2,
      spacingSec: 0,
    },
    runner,
  );

  assert.equal(report.n, 6); // 3 prompts × 2 trials
  assert.equal(seen.length, 6);
  // Guards: the trigger runner forwards its plugin dir.
  assert.deepEqual(seen[0]?.pluginDirs, ["/some/plugin"]);
  assert.ok(Math.abs(report.rate - 4 / 6) < 1e-9); // 2 firing prompts × 2 trials
  const fireOne = report.perPrompt.find((p) => p.prompt === "fire one");
  assert.equal(fireOne?.fired, 2);
  assert.equal(fireOne?.rate, 1);
  const ignore = report.perPrompt.find((p) => p.prompt === "ignore this");
  assert.equal(ignore?.fired, 0);
  assert.equal(ignore?.rate, 0);
  assert.ok(formatTriggerRateReport(report).includes("trigger-rate: 67%"));
});

test("formatTriggerRateReport prints an EXPERIMENTAL caveat only when flagged", () => {
  const base = {
    rate: 0.5,
    n: 4,
    perPrompt: [],
    competitors: 0,
    usage: zeroUsage,
  };
  // Supported (Claude Code) → no caveat.
  assert.ok(!formatTriggerRateReport(base).includes("EXPERIMENTAL"));
  // Experimental (Codex) → a loud caveat above the number.
  const exp = formatTriggerRateReport({
    ...base,
    experimental: "Codex trigger-rate is experimental — no skill event.",
  });
  assert.ok(
    exp.includes("⚠ EXPERIMENTAL — Codex trigger-rate is experimental"),
  );
  assert.ok(exp.includes("trigger-rate: 50%"));
});

test("measureTriggerRateWith accepts a custom ModelOutputParser (non-Claude trace)", async () => {
  // Prove the trace-parser seam: a runner emitting a NON-Claude format + a custom
  // parser that understands it → firing is detected without any Claude stream-json.
  // This is the seam a Codex `codex exec --json` parser plugs into.
  const runner = (a: AgentRunArgs): Promise<{ code: number; stdout: string }> =>
    // a deliberately un-Claude-like line protocol
    Promise.resolve({
      code: 0,
      stdout: a.task.includes("fire") ? "CALLED:Skill:demo:test\n" : "NOOP\n",
    });
  const codexLikeParser = (out: {
    code: number;
    stdout: string;
  }): ParsedModelRun => {
    const calls = [...out.stdout.matchAll(/^CALLED:Skill:(\S+)$/gm)].map(
      (m) => ({
        name: "Skill",
        input: { skill: m[1] },
        resultText: "",
        isError: false,
      }),
    );
    return {
      turns: calls.length,
      output: out.stdout,
      replies: { observable: true, items: [] },
      toolCalls: calls,
      hooks: { observable: true, declared: [], fired: [] },
      subagents: [],
      usage: NO_USAGE_RUN,
    };
  };
  const report = await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["fire one", "ignore this", "fire two"],
      minPrompts: 1,
      minDistance: 0,
      fired: (t) => skillResolved(t, "demo:test"),
      trials: 1,
      spacingSec: 0,
    },
    runner,
    codexLikeParser,
  );
  assert.ok(Math.abs(report.rate - 2 / 3) < 1e-9); // 2 of 3 fired, via the custom parser
});

test("measureTriggerRateWith excludes errored/rate-limited runs (not misses)", async () => {
  // A "boom" prompt errors; runError flags it. It must be dropped from n, not
  // scored as a recall-0 miss — the Codex usage-limit class of bug.
  const runner = (a: AgentRunArgs): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: a.task.includes("boom") ? "RUN_ERROR" : "FIRED",
    });
  const parse: ModelOutputParser = (out) => ({
    turns: 1,
    output: out.stdout,
    replies: { observable: true, items: [] },
    toolCalls: out.stdout.includes("FIRED")
      ? [{ name: "Skill", input: {}, resultText: "", isError: false }]
      : [],
    hooks: { observable: true, declared: [], fired: [] },
    subagents: [],
    usage: {
      costUsd: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
    },
  });
  const report = await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["fire a", "boom b", "fire c"],
      minPrompts: 1,
      minDistance: 0,
      fired: (t) => t.toolCalls.some((c) => c.name === "Skill"),
      trials: 1,
      spacingSec: 0,
    },
    runner,
    parse,
    (out) => (out.stdout.includes("RUN_ERROR") ? "errored" : null),
  );
  assert.equal(report.n, 2); // boom excluded
  assert.equal(report.errored, 1); // and surfaced
  assert.equal(report.rate, 1); // the 2 valid runs both fired
});

// #780: every irrelevant run errored, so no false-positive rate was measured.
// Reading that as 0% (and precision as 100%) let a precision gate pass blind.
test("measureTriggerRateWith: irrelevant prompts that all errored measure no false-positive rate", async () => {
  const runner = (a: AgentRunArgs): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: a.task.includes("boom") ? "RUN_ERROR" : "FIRED",
    });
  const parse: ModelOutputParser = (out) => ({
    turns: 1,
    output: out.stdout,
    replies: { observable: true, items: [] },
    toolCalls: out.stdout.includes("FIRED")
      ? [{ name: "Skill", input: {}, resultText: "", isError: false }]
      : [],
    hooks: { observable: true, declared: [], fired: [] },
    subagents: [],
    usage: NO_USAGE_RUN,
  });
  const report = await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["fire a", "fire c"],
      irrelevantPrompts: ["boom x", "boom y"],
      minPrompts: 1,
      minDistance: 0,
      fired: (t) => t.toolCalls.some((c) => c.name === "Skill"),
      trials: 1,
      spacingSec: 0,
    },
    runner,
    parse,
    (out) => (out.stdout.includes("RUN_ERROR") ? "errored" : null),
  );
  assert.equal(report.errored, 2);
  assert.equal(report.falsePositiveRate, undefined);
  assert.equal(report.precision, undefined);
});

test("measureTriggerRate dispatches a custom { evalDriver } (the codex seam)", async () => {
  // The public entry must route runner+parse+runError from the driver.
  const report = await measureTriggerRate(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["x one", "x two", "x three"],
      minPrompts: 1,
      minDistance: 0,
      fired: (t) => t.toolCalls.some((c) => c.name === "Skill"),
      trials: 1,
      spacingSec: 0,
      sandbox: { dangerouslyUnsandboxed: "unit test: a fake runner" },
    },
    {
      evalDriver: {
        runner: () => Promise.resolve({ code: 0, stdout: "OK" }),
        parse: (out) => ({
          turns: 1,
          output: out.stdout,
          replies: { observable: true, items: [] },
          toolCalls: [
            { name: "Skill", input: {}, resultText: "", isError: false },
          ],
          hooks: { observable: true, declared: [], fired: [] },
          subagents: [],
          usage: {
            costUsd: 0,
            durationMs: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheCreationTokens: 0,
            cacheReadTokens: 0,
          },
        }),
      },
    },
  );
  assert.equal(report.rate, 1); // the injected driver drove every run
  assert.equal(report.n, 3);
});

test("measureTriggerRate refuses a docker env before any run starts", async () => {
  let runs = 0;
  await assert.rejects(
    measureTriggerRate(
      {
        pluginDir: "/p",
        stubSkillBodies: false,
        prompts: ["x one"],
        minPrompts: 1,
        minDistance: 0,
        fired: () => true,
        trials: 1,
        spacingSec: 0,
        // @ts-expect-error -- the type forbids it; a JavaScript caller can still pass it
        env: { kind: "docker" },
      },
      {
        evalDriver: {
          runner: () => {
            runs++;
            return Promise.resolve({ code: 0, stdout: "" });
          },
          parse: () => {
            throw new Error("never parsed");
          },
        },
      },
    ),
    (e: unknown) =>
      // Guards: the refusal names the measurement API, not the eval runner's advice.
      e instanceof ContainerRefusalError &&
      e.message.startsWith("measureTriggerRate: "),
  );
  // Guards: a measurement has no container place, so it refuses up front, not mid-run.
  assert.equal(runs, 0);
});

test("measureTriggerRateWith seeds `fixture` files into each run's cwd", async () => {
  const skillStream =
    JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t1", name: "Skill", input: {} }],
      },
    }) +
    "\n" +
    JSON.stringify({ type: "result", num_turns: 1 });
  const plain = JSON.stringify({ type: "result", num_turns: 1 });
  // The skill "fires" iff the fixture file is on disk in the run cwd — proving
  // the context was seeded BEFORE the agent ran.
  const runner = (a: AgentRunArgs): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: existsSync(join(a.cwd, "package.json")) ? skillStream : plain,
    });

  const withFixture = await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["a", "b", "c"],
      minPrompts: 1,
      minDistance: 0,
      fired: (t) => usedTool(t, "Skill"),
      trials: 1,
      spacingSec: 0,
      fixture: { "package.json": "{}", "src/index.js": "x" },
    },
    runner,
  );
  assert.equal(withFixture.rate, 1); // fixture present → every run fires

  const without = await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["a", "b", "c"],
      minPrompts: 1,
      minDistance: 0,
      fired: (t) => usedTool(t, "Skill"),
      trials: 1,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(without.rate, 0); // empty cwd → never fires
});

test("measureTriggerRateWith runs the grid in parallel when concurrency > 1", async () => {
  let active = 0;
  let maxActive = 0;
  const runner = async (): Promise<{ code: number; stdout: string }> => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return {
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    };
  };

  const report = await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["a", "b", "c", "d"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => false,
      trials: 2,
      spacingSec: 0,
      concurrency: 4,
    },
    runner,
  );

  assert.equal(report.n, 8); // 4 prompts × 2 trials all executed
  assert.deepEqual(
    report.perPrompt.map((p) => p.prompt),
    ["a", "b", "c", "d"], // aggregation preserves input order despite parallelism
  );
  assert.ok(
    maxActive > 1,
    `expected parallel runs, max concurrent was ${maxActive}`,
  );
});

test("promptDistance (NCD) is 0 for identical, larger for different, normalized", () => {
  assert.equal(promptDistance("same text", "same text"), 0);
  assert.equal(promptDistance("SAME  text", "same text"), 0); // normalized
  // a one-word-swap template is closer than two unrelated sentences
  const near = promptDistance(
    "Update the architecture section of CLAUDE.md.",
    "Update the testing section of CLAUDE.md.",
  );
  const far = promptDistance(
    "Add a dark-mode toggle to the settings page.",
    "Why is this regex throwing an exception?",
  );
  assert.ok(near < far);
  assert.ok(near < 0.3, `template pair should be < 0.3, got ${String(near)}`);
});

test("checkPromptDiversity flags too-few and too-similar sets", () => {
  // Too few (default min 10)
  const few = checkPromptDiversity(["a", "b", "c"]);
  assert.ok(few.some((i) => i.kind === "too-few"));

  // Near-duplicate pair (override min so only the NCD distance is tested)
  const dup = checkPromptDiversity(
    [
      "Write a test for my hook.",
      "Write a test for my hook!",
      "Totally different prompt here.",
    ],
    { minPrompts: 1 },
  );
  assert.ok(dup.some((i) => i.kind === "too-similar"));

  // A genuinely varied set of 10 distinct prompts passes clean.
  const varied = [
    "Add a dark-mode toggle to the settings page.",
    "Why is this regex throwing an exception?",
    "Rename the chargeCard function across the billing module.",
    "Write a unit test for the pagination helper.",
    "Refactor the auth middleware to use async/await.",
    "Document the public API in the README.",
    "Investigate the memory leak in the worker pool.",
    "Set up a GitHub Action that runs the linter on push.",
    "Convert these CommonJS modules to ESM.",
    "Optimize the SQL query behind the dashboard.",
  ];
  assert.deepEqual(checkPromptDiversity(varied), []);
});

test("assertPromptDiversity throws with an actionable message", () => {
  assert.throws(() => {
    assertPromptDiversity(["one", "two"]);
  }, /at least 10/);
});

test("measureTriggerRateWith rejects a too-small prompt set by default (no model run)", async () => {
  let calls = 0;
  const runner = (): Promise<{ code: number; stdout: string }> => {
    calls++;
    return Promise.resolve({ code: 0, stdout: "" });
  };
  await assert.rejects(
    fakeTrigger(
      { pluginDir: "/p", prompts: ["just one"], fired: () => true },
      runner,
    ),
    /not eval-ready|at least 10/,
  );
  assert.equal(calls, 0, "must reject before any model run");
});

test("runEvalWith scores a check vocabulary across trials: one 0/1 metric per check, keyed by label", async () => {
  const stream =
    JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }],
      },
    }) +
    "\n" +
    JSON.stringify({ type: "result", result: "all done", num_turns: 1 });

  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({ code: 0, stdout: stream });

  const report = await runEvalWith(
    {
      env: INHERIT,
      task: "do the thing",
      checks: [tool("Bash"), output("done"), tool("Read")],
      trials: 3,
      spacingSec: 0,
    },
    runner,
  );
  // No `arms`: one arm, named "default".
  const arm = report.arms.default;
  assert.equal(arm?.runs, 3);
  assert.deepEqual(report.checks, {
    "tool(Bash)": { kind: "tool", name: "Bash" },
    "output(done)": { kind: "output", matcher: "done", regex: false },
    "tool(Read)": { kind: "tool", name: "Read" },
  });
  assert.equal(arm.metrics["tool(Bash)"], 1); // Bash used every trial
  assert.equal(arm.stats["tool(Bash)"]?.passK, 1);
  assert.equal(arm.stats["tool(Bash)"]?.successes, 3); // a 0/1 metric
  assert.equal(arm.metrics["output(done)"], 1); // "done" in output every trial
  assert.equal(arm.metrics["tool(Read)"], 0); // Read never used
  assert.equal(arm.stats["tool(Read)"]?.passK, 0);
  assert.ok(formatEvalReport(report).includes("tool(Bash)=1.00"));
});

test("a checks-scored run aggregates usage like any other (the cost source)", async () => {
  // Each trial's `result` event carries cost/tokens; the report aggregates them
  // whichever way the trials are scored.
  const stream = JSON.stringify({
    type: "result",
    result: "ok",
    num_turns: 1,
  }).replace(
    /}$/,
    ',"total_cost_usd":0.02,"duration_ms":1000,"usage":{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":10}}',
  );
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({ code: 0, stdout: stream });

  const report = await runEvalWith(
    {
      env: INHERIT,
      task: "t",
      checks: [output("ok")],
      trials: 2,
      spacingSec: 0,
    },
    runner,
  );
  // 2 trials × $0.02 = $0.04 total, tokens summed across trials.
  const usage = report.arms.default?.usage;
  assert.ok(Math.abs((usage?.totalCostUsd ?? 0) - 0.04) < 1e-9);
  assert.equal(usage?.totalInputTokens, 200);
  assert.equal(usage?.totalOutputTokens, 100);
  assert.equal(usage?.totalCacheReadTokens, 20);
  assert.equal(usage?.meanDurationMs, 1000);
});

test("a checks-scored A/B carries each arm's usage", async () => {
  const stream = JSON.stringify({
    type: "result",
    result: "ok",
    num_turns: 1,
  }).replace(/}$/, ',"total_cost_usd":0.01,"usage":{"output_tokens":5}}');
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({ code: 0, stdout: stream });

  const report = await runEvalWith(
    {
      env: INHERIT,
      arms: { a: {}, b: {} },
      task: "t",
      checks: [output("ok")],
      trials: 2,
      spacingSec: 0,
    },
    runner,
  );
  // Each arm ran 2 trials × $0.01.
  assert.ok(Math.abs((report.arms.a?.usage.totalCostUsd ?? 0) - 0.02) < 1e-9);
  assert.ok(Math.abs((report.arms.b?.usage.totalCostUsd ?? 0) - 0.02) < 1e-9);
  assert.equal(report.arms.a?.usage.totalOutputTokens, 10);
});

/** A plugin work tree `<dir>` named `name` with one skill `foo`. */
function pluginTree(prefix: string, name = "myplug"): string {
  const dir = makeTmpDir(prefix);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "skills", "foo"), { recursive: true });
  writeFileSync(
    join(dir, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name, version: "0.0.0" }),
  );
  writeFileSync(
    join(dir, "skills", "foo", "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\n\n# Procedure\nrun the expensive thing\n",
  );
  return asWorkTree(dir);
}

/** A runner that records each run's args and the body of `foo` it was handed. */
function skillBodyRunner(): {
  seen: AgentRunArgs[];
  bodies: string[];
  runner: AgentRunner;
} {
  const seen: AgentRunArgs[] = [];
  const bodies: string[] = [];
  const runner: AgentRunner = (a) => {
    seen.push(a);
    const dir = a.pluginDirs?.[0];
    if (dir !== undefined)
      bodies.push(
        readFileSync(join(dir, "skills", "foo", "SKILL.md"), "utf-8"),
      );
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };
  return { seen, bodies, runner };
}

test("a one-arm eval with stubSkillBodies stubs the extension's snapshot, never the source, and removes it", async () => {
  const dir = pluginTree("measure-stub");
  const f = skillBodyRunner();
  const report = await runEvalWith(
    {
      env: INHERIT,
      task: "do foo",
      extensions: [{ kind: "plugin", dir }],
      stubSkillBodies: true,
      checks: [turns({ min: 1 })],
      trials: 1,
      spacingSec: 0,
    },
    f.runner,
  );
  assert.equal(report.arms.default?.runs, 1);
  // Guards: the run saw a STUBBED snapshot (body gone, frontmatter kept).
  assert.ok(f.bodies[0]?.includes("description: does foo"), "frontmatter kept");
  assert.ok(!f.bodies[0]?.includes("run the expensive thing"), "body stubbed");
  const used = f.seen[0]?.pluginDirs?.[0];
  // Guards: the snapshot is not the source, and the source keeps its body.
  assert.ok(used !== undefined && used !== dir, "a snapshot dir was used");
  assert.ok(
    readFileSync(join(dir, "skills", "foo", "SKILL.md"), "utf-8").includes(
      "run the expensive thing",
    ),
    "the source is never stubbed",
  );
  // Guards: the snapshot is removed with the trial's world.
  assert.ok(!existsSync(used), "the snapshot is removed afterward");
  cleanupTmpDir(dir);
});

test("loose skills are project files: the run gets them in its copy and no plugin dir", async () => {
  const f = skillBodyRunner();
  const cwds: string[] = [];
  const runner: AgentRunner = (a) => {
    cwds.push(
      readFileSync(
        join(a.cwd, ".claude", "skills", "foo", "SKILL.md"),
        "utf-8",
      ),
    );
    return f.runner(a);
  };
  const report = await runEvalWith(
    {
      env: INHERIT,
      task: "do foo",
      project: {
        files: {
          ".claude/skills/foo/SKILL.md":
            "---\nname: foo\ndescription: does foo\n---\nbody\n",
        },
      },
      checks: [turns({ min: 1 })],
      trials: 2,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(report.arms.default?.runs, 2);
  // Guards: each trial's copy carries the skill at the harness's skills path.
  assert.equal(cwds.length, 2);
  assert.ok(cwds[0]?.includes("description: does foo"));
  // Guards: nothing is packaged into a plugin, so no namespace is reported.
  assert.deepEqual(f.seen[0]?.pluginDirs, []);
  assert.equal(report.arms.default?.namespace, undefined);
});

test("runEvalWith refuses a retired key with its replacement (before any run)", async () => {
  const runner: AgentRunner = () => {
    throw new Error("runner should not run");
  };
  // A plain-JS file can still write a retired key; the type rules it out, so
  // the spec reaches runEvalWith through a guard, not a cast.
  const isSpec = (v: unknown): v is Parameters<typeof runEvalWith>[0] =>
    typeof v === "object" && v !== null;
  const old = (over: object) => {
    const spec: unknown = {
      env: INHERIT,
      task: "x",
      checks: [turns({ min: 1 })],
      ...over,
    };
    if (!isSpec(spec)) throw new Error("unreachable: a literal is an object");
    return spec;
  };
  // Guards: a spec-level retired key names its replacement, not "unknown field".
  await assert.rejects(
    runEvalWith(old({ skillsDir: "/s" }), runner),
    /skillsDir is gone: loose skills are part of a project/,
  );
  await assert.rejects(
    runEvalWith(old({ fixture: { a: "1" } }), runner),
    /fixture is gone: use `project: \{ files \}`/,
  );
  // Guards: an arm's retired key is refused the same way, naming the arm.
  await assert.rejects(
    runEvalWith(
      old({
        arms: { on: { pluginDir: "/p" } },
        checks: undefined,
        measure: () => ({}),
      }),
      runner,
    ),
    /arm "on" uses a retired key:\n {2}pluginDir is gone: use `extensions/,
  );
});

test("runEvalWith refuses a malformed project at the boundary (before any run)", async () => {
  const runner: AgentRunner = () => {
    throw new Error("runner should not run");
  };
  const isSpec = (v: unknown): v is Parameters<typeof runEvalWith>[0] =>
    typeof v === "object" && v !== null;
  const spec = (over: object) => {
    const raw: unknown = {
      env: INHERIT,
      task: "x",
      checks: [turns({ min: 1 })],
      ...over,
    };
    if (!isSpec(raw)) throw new Error("unreachable: a literal is an object");
    return raw;
  };
  // Guards: a plain-JS eval with both keys on the one arm's project is
  // refused before a token is spent, never read as one of the two.
  await assert.rejects(
    runEvalWith(spec({ project: { dir: ".", files: {} } }), runner),
    /not both/,
  );
  // Guards: an arm's files key that climbs out is refused naming the arm
  // and the field, before the world is planned.
  await assert.rejects(
    runEvalWith(
      spec({ arms: { on: { project: { files: { "../x": "" } } } } }),
      runner,
    ),
    /arm "on": project files\["\.\.\/x"\]: must be a relative path inside/,
  );
  // Guards: an extension kind the harness does not load in an eval is refused
  // naming the arm and the kinds it does load, before the world is planned.
  await assert.rejects(
    runEvalWith(
      spec({ arms: { on: { extensions: [{ kind: "theme", dir: "." }] } } }),
      runner,
    ),
    /arm "on": .* loads only plugin extensions in an eval run/,
  );
});

test("runEvalWith: an ARM may load an extension; only it installs, under its plugin's name", async () => {
  const dir = pluginTree("arm-extension");
  const f = skillBodyRunner();
  const report = await runEvalWith(
    {
      env: INHERIT,
      arms: { on: { extensions: [{ kind: "plugin", dir }] }, off: {} },
      task: "do foo",
      checks: [turns({ min: 1 })],
      trials: 1,
      spacingSec: 0,
    },
    f.runner,
  );
  const installed = f.seen.filter((a) => (a.pluginDirs ?? []).length > 0);
  // Guards: only the `on` arm loads a plugin dir.
  assert.equal(installed.length, 1, "only the `on` arm installed anything");
  // Guards: unstubbed, the snapshot keeps the body (a judged check needs it).
  assert.ok(f.bodies[0]?.includes("run the expensive thing"), "body kept");
  // Guards: the snapshot is removed with its world.
  assert.ok(
    !existsSync(installed[0]?.pluginDirs?.[0] ?? ""),
    "snapshot removed",
  );
  // Guards: the namespace is the plugin's declared name, per arm.
  assert.equal(report.arms.on?.namespace, "myplug");
  assert.equal(report.arms.off?.namespace, undefined);
  cleanupTmpDir(dir);
});

test("a refused arm world stops the eval before any run, and leaves no run dir", async () => {
  // A name no other test uses, so a leaked snapshot of THIS plugin is found
  // among the run dirs other test files make in parallel.
  const marker = `leak-probe-${String(process.pid)}-${String(Date.now())}`;
  const good = pluginTree("arm-good", marker);
  // A link that leaves the plugin: its copy would reach outside the world.
  const escaping = makeTmpDir("arm-escaping-link");
  symlinkSync(tmpdir(), join(escaping, "out"));
  const f = skillBodyRunner();
  const leaked = (): string[] =>
    readdirSync(tmpdir())
      .filter((n) => n.startsWith("testbud-harness-"))
      .flatMap((n) => {
        const ext = join(tmpdir(), n, "ext");
        return existsSync(ext)
          ? readdirSync(ext).map((e) =>
              join(ext, e, ".claude-plugin", "plugin.json"),
            )
          : [];
      })
      .filter(
        (m) => existsSync(m) && readFileSync(m, "utf-8").includes(marker),
      );
  await assert.rejects(
    runEvalWith(
      {
        env: INHERIT,
        arms: {
          on: { extensions: [{ kind: "plugin", dir: good }] },
          bad: { extensions: [{ kind: "plugin", dir: escaping }] },
        },
        task: "do foo",
        trials: 1,
        spacingSec: 0,
        measure: () => ({ ok: true }),
      },
      f.runner,
    ),
    /links that leave/,
  );
  // Guards: every arm's world is built before trial 1, so nothing ran.
  assert.equal(f.seen.length, 0, "the refusal came before any run");
  // Guards: the `on` arm's world, built first, was removed, not leaked.
  assert.deepEqual(leaked(), [], "no snapshot of the good arm left behind");
  cleanupTmpDir(good);
  cleanupTmpDir(escaping);
});

// --- unknown spec fields are REFUSED, not dropped (issue #307, second ask). A
// `.eval.mjs` file is plain JS: nothing type-checks the object it hands over, so a
// stray key used to vanish and the run reported a confident number about nothing.

test("runEvalWith refuses an unknown top-level field of a one-arm spec, with a did-you-mean", async () => {
  const runner: AgentRunner = () => {
    throw new Error("runner should not run");
  };
  const bad = {
    env: INHERIT,
    task: "x",
    checks: [turns({ min: 1 })],
    extension: [], // typo of extensions
  } as unknown as Parameters<typeof runEvalWith>[0];
  await assert.rejects(runEvalWith(bad, runner), (e: unknown) => {
    const msg = (e as Error).message;
    assert.match(msg, /runEval: unknown EvalSpec field "extension"/);
    assert.match(msg, /did you mean `extensions`/);
    return true;
  });
  // A trigger-rate-only field is the case that bit: refused by name.
  const foreign = {
    env: INHERIT,
    task: "x",
    checks: [turns({ min: 1 })],
    prompts: ["a"],
  } as unknown as Parameters<typeof runEvalWith>[0];
  await assert.rejects(
    runEvalWith(foreign, runner),
    /unknown EvalSpec field "prompts"/,
  );
});

test("runEvalWith refuses an unknown field on the spec AND on an arm", async () => {
  const runner: AgentRunner = () => {
    throw new Error("runner should not run");
  };
  const badArm = {
    arms: { on: { projects: "/p" } },
    task: "x",
    measure: () => ({}),
  } as unknown as Parameters<typeof runEvalWith>[0];
  await assert.rejects(
    runEvalWith(badArm, runner),
    /runEval: unknown EvalArm field "projects" on arm "on".*did you mean `project`/s,
  );
  // Plain JS can write it; the type rules it out, so it reaches runEvalWith
  // through a guard, not a cast.
  const raw: unknown = {
    arms: { on: { userSettings: {} } },
    task: "x",
    measure: () => ({}),
  };
  const isSpec = (v: unknown): v is Parameters<typeof runEvalWith>[0] =>
    typeof v === "object" && v !== null;
  if (!isSpec(raw)) throw new Error("unreachable: a literal is an object");
  const harnessKeyOnArm = raw;
  // Guards: `userSettings` is a harness test's key; on an arm it is refused
  // before a run, never read as the arm's settings or dropped.
  await assert.rejects(
    runEvalWith(harnessKeyOnArm, runner),
    /runEval: unknown EvalArm field "userSettings" on arm "on"/,
  );
  const badSpec = {
    arms: {},
    task: "x",
    mesure: () => ({}),
  } as unknown as Parameters<typeof runEvalWith>[0];
  await assert.rejects(
    runEvalWith(badSpec, runner),
    /runEval: unknown EvalSpec field "mesure".*did you mean `measure`/s,
  );
});

test("measureTriggerRateWith refuses an unknown TriggerRateSpec field", async () => {
  const runner: AgentRunner = () => {
    throw new Error("runner should not run");
  };
  const bad = {
    pluginDir: "/p",
    prompts: ["x"],
    fired: () => true,
    minPrompts: 1,
    checks: [],
  } as unknown as Parameters<typeof measureTriggerRateWith>[0];
  await assert.rejects(
    fakeTrigger(bad, runner),
    /measureTriggerRate: unknown TriggerRateSpec field "checks"/,
  );
});

/** One arm's report over 0/1 check metrics: each key passed `k` of `n`. */
function checkArmReport(
  passed: Readonly<Record<string, number>>,
  n: number,
  namespace?: string,
) {
  const rows = Array.from({ length: n }, (_, i) =>
    Object.fromEntries(Object.entries(passed).map(([key, k]) => [key, i < k])),
  );
  return {
    runs: n,
    metrics: aggregate(rows),
    stats: aggregateStats(rows),
    usage: zeroUsage,
    unansweredStubCalls: [],
    ...(namespace === undefined ? {} : { namespace }),
  };
}

test("skillZeroNote: every skill() check at 0% names the namespace; a partial rate does not", () => {
  const checks = {
    "skill(foo)": { kind: "skill", id: "foo" },
    turns: { kind: "turns" },
  };
  const out = skillZeroNote(
    checkArmReport({ "skill(foo)": 0, turns: 3 }, 3, "my-plugin"),
    checks,
  );
  assert.match(out ?? "", /nothing resolved for ANY skill\(\) check/);
  assert.match(out ?? "", /installed under `my-plugin`/);
  assert.match(out ?? "", /`my-plugin:<skill>`/);
  // Without a namespace the advice still names the namespaced form.
  assert.match(
    skillZeroNote(checkArmReport({ "skill(foo)": 0 }, 3), checks) ?? "",
    /NAMESPACED id/,
  );
  // A PARTIAL rate is a real measurement and is left alone; so is an arm with
  // no skill() check at all, and one that ran nothing.
  assert.equal(
    skillZeroNote(checkArmReport({ "skill(foo)": 1 }, 3), checks),
    undefined,
  );
  assert.equal(
    skillZeroNote(checkArmReport({ "tool(Bash)": 0 }, 3), {
      "tool(Bash)": { kind: "tool", name: "Bash" },
    }),
    undefined,
  );
  assert.equal(skillZeroNote(checkArmReport({}, 0), checks), undefined);
});

test("formatEvalReport prints the skill() note under the arm it is about, only for a checks run", () => {
  const report: EvalReport = {
    name: "fires",
    trials: 3,
    totalCostUsd: 0,
    aborted: false,
    arms: {
      off: checkArmReport({ "skill(x:y)": 0 }, 3, "x"),
      on: checkArmReport({ "skill(x:y)": 2 }, 3, "x"),
    },
    checks: { "skill(x:y)": { kind: "skill", id: "x:y" } },
  };
  const out = formatEvalReport(report);
  assert.match(out, /off: ⚠ nothing resolved for ANY skill\(\) check/);
  assert.doesNotMatch(out, /on: ⚠ nothing resolved/);
  const measured: EvalReport = { ...report, checks: undefined };
  assert.doesNotMatch(formatEvalReport(measured), /nothing resolved/);
});

test("checkMetricKeys keys each check by its label, numbering a repeated one", () => {
  const keys = checkMetricKeys([
    output("done"),
    tool("Bash"),
    output("done"),
    output("done"),
  ]).map(([k]) => k);
  assert.deepEqual(keys, [
    "output(done)",
    "tool(Bash)",
    "output(done) #2",
    "output(done) #3",
  ]);
});

test("runEvalWith honors a per-arm model override (model = a harness arm)", async () => {
  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };
  await runEvalWith(
    {
      env: INHERIT,
      arms: {
        cheap: { model: "claude-haiku-4-5-20251001" }, // arm overrides
        prod: {}, // falls back to the eval-level model
      },
      task: "t",
      trials: 1,
      model: "claude-sonnet-4-6", // eval-level default
      spacingSec: 0,
      measure: () => ({ ok: true }),
    },
    runner,
  );
  const byArm = (m: string) => seen.find((a) => a.model === m);
  assert.ok(byArm("claude-haiku-4-5-20251001"), "cheap arm used its override");
  assert.ok(byArm("claude-sonnet-4-6"), "prod arm used the eval-level model");
});

test("a one-arm eval with interceptTools: auto-wires the PreToolUse hook + env round-trip", async () => {
  let seenSettings = "";
  let seenEnv: Record<string, string> | undefined;
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seenEnv = a.env;
    seenSettings =
      a.settingsFile === undefined ? "" : readFileSync(a.settingsFile, "utf-8");
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };

  const report = await runEvalWith(
    {
      env: INHERIT,
      task: "push the release branch",
      // an arm hook already present → the intercept hook APPENDS, never clobbers
      settings: {
        hooks: {
          PreToolUse: [
            { matcher: "Write", hooks: [{ type: "command", command: "true" }] },
          ],
        },
      },
      interceptTools: [
        {
          tool: "Bash",
          when: { command: /push origin main/ },
          denyReason: "ok",
        },
      ],
      checks: [turns({ min: 1 })],
      trials: 1,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(report.arms.default?.runs, 1);

  // settings.json keeps the existing hook AND appends the intercept hook (Bash).
  const settings = JSON.parse(seenSettings) as {
    hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
  };
  assert.equal(settings.hooks.PreToolUse.length, 2);
  assert.equal(settings.hooks.PreToolUse[0].matcher, "Write"); // existing, untouched
  const entry = settings.hooks.PreToolUse[1];
  assert.equal(entry.matcher, "Bash");
  assert.match(entry.hooks[0].command, /intercept-tool/);

  // the intercept list rides TESTBUD_INTERCEPT_TOOLS, RegExp matcher preserved.
  const parsed = parseIntercepts(seenEnv?.TESTBUD_INTERCEPT_TOOLS ?? "");
  assert.equal(parsed[0]?.tool, "Bash");
  assert.equal(parsed[0]?.denyReason, "ok");
  assert.ok(parsed[0]?.when?.command instanceof RegExp);
});

test("a one-arm eval without interceptTools sets no intercept env or hook", async () => {
  let seenEnv: Record<string, string> | undefined;
  let hadSettings = true;
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seenEnv = a.env;
    hadSettings = a.settingsFile !== undefined;
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };
  await runEvalWith(
    {
      env: INHERIT,
      task: "do a thing",
      checks: [turns({ min: 1 })],
      trials: 1,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(seenEnv, undefined);
  assert.equal(hadSettings, false);
});

test("isDatedModel(): dated id is honest, floating alias is not", () => {
  assert.equal(isDatedModel("claude-haiku-4-5-20251001"), true);
  assert.equal(isDatedModel("claude-3-5-sonnet-20241022"), true);
  assert.equal(isDatedModel("haiku"), false);
  assert.equal(isDatedModel("claude-sonnet-4-6"), false); // version, not a date
});

test("runEvalWith warns when an eval cache rides a floating model alias", async () => {
  const dir = makeTmpDir();
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  const base = {
    env: INHERIT,
    arms: { a: {} },
    task: "t",
    trials: 1,
    spacingSec: 0,
    cache: "readwrite" as const,
    cacheDir: dir,
    measure: () => ({ ok: true }),
  };

  const origEnv = process.env.GITHUB_ACTIONS;
  const logs: string[] = [];
  const warns: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (m?: unknown) => logs.push(String(m));
  console.warn = (m?: unknown) => warns.push(String(m));
  try {
    // CI path: a GitHub `::warning::` annotation.
    process.env.GITHUB_ACTIONS = "true";
    await runEvalWith({ ...base, model: "haiku" }, runner);
    assert.ok(
      logs.some(
        (l) => l.startsWith("::warning::") && l.includes("floating alias"),
      ),
    );

    // Non-CI path: a plain stderr warning.
    delete process.env.GITHUB_ACTIONS;
    await runEvalWith({ ...base, model: "sonnet" }, runner);
    assert.ok(warns.some((w) => w.includes("floating alias")));

    // A dated id is honest → no warning at all.
    logs.length = 0;
    warns.length = 0;
    await runEvalWith({ ...base, model: "claude-haiku-4-5-20251001" }, runner);
    assert.equal(warns.length, 0);
    assert.equal(logs.filter((l) => l.startsWith("::warning::")).length, 0);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    if (origEnv === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = origEnv;
  }
  cleanupTmpDir(dir);
});

test("runEvalWith cache invalidates when an extension's contents change", async () => {
  const cacheDir = makeTmpDir();
  const plugin = asWorkTree(makeTmpDir());
  writeFileSync(join(plugin, "SKILL.md"), "v1");
  let calls = 0;
  const counting = (): Promise<{ code: number; stdout: string }> => {
    calls++;
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };
  const spec = (cache: "readwrite" | "read") => ({
    env: INHERIT,
    arms: { a: { extensions: [{ kind: "plugin" as const, dir: plugin }] } },
    task: "t",
    trials: 1,
    spacingSec: 0,
    model: "claude-haiku-4-5-20251001", // dated → no floating-alias warning
    cache,
    cacheDir,
    measure: () => ({ ok: true }),
  });

  await runEvalWith(spec("readwrite"), counting); // record
  assert.equal(calls, 1);
  await runEvalWith(spec("read"), counting); // same content → replay, no call
  assert.equal(calls, 1);

  writeFileSync(join(plugin, "SKILL.md"), "v2"); // edit a skill in the plugin
  await runEvalWith(spec("read"), counting); // cache miss → runner called again
  assert.equal(calls, 2);

  cleanupTmpDir(cacheDir);
  cleanupTmpDir(plugin);
});

test("runEvalWith cache does not replay a full-body run for a stubbed one", async () => {
  const cacheDir = makeTmpDir();
  const plugin = asWorkTree(makeTmpDir());
  mkdirSync(join(plugin, "skills", "s"), { recursive: true });
  writeFileSync(
    join(plugin, "skills", "s", "SKILL.md"),
    "---\nname: s\ndescription: d\n---\nthe full body\n",
  );
  let calls = 0;
  const counting = (): Promise<{ code: number; stdout: string }> => {
    calls++;
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };
  const spec = (cache: "readwrite" | "read", stubSkillBodies: boolean) => ({
    env: INHERIT,
    arms: { a: { extensions: [{ kind: "plugin" as const, dir: plugin }] } },
    task: "t",
    trials: 1,
    spacingSec: 0,
    model: "claude-haiku-4-5-20251001", // dated → no floating-alias warning
    cache,
    cacheDir,
    stubSkillBodies,
    measure: () => ({ ok: true }),
  });

  await runEvalWith(spec("readwrite", false), counting); // record full bodies
  assert.equal(calls, 1);
  // Guards: stubbing changes what the model sees, so it is a different world.
  await runEvalWith(spec("read", true), counting);
  assert.equal(calls, 2);

  cleanupTmpDir(cacheDir);
  cleanupTmpDir(plugin);
});

test("stubSkillBodies with no arm that installs a skill is refused", async () => {
  await assert.rejects(
    runEvalWith(
      {
        env: INHERIT,
        task: "x",
        stubSkillBodies: true,
        checks: [turns({ min: 1 })],
        trials: 1,
      },
      () => Promise.resolve({ code: 0, stdout: "" }),
    ),
    /requires `extensions`/,
  );
});

test("a checks-scored A/B scores checks per arm; compare reads significance by label", async () => {
  const skillStream =
    JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t1", name: "Skill", input: {} }],
      },
    }) +
    "\n" +
    JSON.stringify({ type: "result", num_turns: 1 });
  const plain = JSON.stringify({ type: "result", num_turns: 1 });

  // `gated` arm (it has settings) always fires the Skill; `vanilla` never does.
  const runner = (a: AgentRunArgs): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: a.settingsFile !== undefined ? skillStream : plain,
    });

  const report = await runEvalWith(
    {
      env: INHERIT,
      task: "do it",
      arms: {
        vanilla: {},
        gated: { settings: { hooks: {} } },
      },
      checks: [tool("Skill")],
      trials: 4,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(report.arms.gated?.metrics["tool(Skill)"], 1); // fires every trial
  assert.equal(report.arms.vanilla?.metrics["tool(Skill)"], 0); // never
  const cmp = compare(report, "vanilla", "gated")["tool(Skill)"];
  assert.equal(cmp?.gap, 1); // gated − vanilla
  assert.equal(cmp?.significant, true); // a clean 0 → 1 separation
  assert.equal(cmp?.verdict.kind, "better");
  assert.throws(() => compare(report, "nope", "gated"), /no arm "nope"/);
});

test("compare on a checks report: 3/3 against 0/3 is not significant, 10/10 against 0/10 is", async () => {
  const fired = JSON.stringify({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: "t1", name: "Skill", input: {} }],
    },
  });
  const done = JSON.stringify({ type: "result", num_turns: 1 });
  const runner = (a: AgentRunArgs): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: a.settingsFile !== undefined ? `${fired}\n${done}` : done,
    });
  const report = await runEvalWith(
    {
      env: INHERIT,
      task: "do it",
      arms: { vanilla: {}, gated: { settings: { hooks: {} } } },
      checks: [tool("Skill")],
      trials: 3,
      spacingSec: 0,
    },
    runner,
  );
  const cmp = compare(report, "vanilla", "gated")["tool(Skill)"];
  assert.equal(cmp?.gap, 1);
  assert.equal(cmp?.significant, false);
  const ten = await runEvalWith(
    {
      env: INHERIT,
      task: "do it",
      arms: { vanilla: {}, gated: { settings: { hooks: {} } } },
      checks: [tool("Skill")],
      trials: 10,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(
    compare(ten, "vanilla", "gated")["tool(Skill)"]?.significant,
    true,
  );
});

test("an A/B with stubSkillBodies stubs each arm's pluginDir (and cleans up)", async () => {
  const dir = makeTmpDir("arms-stub");
  // Two arms, each a plugin dir with the same skill but a different description.
  const make = (suffix: string): string => {
    const p = join(dir, suffix);
    mkdirSync(join(p, ".claude-plugin"), { recursive: true });
    mkdirSync(join(p, "skills", "foo"), { recursive: true });
    writeFileSync(
      join(p, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "myplug", version: "0.0.0" }),
    );
    writeFileSync(
      join(p, "skills", "foo", "SKILL.md"),
      `---\nname: foo\ndescription: variant ${suffix}\n---\n\n# Procedure\nrun the expensive thing ${suffix}\n`,
    );
    return asWorkTree(p);
  };
  const armA = make("a");
  const armB = make("b");

  const bodies: Record<string, string> = {};
  const usedDirs: string[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    for (const d of a.pluginDirs ?? []) {
      usedDirs.push(d);
      bodies[d] = readFileSync(join(d, "skills", "foo", "SKILL.md"), "utf-8");
    }
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };

  await runEvalWith(
    {
      env: INHERIT,
      task: "do foo",
      arms: {
        a: { extensions: [{ kind: "plugin", dir: armA }] },
        b: { extensions: [{ kind: "plugin", dir: armB }] },
        plain: {},
      },
      stubSkillBodies: true,
      checks: [tool("Skill")],
      trials: 1,
      spacingSec: 0,
    },
    runner,
  );
  // Each arm ran against a STUBBED snapshot (body gone, description kept), not
  // the original dir, and the snapshots were removed afterward.
  for (const md of Object.values(bodies)) {
    assert.ok(md.includes("description: variant"), "description kept");
    assert.ok(!md.includes("run the expensive thing"), "body stubbed");
  }
  for (const used of usedDirs) {
    assert.ok(used !== armA && used !== armB, "a packaged dir was used");
    assert.ok(!existsSync(used), "throwaway removed afterward");
  }
  cleanupTmpDir(dir);
});

/** A one-arm checks report: Bash passed 9 of 10 trials, the skill 4 of 10. */
const checksReport: EvalReport = {
  name: "gate",
  trials: 10,
  totalCostUsd: 0,
  aborted: false,
  arms: { default: checkArmReport({ "tool(Bash)": 9, "skill(vig:x)": 4 }, 10) },
  checks: {
    "tool(Bash)": { kind: "tool", name: "Bash" },
    "skill(vig:x)": { kind: "skill", id: "vig:x" },
  },
};

test("assertRates gates every check of a checks-scored report", () => {
  // gate: skill at 0.4 is below 0.8 → throws naming it
  assert.throws(() => {
    assertRates(checksReport, { min: 0.8 });
  }, /skill\(vig:x\): 40%/);
  assertRates(checksReport, { min: 0.3 }); // both above → no throw
});

test("assertRates: `per` overrides the threshold by check kind", () => {
  // A stricter per-kind threshold trips a check the global `min` would pass, and
  // the failure message reports that check's own min.
  assert.throws(() => {
    assertRates(checksReport, { min: 0.3, per: { skill: 0.5 } });
  }, /skill\(vig:x\): 40% ± 16% \(min 50%\)/);
  // A laxer per-kind threshold lets a low check pass while a strict global `min`
  // still gates the others — one call, two thresholds.
  assertRates(checksReport, { min: 0.8, per: { skill: 0.3 } });
});

test("runEval: rejects stubSkillBodies paired with a judged check", async () => {
  // The runner must never be reached — the guard throws first.
  const runner = (): Promise<{ code: number; stdout: string }> => {
    throw new Error("runner should not run");
  };
  await assert.rejects(
    runEvalWith(
      {
        env: INHERIT,
        extensions: [{ kind: "plugin", dir: "/tmp/does-not-matter" }],
        stubSkillBodies: true,
        task: "t",
        checks: [judged("is it good")],
      },
      runner,
    ),
    /stubSkillBodies` is for firing/,
  );
});

test("checkLabel labels a no-arg check by its kind alone", () => {
  // The fallback: a check with no name/id/event/path/matcher (e.g. `turns`)
  // renders as just its kind, not `kind(arg)`.
  assert.equal(checkLabel({ kind: "turns" }), "turns");
  assert.equal(checkLabel({ kind: "tool", name: "Bash" }), "tool(Bash)");
});

test("packageSkillsDir throws when the skills dir does not exist", () => {
  assert.throws(
    () => packageSkillsDir("/no/such/skills/dir"),
    /skillsDir not found/,
  );
});

test("packageSkillsDir follows a SYMLINKED skill directory (npm-linked skills)", () => {
  // 🔴 THE REGRESSION THIS PINS. `Dirent.isDirectory()` describes the ENTRY, not its
  // target: for a symlink to a directory it is FALSE. Skipping on it dropped symlinked
  // skills from the temp install SILENTLY — the run then fired nothing on any prompt
  // and reported 0% recall, which reads as a finding about the skill's description
  // rather than about the packaging. A symlinked skills tree is the ordinary shape
  // when skills ship as an npm package and are linked into `.claude/skills/`.
  const dir = makeTmpDir("symlinked-skill");
  const real = join(dir, "package", "beta");
  mkdirSync(real, { recursive: true });
  writeFileSync(
    join(real, "SKILL.md"),
    "---\nname: beta\ndescription: linked from a package\n---\n\n# Procedure\nrun it\n",
  );
  const skills = join(dir, "skills");
  mkdirSync(join(skills, "alpha"), { recursive: true });
  writeFileSync(
    join(skills, "alpha", "SKILL.md"),
    "---\nname: alpha\ndescription: a real directory\n---\n\n# Procedure\nrun it\n",
  );
  // The linked one, exactly as `npm`/a consumer would leave it: a RELATIVE link.
  symlinkSync(join("..", "package", "beta"), join(skills, "beta"));
  // A DANGLING link must not throw and must not count — statSync on it raises.
  symlinkSync(join("..", "package", "gone"), join(skills, "ghost"));

  const pkg = packageSkillsDir(skills);
  // Both skills present: the real directory AND the symlinked one.
  assert.ok(
    existsSync(join(pkg, "skills", "alpha", "SKILL.md")),
    "real dir missing",
  );
  assert.ok(
    existsSync(join(pkg, "skills", "beta", "SKILL.md")),
    "SYMLINKED skill missing — Dirent.isDirectory() answered about the link",
  );
  // The dangling link is simply not a skill, and it did not blow up the packaging.
  assert.ok(
    !existsSync(join(pkg, "skills", "ghost")),
    "dangling link was packaged",
  );
  // Content travelled, not just the name.
  assert.ok(
    readFileSync(join(pkg, "skills", "beta", "SKILL.md"), "utf-8").includes(
      "linked from a package",
    ),
  );
  rmSync(pkg, { recursive: true, force: true });
  cleanupTmpDir(dir);
});

test("stubbedPluginDir falls back to .claude/skills and tolerates a missing manifest", () => {
  const dir = makeTmpDir("stubbed-fallback");
  // No .claude-plugin/plugin.json (pluginName → undefined) and skills under
  // .claude/skills/ (skillsDirOf's fallback branch), not skills/.
  const skills = join(dir, ".claude", "skills", "foo");
  mkdirSync(skills, { recursive: true });
  writeFileSync(
    join(skills, "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\n\n# Procedure\nrun it\n",
  );
  // A stray NON-directory entry at the skills root — packageSkillsDir skips it.
  writeFileSync(join(dir, ".claude", "skills", "README.md"), "not a skill\n");
  const pkg = stubbedPluginDir(dir);
  const md = readFileSync(join(pkg, "skills", "foo", "SKILL.md"), "utf-8");
  assert.ok(md.includes("description: does foo")); // frontmatter kept
  assert.ok(!md.includes("run it")); // body stubbed
  // pluginName returned undefined → packageSkillsDir's default name.
  const manifest = JSON.parse(
    readFileSync(join(pkg, ".claude-plugin", "plugin.json"), "utf-8"),
  ) as { name: string };
  assert.equal(manifest.name, "testbud-loose-skills");
  rmSync(pkg, { recursive: true, force: true });
  cleanupTmpDir(dir);
});

test("measureTriggerRateWith stubs a real pluginDir's bodies (pluginDir + stub)", async () => {
  const dir = makeTmpDir("trigger-plugindir-stub");
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "skills", "foo"), { recursive: true });
  writeFileSync(
    join(dir, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "myplug", version: "0.0.0" }),
  );
  writeFileSync(
    join(dir, "skills", "foo", "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\n\n# Procedure\nrun the expensive thing\n",
  );

  let seenBody = "";
  let usedDir = "";
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    const pd = a.pluginDirs?.[0];
    if (pd !== undefined) {
      usedDir = pd;
      seenBody = readFileSync(join(pd, "skills", "foo", "SKILL.md"), "utf-8");
    }
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };

  await fakeTrigger(
    {
      pluginDir: dir,
      stubSkillBodies: true,
      prompts: ["do foo"],
      minPrompts: 1,
      fired: () => true,
      spacingSec: 0,
    },
    runner,
  );
  assert.ok(seenBody.includes("description: does foo"), "frontmatter kept");
  assert.ok(!seenBody.includes("run the expensive thing"), "body stubbed");
  assert.ok(usedDir && usedDir !== dir, "a packaged throwaway was used");
  assert.ok(!existsSync(usedDir), "throwaway removed afterward");
  cleanupTmpDir(dir);
});

test("packageSkillsDir builds a --plugin-dir from loose .claude/skills", () => {
  const dir = makeTmpDir("pkg-skills");
  const skills = join(dir, ".claude", "skills");
  mkdirSync(join(skills, "foo", "references"), { recursive: true });
  writeFileSync(
    join(skills, "foo", "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\nbody\n",
  );
  writeFileSync(join(skills, "foo", "references", "extra.md"), "ref\n");
  // a non-skill dir (no SKILL.md) is skipped
  mkdirSync(join(skills, "notaskill"), { recursive: true });

  const pluginDir = packageSkillsDir(skills);
  assert.ok(existsSync(join(pluginDir, ".claude-plugin", "plugin.json")));
  assert.ok(existsSync(join(pluginDir, "skills", "foo", "SKILL.md")));
  // recursive copy brings references/ along
  assert.ok(
    existsSync(join(pluginDir, "skills", "foo", "references", "extra.md")),
  );
  assert.ok(!existsSync(join(pluginDir, "skills", "notaskill")));
  const manifest = JSON.parse(
    readFileSync(join(pluginDir, ".claude-plugin", "plugin.json"), "utf-8"),
  ) as { name: string };
  assert.ok(manifest.name.length > 0);
  cleanupTmpDir(dir);
});

test("stubSkillBody keeps frontmatter, drops the body", () => {
  const out = stubSkillBody(
    "---\nname: foo\ndescription: does foo\ndisable-model-invocation: false\n---\n\n# Big procedure\nStep 1: read files\nStep 2: run commands\n",
  );
  // Frontmatter (the trigger surface) survives verbatim.
  assert.ok(/^---\nname: foo\ndescription: does foo/.test(out));
  // The expensive body is gone.
  assert.ok(!out.includes("Step 1: read files"));
  assert.ok(out.includes("trigger-test stub"));
  // No frontmatter → still produces a stub (no crash).
  assert.ok(stubSkillBody("just a body, no frontmatter").includes("stub"));
});

test("packageSkillsDir { stub } writes frontmatter-only skills (no body, no references)", () => {
  const dir = makeTmpDir("pkg-stub");
  const skills = join(dir, "skills");
  mkdirSync(join(skills, "foo", "references"), { recursive: true });
  writeFileSync(
    join(skills, "foo", "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\n\n# Procedure\nrun the whole thing\n",
  );
  writeFileSync(join(skills, "foo", "references", "big.md"), "x".repeat(5000));

  const pkg = packageSkillsDir(skills, { stub: true, name: "testbud" });
  const md = readFileSync(join(pkg, "skills", "foo", "SKILL.md"), "utf-8");
  assert.ok(md.includes("description: does foo")); // trigger surface kept
  assert.ok(!md.includes("run the whole thing")); // body stripped
  // references/ are not copied in stub mode (the body won't run).
  assert.ok(!existsSync(join(pkg, "skills", "foo", "references")));
  // plugin name preserved so `<name>:<skill>` still matches.
  const manifest = JSON.parse(
    readFileSync(join(pkg, ".claude-plugin", "plugin.json"), "utf-8"),
  ) as { name: string };
  assert.equal(manifest.name, "testbud");
  cleanupTmpDir(dir);
});

test("packageSkillsDir throws when the dir has no <name>/SKILL.md", () => {
  const dir = makeTmpDir("pkg-empty");
  mkdirSync(join(dir, "skills"), { recursive: true });
  assert.throws(() => packageSkillsDir(join(dir, "skills")), /No .*SKILL\.md/);
  cleanupTmpDir(dir);
});

test("measureTriggerRateWith accepts skillsDir, packaging it into a plugin dir", async () => {
  const dir = makeTmpDir("trigger-skillsdir");
  const skills = join(dir, ".claude", "skills");
  mkdirSync(join(skills, "foo"), { recursive: true });
  writeFileSync(
    join(skills, "foo", "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\nbody\n",
  );

  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };

  const report = await fakeTrigger(
    {
      skillsDir: skills,
      prompts: ["do foo"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => true,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(report.n, 1);
  // The runner saw a real packaged plugin dir (not the loose skills dir), and
  // it was cleaned up after the run.
  const used = seen[0]?.pluginDirs?.[0];
  assert.ok(used && used !== skills, "a packaged plugin dir was used");
  assert.ok(!existsSync(used), "the throwaway plugin dir is removed afterward");
  cleanupTmpDir(dir);
});

test("a SYMLINKED skill counts as a competitor in a real pluginDir", async () => {
  // The third site of the same defect, and the only one the installSet path cannot
  // reach: with `pluginDir` (no stub) the pool is counted on the USER'S OWN directory,
  // not on a merged temp copy, so a linked skill there is invisible to countSkills and
  // `competitors` comes back short. That number is what tells an author whether a run
  // had real selection pressure — understating it makes an isolated-looking run out of
  // a crowded one.
  const store = makeTmpDir("plugindir-store");
  for (const n of ["realOne", "linkedTwo"]) {
    mkdirSync(join(store, n), { recursive: true });
    writeFileSync(
      join(store, n, "SKILL.md"),
      `---\nname: ${n}\ndescription: does ${n}\n---\nbody\n`,
    );
  }
  const plug = makeTmpDir("plugindir-linked");
  mkdirSync(join(plug, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(plug, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "myplug", version: "0.0.0" }),
  );
  const skills = join(plug, "skills");
  mkdirSync(skills, { recursive: true });
  cpSyncForTest(join(store, "realOne"), join(skills, "realOne"), {
    recursive: true,
  });
  symlinkSync(join(store, "linkedTwo"), join(skills, "linkedTwo"));

  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  const report = await fakeTrigger(
    {
      pluginDir: plug,
      // 🔴 LOAD-BEARING: with the default `stubSkillBodies: true` the pool is counted
      // on a temp COPY (real directories), so the symlink never reaches countSkills.
      // Only the un-stubbed path counts the user's own directory as it lies on disk.
      stubSkillBodies: false,
      prompts: ["do it"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => true,
      spacingSec: 0,
    },
    runner,
  );
  // Two skills in the pool, one of them under test → exactly one competitor.
  assert.equal(
    report.competitors,
    1,
    "countSkills skipped the SYMLINKED skill — the competitor pool was understated",
  );
  cleanupTmpDir(plug);
  cleanupTmpDir(store);
});

test("installSet + the competitor count follow SYMLINKED skills too", async () => {
  // Sibling of the packageSkillsDir case: the same `Dirent.isDirectory()` defect sat
  // in copySkillsInto (the installSet merge) and in countSkills (the pool behind
  // `competitors`). Linked skills were dropped from BOTH — so a run under real
  // selection pressure reported a competitor count short by however many were linked,
  // and the missing ones could not be selected at all. Driven through the public
  // measureTriggerRateWith with a FAKE runner: no model, no key, no cost.
  const store = makeTmpDir("linked-store"); // where the package really lives
  for (const n of ["linkedFoo", "linkedBar"]) {
    mkdirSync(join(store, n), { recursive: true });
    writeFileSync(
      join(store, n, "SKILL.md"),
      `---\nname: ${n}\ndescription: does ${n}\n---\nbody\n`,
    );
  }
  const ut = makeTmpDir("ut-linked");
  symlinkSync(join(store, "linkedFoo"), join(ut, "linkedFoo"));
  const others = makeTmpDir("others-linked");
  symlinkSync(join(store, "linkedBar"), join(others, "linkedBar"));
  // A dangling link in the competitor set must be skipped, not thrown on.
  symlinkSync(join(store, "vanished"), join(others, "ghost"));

  let pluginDirSeen: string | undefined;
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    pluginDirSeen ??= a.pluginDirs?.[0];
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };
  const report = await fakeTrigger(
    {
      skillsDir: ut,
      installSet: [others],
      prompts: ["do foo"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => true,
      spacingSec: 0,
    },
    runner,
  );
  // Both halves in one number: the under-test skill had to survive packaging AND the
  // linked competitor had to survive the merge, or this is 0.
  assert.equal(
    report.competitors,
    1,
    "a SYMLINKED skill was dropped from the competitor pool",
  );
  assert.ok(pluginDirSeen, "the runner never saw a plugin dir");
  cleanupTmpDir(others);
  cleanupTmpDir(ut);
  cleanupTmpDir(store);
});

test("packageInstallSet merges under-test + competitors (under-test wins a collision)", () => {
  const base = makeTmpDir("under-test"); // loose skills dir of the skill under test
  mkdirSync(join(base, "mine"), { recursive: true });
  writeFileSync(
    join(base, "mine", "SKILL.md"),
    "---\nname: mine\ndescription: D\n---\nUNDERTEST\n",
  );
  mkdirSync(join(base, "dup"), { recursive: true }); // collides with a competitor
  writeFileSync(
    join(base, "dup", "SKILL.md"),
    "---\nname: dup\ndescription: mine\n---\nMINE\n",
  );

  const comp = makeTmpDir("competitor"); // a plugin-shaped competitor (skills/)
  const compSkills = join(comp, "skills");
  mkdirSync(join(compSkills, "rival"), { recursive: true });
  writeFileSync(
    join(compSkills, "rival", "SKILL.md"),
    "---\nname: rival\ndescription: R\n---\nRIVAL\n",
  );
  mkdirSync(join(compSkills, "dup"), { recursive: true });
  writeFileSync(
    join(compSkills, "dup", "SKILL.md"),
    "---\nname: dup\ndescription: theirs\n---\nTHEIRS\n",
  );
  // junk the merge must skip: a stray file (non-dir) and a dir with no SKILL.md
  writeFileSync(join(compSkills, "notes.txt"), "not a skill");
  mkdirSync(join(compSkills, "empty"), { recursive: true });

  const comp2 = makeTmpDir("competitor2"); // a .claude/skills-shaped competitor
  const cc = join(comp2, ".claude", "skills");
  mkdirSync(join(cc, "extra"), { recursive: true });
  writeFileSync(
    join(cc, "extra", "SKILL.md"),
    "---\nname: extra\ndescription: E\n---\nEXTRA\n",
  );

  const { dir, added } = packageInstallSet({
    underTestSrc: base,
    name: "testbud",
    installSet: [comp, comp2],
    stub: false,
  });
  // 'rival' (skills/) + 'extra' (.claude/skills/) added; 'dup' collided → not counted
  assert.equal(added, 2);
  assert.ok(existsSync(join(dir, "skills", "extra", "SKILL.md")));
  // named for the under-test plugin so `<name>:<skill>` ids still match `fired`
  const manifest = JSON.parse(
    readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf-8"),
  ) as { name: string };
  assert.equal(manifest.name, "testbud");
  assert.ok(existsSync(join(dir, "skills", "mine", "SKILL.md")));
  assert.ok(existsSync(join(dir, "skills", "rival", "SKILL.md")));
  // the under-test 'dup' won the collision (its body, not the competitor's)
  assert.match(
    readFileSync(join(dir, "skills", "dup", "SKILL.md"), "utf-8"),
    /MINE/,
  );
  rmSync(dir, { recursive: true, force: true });
  cleanupTmpDir(base);
  cleanupTmpDir(comp);
  cleanupTmpDir(comp2);
});

test("packageInstallSet throws (and cleans up) on a missing installSet source", () => {
  const ut = makeTmpDir("ut-ok");
  mkdirSync(join(ut, "mine"), { recursive: true });
  writeFileSync(
    join(ut, "mine", "SKILL.md"),
    "---\nname: mine\ndescription: D\n---\nbody\n",
  );
  assert.throws(
    () =>
      packageInstallSet({
        underTestSrc: ut,
        name: "n",
        installSet: ["/no/such/install/source"],
        stub: false,
      }),
    /installSet source not found/,
  );
  cleanupTmpDir(ut);
});

test("packageInstallSet stubs bodies and throws on an empty under-test source", () => {
  const empty = makeTmpDir("ut-empty"); // no <name>/SKILL.md
  const comp = makeTmpDir("comp2");
  mkdirSync(join(comp, "x"), { recursive: true });
  writeFileSync(
    join(comp, "x", "SKILL.md"),
    "---\nname: x\ndescription: X\n---\nbody\n",
  );
  assert.throws(
    () =>
      packageInstallSet({
        underTestSrc: empty,
        name: "n",
        installSet: [comp],
        stub: false,
      }),
    /skill-under-test/,
  );

  const ut = makeTmpDir("ut2");
  mkdirSync(join(ut, "mine"), { recursive: true });
  writeFileSync(
    join(ut, "mine", "SKILL.md"),
    "---\nname: mine\ndescription: D\n---\nSECRET BODY\n",
  );
  const { dir } = packageInstallSet({
    underTestSrc: ut,
    name: "n",
    installSet: [comp],
    stub: true,
  });
  const md = readFileSync(join(dir, "skills", "mine", "SKILL.md"), "utf-8");
  assert.ok(md.includes("description: D") && !md.includes("SECRET BODY"));
  rmSync(dir, { recursive: true, force: true });
  cleanupTmpDir(empty);
  cleanupTmpDir(comp);
  cleanupTmpDir(ut);
});

test("measureTriggerRateWith installSet measures the whole-harness tier", async () => {
  const ut = makeTmpDir("ut-skills");
  mkdirSync(join(ut, "foo"), { recursive: true });
  writeFileSync(
    join(ut, "foo", "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\nbody\n",
  );
  const others = makeTmpDir("others");
  mkdirSync(join(others, "bar"), { recursive: true });
  writeFileSync(
    join(others, "bar", "SKILL.md"),
    "---\nname: bar\ndescription: does bar\n---\nbody\n",
  );

  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };
  const report = await fakeTrigger(
    {
      skillsDir: ut,
      installSet: [others],
      prompts: ["do foo"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => true,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(report.competitors, 1); // 'bar' co-installed as a competitor
  const used = seen[0]?.pluginDirs?.[0];
  assert.ok(used && !existsSync(used), "combined plugin dir cleaned up after");
  assert.ok(formatTriggerRateReport(report).includes("whole-harness"));
  cleanupTmpDir(ut);
  cleanupTmpDir(others);
});

test("measureTriggerRateWith installSet works from a pluginDir under-test source", async () => {
  const plugin = makeTmpDir("ut-plugin"); // a real plugin (manifest + skills/)
  mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(plugin, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "vig", version: "0.0.0" }),
  );
  mkdirSync(join(plugin, "skills", "foo"), { recursive: true });
  writeFileSync(
    join(plugin, "skills", "foo", "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\nbody\n",
  );
  const others = makeTmpDir("others-p");
  mkdirSync(join(others, "bar"), { recursive: true });
  writeFileSync(
    join(others, "bar", "SKILL.md"),
    "---\nname: bar\ndescription: does bar\n---\nbody\n",
  );
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  const report = await fakeTrigger(
    {
      pluginDir: plugin,
      installSet: [others],
      prompts: ["do foo"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => true,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(report.competitors, 1);
  cleanupTmpDir(plugin);
  cleanupTmpDir(others);
});

test("measureTriggerRateWith installSet still requires a skill-under-test source", async () => {
  const others = makeTmpDir("others-only");
  mkdirSync(join(others, "bar"), { recursive: true });
  writeFileSync(
    join(others, "bar", "SKILL.md"),
    "---\nname: bar\ndescription: does bar\n---\nbody\n",
  );
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({ code: 0, stdout: "" });
  await assert.rejects(
    () =>
      fakeTrigger(
        {
          installSet: [others], // no pluginDir / skillsDir under test
          prompts: ["a", "b"],
          minPrompts: 1,
          minDistance: 0,
          fired: () => true,
          spacingSec: 0,
        },
        runner,
      ),
    /pluginDir.*skillsDir|provide `pluginDir`/,
  );
  cleanupTmpDir(others);
});

test("formatTriggerRateReport labels an isolated run honestly (upper-bound recall)", () => {
  const out = formatTriggerRateReport({
    rate: 1,
    n: 1,
    perPrompt: [],
    competitors: 0,
    usage: zeroUsage,
  });
  assert.ok(out.includes("isolated"));
  assert.ok(out.toLowerCase().includes("upper bound"));
});

test("modelTier ranks by family; belowModelFloor is fail-open on unknowns", () => {
  assert.equal(modelTier("haiku"), 1);
  assert.equal(modelTier("claude-haiku-4-5-20251001"), 1);
  assert.equal(modelTier("sonnet"), 2);
  assert.equal(modelTier("claude-sonnet-4-6"), 2);
  assert.equal(modelTier("opus"), 3);
  assert.equal(modelTier("some-future-model"), null); // unrankable
  // below
  assert.equal(belowModelFloor("haiku", "sonnet"), true);
  // equal / above / unknown → never "below" (fail-open)
  assert.equal(belowModelFloor("sonnet", "sonnet"), false);
  assert.equal(belowModelFloor("opus", "sonnet"), false);
  assert.equal(belowModelFloor("mystery", "sonnet"), false);
  assert.equal(belowModelFloor("haiku", "mystery"), false);
});

test("measureTriggerRateWith FAILS when the model is below the floor (default sonnet)", async () => {
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({ code: 0, stdout: "" });
  const base = {
    pluginDir: "/x",
    stubSkillBodies: false, // fake dir + fake runner — passthrough, no FS
    prompts: ["a", "b"],
    minPrompts: 1,
    minDistance: 0,
    fired: () => true,
    spacingSec: 0,
  };
  // haiku < default sonnet floor → throws before any run
  await assert.rejects(
    () => fakeTrigger({ ...base, model: "haiku" }, runner),
    /below the minimum "sonnet"/,
  );
  // explicitly lowering the floor lets a deliberate cheap run through
  const ok = await fakeTrigger(
    { ...base, model: "haiku", minModel: "haiku" },
    runner,
  );
  assert.equal(ok.n, 2); // ran (2 prompts), not blocked by the floor

  // raising the floor catches an otherwise-fine model
  await assert.rejects(
    () => fakeTrigger({ ...base, model: "sonnet", minModel: "opus" }, runner),
    /below the minimum "opus"/,
  );
});

test("measureTriggerRateWith counts SIBLING skills as competitors (not just installSet)", async () => {
  // A multi-skill plugin with NO installSet: the under-test skill still competes
  // against its siblings, so the run must NOT be mislabeled "isolated" (the bug
  // the dogfood surfaced — competitors used to count only installSet additions).
  const dir = makeTmpDir("multi");
  const skills = join(dir, ".claude", "skills");
  for (const name of ["foo", "bar", "baz"]) {
    mkdirSync(join(skills, name), { recursive: true });
    writeFileSync(
      join(skills, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: does ${name}\n---\nbody\n`,
    );
  }
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  const report = await fakeTrigger(
    {
      skillsDir: skills,
      prompts: ["do foo"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => true,
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(report.competitors, 2); // 3 skills installed − the one under test
  const out = formatTriggerRateReport(report);
  assert.ok(out.includes("whole-harness"));
  assert.ok(!out.includes("isolated"));
  cleanupTmpDir(dir);
});

test("measureTriggerRateWith stubSkillBodies strips the body in the packaged plugin", async () => {
  const dir = makeTmpDir("trigger-stub");
  const skills = join(dir, ".claude", "skills");
  mkdirSync(join(skills, "foo"), { recursive: true });
  writeFileSync(
    join(skills, "foo", "SKILL.md"),
    "---\nname: foo\ndescription: does foo\n---\n\n# Procedure\nrun the expensive thing\n",
  );

  let seenBody = "";
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    // Read the packaged skill DURING the run (before cleanup).
    const pd = a.pluginDirs?.[0];
    if (pd !== undefined)
      seenBody = readFileSync(join(pd, "skills", "foo", "SKILL.md"), "utf-8");
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", num_turns: 1 }),
    });
  };

  await fakeTrigger(
    {
      skillsDir: skills,
      stubSkillBodies: true,
      prompts: ["do foo"],
      minPrompts: 1,
      fired: () => true,
      spacingSec: 0,
    },
    runner,
  );
  assert.ok(seenBody.includes("description: does foo"), "frontmatter kept");
  assert.ok(!seenBody.includes("run the expensive thing"), "body stubbed");
  cleanupTmpDir(dir);
});

test("measureTriggerRateWith rejects both/neither pluginDir and skillsDir", async () => {
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({ code: 0, stdout: "" });
  await assert.rejects(
    fakeTrigger(
      {
        pluginDir: "/p",
        skillsDir: "/s",
        prompts: ["x"],
        fired: () => true,
        minPrompts: 1,
        minDistance: 0,
      },
      runner,
    ),
    /not both/,
  );
  await assert.rejects(
    fakeTrigger({ prompts: ["x"], fired: () => true, minPrompts: 1 }, runner),
    /provide `pluginDir` or `skillsDir`/,
  );
});

test("measureTriggerRateWith adds precision when irrelevant prompts are given", async () => {
  const skillStream =
    JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t1", name: "Skill", input: {} }],
      },
    }) +
    "\n" +
    JSON.stringify({ type: "result", num_turns: 1 });
  const plain = JSON.stringify({ type: "result", num_turns: 1 });
  // fires whenever the task mentions "fire"
  const runner = (a: AgentRunArgs): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({
      code: 0,
      stdout: a.task.includes("fire") ? skillStream : plain,
    });

  const report = await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["fire one", "fire two"], // both should fire → recall 1.0
      minPrompts: 1,
      minDistance: 0,
      irrelevantPrompts: ["calm down", "fire wrongly"], // one wrongly fires
      fired: (t) => usedTool(t, "Skill"),
      spacingSec: 0,
    },
    runner,
  );

  assert.equal(report.rate, 1); // recall: both relevant fired
  assert.equal(report.n, 2);
  assert.equal(report.falsePositiveRate, 0.5); // 1 of 2 irrelevant fired
  assert.ok(Math.abs((report.precision ?? 0) - 2 / 3) < 1e-9); // 2 right / 3 fired
  assert.equal(report.perIrrelevant?.length, 2);
  const out = formatTriggerRateReport(report);
  assert.ok(out.includes("false-positive: 50%"));
  assert.ok(out.includes("precision: 67%"));
  assert.ok(out.includes("[irrelevant]"));
});

test("measureTriggerRateWith: precision is undefined when nothing fires at all", async () => {
  const plain = JSON.stringify({ type: "result", num_turns: 1 });
  const runner = (): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({ code: 0, stdout: plain });

  const report = await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["quiet"],
      minPrompts: 1,
      minDistance: 0,
      irrelevantPrompts: ["silent"],
      fired: (t) => usedTool(t, "Skill"),
      spacingSec: 0,
    },
    runner,
  );
  assert.equal(report.rate, 0);
  assert.equal(report.falsePositiveRate, 0);
  assert.equal(report.precision, undefined);
  assert.ok(formatTriggerRateReport(report).includes("precision: n/a"));
});

test("parseUsage pulls cost/latency/tokens from the result event", () => {
  const stdout = JSON.stringify({
    type: "result",
    total_cost_usd: 0.02,
    duration_ms: 900,
    usage: { input_tokens: 120, output_tokens: 30 },
  });
  const u = parseUsage(stdout);
  assert.equal(u.costUsd, 0.02);
  assert.equal(u.durationMs, 900);
  assert.equal(u.inputTokens, 120);
  assert.equal(u.outputTokens, 30);
});

test("parseUsage is all-zero when no result/usage is present", () => {
  const u = parseUsage("");
  assert.equal(u.costUsd, 0);
  assert.equal(u.durationMs, 0);
  assert.equal(u.inputTokens, 0);
  assert.equal(u.outputTokens, 0);
  assert.equal(u.cacheCreationTokens, 0);
  assert.equal(u.cacheReadTokens, 0);
});

test("parseUsage parses cache_creation_input_tokens and cache_read_input_tokens", () => {
  const resultEvent = JSON.stringify({
    type: "result",
    num_turns: 1,
    result: "ok",
    total_cost_usd: 0.02,
    duration_ms: 800,
    usage: {
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 250,
      cache_read_input_tokens: 400,
    },
  });
  const u = parseUsage(resultEvent);
  assert.equal(u.cacheCreationTokens, 250);
  assert.equal(u.cacheReadTokens, 400);
  assert.equal(u.inputTokens, 100);
  assert.equal(u.outputTokens, 50);
});

test("parseUsage yields 0 for cache fields when absent from usage", () => {
  const resultEvent = JSON.stringify({
    type: "result",
    num_turns: 1,
    result: "ok",
    total_cost_usd: 0.01,
    duration_ms: 500,
    usage: { input_tokens: 80, output_tokens: 30 },
  });
  const u = parseUsage(resultEvent);
  assert.equal(u.cacheCreationTokens, 0);
  assert.equal(u.cacheReadTokens, 0);
});

test("aggregateUsage totals and averages cost/latency/tokens", () => {
  const u = aggregateUsage([
    {
      costUsd: 0.01,
      durationMs: 1000,
      inputTokens: 100,
      outputTokens: 50,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
    },
    {
      costUsd: 0.03,
      durationMs: 2000,
      inputTokens: 200,
      outputTokens: 150,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
    },
  ]);
  assert.ok(Math.abs(u.totalCostUsd - 0.04) < 1e-9);
  assert.ok(Math.abs(u.meanCostUsd - 0.02) < 1e-9);
  assert.equal(u.meanDurationMs, 1500);
  assert.equal(u.totalInputTokens, 300);
  assert.equal(u.totalOutputTokens, 200);
});

test("aggregateUsage sums totalCacheCreationTokens and totalCacheReadTokens", () => {
  const u = aggregateUsage([
    {
      costUsd: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationTokens: 300,
      cacheReadTokens: 100,
    },
    {
      costUsd: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationTokens: 200,
      cacheReadTokens: 400,
    },
    {
      costUsd: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
    },
  ]);
  assert.equal(u.totalCacheCreationTokens, 500);
  assert.equal(u.totalCacheReadTokens, 500);
});

test("aggregateUsage cache totals are zero for no runs", () => {
  const u = aggregateUsage([]);
  assert.equal(u.totalCacheCreationTokens, 0);
  assert.equal(u.totalCacheReadTokens, 0);
});

test("aggregateUsage is all-zero for no runs", () => {
  const u = aggregateUsage([]);
  assert.equal(u.totalCostUsd, 0);
  assert.equal(u.meanCostUsd, 0);
  assert.equal(u.meanDurationMs, 0);
});

test("runEvalWith record/replay cache: replays without re-calling the model", async () => {
  const cacheDir = makeTmpDir("eval-cache");
  const resultStream = JSON.stringify({
    type: "result",
    num_turns: 1,
    result: "done",
    total_cost_usd: 0.01,
    duration_ms: 1200,
    usage: { input_tokens: 100, output_tokens: 50 },
  });
  let calls = 0;
  const recordingRunner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    calls++;
    writeFileSync(join(a.cwd, "OUT.txt"), "agent output"); // a side-effect to snapshot
    return Promise.resolve({ code: 0, stdout: resultStream });
  };
  const spec = {
    env: INHERIT,
    arms: { only: { project: { files: { "in.txt": "x" } } } },
    task: "do it",
    trials: 2,
    spacingSec: 0,
    cacheDir,
    measure: (ctx: { file: (p: string) => string | null }) => ({
      created: ctx.file("OUT.txt") !== null,
    }),
  };
  try {
    const r1 = await runEvalWith(
      { ...spec, cache: "readwrite" as const },
      recordingRunner,
    );
    assert.equal(calls, 2); // model called for both trials
    assert.equal(r1.arms.only?.metrics.created, 1);
    assert.ok(Math.abs(r1.totalCostUsd - 0.02) < 1e-9); // 2 × $0.01
    assert.equal(r1.arms.only?.usage.totalInputTokens, 200);

    // second run, read-only, with a runner that throws if called → must replay
    const boom = (): Promise<{ code: number; stdout: string }> => {
      throw new Error("runner should not be called on a cache hit");
    };
    const r2 = await runEvalWith({ ...spec, cache: "read" as const }, boom);
    assert.equal(r2.arms.only?.metrics.created, 1); // OUT.txt restored → measure sees it
    assert.ok(Math.abs(r2.totalCostUsd - 0.02) < 1e-9); // replayed usage
  } finally {
    cleanupTmpDir(cacheDir);
  }
});

test("runPool maps with bounded concurrency, preserving order", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const worker = async (n: number): Promise<number> => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return n * 2;
  };
  const out = await runPool([1, 2, 3, 4, 5], 2, worker);
  assert.deepEqual(out, [2, 4, 6, 8, 10]); // order preserved
  assert.equal(maxInFlight, 2); // never exceeded, did reach the limit
});

test("runEvalWith retries a rate-limited run, then succeeds", async () => {
  let calls = 0;
  const runner = (): Promise<{ code: number; stdout: string }> => {
    calls++;
    const stdout =
      calls === 1
        ? "rate limit exceeded"
        : JSON.stringify({ type: "result", num_turns: 1, result: "ok" });
    return Promise.resolve({ code: 0, stdout });
  };
  const report = await runEvalWith(
    {
      env: INHERIT,
      arms: { only: {} },
      task: "t",
      trials: 1,
      spacingSec: 0,
      retryBackoffMs: 0,
      measure: (ctx) => ({ turns: ctx.turns }),
    },
    runner,
  );
  assert.equal(calls, 2); // retried once
  assert.equal(report.arms.only?.metrics.turns, 1);
});

test("runEvalWith keeps a finished run that read a file about rate limits", async () => {
  let calls = 0;
  const read = JSON.stringify({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          content: "if (status === 429) retry(); // overloaded",
        },
      ],
    },
  });
  const runner = (): Promise<{ code: number; stdout: string }> => {
    calls++;
    const done = JSON.stringify({ type: "result", num_turns: 1, result: "ok" });
    return Promise.resolve({ code: 0, stdout: `${read}\n${done}` });
  };
  await runEvalWith(
    {
      env: INHERIT,
      arms: { only: {} },
      task: "t",
      trials: 1,
      spacingSec: 0,
      retryBackoffMs: 0,
      measure: () => ({ ok: true }),
    },
    runner,
  );
  // Guards: the attempt is scored, not discarded and run again.
  assert.equal(calls, 1);
});

test("runEvalWith gives up after rateLimitRetries=0 (no retry)", async () => {
  let calls = 0;
  const runner = (): Promise<{ code: number; stdout: string }> => {
    calls++;
    return Promise.resolve({ code: 0, stdout: "rate limit" });
  };
  await runEvalWith(
    {
      env: INHERIT,
      arms: { only: {} },
      task: "t",
      trials: 1,
      spacingSec: 0,
      rateLimitRetries: 0,
      retryBackoffMs: 0,
      measure: () => ({ ok: true }),
    },
    runner,
  );
  assert.equal(calls, 1); // gave up immediately
});

test("runEvalWith honors concurrency and inter-run spacing", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const stream = JSON.stringify({ type: "result", num_turns: 1, result: "ok" });
  const runner = async (): Promise<{ code: number; stdout: string }> => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return { code: 0, stdout: stream };
  };
  await runEvalWith(
    {
      env: INHERIT,
      arms: { a: {}, b: {} },
      task: "t",
      trials: 3,
      spacingSec: 0.001, // > 0 → exercises the spacing path
      concurrency: 3,
      measure: () => ({ ok: true }),
    },
    runner,
  );
  assert.equal(maxInFlight, 3); // 6 units, 3 in flight at once
});

test("runEvalWith aborts when maxCostUsd is exceeded", async () => {
  const stream = JSON.stringify({
    type: "result",
    num_turns: 1,
    result: "ok",
    total_cost_usd: 0.1,
  });
  let calls = 0;
  const runner = (): Promise<{ code: number; stdout: string }> => {
    calls++;
    return Promise.resolve({ code: 0, stdout: stream });
  };
  const report = await runEvalWith(
    {
      env: INHERIT,
      arms: { only: {} },
      task: "t",
      trials: 5,
      spacingSec: 0,
      maxCostUsd: 0.15, // exceeded after 2 trials ($0.20)
      measure: () => ({ ok: true }),
    },
    runner,
  );
  assert.equal(report.aborted, true);
  assert.equal(calls, 2); // stopped early
  assert.equal(report.arms.only?.runs, 2); // only completed trials counted
  assert.ok(Math.abs(report.totalCostUsd - 0.2) < 1e-9);
});

// vigiles#527: when one trial fails, the pool stops starting new ones, but a run
// already in flight was never told to stop — its agent kept spending until its
// own timeout, for a result nobody reads.
test("runEvalWith signals an in-flight run to stop when another trial fails (#527)", async () => {
  const stream = JSON.stringify({ type: "result", num_turns: 1, result: "ok" });
  let inFlight: AgentRunArgs | undefined;
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    if (inFlight === undefined) {
      inFlight = a;
      // Hangs like a long agent run, and ends early only when told to stop.
      return new Promise((resolveRun) => {
        const done = setTimeout(() => {
          resolveRun({ code: 0, stdout: stream });
        }, 500);
        a.signal?.addEventListener("abort", () => {
          clearTimeout(done);
          resolveRun({ code: 1, stdout: "" });
        });
      });
    }
    return Promise.reject(new Error("the other trial failed"));
  };
  await assert.rejects(
    runEvalWith(
      {
        env: INHERIT,
        arms: { a: {}, b: {} },
        task: "t",
        trials: 1,
        spacingSec: 0,
        concurrency: 2,
        measure: () => ({ ok: true }),
      },
      runner,
    ),
    /the other trial failed/,
  );
  assert.equal(inFlight?.signal?.aborted, true);
});

// Codex on #532: a run cancelled after it reached the model resolves with its
// partial output; cached, a later eval would replay it as a real trial.
test("a cancelled run never enters the replay cache (#527)", async () => {
  const cacheDir = makeTmpDir();
  const partial = JSON.stringify({
    type: "assistant",
    message: { content: [] },
  });
  let cancelledRun: Promise<unknown> | undefined;
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    if (cancelledRun === undefined) {
      const run = new Promise<{ code: number; stdout: string }>(
        (resolveRun) => {
          a.signal?.addEventListener("abort", () => {
            resolveRun({ code: -1, stdout: partial });
          });
        },
      );
      cancelledRun = run.catch(() => undefined);
      return run;
    }
    return Promise.reject(new Error("the other trial failed"));
  };
  await assert.rejects(
    runEvalWith(
      {
        env: INHERIT,
        arms: { a: {}, b: {} },
        task: "t",
        trials: 1,
        spacingSec: 0,
        concurrency: 2,
        cache: "readwrite",
        cacheDir,
        model: "claude-haiku-4-5-20251001",
        measure: () => ({ ok: true }),
      },
      runner,
    ),
    /the other trial failed/,
  );
  await cancelledRun;
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    readdirSync(cacheDir).filter((f) => f.endsWith(".json")),
    [],
  );
  cleanupTmpDir(cacheDir);
});

// vigiles#527: a trial waiting out its rate-limit backoff ignored the cancel,
// slept to the end and started the agent again.
test("a cancelled trial does not retry after its backoff (#527)", async () => {
  const limited = { code: 1, stdout: "", stderr: "rate limit exceeded" };
  let attempts = 0;
  // The first call (one trial) is rate-limited, the second (the other trial)
  // fails; a third would be the cancelled trial retrying after its backoff.
  const runner = (): Promise<typeof limited> =>
    ++attempts === 1
      ? Promise.resolve(limited)
      : Promise.reject(new Error("the other trial failed"));
  await assert.rejects(
    runEvalWith(
      {
        env: INHERIT,
        arms: { a: {}, b: {} },
        task: "t",
        trials: 1,
        spacingSec: 0,
        concurrency: 2,
        retryBackoffMs: 200,
        measure: () => ({ ok: true }),
      },
      runner,
    ),
    /the other trial failed/,
  );
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(attempts, 2);
});

test("refuseCancelled throws only for a run whose signal fired (#527)", () => {
  assert.throws(() => {
    refuseCancelled(AbortSignal.abort());
  }, /trial cancelled/);
  refuseCancelled(new AbortController().signal);
  refuseCancelled(undefined);
});

// The built-in runner's half of #527: the signal kills the agent process, and
// a kill that came from a cancel is not read as a timeout (#416 charges those).
test("killOnAbort kills the child when the signal fires, and says it did", () => {
  const kills: string[] = [];
  const child = {
    kill: (s?: NodeJS.Signals | number) => kills.push(String(s)) > 0,
  };
  const stop = new AbortController();
  const cancelled = killOnAbort(child, stop.signal);
  assert.deepEqual([kills, cancelled()], [[], false]);
  stop.abort();
  assert.deepEqual([kills, cancelled()], [["SIGKILL"], true]);
});

test("killOnAbort kills at once on a signal that already fired, and never without one", () => {
  const kills: string[] = [];
  const child = {
    kill: (s?: NodeJS.Signals | number) => kills.push(String(s)) > 0,
  };
  const cancelled = killOnAbort(child, AbortSignal.abort());
  assert.deepEqual([kills, cancelled()], [["SIGKILL"], true]);
  const unsignalled = killOnAbort(child, undefined);
  assert.deepEqual([kills, unsignalled()], [["SIGKILL"], false]);
});

// vigiles#416 (the timeout-cost note): a run the timeout killed has no `result`
// event, so it read as $0 — a stuck case never moved the ceiling and every trial
// launched — and `code ?? 0` turned the SIGKILL into a clean exit.
test("a run killed by the timeout is charged, stops new trials and is not a clean exit (#416)", async () => {
  const killed = [
    JSON.stringify({ type: "system", subtype: "init" }),
    JSON.stringify({
      type: "assistant",
      message: {
        id: "msg_1",
        content: [{ type: "text", text: "working" }],
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 50,
          output_tokens: 1,
        },
      },
    }),
  ].join("\n");
  const seen: AgentRunArgs[] = [];
  const runner = (a: AgentRunArgs): Promise<RunOut> => {
    seen.push(a);
    return Promise.resolve({
      code: -1,
      signal: "SIGKILL",
      timedOut: true,
      stdout: killed,
    });
  };
  const ended: (readonly [number, boolean])[] = [];
  const report = await runEvalWith(
    {
      env: INHERIT,
      arms: { stuck: {} },
      task: "t",
      trials: 4,
      spacingSec: 0,
      maxCostUsd: 0.5,
      measure: (ctx) => {
        ended.push([ctx.exitCode, ctx.timedOut]);
        return { ok: true };
      },
    },
    runner,
  );
  // The run got the remaining budget as its own cap, and once killed it is
  // charged that cap: nothing proves it spent less.
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.maxBudgetUsd, 0.5);
  assert.equal(report.aborted, true);
  assert.equal(report.totalCostUsd, 0, "known spend stays what was reported");
  assert.equal(report.chargedUsd, 0.5);
  assert.equal(report.unknownCostRuns, 1);
  assert.deepEqual(ended, [[-1, true]]);
  // The stream's tokens are the run's floor: input and cache are exact.
  assert.equal(report.arms.stuck?.usage.totalInputTokens, 100);
  assert.equal(report.arms.stuck?.usage.totalCacheReadTokens, 50);
});

test("closedRun: a signal is not a clean exit, and the timeout is named", () => {
  const killed = closedRun({
    code: null,
    signal: "SIGKILL",
    timedOut: true,
    stdout: "",
    stderr: "",
  });
  assert.equal(killed.code, -1);
  assert.equal(killed.signal, "SIGKILL");
  assert.equal(killed.timedOut, true);
  const exited = closedRun({
    code: 0,
    signal: null,
    timedOut: false,
    stdout: "",
    stderr: "",
  });
  assert.equal(exited.code, 0);
  assert.equal(exited.signal, undefined);
  assert.equal(exited.timedOut, undefined);
});

test("buildAgentArgs hands the per-run cap to the CLI only when there is one", () => {
  const base = {
    task: "t",
    cwd: "/tmp/x",
    model: "haiku",
    tools: [],
    timeoutMs: 1000,
  };
  const args = buildAgentArgs({ ...base, maxBudgetUsd: 0.25 });
  assert.equal(args[args.indexOf("--max-budget-usd") + 1], "0.25");
  assert.equal(buildAgentArgs(base).includes("--max-budget-usd"), false);
});

// The claude CLI flag, spelled out: the test pins the contract with the CLI,
// not testbud' own constant.
// eslint-disable-next-line local/no-rule-ids -- a Claude Code CLI flag that contains the words of a rule id, not the rule
const HOOK_EVENTS_FLAG_LITERAL = "--include-hook-events";

test("buildAgentArgs asks claude for hook events, so trace.hooks is not empty by omission", () => {
  const args = buildAgentArgs({
    task: "t",
    cwd: "/tmp/x",
    model: "haiku",
    tools: [],
    timeoutMs: 1000,
  });
  // Guards: without the flag the stream carries no hook_response events, so
  // every eval trial reports `hooks: []` whatever its hooks did (#770).
  assert.equal(args.includes(HOOK_EVENTS_FLAG_LITERAL), true);
});

test("buildAgentArgs loads each extension dir and the settings file beside the copy", () => {
  const args = buildAgentArgs({
    task: "t",
    cwd: "/tmp/x",
    model: "haiku",
    tools: [],
    timeoutMs: 1000,
    pluginDirs: ["/run/ext/0", "/run/ext/1"],
    settingsFile: "/run/settings.json",
  });
  const after = (flag: string): string[] =>
    args.flatMap((v, i) => (v === flag ? [args[i + 1] ?? ""] : []));
  // Guards: one --plugin-dir per extension, none dropped.
  assert.deepEqual(after("--plugin-dir"), ["/run/ext/0", "/run/ext/1"]);
  // Guards: the settings file is passed by its own path, not the copy's.
  assert.deepEqual(after("--settings"), ["/run/settings.json"]);
  // Guards: no extension and no settings: neither flag.
  const bare = buildAgentArgs({
    task: "t",
    cwd: "/tmp/x",
    model: "haiku",
    tools: [],
    timeoutMs: 1000,
  });
  assert.equal(bare.includes("--plugin-dir"), false);
  assert.equal(bare.includes("--settings"), false);
});

test("parseClaudeRun: with no result event, usage is the stream's floor, one count per response", () => {
  const event = (id: string, input: number) =>
    JSON.stringify({
      type: "assistant",
      message: {
        id,
        content: [],
        usage: { input_tokens: input, cache_creation_input_tokens: 5 },
      },
    });
  // Two events of one response share its id: counted once; an event with no
  // id cannot be told apart from another response, so it is not counted.
  const noId = JSON.stringify({
    type: "assistant",
    message: { content: [], usage: { input_tokens: 99 } },
  });
  const stdout = [event("a", 10), event("a", 10), event("b", 20), noId].join(
    "\n",
  );
  const run = parseClaudeRun({ code: -1, stdout });
  assert.equal(run.costObserved, false);
  assert.equal(run.usage.costUsd, 0);
  assert.equal(run.usage.inputTokens, 30);
  assert.equal(run.usage.cacheCreationTokens, 10);
  const done = parseClaudeRun({
    code: 0,
    stdout: JSON.stringify({ type: "result", total_cost_usd: 0.2 }),
  });
  assert.equal(done.costObserved, true);
  assert.equal(done.usage.costUsd, 0.2);
});

test("each run's cap is the budget not yet charged", async () => {
  const paid = JSON.stringify({
    type: "result",
    num_turns: 1,
    result: "ok",
    total_cost_usd: 0.1,
  });
  const caps: (number | undefined)[] = [];
  const runner = (a: AgentRunArgs): Promise<RunOut> => {
    caps.push(a.maxBudgetUsd);
    return Promise.resolve({ code: 0, stdout: paid });
  };
  const report = await runEvalWith(
    {
      env: INHERIT,
      arms: { only: {} },
      task: "t",
      trials: 2,
      spacingSec: 0,
      maxCostUsd: 0.5,
      measure: () => ({ ok: true }),
    },
    runner,
  );
  assert.equal(caps.length, 2);
  assert.ok(Math.abs((caps[0] ?? 0) - 0.5) < 1e-9);
  assert.ok(Math.abs((caps[1] ?? 0) - 0.4) < 1e-9);
  assert.equal(report.unknownCostRuns, 0);
  // With no ceiling there is no cap to hand over.
  const free: (number | undefined)[] = [];
  await runEvalWith(
    {
      env: INHERIT,
      arms: { only: {} },
      task: "t",
      trials: 1,
      spacingSec: 0,
      measure: () => ({ ok: true }),
    },
    (a) => {
      free.push(a.maxBudgetUsd);
      return Promise.resolve({ code: 0, stdout: paid });
    },
  );
  assert.deepEqual(free, [undefined]);
});

test("with no ceiling, a killed run is counted as unknown and charged nothing", async () => {
  const killed = JSON.stringify({ type: "system", subtype: "init" });
  const report = await runEvalWith(
    {
      env: INHERIT,
      arms: { only: {} },
      task: "t",
      trials: 2,
      spacingSec: 0,
      measure: () => ({ ok: true }),
    },
    () =>
      Promise.resolve({
        code: -1,
        signal: "SIGKILL",
        timedOut: true,
        stdout: killed,
      }),
  );
  assert.equal(report.unknownCostRuns, 2);
  assert.equal(report.chargedUsd, 0);
  assert.equal(report.aborted, false);
});

// Codex on #479: a run the timeout killed before its first response is a
// scored, charged outcome, not a command that never started.
test("startFailure lets a timed-out run through, and still stops one that never started", () => {
  const silent = { code: -1, stdout: "", stderr: "" };
  assert.equal(startFailure({ ...silent, timedOut: true }), null);
  assert.notEqual(startFailure({ ...silent, code: 2 }), null);
});

// vigiles#645: the `result` event of a logged-out run, verbatim from Claude Code.
const resultLine = (fields: Record<string, unknown>): string =>
  JSON.stringify({ type: "result", subtype: "success", ...fields });
const LOGGED_OUT = {
  is_error: true,
  terminal_reason: "api_error",
  result: "Not logged in · Please run /login",
  num_turns: 1,
  duration_ms: 109,
  duration_api_ms: 0,
  total_cost_usd: 0,
  usage: { input_tokens: 0, output_tokens: 0 },
};

test("startFailure stops a run whose result is an error made before any model call", () => {
  const failure = startFailure({ code: 0, stdout: resultLine(LOGGED_OUT) });
  // Guards: a logged-out run is never scored, and the harness's own words say why.
  assert.ok(failure?.includes(LOGGED_OUT.result));
  // Measured on 2.1.332 against a local server: a rejected key, and a refused
  // connection after the harness's own retries. Both repeat on every trial.
  const deterministic = [
    {
      ...LOGGED_OUT,
      api_error_status: 401,
      api_error_type: "authentication_error",
    },
    { ...LOGGED_OUT, api_error_status: null },
  ];
  for (const fields of deterministic) {
    // Guards: a cause that repeats on every trial stops the eval, whatever the exit code.
    assert.notEqual(
      startFailure({ code: 1, stdout: resultLine(fields) }),
      null,
    );
  }
  // Guards: a refused run with no message text still stops the eval.
  const silent = resultLine({ ...LOGGED_OUT, result: undefined });
  assert.notEqual(startFailure({ code: 0, stdout: silent }), null);
});

test("startFailure lets a result through when the run reached the model or did not err", () => {
  const scored = [
    // a model-made error mid-run is a measured outcome
    { ...LOGGED_OUT, duration_api_ms: 1738 },
    { ...LOGGED_OUT, usage: { input_tokens: 2, output_tokens: 14 } },
    // a prompt a UserPromptSubmit hook blocked: no model call, but no error either
    { ...LOGGED_OUT, is_error: false, num_turns: 0 },
    // a harness that reports no API time cannot show it never called the model
    { is_error: true, result: "boom", usage: {} },
    // a rate limit is the retry loop's to handle, not a run that never started
    { ...LOGGED_OUT, api_error_status: 429 },
    // a 5xx (measured on 2.1.332, same 0 ms / 0 tokens) is transient: one trial, not the eval
    { ...LOGGED_OUT, api_error_status: 500, api_error_type: "api_error" },
  ];
  for (const fields of scored) {
    // Guards: only an error with no API time and no tokens is refused.
    assert.equal(startFailure({ code: 0, stdout: resultLine(fields) }), null);
  }
  // Guards: a clean exit with no result event is not a start failure (as on main).
  assert.equal(startFailure({ code: 0, stdout: "" }), null);
});

test("formatEvalReport never shows a run that reported no cost as $0", () => {
  const base = {
    name: "e",
    trials: 1,
    arms: {},
    aborted: false,
  };
  const head = (r: Parameters<typeof formatEvalReport>[0]) =>
    formatEvalReport(r).split("\n")[0] ?? "";
  // reported cost only: the total
  assert.ok(head({ ...base, totalCostUsd: 0.2 }).includes("0.2000"));
  // nothing reported, nothing charged: no amount at all
  assert.ok(!head({ ...base, totalCostUsd: 0 }).includes("$"));
  // a killed run charged its cap: the charge, not the $0 reported
  const charged = head({
    ...base,
    totalCostUsd: 0,
    chargedUsd: 0.5,
    unknownCostRuns: 1,
  });
  assert.ok(charged.includes("0.5000"));
  assert.ok(!charged.includes("$0.0000"));
  // the cap is a charge, never printed as a floor on what was spent (Codex, #479)
  assert.ok(!charged.includes("≥"));
  // a killed run with no ceiling to charge against: still not "$0"
  const unknown = head({ ...base, totalCostUsd: 0, unknownCostRuns: 1 });
  assert.ok(!unknown.includes("$"));
  assert.notEqual(unknown, head({ ...base, totalCostUsd: 0 }));
});

test("assertRates gates a trigger-rate report on the minimum rate", () => {
  const report = {
    rate: 0.5,
    n: 4,
    perPrompt: [],
    competitors: 0,
    usage: zeroUsage,
  };
  assert.doesNotThrow(() => {
    assertRates(report, { min: 0.5 });
  });
  assert.throws(() => {
    assertRates(report, { min: 0.8 });
  });
  // a gate with no threshold would pass anything, so it fails loudly
  assert.throws(() => {
    assertRates(report, {});
  }, /empty gate passes anything/);
});

test("assertRates gates a trigger-rate report on precision: false-positive rate and minPrecision", () => {
  const report = {
    rate: 1,
    n: 2,
    perPrompt: [],
    falsePositiveRate: 0.5,
    precision: 0.667,
    perIrrelevant: [],
    competitors: 0,
    usage: zeroUsage,
  };
  // within both thresholds → ok
  assert.doesNotThrow(() => {
    assertRates(report, { maxFalsePositive: 0.5, minPrecision: 0.6 });
  });
  // too many false positives → throws
  assert.throws(() => {
    assertRates(report, { maxFalsePositive: 0.2 });
  }, /false-positive/);
  // precision too low → throws
  assert.throws(() => {
    assertRates(report, { minPrecision: 0.9 });
  }, /precision/);
  // precision undefined (nothing fired) reads as n/a and fails a minPrecision gate
  assert.throws(() => {
    assertRates(
      {
        rate: 0,
        n: 2,
        perPrompt: [],
        falsePositiveRate: 0,
        precision: undefined,
        competitors: 0,
        usage: zeroUsage,
      },
      { minPrecision: 0.5 },
    );
  }, /n\/a/);
});

const NO_USAGE = {
  totalCostUsd: 0,
  meanCostUsd: 0,
  meanDurationMs: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCacheCreationTokens: 0,
  totalCacheReadTokens: 0,
} as const;

test("formatEvalReport renders one line per arm", () => {
  const out = formatEvalReport({
    name: "demo",
    trials: 6,
    totalCostUsd: 0,
    aborted: false,
    arms: {
      vanilla: {
        unansweredStubCalls: [],
        runs: 6,
        metrics: { caught: 0 },
        stats: {},
        usage: NO_USAGE,
      },
      gated: {
        unansweredStubCalls: [],
        runs: 6,
        metrics: { caught: 0.5 },
        stats: {},
        usage: NO_USAGE,
      },
    },
  });
  assert.match(out, /demo \(6 trials\/arm\)/);
  assert.match(out, /vanilla\s+caught=0\.00/);
  assert.match(out, /gated\s+caught=0\.50/);
});

test("formatEvalReport prints a verdict per arm and metric against a named baseline", () => {
  const arm = (k: number) => ({
    unansweredStubCalls: [],
    runs: 3,
    metrics: { pass: k / 3 },
    stats: aggregateStats([0, 1, 2].map((i) => ({ pass: i < k }))),
    usage: NO_USAGE,
  });
  const report = {
    name: "p10",
    trials: 3,
    totalCostUsd: 0,
    aborted: false,
    arms: { base: arm(0), skill: arm(3) },
  };
  const lines = (opts?: { baseline: string }) =>
    formatEvalReport(report, opts)
      .split("\n")
      .filter((l) => l.includes("verdict"));
  assert.equal(lines().length, 0);
  assert.equal(lines({ baseline: "base" }).length, 1);
  assert.equal(lines({ baseline: "absent" }).length, 0);
  assert.equal(
    experimental_verdict(report, "base", "skill", "pass").kind,
    "no-signal",
  );
});

test("formatEvalReport shows ± se and pass^k when stats are present", () => {
  const out = formatEvalReport({
    name: "demo",
    trials: 3,
    totalCostUsd: 0,
    aborted: false,
    arms: {
      gated: {
        unansweredStubCalls: [],
        runs: 3,
        metrics: { caught: 0.5 },
        stats: { caught: { mean: 0.5, std: 0.5, se: 0.25, n: 3, passK: 0 } },
        usage: NO_USAGE,
      },
    },
  });
  assert.match(out, /caught=0\.50±0\.25/);
  assert.match(out, /pass\^k=0/);
});

test("formatEvalReport surfaces cost/latency/tokens when usage is present", () => {
  const out = formatEvalReport({
    name: "demo",
    trials: 2,
    totalCostUsd: 0.05,
    aborted: false,
    arms: {
      gated: {
        unansweredStubCalls: [],
        runs: 2,
        metrics: { caught: 1 },
        stats: {},
        usage: {
          totalCostUsd: 0.05,
          meanCostUsd: 0.025,
          meanDurationMs: 1500,
          totalInputTokens: 2000,
          totalOutputTokens: 1400,
          totalCacheCreationTokens: 0,
          totalCacheReadTokens: 0,
        },
      },
    },
  });
  assert.match(out, /\$0\.0500 total/);
  assert.match(out, /\$0\.0500 · 1\.5s\/run · 3\.4k tok/);
});

// --- ephemeral run environment (opt-in, default OFF) -----------------------

test("ephemeralRunEnv sets a fresh HOME/TMPDIR and passes the auth allowlist", () => {
  const env = ephemeralRunEnv(
    {
      HOME: "/Users/real",
      TMPDIR: "/var/real-tmp",
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      TERM: "xterm",
      ANTHROPIC_API_KEY: "sk-real",
      ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      ANTHROPIC_AUTH_TOKEN: "oauth-tok",
      CLAUDE_CONFIG_DIR: "/Users/real/.claude",
    },
    { home: "/tmp/ephemeral-home" },
  );
  // Fresh HOME + TMPDIR, NOT the real ones.
  assert.equal(env.HOME, "/tmp/ephemeral-home");
  assert.equal(env.TMPDIR, "/tmp/ephemeral-home");
  // Runtime essentials survive.
  assert.equal(env.PATH, "/usr/bin:/bin");
  assert.equal(env.LANG, "en_US.UTF-8");
  assert.equal(env.LC_ALL, "en_US.UTF-8"); // LC_* prefix
  assert.equal(env.TERM, "xterm");
  // Auth survives — the real `claude` CLI must still authenticate.
  assert.equal(env.ANTHROPIC_API_KEY, "sk-real");
  assert.equal(env.ANTHROPIC_BASE_URL, "https://api.anthropic.com");
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, "oauth-tok");
  // Not auth: it points the child at the REAL config dir, which the throwaway
  // HOME exists to hide. The harness declares its auth by name, not by prefix.
  assert.equal(env.CLAUDE_CONFIG_DIR, undefined);
});

test("ephemeralRunEnv DROPS git/ssh/aws-secret and other non-allowlisted vars", () => {
  const env = ephemeralRunEnv(
    {
      PATH: "/bin",
      ANTHROPIC_API_KEY: "sk-real",
      // Secret-shaped / escape-the-CWD vars that must NOT leak into a run.
      GIT_AUTHOR_NAME: "real",
      GIT_SSH_COMMAND: "ssh -i ~/.ssh/id_rsa",
      GH_TOKEN: "ghp_secret",
      SSH_AUTH_SOCK: "/run/ssh-agent.sock",
      AWS_ACCESS_KEY_ID: "AKIA...",
      AWS_SECRET_ACCESS_KEY: "secret",
      NPM_TOKEN: "npm_secret",
      SOME_RANDOM_SECRET: "x",
    },
    { home: "/tmp/h" },
  );
  // Auth + runtime kept...
  assert.equal(env.PATH, "/bin");
  assert.equal(env.ANTHROPIC_API_KEY, "sk-real");
  // ...everything secret-shaped dropped.
  for (const k of [
    "GIT_AUTHOR_NAME",
    "GIT_SSH_COMMAND",
    "GH_TOKEN",
    "SSH_AUTH_SOCK",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "NPM_TOKEN",
    "SOME_RANDOM_SECRET",
  ]) {
    assert.equal(env[k], undefined, `${k} must be dropped`);
  }
});

test("ephemeralRunEnv keeps the opts.allow extras (e.g. TESTBUD_*)", () => {
  const env = ephemeralRunEnv(
    {
      PATH: "/bin",
      TESTBUD_INTERCEPT_TOOLS: "Bash",
      TESTBUD_OTHER: "y",
      NOT_ALLOWED: "z",
    },
    { home: "/tmp/h", allow: ["TESTBUD_INTERCEPT_TOOLS", "TESTBUD_OTHER"] },
  );
  assert.equal(env.TESTBUD_INTERCEPT_TOOLS, "Bash");
  assert.equal(env.TESTBUD_OTHER, "y");
  // An extra NOT in the allow list is still dropped.
  assert.equal(env.NOT_ALLOWED, undefined);
});

test("ephemeralRunEnv ignores undefined values in the base env", () => {
  const env = ephemeralRunEnv(
    { PATH: "/bin", ANTHROPIC_API_KEY: undefined },
    { home: "/tmp/h" },
  );
  assert.equal(env.PATH, "/bin");
  assert.equal("ANTHROPIC_API_KEY" in env, false);
});

// eslint-disable-next-line local/no-harness-names -- the default runtime's login file, the one seedEphemeralHome copies
const AUTH_REL = join(".claude", ".credentials.json");

/** A login file in the harness's format, with obviously fake values. */
const LOGIN = (expiresAt: number): string =>
  JSON.stringify({
    claudeAiOauth: {
      accessToken: "fake-access",
      refreshToken: "fake-refresh",
      expiresAt,
      scopes: ["user:inference"],
    },
    mcpOAuth: { other: "fake-other" },
  });

test("seedEphemeralHome copies the auth login into the fresh HOME without its refresh token", async () => {
  const realHome = makeTmpDir();
  const fakeHome = makeTmpDir();
  try {
    // Lay down a credential file under the real HOME (parent dir nested).
    mkdirSync(join(realHome, ".claude"), { recursive: true });
    writeFileSync(
      join(realHome, ".claude", ".credentials.json"),
      LOGIN(Date.now() + 3_600_000),
    );

    await seedEphemeralHome(fakeHome, realHome);

    const dest = join(fakeHome, ".claude", ".credentials.json");
    const copied = readFileSync(dest, "utf-8");
    // Guards: the run can use the access token ...
    assert.ok(copied.includes("fake-access"));
    // Guards: ... but never mint new ones, or reach the other logins.
    assert.ok(!copied.includes("fake-refresh"));
    assert.ok(!copied.includes("fake-other"));
    // Guards: the copy is the owner's alone.
    assert.equal(statSync(dest).mode & 0o777, 0o600);
  } finally {
    cleanupTmpDir(realHome);
    cleanupTmpDir(fakeHome);
  }
});

test("seedEphemeralHome leaves out a login that has expired", async () => {
  const realHome = makeTmpDir();
  const fakeHome = makeTmpDir();
  try {
    mkdirSync(join(realHome, AUTH_REL, ".."), { recursive: true });
    writeFileSync(join(realHome, AUTH_REL), LOGIN(1));
    await seedEphemeralHome(fakeHome, realHome, { nowMs: 10 });
    // Guards: an expired login is not copied (the run fails at its first
    // request, and the check before trial 1 refused it with the cure).
    assert.equal(existsSync(join(fakeHome, AUTH_REL)), false);
  } finally {
    cleanupTmpDir(realHome);
    cleanupTmpDir(fakeHome);
  }
});

test("seedEphemeralHome copies the DATA of a symlinked credential, never the link", async () => {
  // Guards: a credential kept as a symlink (dotfiles, a secret manager) must not
  // be recreated as a link in the throwaway HOME, or the run writes through it
  // into the real file.
  const realHome = makeTmpDir();
  const fakeHome = makeTmpDir();
  const vault = makeTmpDir();
  try {
    writeFileSync(join(vault, "creds.json"), "{tok:1}");
    mkdirSync(join(realHome, ".agent"), { recursive: true });
    symlinkSync(
      join(vault, "creds.json"),
      join(realHome, ".agent", "creds.json"),
    );

    await seedEphemeralHome(fakeHome, realHome, {
      keep: [".agent/creds.json"],
    });

    const dest = join(fakeHome, ".agent", "creds.json");
    assert.equal(lstatSync(dest).isSymbolicLink(), false);
    assert.equal(readFileSync(dest, "utf-8"), "{tok:1}");
    writeFileSync(dest, "overwritten by the run");
    assert.equal(readFileSync(join(vault, "creds.json"), "utf-8"), "{tok:1}");
  } finally {
    cleanupTmpDir(realHome);
    cleanupTmpDir(fakeHome);
    cleanupTmpDir(vault);
  }
});

test("seedEphemeralHome skips silently when the credential file is absent", async () => {
  const realHome = makeTmpDir(); // no .claude/.credentials.json
  const fakeHome = makeTmpDir();
  try {
    await seedEphemeralHome(fakeHome, realHome); // must not throw
    assert.equal(
      existsSync(join(fakeHome, ".claude", ".credentials.json")),
      false,
    );
  } finally {
    cleanupTmpDir(realHome);
    cleanupTmpDir(fakeHome);
  }
});

test("seedEphemeralHome does NOT carry .gitconfig/.ssh even when present", async () => {
  const realHome = makeTmpDir();
  const fakeHome = makeTmpDir();
  try {
    // The credential is carried; the secret-shaped files must NOT be.
    mkdirSync(join(realHome, ".claude"), { recursive: true });
    writeFileSync(
      join(realHome, ".claude", ".credentials.json"),
      LOGIN(Date.now() + 3_600_000),
    );
    writeFileSync(join(realHome, ".gitconfig"), "[user] name = real");
    mkdirSync(join(realHome, ".ssh"), { recursive: true });
    writeFileSync(join(realHome, ".ssh", "id_rsa"), "PRIVATE KEY");

    await seedEphemeralHome(fakeHome, realHome);

    assert.equal(
      existsSync(join(fakeHome, ".claude", ".credentials.json")),
      true,
    );
    assert.equal(existsSync(join(fakeHome, ".gitconfig")), false);
    assert.equal(existsSync(join(fakeHome, ".ssh", "id_rsa")), false);
  } finally {
    cleanupTmpDir(realHome);
    cleanupTmpDir(fakeHome);
  }
});

test("env inherit: env is the byte-identical overlay, not scrubbed", async () => {
  // With the flag OFF (default), the runner is handed the legacy overlay env:
  // no `replaceEnv`, and only the intercept overlay (or undefined) — proving the
  // default path is unchanged and DOES NOT scrub the inherited environment.
  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", result: "r", num_turns: 1 }),
    });
  };
  await runEvalWith(
    {
      env: INHERIT,
      arms: { a: {} }, // no interceptTools; env inherit
      task: "t",
      trials: 1,
      spacingSec: 0,
      measure: () => ({ ok: true }),
    },
    runner,
  );
  const a = seen[0];
  assert.ok(a);
  // Default: env overlay is undefined and replaceEnv is falsy — so `spawnAgent`
  // builds `{ ...process.env }`, exactly as before this feature existed.
  assert.equal(a.env, undefined);
  assert.notEqual(a.replaceEnv, true);
});

const GH_PR_STUB = {
  name: "gh",
  rules: [
    {
      argv: ["pr", "view", ARGV_REST],
      reply: { kind: "always", stdout: "PR merged" },
    },
  ],
} as const;

test("stubs (inherit env): prepends the stub bin dir to the run's PATH", async () => {
  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", result: "r", num_turns: 1 }),
    });
  };
  await runEvalWith(
    {
      arms: { a: {} },
      task: "t",
      trials: 1,
      spacingSec: 0,
      env: INHERIT,
      stubs: [GH_PR_STUB],
      measure: () => ({ ok: true }),
    },
    runner,
  );
  const a = seen[0];
  assert.ok(a);
  // Inherit path: `spawnAgent` spreads `{ ...process.env, ...a.env }`, so the
  // overlay PATH starts with the stub dir, then the real PATH.
  assert.ok(a.env, "env overlay set");
  const first = a.env.PATH?.split(delimiter)[0] ?? "";
  assert.ok(
    first.endsWith("/bin"),
    `PATH starts with the stub bin dir: ${first}`,
  );
  assert.ok(
    !first.startsWith(a.cwd),
    "the stub dir is BESIDE the work dir, not inside it (models listed it)",
  );
  assert.ok(
    process.env.PATH === undefined || a.env.PATH?.endsWith(process.env.PATH),
    "the real PATH still follows the stub dir",
  );
  assert.notEqual(a.replaceEnv, true);
});

test("stubs (ephemeral env): prepends the stub bin dir to the scrubbed PATH", async () => {
  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", result: "r", num_turns: 1 }),
    });
  };
  await runEvalWith(
    {
      arms: { a: {} },
      task: "t",
      trials: 1,
      spacingSec: 0,
      env: { kind: "local", inherit: "none" },
      sandbox: { dangerouslyUnsandboxed: "a fake runner" },
      stubs: [
        {
          name: "psql",
          rules: [
            {
              argv: ["-c", ARGV_REST],
              reply: { kind: "always", stdout: "row" },
            },
          ],
        },
      ],
      measure: () => ({ ok: true }),
    },
    runner,
  );
  const a = seen[0];
  assert.ok(a);
  assert.equal(a.replaceEnv, true);
  assert.ok(a.env);
  // The stub dir is prepended ahead of the passed-through real PATH in the
  // ephemeral env.
  assert.equal(
    a.env.PATH,
    `${a.env.PATH?.split(delimiter)[0] ?? ""}${delimiter}${process.env.PATH ?? ""}`,
  );
  assert.ok(a.env.PATH?.split(delimiter)[0]?.endsWith("/bin"));
});

test("ephemeral env + interceptTools: the intercept overlay survives the scrub", async () => {
  // The one path where both features compose: a scrubbed ephemeral run env must
  // STILL carry the eval-injected TESTBUD_INTERCEPT_TOOLS overlay, otherwise
  // tool interception silently breaks under an ephemeral env. Proves the
  // overlay is merged onto the fresh env (eval.ts `trialEnv`).
  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", result: "r", num_turns: 1 }),
    });
  };
  await runEvalWith(
    {
      arms: { a: { interceptTools: [{ tool: "Bash", denyReason: "no" }] } },
      task: "t",
      trials: 1,
      spacingSec: 0,
      env: { kind: "local", inherit: "none" },
      sandbox: { dangerouslyUnsandboxed: "a fake runner" },
      measure: () => ({ ok: true }),
    },
    runner,
  );
  const a = seen[0];
  assert.ok(a);
  assert.equal(a.replaceEnv, true); // the ephemeral (scrubbed) path
  assert.ok(a.env);
  // the intercept overlay was Object.assign'd onto the scrubbed env, not lost.
  const parsed = parseIntercepts(a.env.TESTBUD_INTERCEPT_TOOLS ?? "");
  assert.equal(parsed[0]?.tool, "Bash");
  assert.equal(parsed[0]?.denyReason, "no");
});

test("stubs absent: PATH is unchanged (env overlay undefined)", async () => {
  const seen: AgentRunArgs[] = [];
  const runner = (
    a: AgentRunArgs,
  ): Promise<{ code: number; stdout: string }> => {
    seen.push(a);
    return Promise.resolve({
      code: 0,
      stdout: JSON.stringify({ type: "result", result: "r", num_turns: 1 }),
    });
  };
  await runEvalWith(
    {
      env: INHERIT,
      arms: { a: {} },
      task: "t",
      trials: 1,
      spacingSec: 0,
      measure: () => ({ ok: true }),
    },
    runner,
  );
  const a = seen[0];
  assert.ok(a);
  // No stubs, no intercepts, no ephemeral → overlay undefined (byte-identical).
  assert.equal(a.env, undefined);
});

test("env ephemeral: runner gets a replaceEnv scrubbed env with auth + allowed extras", async () => {
  process.env.TESTBUD_EPHEMERAL_PROBE_SECRET = "leak-me";
  try {
    const seen: AgentRunArgs[] = [];
    const runner = (
      a: AgentRunArgs,
    ): Promise<{ code: number; stdout: string }> => {
      seen.push(a);
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ type: "result", result: "r", num_turns: 1 }),
      });
    };
    await runEvalWith(
      {
        arms: { a: {} },
        task: "t",
        trials: 1,
        spacingSec: 0,
        env: { kind: "local", inherit: "none" },
        sandbox: { dangerouslyUnsandboxed: "a fake runner" },
        measure: () => ({ ok: true }),
      },
      runner,
    );
    const a = seen[0];
    assert.ok(a);
    // Ephemeral mode: env is the COMPLETE replacement env, not an overlay.
    assert.equal(a.replaceEnv, true);
    assert.ok(a.env);
    // HOME is the throwaway dir (beside the trial cwd), not the real one.
    assert.notEqual(a.env.HOME, process.env.HOME);
    assert.equal(a.env.HOME, a.env.TMPDIR);
    // Auth + PATH still present (so a real run still authenticates / resolves).
    assert.equal(a.env.PATH, process.env.PATH);
    // The non-allowlisted secret we planted in process.env is scrubbed.
    assert.equal(a.env.TESTBUD_EPHEMERAL_PROBE_SECRET, undefined);
  } finally {
    delete process.env.TESTBUD_EPHEMERAL_PROBE_SECRET;
  }
});

// The security-critical env resolution behind an ephemeral env — the one line that
// actually drops the host environment — lives in `resolveSpawnEnv` (extracted
// from the v8-ignored real-spawn path so it's testable). These two tests pin the
// DECISION (pure) and the BEHAVIOUR (a real child honours the scrub).
test("resolveSpawnEnv: replaceEnv replaces (drops base), default overlays", () => {
  const base = { SECRET: "leak", PATH: "/bin", HOME: "/real" };
  // replaceEnv → EXACTLY the scrubbed env; the base (incl. SECRET) is dropped.
  const scrubbed = { PATH: "/bin", HOME: "/tmp/throwaway" };
  assert.deepEqual(resolveSpawnEnv({ env: scrubbed, replaceEnv: true }, base), {
    PATH: "/bin",
    HOME: "/tmp/throwaway",
  });
  // default (overlay) → base merged under the overlay (the pre-ephemeral path).
  const overlay = resolveSpawnEnv({ env: { X: "1" }, replaceEnv: false }, base);
  assert.equal(overlay.SECRET, "leak");
  assert.equal(overlay.X, "1");
});

test("resolveSpawnEnv: a REAL subprocess honours the scrub (secret gone, HOME redirected, ~/.ssh unreachable)", () => {
  const realHome = mkdtempSync(join(tmpdir(), "vig-realhome-"));
  const throwaway = mkdtempSync(join(tmpdir(), "vig-throwaway-"));
  try {
    // Plant a secret in the 'real' env and a private key under the real HOME.
    mkdirSync(join(realHome, ".ssh"), { recursive: true });
    writeFileSync(join(realHome, ".ssh", "id_rsa"), "PRIVATE-KEY");
    const base = {
      ...process.env,
      HOME: realHome,
      VIG_PROBE_SECRET: "leak-me",
    };
    const scrubbed = ephemeralRunEnv(base, { home: throwaway });
    const env = resolveSpawnEnv({ env: scrubbed, replaceEnv: true }, base);
    // A real node child reports what it can actually see with that env.
    const probe =
      "const fs=require('fs'),p=require('path');" +
      "process.stdout.write(JSON.stringify({" +
      "secret: process.env.VIG_PROBE_SECRET ?? null," +
      "home: process.env.HOME," +
      "sshReadable: fs.existsSync(p.join(process.env.HOME||'','.ssh','id_rsa'))" +
      "}))";
    const out = spawnSync(process.execPath, ["-e", probe], {
      env,
      encoding: "utf8",
    });
    const seen = JSON.parse(out.stdout) as {
      secret: string | null;
      home: string;
      sshReadable: boolean;
    };
    assert.equal(seen.secret, null, "planted secret must be scrubbed");
    assert.equal(seen.home, throwaway, "HOME must be the throwaway dir");
    assert.equal(
      seen.sshReadable,
      false,
      "HOME redirection must make the real ~/.ssh unreachable",
    );
  } finally {
    rmSync(realHome, { recursive: true, force: true });
    rmSync(throwaway, { recursive: true, force: true });
  }
});

// runSkillSelectionTrial — the per-run primitive behind the selection-collision
// matrix (added in adeec45). It calls whichSkillsFired internally, so these two
// fake-runner trials cover both: the success path with a deliberate tool-call mix
// (dedup + exclude errored/no-id/non-Skill) and the errored-run exclusion.
const NO_USAGE_RUN = {
  costUsd: 0,
  durationMs: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationTokens: 0,
  cacheReadTokens: 0,
} as const;

test("runSkillSelectionTrial reports which skills fired — deduped, excluding errored/no-id/non-Skill", async () => {
  const runner = (a: AgentRunArgs): Promise<{ code: number; stdout: string }> =>
    Promise.resolve({ code: 0, stdout: a.task });
  const parse: ModelOutputParser = (): ParsedModelRun => ({
    turns: 1,
    output: "",
    replies: { observable: true, items: [] },
    toolCalls: [
      {
        name: "Skill",
        input: { skill: "p:a" },
        resultText: "",
        isError: false,
      },
      {
        name: "Skill",
        input: { skill: "p:a" },
        resultText: "",
        isError: false,
      }, // dup
      { name: "Skill", input: { skill: "p:b" }, resultText: "", isError: true }, // errored → excluded
      { name: "Read", input: {}, resultText: "", isError: false }, // non-Skill → skip
      { name: "Skill", input: {}, resultText: "", isError: false }, // no id → skip
    ],
    hooks: { observable: true, declared: [], fired: [] },
    subagents: [],
    usage: NO_USAGE_RUN,
  });
  const r = await runSkillSelectionTrial({
    prompt: "go",
    pluginDir: "/p",
    runner,
    parse,
    model: "sonnet",
    fixture: { "seed.txt": "x" }, // also exercises the fixture-seeding branch
  });
  assert.equal(r.errored, false);
  assert.deepEqual([...r.fired].sort(), ["p:a"]);
});

test("runSkillSelectionTrial flags an errored run (excluded, not a clean miss)", async () => {
  const r = await runSkillSelectionTrial({
    prompt: "x",
    pluginDir: "/p",
    runner: () => Promise.resolve({ code: 0, stdout: "BOOM" }),
    parse: (): ParsedModelRun => ({
      turns: 0,
      output: "",
      replies: { observable: true, items: [] },
      toolCalls: [],
      hooks: { observable: true, declared: [], fired: [] },
      subagents: [],
      usage: NO_USAGE_RUN,
    }),
    model: "sonnet",
    runError: (o) => (o.stdout.includes("BOOM") ? "rate limited" : null),
  });
  assert.deepEqual(r, { fired: [], errored: true });
});

test("formatTriggerRateReport: a TOTAL zero names the setup causes, not the description", () => {
  // Measured 2026-08-11 while building a consumer's trigger suite: three separate
  // wiring mistakes each produced a confident, well-formed 0%, and two were
  // briefly written up as findings about the skills before being caught. A zero
  // that looks exactly like a result is worth a sentence about why it usually
  // isn't one.
  const zero = {
    rate: 0,
    n: 4,
    perPrompt: [
      { prompt: "a", fired: 0, trials: 1, rate: 0 },
      { prompt: "b", fired: 0, trials: 1, rate: 0 },
    ],
    competitors: 37,
    usage: zeroUsage,
  };
  const out = formatTriggerRateReport(zero);
  assert.match(out, /nothing fired on ANY prompt/);
  assert.match(out, /NAMESPACED id/); // cause 1
  assert.match(out, /skillsDir/); // cause 2
  assert.match(out, /fixture/); // cause 3
});

test("formatTriggerRateReport: a PARTIAL rate is left alone", () => {
  // The hedge must not appear on real measurements. A checker that second-guesses
  // good data gets ignored, and then it is not there for the case it exists for.
  const partial = {
    rate: 0.5,
    n: 4,
    perPrompt: [
      { prompt: "a", fired: 1, trials: 1, rate: 1 },
      { prompt: "b", fired: 0, trials: 1, rate: 0 },
    ],
    competitors: 37,
    usage: zeroUsage,
  };
  assert.doesNotMatch(formatTriggerRateReport(partial), /nothing fired/);
});

test("spawnAgent refuses to spend model calls when a foreign test runner owns the process", () => {
  // 🔴 THIS TEST WORKS BECAUSE OF WHERE IT RUNS. Under vitest, `process.argv[1]`
  // is `…/node_modules/vitest/dist/workers/forks.js` — so the guard fires here by
  // construction, and asserting the throw costs nothing and spawns nothing. The
  // same property is the whole point of the guard: a skill test that a foreign
  // runner collects can no longer reach the model.
  //
  // Covering it through the real `spawnAgent` rather than the pure helper is
  // deliberate. `foreignRunner`/`foreignRunnerRefusal` are unit-tested next door;
  // what is NOT provable there is that the composition root actually calls them.
  // Wiring is the half that silently rots.
  assert.throws(
    () =>
      spawnAgent({
        task: "anything",
        cwd: ".",
      } as unknown as AgentRunArgs),
    /running under vitest/,
    "the paid tier started under a foreign runner — a collected eval would bill on every push",
  );
});

/** Run `fn` on a faked macOS with no login anywhere: no token, an empty HOME. */
async function onMacWithNoLogin(fn: () => Promise<void>): Promise<void> {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const env = process.env;
  Object.defineProperty(process, "platform", { value: "darwin" });
  process.env = {
    PATH: env["PATH"],
    HOME: mkdtempSync(join(tmpdir(), "vig-nologin-")),
  };
  try {
    await fn();
  } finally {
    process.env = env;
    if (platform) Object.defineProperty(process, "platform", platform);
  }
}

test("a scrubbed local eval on the real runner outside a testbud runner gets the spawn's refusal, not a login cure", async () => {
  const spec = {
    arms: { a: {} },
    task: "t",
    trials: 1,
    spacingSec: 0,
    env: { kind: "local", inherit: "none" },
    measure: () => ({ ok: true }),
  } as const;
  await onMacWithNoLogin(async () => {
    // Guards: on macOS with no login, the login preflight defers to the spawn
    // door when no testbud runner is active, so the caller reads why nothing
    // spawned (vitest owns this process), not a cure for a login never reached.
    await assert.rejects(runEvalWith(spec, spawnAgent), {
      message: foreignRunnerRefusal("vitest", "spawning `claude`"),
    });
  });
});

test("inside a testbud runner the real runner's scrubbed local eval reads the HOME login before trial 1, with or without a sandbox host", async () => {
  const spec = {
    arms: { a: {} },
    task: "t",
    trials: 1,
    spacingSec: 0,
    env: { kind: "local", inherit: "none" },
    measure: () => ({ ok: true }),
  } as const;
  const unreached = (): never => {
    throw new Error("the sandbox was consulted before the login check");
  };
  const boxed: EvalHost = {
    ...evalHost,
    sandbox: { facts: unreached, confiner: unreached, nodeBinary: "node" },
  };
  for (const host of [boxed, omit(evalHost, ["sandbox"])])
    await onMacWithNoLogin(async () => {
      // Guards: the real runner looks up its sandbox from the host it was
      // given (or finds none), and a scrubbed run with no login anywhere in
      // the throwaway HOME is refused with the login cure before any sandbox
      // is probed or any trial spends a token.
      await assert.rejects(
        withTestbudRunner("eval-cli", () =>
          runEvalWith(spec, spawnAgent, host),
        ),
        {
          message:
            /on macOS needs .* in the environment.*export the token it prints/,
        },
      );
    });
});

// claudeCodeLiveDriver — the EXECUTING tiers' port for this harness (#263). The
// adapter contract asserts the object is coherent (its firing signal agrees with
// `EvalDriver.experimental`, `access` lands inside the union); what it cannot
// assert is the PREDICATE, because that needs a trace. These two cover it.
test("claudeCodeLiveDriver.firedFor NAMESPACES the skill when the plugin has a manifest name", () => {
  // Claude Code records a plugin's skill as `<plugin>:<skill>`, so the bare name
  // must NOT match — a false negative here reads as a skill that never fired,
  // which is the measurement the whole trigger tier reports.
  const trace = (id: string): Trace => ({
    turns: 1,
    output: "",
    hooks: { observable: true, declared: [], fired: [] },
    modelRequests: [],
    file: () => null,
    replies: { observable: true, items: [] },
    toolCalls: [
      { name: "Skill", input: { skill: id }, isError: false, resultText: "" },
    ],
  });
  const fired = claudeCodeLiveDriver.firedFor("foo", { name: "myplugin" });
  assert.equal(fired(trace("myplugin:foo")), true);
  assert.equal(fired(trace("foo")), false);
  assert.equal(fired(trace("myplugin:bar")), false);
});

test("claudeCodeLiveDriver.firedFor uses the BARE name when there is no manifest name", () => {
  // A standalone skill directory has no plugin manifest to namespace it. The
  // manifest name is handed in by the DOMAIN precisely so this method reads no
  // disk, so `null` is a value it must handle rather than go looking for.
  const trace = (id: string): Trace => ({
    turns: 1,
    output: "",
    hooks: { observable: true, declared: [], fired: [] },
    modelRequests: [],
    file: () => null,
    replies: { observable: true, items: [] },
    toolCalls: [
      { name: "Skill", input: { skill: id }, isError: false, resultText: "" },
    ],
  });
  const fired = claudeCodeLiveDriver.firedFor("foo", { name: null });
  assert.equal(fired(trace("foo")), true);
  assert.equal(fired(trace("myplugin:foo")), false);
});

test("an unconfined trial's ctx.sh throws unless the eval opts in, naming both cures", async () => {
  const answers: string[] = [];
  const marker = join(tmpdir(), `testbud-host-sh-${String(process.pid)}`);
  rmSync(marker, { force: true });
  await runEvalWith(
    {
      env: INHERIT,
      task: "do it",
      trials: 1,
      spacingSec: 0,
      measure: (ctx) => {
        try {
          answers.push(ctx.sh(`touch ${marker}`));
        } catch (e) {
          answers.push(e instanceof Error ? e.message : String(e));
        }
        return { ok: true };
      },
    },
    () => Promise.resolve({ code: 0, stdout: "" }),
  );
  // Guards: nothing ran on the host.
  assert.equal(existsSync(marker), false);
  // Guards: the one line names ctx.file and the opt-in.
  assert.equal(answers.length, 1);
  assert.match(answers[0] ?? "", /ctx\.sh refuses to run on the host/);
  assert.match(answers[0] ?? "", /ctx\.file/);
  assert.match(answers[0] ?? "", /unconfinedSh: \{ reason: "<why>" \}/);
});

test("an unconfinedSh reason or key from a prototype opens no host shell", async () => {
  const answers: string[] = [];
  const marker = join(tmpdir(), `testbud-proto-sh-${String(process.pid)}`);
  rmSync(marker, { force: true });
  class Inherited {
    get reason(): string {
      return "proto";
    }
  }
  const inherited: { readonly reason: string } = new Inherited();
  // Guards: an inherited reason is refused at the spec boundary (P1-2).
  await assert.rejects(
    runEvalWith(
      {
        env: INHERIT,
        task: "do it",
        trials: 1,
        unconfinedSh: inherited,
        measure: () => ({ ok: true }),
      },
      () => Promise.resolve({ code: 0, stdout: "" }),
    ),
    TypeError,
  );
  await whilePolluted("unconfinedSh", { reason: "polluted" }, () =>
    runEvalWith(
      {
        env: INHERIT,
        task: "do it",
        trials: 1,
        spacingSec: 0,
        measure: (ctx) => {
          try {
            answers.push(ctx.sh(`touch ${marker}`));
          } catch (e) {
            answers.push(e instanceof Error ? e.message : String(e));
          }
          return { ok: true };
        },
      },
      () => Promise.resolve({ code: 0, stdout: "" }),
    ),
  );
  // Guards: an `unconfinedSh` every object inherits is not the spec's own.
  assert.equal(existsSync(marker), false);
  assert.equal(answers.length, 1);
});

test("a blank unconfinedSh reason is refused before any trial", async () => {
  let runs = 0;
  await assert.rejects(
    runEvalWith(
      {
        env: INHERIT,
        task: "do it",
        trials: 1,
        unconfinedSh: { reason: " " },
        measure: () => ({ ok: true }),
      },
      () => {
        runs += 1;
        return Promise.resolve({ code: 0, stdout: "" });
      },
    ),
    /unconfinedSh must be \{ reason: "<why>" \}/,
  );
  // Guards: refused at the spec boundary, before the agent started.
  assert.equal(runs, 0);
});

test("a trigger run is placed like a local eval's trial: a throwaway HOME and a scrubbed env, removed after", async () => {
  const seen: AgentRunArgs[] = [];
  const runner: AgentRunner = (a) => {
    seen.push(a);
    return Promise.resolve({ code: 0, stdout: "" });
  };
  await fakeTrigger(
    {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["x one"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => false,
      trials: 1,
      spacingSec: 0,
    },
    runner,
  );
  const home = seen[0]?.env?.["HOME"] ?? "";
  // Guards: the default env is `inherit: "none"`, as a local runEval's.
  assert.equal(seen[0]?.replaceEnv, true);
  assert.notEqual(home, process.env["HOME"]);
  // Guards: the throwaway HOME does not outlive the run.
  assert.equal(existsSync(home), false);
});

test("measureTriggerRate refuses a runner passed in before its first run, unless the spec opts out", async () => {
  let calls = 0;
  const runner: AgentRunner = () => {
    calls += 1;
    return Promise.resolve({ code: 0, stdout: "" });
  };
  const spec = {
    pluginDir: "/p",
    stubSkillBodies: false,
    prompts: ["x one"],
    minPrompts: 1,
    minDistance: 0,
    fired: () => false,
    trials: 1,
    spacingSec: 0,
  };
  // Guards: "auto" refuses it, and the refusal names the opt-out.
  await assert.rejects(
    measureTriggerRateWith(spec, runner),
    /runner was passed in[\s\S]*sandbox: \{ dangerouslyUnsandboxed: "<why>" \}/,
  );
  assert.equal(calls, 0);
  // Guards: `inherit: "all"` is an opt-out too.
  const all = { kind: "local", inherit: "all", reason: "a mock" } as const;
  await measureTriggerRateWith({ ...spec, env: all }, runner);
  assert.equal(calls, 1);
});
