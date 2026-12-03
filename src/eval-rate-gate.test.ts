/**
 * assertRates' statistic (#775): by default a floor reads the point estimate
 * and its failure names that, with the Wilson interval beside it; `bound:
 * "lower"` opts into the Wilson lower bound, so a rate a few trials cannot
 * support does not pass.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { assertRates } from "./eval-rate-gate.js";
import type {
  EvalReport,
  MetricStat,
  TriggerRateReport,
} from "./core/eval-report.js";

const USAGE = {
  totalCostUsd: 0,
  meanCostUsd: 0,
  meanDurationMs: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCacheCreationTokens: 0,
  totalCacheReadTokens: 0,
} as const;

const tally = (k: number, n: number): MetricStat => ({
  mean: k / n,
  std: 0,
  se: 0,
  n,
  passK: k === n ? 1 : 0,
  successes: k,
});

function oneArm(stats: Record<string, MetricStat>, checks = false): EvalReport {
  return {
    name: "e",
    trials: 10,
    totalCostUsd: 0,
    aborted: false,
    ...(checks
      ? { checks: { "tool(Bash)": { kind: "tool", name: "Bash" } } }
      : {}),
    arms: {
      default: {
        runs: 10,
        metrics: Object.fromEntries(
          Object.entries(stats).map(([k, s]) => [k, s.mean]),
        ),
        stats,
        usage: USAGE,
        unansweredStubCalls: [],
      },
    },
  };
}

const trigger = (fired: number, n: number): TriggerRateReport => ({
  rate: fired / n,
  n,
  perPrompt: [],
  competitors: 0,
  usage: USAGE,
});

test("the default floor is the point estimate, and its failure says so with the interval", () => {
  assertRates(trigger(3, 3), { min: 0.8 });
  assert.throws(() => {
    assertRates(trigger(3, 5), { min: 0.8 });
  }, /3\/5 = 0\.60, point estimate; 95% Wilson \[0\.23, 0\.88\]/);
});

test('bound: "lower" gates the Wilson lower bound: 3/3 cannot support 80%', () => {
  assert.throws(() => {
    assertRates(trigger(3, 3), { min: 0.8, bound: "lower" });
  }, /3\/3: 95% Wilson lower bound 0\.44/);
  assertRates(trigger(30, 30), { min: 0.8, bound: "lower" });
});

test('bound: "lower" over a metric and over every check', () => {
  const metric = oneArm({ pass: tally(9, 10) });
  assertRates(metric, { metric: "pass", min: 0.8 });
  assert.throws(() => {
    assertRates(metric, { metric: "pass", min: 0.8, bound: "lower" });
  }, /9\/10: 95% Wilson lower bound 0\.60/);
  const checks = oneArm({ "tool(Bash)": tally(9, 10) }, true);
  assertRates(checks, { min: 0.8 });
  assert.throws(() => {
    assertRates(checks, { min: 0.8, bound: "lower" });
  }, /tool\(Bash\).*9\/10: 95% Wilson lower bound 0\.60/);
});

test('bound: "lower" refuses a metric that is not 0/1: it has no Wilson interval', () => {
  const graded = oneArm({
    score: { mean: 0.9, std: 0.1, se: 0.03, n: 10, passK: 0 },
  });
  assert.throws(() => {
    assertRates(graded, { metric: "score", min: 0.8, bound: "lower" });
  }, /`bound: "lower"` needs a 0\/1 metric; score is not/);
});
