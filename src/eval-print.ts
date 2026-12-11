/**
 * What `testbud eval` prints for a finished run, all pure: the report through
 * the formatter that matches its shape, and the line that marks an eval with no
 * `assert` as measured rather than passed. `./eval-run.ts` prints it; the
 * tests read it directly, without a model.
 */
import type { AnyReport } from "./eval-entry.js";
import { formatEvalReport, formatTriggerRateReport } from "./eval-format.js";
import { formatSelectionReport } from "./scan-behavioral.js";

/** A `runEval` spec's `baseline` arm; the run already refused one naming no arm. */
function baselineOf(spec: unknown): string | undefined {
  const named: unknown = Reflect.get(Object(spec), "baseline");
  return typeof named === "string" ? named : undefined;
}

/**
 * A report as `testbud eval` prints it, with the formatter that matches its
 * shape. A `runEval` spec's `baseline` adds the verdict lines (#923).
 */
export function reportText(report: AnyReport, spec: unknown): string {
  if ("perPrompt" in report) return formatTriggerRateReport(report);
  if ("arms" in report)
    return formatEvalReport(report, { baseline: baselineOf(spec) });
  return formatSelectionReport(report);
}

/**
 * The lowest pass/fail RATE a report measured: a trigger-rate report's recall,
 * or the lowest 0/1 metric of any arm. Undefined when it measured none — a
 * cost or a turn count is not a rate, and a selection matrix's collision rate
 * is better LOW.
 */
function lowestRate(report: AnyReport): number | undefined {
  if ("perPrompt" in report) return report.rate;
  if (!("arms" in report)) return undefined;
  const rates = Object.values(report.arms).flatMap((arm) =>
    Object.values(arm.stats)
      .filter((stat) => stat.successes !== undefined)
      .map((stat) => stat.mean),
  );
  return rates.length === 0 ? undefined : Math.min(...rates);
}

/**
 * The line under the report of an eval that declares no `assert` (testbud#422):
 * it measured, and nothing in it could fail, so it must not read as a pass.
 */
export function ungatedLine(report: AnyReport): string {
  const low = lowestRate(report);
  const head =
    low === undefined
      ? "measured, not gated"
      : `measured, not gated (lowest ${(low * 100).toFixed(0)}%)`;
  return (
    `⚠ ${head}: this eval declares no \`assert\`, so no rate can fail it — ` +
    "gate it, e.g. `assert: (report) => assertRates(report, { min: 0.8 })` from testbud/eval."
  );
}
