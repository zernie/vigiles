/**
 * Reading an eval REPORT — the free half of `vigiles/eval`.
 *
 * `vigiles/eval` is the door of the moment you measure: the `paid_*` runners
 * produce a report and these read it. None of them spends anything; the `paid_`
 * prefix, not the door, is what marks a call that can bill you.
 *
 * Folded from eleven helpers to a few (vigiles v50):
 *
 *   - `compare(report, baseline, arm)` — per metric, the gap and whether it
 *     clears the noise floor. Replaces `compareArms`, `improvement`,
 *     `significantlyBeats` and `experimental_verdict` (its `verdict` field).
 *     `compare(before, after)` on two trigger-rate reports — which prompts a
 *     change gained and lost. Replaces `compareContainment`.
 *   - `assertImproves(report, { …, significant: true })` — the gate on that,
 *     replacing `assertSignificant` (in `src/eval-improves.ts`, beside the
 *     metric direction both read).
 *   - `assertRates` (in `src/eval-rate-gate.ts`, over any eval report) with
 *     `passK: 1` replacing `reliable` / `assertReliable`. Since v52 it also
 *     gates a trigger-rate report, replacing `assertTriggerRate` (the gate
 *     itself is {@link assertTriggerRateReport} here).
 *   - `assertNoRegression(current, { baseline })` — the baseline is a path it
 *     reads (and with `update: true` writes), replacing `readBaseline` /
 *     `writeBaseline` (v52). In `src/eval-regression.ts`, re-exported here.
 */
import type { EvalReport, TriggerRateReport } from "./core/eval-report.js";
import type { Verdict } from "./core/evidence.js";
import { directedVerdict, type ArmPair } from "./eval-improves.js";

import { readRate, type RateBound } from "./eval-rate-bound.js";

export { assertNoRegression, type RegressionGate } from "./eval-regression.js";

function fail(message: string): never {
  throw new Error(message);
}

/**
 * One metric's standing of an arm against its baseline.
 *
 * @public
 */
export interface ArmComparison {
  /**
   * `arm − baseline` on the metric's mean (fraction-true for a 0/1 metric). Raw:
   * a cheaper arm has a negative gap even when `lowerIsBetter` names the
   * metric — read `verdict` for which way it went.
   */
  readonly gap: number;
  /**
   * The gap is beyond the noise floor, in either direction: disjoint Wilson
   * intervals for a 0/1 metric, Welch's test at `alpha` for any other. A
   * significant LOSS is `significant` with a negative `gap`.
   */
  readonly significant: boolean;
  /**
   * The verdict behind `significant` — `better`, `worse`, `no-signal` (more
   * trials needed), or `unmeasured` when an arm kept no per-trial stats for the
   * metric — with the test that produced it. `better` means higher, unless
   * `compare`'s `lowerIsBetter` names the metric.
   */
  readonly verdict: Verdict;
}

/**
 * Which prompts a change moved: two trigger-rate runs of the same prompts
 * (before and after a description edit, or a weaker and a stronger model),
 * compared prompt by prompt. A prompt only one run measured is left out — it
 * says nothing about the change.
 *
 * @public
 */
export interface TriggerDiff {
  /** Prompts both runs measured — the only ones the diff can speak about. */
  readonly compared: number;
  /** Fired AFTER, not before: the change made the skill fire here. */
  readonly gained: readonly string[];
  /** Fired BEFORE, not after: the change broke firing here. */
  readonly lost: readonly string[];
  /** Fired in both runs. */
  readonly both: readonly string[];
  /** Fired in neither run. */
  readonly neither: readonly string[];
}

/* eslint-disable no-redeclare -- TypeScript function overloads (the base
   no-redeclare rule, unlike @typescript-eslint/no-redeclare, flags them) */
