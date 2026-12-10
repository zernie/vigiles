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
import { describeVerdict } from "./core/evidence.js";
import {
  diffReports,
  readBaseline,
  writeBaseline,
  type BaselineDiff,
  type BaselineFile,
  type DiffOptions,
  type MetricDiff,
  type Unmatched,
} from "./eval-baseline.js";
import type { PairPower } from "./eval-power.js";

function fail(message: string): never {
  throw new Error(message);
}

/**
 * The options of {@link assertNoRegression}: where the baseline is, and how a
 * move is judged.
 *
 * `baseline` is a PATH (`.testbud/eval-baseline.json`, read when the gate runs)
 * or an already-parsed {@link BaselineFile}. With a path, `update: true` records
 * the current run there instead of gating — the `jest -u` of evals; run it
 * once, commit the file, and every later run is compared to it. Recording
 * replaces this run's reports and keeps every other report in the file. A path
 * with no file and no `update` FAILS: a gate with nothing to compare against
 * would pass every run.
 *
 * An arm × metric whose trials cannot flag ANY drop (one trial a side, the
 * `measureTriggerRate` default) prints an `underpowered:` warning and stays
 * green. `minDetectableDrop` opts into failing instead: see {@link PowerGate}.
 *
 * @public
 */
export type RegressionGate = DiffOptions &
  PowerGate &
  (
    | { readonly baseline: string; readonly update?: boolean }
    | { readonly baseline: BaselineFile; readonly update?: undefined }
  );

/**
 * The opt-in power floor of {@link assertNoRegression} (#775).
 *
 * @public
 */
export interface PowerGate {
  /**
   * Fail unless every 0/1 arm × metric can flag a drop of this many rate
   * points (0..1) at the current trial count — `0.2` means "a fall from 90% to
   * 70% must be able to fail this gate". Without it an underpowered pair only
   * warns. A metric that is not 0/1 fails only when it has one trial a side;
   * with more, what Welch's test detects depends on the spread.
   */
  readonly minDetectableDrop?: number;
}

/** What the gate concluded. Exhaustive: each failure is its own fact. */
export type RegressionVerdict =
  | { readonly kind: "passed"; readonly diff: BaselineDiff }
  | {
      readonly kind: "failed";
      /** Its `regressions` and `unmatched` fail the gate, as do `underpowered`. */
      readonly diff: BaselineDiff;
      /** Pairs short of `minDetectableDrop` — empty when it is not declared. */
      readonly underpowered: readonly Short[];
      readonly minDetectableDrop: number | undefined;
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
  opts: DiffOptions & PowerGate = {},
): RegressionVerdict {
  const diff = diffReports(baseline, reports, opts);
  const underpowered = shortOfPower(diff, opts);
  if (diff.passed && underpowered.length === 0) return { kind: "passed", diff };
  if (diff.entries.length === 0 && diff.unmatched.length === 0) {
    return {
      kind: "compared-nothing",
      current: reports.map((r) => r.name),
      baseline: Object.keys(baseline.reports),
    };
  }
  const min = opts.minDetectableDrop;
  return { kind: "failed", diff, underpowered, minDetectableDrop: min };
}

/** A pair whose power falls short: it is blind, or detects too coarse a drop. */
type Short = MetricDiff & {
  readonly power: Extract<PairPower, { kind: "detects" | "blind" }>;
};

const blind = (e: MetricDiff): e is Short => e.power.kind === "blind";

/**
 * The pairs that cannot flag `minDetectableDrop`; none when it is not declared.
 * Welch over n ≥ 2 (`unknown`) is not judged: its power depends on the spread.
 */
function shortOfPower(diff: BaselineDiff, opts: PowerGate): readonly Short[] {
  const min = opts.minDetectableDrop;
  if (min === undefined) return [];
  return diff.entries.filter(
    (e): e is Short =>
      blind(e) || (e.power.kind === "detects" && e.power.drop > min + 1e-9),
  );
}

const name = (e: MetricDiff): string => `${e.report}/${e.arm}/${e.metric}`;
const trials = (n: number): string =>
  n === 1 ? "1 trial" : `${String(n)} trials`;

const BLIND = {
  welch: "has no spread, so Welch's test cannot flag any move",
  wilson: "cannot detect a drop to 0%",
  rise: "cannot detect a rise to 100%",
} as const;

/** What a pair can and cannot see, in one clause after its name. */
function powerClause(e: Short): string {
  const p = e.power;
  if (p.kind === "detects")
    return `${trials(p.trials)} detect a drop of ${p.drop.toFixed(2)} at best`;
  const why = p.test === "wilson" && e.lowerIsBetter ? "rise" : p.test;
  return `${trials(p.trials)} ${BLIND[why]}`;
}

/** One pair's power, the verdict it got, and the interval behind it. */
const powerLine = (e: Short): string =>
  `${name(e)} — ${powerClause(e)} — ${describeVerdict(e.verdict)}`;

/**
 * The loud lines for pairs that cannot flag ANY drop, printed on a green gate
 * that did not declare `minDetectableDrop` (#775). Never fails the run.
 */
export function underpoweredWarnings(
  v: RegressionVerdict,
  opts: PowerGate,
): readonly string[] {
  if (v.kind === "compared-nothing" || opts.minDetectableDrop !== undefined)
    return [];
  return v.diff.entries
    .filter(blind)
    .map(
      (e) =>
        `⚠ underpowered: ${powerLine(e)}. Raise trials, or declare \`minDetectableDrop\` to fail on this.`,
    );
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
  const { regressions: worse, unmatched } = v.diff;
  const moved = worse.map((r) => `${name(r)} ${describeVerdict(r.verdict)}`);
  const regressions =
    moved.length === 0 ? [] : [`regression vs baseline: ${moved.join("; ")}`];
  const missing =
    unmatched.length === 0
      ? []
      : [
          `baseline entries this run did not produce: ${unmatched.map(unmatchedName).join(", ")} — ` +
            `a renamed arm or check? Re-record with \`update: true\`.`,
        ];
  const short = v.underpowered.map(
    (e) =>
      `UNDERPOWERED: ${powerLine(e)}; minDetectableDrop ${String(v.minDetectableDrop)} needs more trials`,
  );
  return [...regressions, ...missing, ...short];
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
  const verdict = judgeRegression(baseline, reports, gate);
  underpoweredWarnings(verdict, gate).forEach((line) => {
    console.warn(line);
  });
  const failure = regressionFailure(verdict);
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
