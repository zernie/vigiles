/**
 * What `testbud eval` prints for a finished run, read without a model.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { aggregateStats } from "./core/eval-aggregate.js";
import { reportText, ungatedLine } from "./eval-print.js";

const NO_USAGE = {
  totalCostUsd: 0,
  meanCostUsd: 0,
  meanDurationMs: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCacheCreationTokens: 0,
  totalCacheReadTokens: 0,
};

test("a runEval spec's `baseline` puts one verdict line per other arm and metric under the report", () => {
  const arm = (k: number) => ({
    unansweredStubCalls: [],
    runs: 3,
    metrics: { pass: k / 3 },
    stats: aggregateStats([0, 1, 2].map((i) => ({ pass: i < k }))),
    usage: NO_USAGE,
  });
  const report = {
    name: "p",
    trials: 3,
    totalCostUsd: 0,
    aborted: false,
    arms: { off: arm(0), on: arm(3) },
  };
  const verdicts = (spec: object) =>
    reportText(report, spec)
      .split("\n")
      .filter((l) => l.includes("verdict"));
  // Guards: #923 — `testbud eval` printed no verdict, so 3/3 against 0/3 read as a win.
  assert.deepEqual(verdicts({ baseline: "off" }), [
    "  verdict    on vs off on pass: NO SIGNAL (3/3 [0.44, 1.00] vs 0/3 [0.00, 0.56], Wilson) — raise trials",
  ]);
  // The quiet half: no `baseline`, no verdict (which arm would it be against?).
  assert.deepEqual(verdicts({}), []);
});

test("a trigger-rate and a selection report print through their own formatters", () => {
  const trigger = {
    rate: 0.5,
    n: 2,
    perPrompt: [{ prompt: "p", rate: 0.5, fired: 1, trials: 2 }],
    competitors: 0,
    usage: NO_USAGE,
  };
  assert.match(reportText(trigger, {}), /^trigger-rate: 50% \(2 runs\)/);
  const selection = {
    available: false,
    skills: [],
    matrix: [],
    perSkill: [],
    collisionRate: 0,
    n: 0,
  };
  assert.doesNotMatch(reportText(selection, undefined), /trigger-rate|verdict/);
});

test("an eval with no `assert` is printed as measured, not gated, with its lowest rate", () => {
  const arm = (k: number, cost: number) => ({
    unansweredStubCalls: [],
    runs: 3,
    metrics: { pass: k / 3, cost },
    stats: aggregateStats(
      [0, 1, 2].map((i) => ({ pass: i < k, cost: cost + i })),
    ),
    usage: NO_USAGE,
  });
  const evalReport = {
    name: "p",
    trials: 3,
    totalCostUsd: 0,
    aborted: false,
    arms: { off: arm(1, 0.5), on: arm(3, 0.1) },
  };
  // Guards: #422 — a regressed skill read `✓ … 1 passed` at 0%.
  // The lowest pass/fail RATE (1/3), not the lowest number (a cost of 0.1).
  assert.match(
    ungatedLine(evalReport),
    /^⚠ measured, not gated \(lowest 33%\): this eval declares no `assert`/,
  );
  const trigger = {
    rate: 0,
    n: 2,
    perPrompt: [],
    competitors: 0,
    usage: NO_USAGE,
  };
  assert.match(ungatedLine(trigger), /\(lowest 0%\)/);
  // A selection matrix has no rate that rises with success: no "lowest".
  const selection = {
    available: true,
    skills: [],
    matrix: [],
    perSkill: [],
    collisionRate: 0.5,
    n: 1,
  };
  assert.match(ungatedLine(selection), /^⚠ measured, not gated: /);
});