/**
 * One reader for "how do these two differ?", by what you hand it:
 *
 * - **An eval report and two arm names** — `arm` against `baseline`, metric by
 *   metric. Only metrics both arms reported appear; an arm the report does not
 *   have throws, because an unknown name is a typo, not an arm that scored
 *   nothing.
 *
 *       const c = compare(report, "vanilla", "gated");
 *       if (c.caught?.significant && c.caught.gap > 0) …
 *
 * - **Two trigger-rate reports** — which prompts the second run gained and lost
 *   against the first ({@link TriggerDiff}).
 *
 *       const { lost } = compare(before, after); // the prompts my edit broke
 *
 *   ⚠️ A diff is as strong as its weakest run. On Claude Code firing is an
 *   observed event; on Codex it is INFERRED (from a `SKILL.md` read), and an
 *   inference error lands exactly where this looks — a prompt wrongly marked
 *   fired in one run and not the other is a `gained`/`lost` entry made of
 *   noise. At one trial per prompt every cell is one observation: read a
 *   handful as evidence and one as a reason to re-run at higher `trials`.
 *
 * @public
 */
export function compare(
  report: EvalReport,
  baseline: string,
  arm: string,
  opts?: {
    /** The significance level (default 0.05). */
    readonly alpha?: number;
    /**
     * Metrics where a DECREASE is the improvement (`cost`, `turns`, latency) —
     * the list `assertNoRegression` takes. Their verdict is read the other way
     * round; `gap` stays `arm − baseline`.
     */
    readonly lowerIsBetter?: readonly string[];
  },
): Readonly<Record<string, ArmComparison>>;
/**
 * Compare two trigger-rate reports: which prompts the second run gained and
 * lost against the first.
 *
 * @public
 */
export function compare(
  before: TriggerRateReport,
  after: TriggerRateReport,
): TriggerDiff;
export function compare(
  a: EvalReport | TriggerRateReport,
  b: string | TriggerRateReport,
  arm?: string,
  opts: CompareOptions = {},
): Readonly<Record<string, ArmComparison>> | TriggerDiff {
  if ("perPrompt" in a) {
    if (typeof b === "string")
      fail("compare: a trigger-rate report compares with another one");
    return diffPrompts(a, b);
  }
  if (typeof b !== "string" || arm === undefined) {
    fail("compare: an eval report needs a baseline and an arm name");
  }
  return compareArms(a, { baseline: b, arm }, opts);
}
/* eslint-enable no-redeclare */

/** The options of `compare` over an eval report (spelled inline on the overload). */
interface CompareOptions {
  readonly alpha?: number;
  readonly lowerIsBetter?: readonly string[];
}

function compareArms(
  report: EvalReport,
  pair: ArmPair,
  opts: CompareOptions,
): Readonly<Record<string, ArmComparison>> {
  const armMetrics = metricsOf(report, pair.arm);
  const baseMetrics = metricsOf(report, pair.baseline);
  const lower = new Set(opts.lowerIsBetter ?? []);
  return Object.fromEntries(
    Object.entries(armMetrics).flatMap(([metric, value]) => {
      const base = baseMetrics[metric];
      if (base === undefined) return [];
      const verdict = directedVerdict(
        report,
        { ...pair, metric },
        { alpha: opts.alpha, lowerIsBetter: lower.has(metric) },
      );
      const significant = verdict.kind === "better" || verdict.kind === "worse";
      return [[metric, { gap: value - base, significant, verdict }]];
    }),
  );
}

function diffPrompts(
  before: TriggerRateReport,
  after: TriggerRateReport,
): TriggerDiff {
  const afterFired = new Map(
    after.perPrompt.map((p) => [p.prompt, p.rate > 0] as const),
  );
  const shared = before.perPrompt.filter((p) => afterFired.has(p.prompt));
  const pick = (
    want: (was: boolean, now: boolean) => boolean,
  ): readonly string[] =>
    shared
      .filter((p) => want(p.rate > 0, afterFired.get(p.prompt) === true))
      .map((p) => p.prompt);
  return {
    compared: shared.length,
    gained: pick((was, now) => !was && now),
    lost: pick((was, now) => was && !now),
    both: pick((was, now) => was && now),
    neither: pick((was, now) => !was && !now),
  };
}

