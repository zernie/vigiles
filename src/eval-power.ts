/**
 * How much a regression gate can SEE: the smallest move in the bad direction
 * the current number of trials can flag against the baseline, on one
 * arm × metric (#775).
 *
 * A gate that decides by Wilson intervals cannot call 0/1 against 1/1 a drop:
 * with one trial a side the intervals always overlap. So `trials: 1` — the
 * `measureTriggerRate` default — and a lock replayed by `testbud eval --check`
 * gate nothing, and the green they print is not evidence. This module names
 * that number so the gate can say it out loud (and fail on it when asked).
 *
 * Read off the SAME verdict the gate decides with (`verdictOf`), never a
 * separate power formula that could disagree with it. Pure.
 */
import type { MetricStat } from "./core/eval-report.js";
import { flipVerdict, proportionVerdict } from "./core/evidence.js";

/** What one arm × metric of a regression gate can detect. */
export type PairPower =
  /** A 0/1 metric: the smallest bad move it flags, in rate points (0..1). */
  | { readonly kind: "detects"; readonly trials: number; readonly drop: number }
  /** No bad move at all can be flagged at this number of trials. */
  | {
      readonly kind: "blind";
      readonly trials: number;
      readonly test: "wilson" | "welch";
    }
  /** Welch's test over n ≥ 2: what it detects depends on the spread. */
  | { readonly kind: "unknown"; readonly trials: number };

/**
 * The power of the gate on `current` against `baseline`: every possible
 * current tally at the current trial count, run through the gate's own
 * verdict, keeping the ones it would flag as worse.
 */
export function pairPower(
  current: MetricStat,
  baseline: MetricStat,
  how: { readonly lowerIsBetter: boolean; readonly alpha?: number },
): PairPower {
  const { lowerIsBetter, alpha = 0.05 } = how;
  const trials = current.n;
  if (baseline.successes === undefined || current.successes === undefined)
    return Math.min(trials, baseline.n) < 2
      ? { kind: "blind", trials, test: "welch" }
      : { kind: "unknown", trials };
  const base = { k: baseline.successes, n: baseline.n };
  const flagged = Array.from({ length: trials + 1 }, (_, k) => k).filter(
    (k) => {
      const v = proportionVerdict({ k, n: trials }, base, alpha);
      return (lowerIsBetter ? flipVerdict(v) : v).kind === "worse";
    },
  );
  if (flagged.length === 0) return { kind: "blind", trials, test: "wilson" };
  const rate = base.k / base.n;
  const drop = lowerIsBetter
    ? Math.min(...flagged) / trials - rate
    : rate - Math.max(...flagged) / trials;
  return { kind: "detects", trials, drop };
}
