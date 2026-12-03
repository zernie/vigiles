/**
 * Eval-baseline test suite (node:test): baseline round-trip + version/shape validation, regression vs improvement vs unchanged classification, lowerIsBetter direction flip, skip of new arms/metrics and of reports the run did not produce, unmatched baseline arms/metrics, console + JUnit formatting (counts, failure element, xml escaping), readBaseline null + writeBaseline round-trip and merge
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";

import {
  toBaselineFile,
  parseBaselineFile,
  diffReports,
  formatBaselineDiff,
  readBaseline,
  writeBaseline,
  BASELINE_VERSION,
  type BaselineFile,
} from "./eval-baseline.js";
import type { EvalReport, MetricStat, ArmReport } from "./eval.js";
import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";

/** Build a MetricStat (passK derived from mean for convenience). */
function stat(mean: number, se: number, n: number): MetricStat {
  return { mean, std: se * Math.sqrt(n), se, n, passK: mean >= 1 ? 1 : 0 };
}

/** Build an EvalReport from a nested arm → metric → stat map. */
function mkReport(
  name: string,
  arms: Record<string, Record<string, MetricStat>>,
): EvalReport {
  const armReports: Record<string, ArmReport> = {};
  for (const [armName, stats] of Object.entries(arms)) {
    const metrics: Record<string, number> = {};
    for (const [m, s] of Object.entries(stats)) metrics[m] = s.mean;
    armReports[armName] = {
      unansweredStubCalls: [],
      runs: 10,
      metrics,
      stats,
      usage: {
        totalCostUsd: 0,
        meanCostUsd: 0,
        meanDurationMs: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalCacheCreationTokens: 0,
        totalCacheReadTokens: 0,
      },
    };
  }
  return {
    name,
    trials: 10,
    arms: armReports,
    totalCostUsd: 0,
    aborted: false,
  };
}

test("toBaselineFile keys reports by name + stamps version/time", () => {
  const f = toBaselineFile(
    [mkReport("a", { gated: { caught: stat(0.5, 0.1, 10) } })],
    "2026-06-11T00:00:00Z",
  );
  assert.equal(f.version, BASELINE_VERSION);
  assert.equal(f.recordedAt, "2026-06-11T00:00:00Z");
  assert.ok(f.reports.a);
});

test("parseBaselineFile round-trips and rejects bad input", () => {
  const f = toBaselineFile([mkReport("a", { g: { c: stat(0.5, 0.1, 10) } })]);
  const back = parseBaselineFile(JSON.stringify(f));
  assert.deepEqual(back.reports, f.reports);

  assert.throws(() => parseBaselineFile("3"), /expected a JSON object/);
  assert.throws(() => parseBaselineFile("null"), /expected a JSON object/);
  assert.throws(
    () => parseBaselineFile(JSON.stringify({ version: 99, reports: {} })),
    /unsupported version 99/,
  );
  assert.throws(
    () => parseBaselineFile(JSON.stringify({ version: BASELINE_VERSION })),
    /missing `reports`/,
  );
  // a missing recordedAt falls back to ""
  const noTime = parseBaselineFile(
    JSON.stringify({ version: BASELINE_VERSION, reports: {} }),
  );
  assert.equal(noTime.recordedAt, "");
});

test("diffReports flags a significant drop as a regression", () => {
  const base = toBaselineFile([
    mkReport("e", { gated: { caught: stat(0.9, 0.03, 20) } }),
  ]);
  const cur = [mkReport("e", { gated: { caught: stat(0.4, 0.03, 20) } })];
  const diff = diffReports(base, cur);
  assert.equal(diff.passed, false);
  assert.equal(diff.regressions.length, 1);
  assert.equal(diff.regressions[0]?.metric, "caught");
  assert.ok((diff.regressions[0]?.comparison.delta ?? 0) < 0);
});

// vigiles#416: every trial agreeing gave se = 0 and the gate read 3/3 → 0/3 as
// an exact drop. On a 0/1 metric the decision is the Wilson verdict.
test("diffReports: 3/3 → 0/3 on a 0/1 metric is unchanged, 10/10 → 0/10 regresses", () => {
  const tally = (k: number, n: number): MetricStat => ({
    ...stat(k / n, 0, n),
    successes: k,
  });
  const diffOf = (n: number) =>
    diffReports(
      toBaselineFile([mkReport("e", { gated: { pass: tally(n, n) } })]),
      [mkReport("e", { gated: { pass: tally(0, n) } })],
    );
  assert.equal(diffOf(3).regressions.length, 0);
  assert.equal(diffOf(10).regressions.length, 1);
});

test("diffReports flags a significant gain as an improvement, not a regression", () => {
  const base = toBaselineFile([
    mkReport("e", { gated: { caught: stat(0.4, 0.03, 20) } }),
  ]);
  const cur = [mkReport("e", { gated: { caught: stat(0.9, 0.03, 20) } })];
  const diff = diffReports(base, cur);
  assert.equal(diff.passed, true);
  assert.equal(diff.improvements.length, 1);
  assert.equal(diff.regressions.length, 0);
});