/** An arm's metric means, or a loud error naming the arms the report does have. */
function metricsOf(
  report: EvalReport,
  arm: string,
): Readonly<Record<string, number>> {
  const found = report.arms[arm];
  if (found === undefined) {
    fail(
      `compare: no arm "${arm}" in report "${report.name}" (arms: ${Object.keys(report.arms).join(", ")})`,
    );
  }
  return found.metrics;
}

/**
 * Gate a skill/behaviour's *activation*, over a `TriggerRateReport` from
 * a `measureTriggerRate` eval — reached as `assertRates(report, gate)`. `min`
 * gates recall (fires when it should). With irrelevant prompts measured,
 * `maxFalsePositive` gates the precision side (does NOT fire when it shouldn't)
 * and `minPrecision` gates `firedRight / firedTotal` — so a too-broad
 * description that hijacks unrelated work fails, not just a too-narrow one. A
 * gate with none of the three FAILS: it would pass any report.
 */
export function assertTriggerRateReport(
  report: TriggerRateReport,
  opts: TriggerRateGate,
): void {
  if (
    opts.min === undefined &&
    opts.maxFalsePositive === undefined &&
    opts.minPrecision === undefined
  )
    fail(
      "assertRates: a trigger-rate gate needs `min`, `maxFalsePositive` or `minPrecision` — an empty gate passes anything",
    );
  if (opts.min !== undefined) assertRecall(report, opts.min, opts.bound);
  if (opts.maxFalsePositive !== undefined)
    assertFalsePositive(report, opts.maxFalsePositive);
  if (opts.minPrecision !== undefined)
    assertPrecision(report, opts.minPrecision);
}

/** Recall against its floor, read by `bound` (the point estimate by default). */
function assertRecall(
  report: TriggerRateReport,
  min: number,
  bound: RateBound | undefined,
): void {
  const fired = Math.round(report.rate * report.n);
  const read = readRate(fired, report.n, bound);
  // The point estimate is the report's own rate, exactly as before the bound.
  if ((bound === "lower" ? read.value : report.rate) >= min) return;
  fail(`expected a trigger rate ≥ ${String(min)}, got ${read.says}`);
}

/**
 * The precision side needs irrelevant prompts that were MEASURED: none declared,
 * or every one errored, leaves no false-positive rate, and reading that as 0%
 * passed a gate on nothing (#780).
 */
function measuredFalsePositive(
  report: TriggerRateReport,
  option: "maxFalsePositive" | "minPrecision",
): number {
  return (
    report.falsePositiveRate ??
    fail(
      `assertRates: \`${option}\` needs irrelevantPrompts; none were measured — declare \`irrelevantPrompts\` in the spec (or drop \`${option}\`)`,
    )
  );
}

function assertFalsePositive(report: TriggerRateReport, max: number): void {
  const fp = measuredFalsePositive(report, "maxFalsePositive");
  if (fp <= max) return;
  fail(`expected a false-positive rate ≤ ${String(max)}, got ${fp.toFixed(2)}`);
}

/**
 * The options of `assertRates` over a trigger-rate report: recall, false
 * positives, precision.
 *
 * @public
 */
export interface TriggerRateGate {
  readonly min?: number;
  /**
   * What `min` compares: the point estimate (default) or, with `"lower"`, the
   * 95% Wilson lower bound of the recall — the rate the runs support.
   */
  readonly bound?: RateBound;
  readonly maxFalsePositive?: number;
  readonly minPrecision?: number;
}

function assertPrecision(report: TriggerRateReport, min: number): void {
  measuredFalsePositive(report, "minPrecision");
  if ((report.precision ?? 0) >= min) return;
  fail(
    `expected precision ≥ ${String(min)}, got ${report.precision === undefined ? "n/a (nothing fired)" : report.precision.toFixed(2)}`,
  );
}
