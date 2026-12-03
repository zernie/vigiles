/**
 * Which statistic a rate floor reads, and the words that name it (#775).
 *
 * `assertRates({ min })` compared the point estimate: 3/3 is 100%, so a floor
 * of 0.8 passed on three trials that cannot tell 100% from 44%. That stays the
 * default — an existing gate does not turn red — but every failure now says it
 * read a point estimate and prints the Wilson interval beside it, and
 * `bound: "lower"` opts into gating the interval's lower bound instead. Pure.
 */
import { wilson } from "./core/evidence.js";

/**
 * What a rate floor compares against `min`: the point estimate `k/n` (the
 * default), or the 95% Wilson lower bound — the rate the trials SUPPORT.
 *
 * @public
 */
export type RateBound = "point" | "lower";

/** The value a floor compares, and the words that name how it was read. */
export interface RateRead {
  readonly value: number;
  readonly says: string;
}

const two = (x: number): string => x.toFixed(2);

/** Read `k` of `n` for a floor, by `bound`. */
export function readRate(
  k: number,
  n: number,
  bound: RateBound = "point",
): RateRead {
  if (n === 0) return { value: 0, says: "0/0 — nothing was measured" };
  const w = wilson(k, n);
  const tally = `${String(k)}/${String(n)}`;
  const interval = `[${two(w.lo)}, ${two(w.hi)}]`;
  return bound === "lower"
    ? {
        value: w.lo,
        says: `${tally}: 95% Wilson lower bound ${two(w.lo)} ${interval}`,
      }
    : {
        value: k / n,
        says: `${tally} = ${two(k / n)}, point estimate; 95% Wilson ${interval}`,
      };
}