test("diffReports: a within-noise move is unchanged", () => {
  const base = toBaselineFile([
    mkReport("e", { g: { caught: stat(0.5, 0.2, 5) } }),
  ]);
  const cur = [mkReport("e", { g: { caught: stat(0.45, 0.2, 5) } })];
  const diff = diffReports(base, cur);
  assert.equal(diff.passed, true);
  assert.equal(diff.entries[0]?.status, "unchanged");
});

test("lowerIsBetter flips the direction: a significant increase regresses", () => {
  const base = toBaselineFile([
    mkReport("e", { g: { cost: stat(0.1, 0.005, 20) } }),
  ]);
  const cur = [mkReport("e", { g: { cost: stat(0.5, 0.005, 20) } })];
  const higherBad = diffReports(base, cur); // default: higher is better → improved
  assert.equal(higherBad.improvements.length, 1);
  const lowerBetter = diffReports(base, cur, { lowerIsBetter: ["cost"] });
  assert.equal(lowerBetter.regressions.length, 1);
  assert.equal(lowerBetter.passed, false);
});

test("diffReports skips arms/metrics/reports absent on either side", () => {
  const base = toBaselineFile([
    mkReport("e", { gated: { caught: stat(0.9, 0.03, 20) } }),
  ]);
  const cur = [
    // new arm, new metric, and a whole report with no baseline → all skipped
    mkReport("e", {
      gated: { caught: stat(0.9, 0.03, 20), novel: stat(0.1, 0.03, 20) },
      freshArm: { caught: stat(0.1, 0.03, 20) },
    }),
    mkReport("unbaselined", { g: { x: stat(0.1, 0.03, 20) } }),
  ];
  const diff = diffReports(base, cur);
  assert.equal(diff.entries.length, 1); // only e/gated/caught is common
  assert.equal(diff.entries[0]?.metric, "caught");
  assert.equal(diff.passed, true);
});

test("formatBaselineDiff shows pass/fail header + per-entry lines", () => {
  const base = toBaselineFile([
    mkReport("e", { g: { caught: stat(0.9, 0.03, 20) } }),
  ]);
  const fail = formatBaselineDiff(
    diffReports(base, [mkReport("e", { g: { caught: stat(0.3, 0.03, 20) } })]),
  );
  assert.match(fail, /baseline FAIL — 1 regression/);
  assert.match(fail, /✗ e\/g\/caught/);

  const ok = formatBaselineDiff(
    diffReports(base, [mkReport("e", { g: { caught: stat(0.9, 0.03, 20) } })]),
  );
  assert.match(ok, /baseline OK/);
  assert.match(ok, /· e\/g\/caught/);
});

test("readBaseline returns null when absent and round-trips writeBaseline", () => {
  const dir = makeTmpDir("baseline");
  try {
    const path = join(dir, "nested", "eval-baseline.json");
    assert.equal(readBaseline(path), null);
    writeBaseline(path, [
      mkReport("e", { g: { caught: stat(0.9, 0.03, 20) } }),
    ]);
    const back = readBaseline(path) as BaselineFile;
    assert.ok(back.reports.e);
    assert.equal(back.reports.e?.arms.g?.stats.caught?.mean, 0.9);
  } finally {
    cleanupTmpDir(dir);
  }
});

// #780: a baseline arm or metric the current run of the SAME report no longer
// produces was skipped, so renaming an arm silently emptied the gate. A report
// the current run does not include is another eval file's entry, not a miss.
test("diffReports names a baseline arm or metric that a present report no longer produced", () => {
  const base = toBaselineFile([
    mkReport("e", {
      gated: { caught: stat(0.9, 0.03, 20), cost: stat(0.1, 0.01, 20) },
      vanilla: { caught: stat(0.5, 0.03, 20) },
    }),
    mkReport("other-file", { g: { x: stat(0.5, 0.03, 20) } }),
  ]);
  const cur = [mkReport("e", { gated: { caught: stat(0.9, 0.03, 20) } })];
  const diff = diffReports(base, cur);
  assert.deepEqual(diff.unmatched, [
    { kind: "metric", report: "e", arm: "gated", metric: "cost" },
    { kind: "arm", report: "e", arm: "vanilla" },
  ]);
  assert.equal(diff.entries.length, 1);
});

// #780: `update: true` rewrote the whole file from the current run, deleting the
// entries of every OTHER eval file that shares it.
test("writeBaseline merges into the file: another report's entry survives, the same name is replaced", () => {
  const dir = makeTmpDir("baseline-merge");
  try {
    const path = join(dir, "eval-baseline.json");
    writeBaseline(path, [mkReport("a", { g: { c: stat(0.9, 0.03, 20) } })]);
    writeBaseline(path, [mkReport("b", { g: { c: stat(0.4, 0.03, 20) } })]);
    writeBaseline(path, [mkReport("a", { g: { c: stat(0.7, 0.03, 20) } })]);
    const reports = readBaseline(path)?.reports ?? {};
    const meanOf = (r: EvalReport | undefined) => r?.arms.g?.stats.c?.mean;
    assert.deepEqual(Object.keys(reports), ["a", "b"]);
    assert.equal(meanOf(reports.a), 0.7);
    assert.equal(meanOf(reports.b), 0.4);
  } finally {
    cleanupTmpDir(dir);
  }
});
