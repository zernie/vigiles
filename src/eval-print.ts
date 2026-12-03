/**
 * What `vigiles eval` prints for a finished run, all pure: the report through
 * the formatter that matches its shape. `./eval-run.ts` prints it; the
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
 * A report as `vigiles eval` prints it, with the formatter that matches its
 * shape. A `runEval` spec's `baseline` adds the verdict lines (#923).
 */
export function reportText(report: AnyReport, spec: unknown): string {
  if ("perPrompt" in report) return formatTriggerRateReport(report);
  if ("arms" in report)
    return formatEvalReport(report, { baseline: baselineOf(spec) });
  return formatSelectionReport(report);
}
