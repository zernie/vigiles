/**
 * assertNoRegression: what the gate fails on besides a regression — a baseline
 * it compared nothing against, and baseline arms or metrics the current run of
 * the same report no longer produced (#780).
 */
import { test, vi } from "vitest";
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

// #775: the gate decides a 0/1 metric by Wilson intervals, so its message prints
// those, not Welch's Δ and p.
test("a regression names the statistic that decided it", () => {
  const baseline = toBaselineFile([
    report("e", { on: { pass: tally(20, 20) } }),
  ]);
  assert.throws(
    () => {
      assertNoRegression(report("e", { on: { pass: tally(2, 20) } }), {
        baseline,
      });
    },
    (e: unknown) =>
      e instanceof Error &&
      /e\/on\/pass WORSE \(2\/20 \[[\d.]+, [\d.]+\] vs 20\/20 \[[\d.]+, [\d.]+\], Wilson\)/.test(
        e.message,
      ) &&
      !/p=/.test(e.message),
  );
});

// #775: `trials: 1` (the measureTriggerRate default) and a replayed lock can
// never flag a drop. That stays green — it is loud, not red — unless the gate
// declares the power it needs.
test("an underpowered pair warns by default and fails only under minDetectableDrop", () => {
  const baseline = toBaselineFile([report("e", { on: { pass: tally(1, 1) } })]);
  const current = report("e", { on: { pass: tally(0, 1) } });
  const warned: string[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation((m: string) => {
    warned.push(m);
  });
  try {
    assertNoRegression(current, { baseline });
  } finally {
    warn.mockRestore();
  }
  assert.match(
    warned.join("\n"),
    /underpowered: e\/on\/pass — 1 trial cannot detect a drop to 0%/,
  );
  assert.throws(() => {
    assertNoRegression(current, { baseline, minDetectableDrop: 0.5 });
  }, /UNDERPOWERED: e\/on\/pass — 1 trial cannot detect a drop to 0%.*minDetectableDrop 0\.5/s);
});

test("minDetectableDrop passes a pair with the trials to detect it", () => {
  const baseline = toBaselineFile([
    report("e", { on: { pass: tally(20, 20) } }),
  ]);
  const current = report("e", { on: { pass: tally(20, 20) } });
  assertNoRegression(current, { baseline, minDetectableDrop: 0.5 });
  assert.throws(() => {
    assertNoRegression(current, { baseline, minDetectableDrop: 0.1 });
  }, /UNDERPOWERED: e\/on\/pass — 20 trials detect a drop of 0\.\d\d at best/);
});

test("the underpowered line names a lower-is-better rise and a one-trial graded metric", () => {
  const graded = (mean: number): MetricStat => ({
    mean,
    std: 0,
    se: 0,
    n: 1,
    passK: 0,
  });
  const baseline = toBaselineFile([
    report("e", { on: { refused: tally(0, 1), score: graded(0.9) } }),
  ]);
  const current = report("e", {
    on: { refused: tally(1, 1), score: graded(0.2) },
  });
  const warned: string[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation((m: string) => {
    warned.push(m);
  });
  try {
    assertNoRegression(current, { baseline, lowerIsBetter: ["refused"] });
  } finally {
    warn.mockRestore();
  }
  assert.match(
    warned.join("\n"),
    /e\/on\/refused — 1 trial cannot detect a rise to 100%/,
  );
  assert.match(warned.join("\n"), /e\/on\/score — 1 trial has no spread/);
});
