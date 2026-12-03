/**
 * `assertNoRegression` — the CI gate of a run against a committed baseline.
 *
 * The diff itself is `diffReports` (`src/eval-baseline.ts`); this module turns
 * it into ONE verdict and the words a failure prints. A verdict is a tagged
 * union, because a run can fail the gate for reasons that are separate facts:
 * a metric that moved the wrong way, a baseline arm or metric the run no longer
 * produced, or a baseline that shares no report with the run at all — the last
 * two used to pass, comparing nothing (#780).
 */
import type { EvalReport } from "./core/eval-report.js";
import {
  diffReports,
  readBaseline,
  writeBaseline,
  type BaselineDiff,
  type BaselineFile,
  type DiffOptions,
  type Unmatched,
} from "./eval-baseline.js";

function fail(message: string): never {
  throw new Error(message);
}

/**
 * The options of {@link assertNoRegression}: where the baseline is, and how a
 * move is judged.
 *
 * `baseline` is a PATH (`.vigiles/eval-baseline.json`, read when the gate runs)
 * or an already-parsed {@link BaselineFile}. With a path, `update: true` records
 * the current run there instead of gating — the `jest -u` of evals; run it
 * once, commit the file, and every later run is compared to it. Recording
 * replaces this run's reports and keeps every other report in the file. A path
 * with no file and no `update` FAILS: a gate with nothing to compare against
 * would pass every run.
 *
 * @public
 */
export type RegressionGate = DiffOptions &
  (
    | { readonly baseline: string; readonly update?: boolean }
    | { readonly baseline: BaselineFile; readonly update?: undefined }
  );

/** What the gate concluded. Exhaustive: each failure is its own fact. */
export type RegressionVerdict =
  | { readonly kind: "passed"; readonly diff: BaselineDiff }
  | {
      readonly kind: "failed";
      readonly regressions: BaselineDiff["regressions"];
      readonly unmatched: readonly Unmatched[];
    }
  | {
      readonly kind: "compared-nothing";
      readonly current: readonly string[];
      readonly baseline: readonly string[];
    };

/** Judge a run against a baseline. Pure. */
export function judgeRegression(
  baseline: BaselineFile,
  reports: readonly EvalReport[],
  opts: DiffOptions = {},
): RegressionVerdict {
  const diff = diffReports(baseline, reports, opts);
  if (diff.passed) return { kind: "passed", diff };
  if (diff.entries.length === 0 && diff.unmatched.length === 0) {
    return {
      kind: "compared-nothing",
      current: reports.map((r) => r.name),
      baseline: Object.keys(baseline.reports),
    };
  }
  const { regressions, unmatched } = diff;
  return { kind: "failed", regressions, unmatched };
}

const unmatchedName = (u: Unmatched): string =>
  u.kind === "arm"
    ? `${u.report}/${u.arm}`
    : `${u.report}/${u.arm}/${u.metric}`;

const listed = (names: readonly string[]): string =>
  names.length === 0 ? "(none)" : names.join(", ");

/** The words a failing verdict prints, or `undefined` when it passed. */
export function regressionFailure(v: RegressionVerdict): string | undefined {
  switch (v.kind) {
    case "passed":
      return undefined;
    case "compared-nothing":
      return (
        `assertNoRegression compared nothing: this run's reports (${listed(v.current)}) ` +
        `have no entry in the baseline, which has: ${listed(v.baseline)}. ` +
        `A renamed eval? Re-record with \`update: true\`.`
      );
    case "failed":
      return failedLines(v).join("\n");
  }
}

function failedLines(
  v: Extract<RegressionVerdict, { kind: "failed" }>,
): readonly string[] {
  const moved = v.regressions.map(
    (r) =>
      `${r.report}/${r.arm}/${r.metric} Δ=${r.comparison.delta.toFixed(3)} p=${r.comparison.pValue.toFixed(3)}`,
  );
  const regressions =
    moved.length === 0 ? [] : [`regression vs baseline: ${moved.join("; ")}`];
  const missing =
    v.unmatched.length === 0
      ? []
      : [
          `baseline entries this run did not produce: ${v.unmatched.map(unmatchedName).join(", ")} — ` +
            `a renamed arm or check? Re-record with \`update: true\`.`,
        ];
  return [...regressions, ...missing];
}

/**
 * Assert the current run has not *regressed* against a committed baseline — the
 * CI gate. A regression is an arm×metric that moved **significantly in the bad
 * direction** vs. the baseline (Wilson intervals on a 0/1 metric, Welch's test
 * on any other, so sampling noise doesn't trip it). Higher is better by
 * default; list `lowerIsBetter` metrics (cost/latency) to flip them. It also
 * fails when the run compared nothing against the baseline, and when a baseline
 * arm or metric of a report this run produced is missing from it. See
 * {@link RegressionGate} for the `baseline` option.
 *
 * @public
 */
export function assertNoRegression(
  current: EvalReport | readonly EvalReport[],
  gate: RegressionGate,
): void {
  const reports: readonly EvalReport[] = isReportList(current)
    ? current
    : [current];
  const baseline = loadBaseline(reports, gate);
  if (baseline === "recorded") return;
  const failure = regressionFailure(judgeRegression(baseline, reports, gate));
  if (failure !== undefined) fail(failure);
}

/** The baseline to gate against, or `"recorded"` when `update` wrote it instead. */
function loadBaseline(
  reports: readonly EvalReport[],
  gate: RegressionGate,
): BaselineFile | "recorded" {
  if (typeof gate.baseline !== "string") return gate.baseline;
  if (gate.update === true) {
    writeBaseline(gate.baseline, reports);
    return "recorded";
  }
  return (
    readBaseline(gate.baseline) ??
    fail(
      `assertNoRegression: no baseline at ${gate.baseline} — record one with \`{ baseline: "${gate.baseline}", update: true }\` and commit it`,
    )
  );
}

function isReportList(
  x: EvalReport | readonly EvalReport[],
): x is readonly EvalReport[] {
  return Array.isArray(x);
}
