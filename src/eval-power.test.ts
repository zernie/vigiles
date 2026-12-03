/**
 * The power of a regression gate on one arm × metric: the smallest move in the
 * bad direction the current number of trials can flag against the baseline
 * (#775). Read off the same Wilson verdict the gate decides with.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { pairPower } from "./eval-power.js";
import type { MetricStat } from "./core/eval-report.js";

const tally = (k: number, n: number): MetricStat => ({
  mean: k / n,
  std: 0,
  se: 0,
  n,
  passK: k === n ? 1 : 0,
  successes: k,
});
const LOW_NO = { lowerIsBetter: false } as const;
const LOW_YES = { lowerIsBetter: true } as const;
const spread = (mean: number, n: number): MetricStat => ({
  mean,
  std: 0.1,
  se: 0.1 / Math.sqrt(n),
  n,
  passK: 0,
});

// Guards: one trial a side can flag nothing, the default `trials: 1` case.
test("one trial cannot detect any drop on a 0/1 metric", () => {
  assert.deepEqual(pairPower(tally(1, 1), tally(1, 1), LOW_NO), {
    kind: "blind",
    trials: 1,
    test: "wilson",
  });
});

// Guards: at 5 trials only 0/5 is flagged against 5/5 (Wilson [0, 0.43] vs
// [0.57, 1]), so the smallest detectable drop is the whole scale.
test("five trials detect only a drop to zero from 5/5", () => {
  assert.deepEqual(pairPower(tally(5, 5), tally(5, 5), LOW_NO), {
    kind: "detects",
    trials: 5,
    drop: 1,
  });
});

test("more trials detect a smaller drop, and lowerIsBetter mirrors it", () => {
  const drop = (n: number): number => {
    const p = pairPower(tally(n, n), tally(n, n), LOW_NO);
    return p.kind === "detects" ? p.drop : Number.NaN;
  };
  assert.ok(drop(20) < drop(10) && drop(10) < drop(5));
  const rise = pairPower(tally(0, 20), tally(0, 20), LOW_YES);
  assert.deepEqual(rise, { kind: "detects", trials: 20, drop: drop(20) });
});

test("a metric that is not 0/1: one trial is blind, more is unknown", () => {
  assert.deepEqual(pairPower(spread(0.5, 1), spread(0.5, 5), LOW_NO), {
    kind: "blind",
    trials: 1,
    test: "welch",
  });
  assert.deepEqual(pairPower(spread(0.5, 5), spread(0.5, 5), LOW_NO), {
    kind: "unknown",
    trials: 5,
  });
});
