/**
 * assertNoRegression: what the gate fails on besides a regression — a baseline
 * it compared nothing against, and baseline arms or metrics the current run of
 * the same report no longer produced (#780).
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { assertNoRegression } from "./eval-regression.js";
import { toBaselineFile } from "./eval-baseline.js";
import type { EvalReport, MetricStat } from "./eval.js";

const NO_MISSES = {
  unansweredStubCalls: [],
  usage: {
    totalCostUsd: 0,
    meanCostUsd: 0,
    meanDurationMs: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheCreationTokens: 0,
    totalCacheReadTokens: 0,
  },
} as const;

/** A 0/1 metric that passed `k` of `n` trials. */
const tally = (k: number, n: number): MetricStat => ({
  mean: k / n,
  std: 0,
  se: 0,
  n,
  passK: k === n ? 1 : 0,
  successes: k,
});

function report(
  name: string,
  arms: Record<string, Record<string, MetricStat>>,
): EvalReport {
  return {
    name,
    trials: 20,
    totalCostUsd: 0,
    aborted: false,
    arms: Object.fromEntries(
      Object.entries(arms).map(([arm, stats]) => [
        arm,
        { runs: 20, metrics: {}, stats, ...NO_MISSES },
      ]),
    ),
  };
}

test("a baseline that shares no report with this run fails, naming both sides", () => {
  const baseline = toBaselineFile([
    report("old-name", { on: { pass: tally(20, 20) } }),
  ]);
  assert.throws(() => {
    assertNoRegression(report("new-name", { on: { pass: tally(0, 20) } }), {
      baseline,
    });
  }, /compared nothing.*new-name.*old-name/s);
});

test("a baseline arm or metric this run of the same report did not produce fails, by name", () => {
  const baseline = toBaselineFile([
    report("e", {
      on: { pass: tally(18, 20), "tool(Bash)": tally(18, 20) },
      off: { pass: tally(5, 20) },
    }),
  ]);
  const current = report("e", { on: { pass: tally(18, 20) } });
  assert.throws(() => {
    assertNoRegression(current, { baseline });
  }, /e\/on\/tool\(Bash\).*e\/off/s);
});

test("another eval file's entry in the shared baseline is not a miss", () => {
  const baseline = toBaselineFile([
    report("e", { on: { pass: tally(18, 20) } }),
    report("other-file", { on: { pass: tally(18, 20) } }),
  ]);
  assert.doesNotThrow(() => {
    assertNoRegression(report("e", { on: { pass: tally(18, 20) } }), {
      baseline,
    });
  });
});

test("a new arm or metric this run added is not a miss", () => {
  const baseline = toBaselineFile([
    report("e", { on: { pass: tally(18, 20) } }),
  ]);
  const current = report("e", {
    on: { pass: tally(18, 20), extra: tally(3, 20) },
    fresh: { pass: tally(1, 20) },
  });
  assert.doesNotThrow(() => {
    assertNoRegression(current, { baseline });
  });
});
