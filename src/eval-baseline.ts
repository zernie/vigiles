/**
 * vigiles — eval regression gating (Phase C).
 *
 * The eval tier reports mean ± se per arm; `src/stats.ts` turns a gap into a
 * significance verdict. This module points that machinery at a *committed
 * baseline*: record one run's `EvalReport`s to `.vigiles/eval-baseline.json`,
 * then on a later run flag any arm×metric that moved **significantly in the bad
 * direction** vs. that baseline. "jest snapshots for agent behaviour, with a real
 * noise floor" — a bare pass-rate can't tell a true regression from sampling
 * noise, but a Welch t-test over the two runs' summary stats can.
 *
 * Pure + model-free (the diff/serialize/JUnit are fully unit-tested); the only
 * side effects are the two small fs helpers (`readBaseline` / `writeBaseline`),
 * which `assertNoRegression`'s `baseline` option calls.
 * Reuses `compareStats` from `src/stats.ts` — the current run is the "arm", the
 * baseline is the "baseline", so `delta = current − baseline`.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

import type { EvalReport, MetricStat } from "./eval.js";
import { describeVerdict, flipVerdict, type Verdict } from "./core/evidence.js";
import { compareStats, verdictOf, type Comparison } from "./stats.js";
import { pairPower, type PairPower } from "./eval-power.js";

/** Bumped only on a breaking change to the on-disk shape. */
export const BASELINE_VERSION = 1;

/**
 * The committed baseline: the recorded `EvalReport`s, keyed by report name.
 *
 * @public
 */
export interface BaselineFile {
  readonly version: number;
  /** ISO-8601 timestamp the baseline was recorded (provenance / future trend). */
  readonly recordedAt: string;
  /** Recorded reports, keyed by `report.name` (so multiple eval files coexist). */
  readonly reports: Record<string, EvalReport>;
}

/** How a metric moved between baseline and current run. */
export type DiffStatus = "regressed" | "improved" | "unchanged";

/** One arm×metric comparison of a current run against the baseline. */
export interface MetricDiff {
  /** The `report.name` this entry belongs to. */
  readonly report: string;
  readonly arm: string;
  readonly metric: string;
  readonly status: DiffStatus;
  /** Welch comparison, current vs. baseline (`delta = current − baseline`). */
  readonly comparison: Comparison;
  /**
   * The verdict that DECIDED `status`, read the metric's way round: Wilson
   * intervals on a 0/1 metric, Welch's test on any other. Print this, not
   * `comparison`'s p-value, which is Welch's even where Wilson decided (#775).
   */
  readonly verdict: Verdict;
  /** What this pair can detect at the current trial count (#775). */
  readonly power: PairPower;
  /** The metric is read lower-is-better (it is in `lowerIsBetter`). */
  readonly lowerIsBetter: boolean;
}

/**
 * A baseline arm, or a metric of a baseline arm, that the current run of the
 * SAME report did not produce — a renamed arm or check, or an arm that stopped
 * running. Only reports the current run includes are searched: a baseline file
 * is shared by every eval file, so another file's report is not a miss.
 */
export type Unmatched =
  | { readonly kind: "arm"; readonly report: string; readonly arm: string }
  | {
      readonly kind: "metric";
      readonly report: string;
      readonly arm: string;
      readonly metric: string;
    };

export interface BaselineDiff {
  /** Every arm×metric present in BOTH the baseline and the current run. */
  readonly entries: readonly MetricDiff[];
  /** Baseline arms/metrics a present report no longer produced (#780). */
  readonly unmatched: readonly Unmatched[];
  /** The subset that regressed (significant move in the bad direction). */
  readonly regressions: readonly MetricDiff[];
  /** The subset that improved (significant move in the good direction). */
  readonly improvements: readonly MetricDiff[];
  /** True when something was compared and nothing regressed or went missing. */
  readonly passed: boolean;
}

/**
 * Tuning for diffing an eval run against a recorded baseline: the significance
 * level and which metrics are better when lower.
 *
 * @public
 */
export interface DiffOptions {
  /** Significance level for the Welch test. Default 0.05. */
  readonly alpha?: number;
  /**
   * Metrics where a DECREASE is the improvement (e.g. `cost`, `latency`,
   * `turns`). For these, a significant increase is the regression. Everything
   * else is treated as higher-is-better.
   */
  readonly lowerIsBetter?: readonly string[];
}

/** Build a `BaselineFile` envelope from a run's reports (keyed by name). */
export function toBaselineFile(
  reports: readonly EvalReport[],
  recordedAt: string = new Date().toISOString(),
): BaselineFile {
  const byName: Record<string, EvalReport> = {};
  for (const r of reports) byName[r.name] = r;
  return { version: BASELINE_VERSION, recordedAt, reports: byName };
}

/** Parse + validate a baseline JSON string (throws on a bad version/shape). */
export function parseBaselineFile(json: string): BaselineFile {
  const data: unknown = JSON.parse(json);
  if (typeof data !== "object" || data === null) {
    throw new Error("baseline: expected a JSON object");
  }
  const obj = data as Record<string, unknown>;
  if (obj.version !== BASELINE_VERSION) {
    throw new Error(
      `baseline: unsupported version ${String(obj.version)} (expected ${String(BASELINE_VERSION)})`,
    );
  }
  if (typeof obj.reports !== "object" || obj.reports === null) {
    throw new Error("baseline: missing `reports`");
  }
  return {
    version: BASELINE_VERSION,
    recordedAt: typeof obj.recordedAt === "string" ? obj.recordedAt : "",
    reports: obj.reports as Record<string, EvalReport>,
  };
}

const STATUS_OF: Readonly<Record<Verdict["kind"], DiffStatus>> = {
  better: "improved",
  worse: "regressed",
  "no-signal": "unchanged",
  unmeasured: "unchanged",
};

/** One arm × metric of a report against its baseline entry. */
function diffOne(
  at: {
    readonly report: string;
    readonly arm: string;
    readonly metric: string;
  },
  stats: { readonly current: MetricStat; readonly baseline: MetricStat },
  cfg: DiffConfig,
): MetricDiff {
  const lowerIsBetter = cfg.lower.has(at.metric);
  const raw = verdictOf(stats.current, stats.baseline, cfg.alpha);
  const verdict = lowerIsBetter ? flipVerdict(raw) : raw;
  return {
    ...at,
    lowerIsBetter,
    status: STATUS_OF[verdict.kind],
    comparison: compareStats(stats.current, stats.baseline, cfg.alpha),
    verdict,
    power: pairPower(stats.current, stats.baseline, {
      lowerIsBetter,
      alpha: cfg.alpha,
    }),
  };
}

/** Resolved diff config: significance level + the lower-is-better metric set. */
interface DiffConfig {
  readonly alpha: number;
  readonly lower: ReadonlySet<string>;
}

/** A diff entry for every arm×metric common to both reports. */
function reportDiffs(
  baseline: EvalReport,
  current: EvalReport,
  cfg: DiffConfig,
): readonly MetricDiff[] {
  return Object.entries(current.arms).flatMap(([arm, curArm]) =>
    Object.entries(curArm.stats).flatMap(([metric, curStat]) => {
      const baseStat = baseline.arms[arm]?.stats[metric];
      if (!baseStat) return [];
      const at = { report: current.name, arm, metric };
      return [diffOne(at, { current: curStat, baseline: baseStat }, cfg)];
    }),
  );
}

/** The baseline arms and metrics this run of the same report did not produce. */
function reportUnmatched(
  baseline: EvalReport,
  current: EvalReport,
): readonly Unmatched[] {
  const report = current.name;
  return Object.entries(baseline.arms).flatMap(
    ([arm, baseArm]): readonly Unmatched[] => {
      const curStats = current.arms[arm]?.stats;
      if (!curStats) return [{ kind: "arm", report, arm }];
      return Object.keys(baseArm.stats)
        .filter((metric) => !Object.hasOwn(curStats, metric))
        .map((metric) => ({ kind: "metric", report, arm, metric }));
    },
  );
}

/**
 * Diff a current run against a committed baseline. Compares every arm×metric
 * present in both (by report name), flagging a *significant* move in the
 * undesired direction as a regression. A new arm/metric in the current run is
 * skipped (it has nothing to regress from); a baseline arm/metric the current
 * run of the same report no longer produced is `unmatched`; and a run that
 * compared nothing does not pass.
 */
export function diffReports(
  baseline: BaselineFile,
  current: readonly EvalReport[],
  opts: DiffOptions = {},
): BaselineDiff {
  const cfg: DiffConfig = {
    alpha: opts.alpha ?? 0.05,
    lower: new Set(opts.lowerIsBetter ?? []),
  };
  const pairs = current.flatMap((cur) => {
    const base = baseline.reports[cur.name];
    return base ? [{ base, cur }] : [];
  });
  const entries = pairs.flatMap((p) => reportDiffs(p.base, p.cur, cfg));
  const unmatched = pairs.flatMap((p) => reportUnmatched(p.base, p.cur));
  const regressions = entries.filter((e) => e.status === "regressed");
  return {
    entries,
    unmatched,
    regressions,
    improvements: entries.filter((e) => e.status === "improved"),
    passed:
      entries.length > 0 && regressions.length === 0 && unmatched.length === 0,
  };
}

const STATUS_MARK: Record<DiffStatus, string> = {
  regressed: "✗",
  improved: "✓",
  unchanged: "·",
};

/** Format a baseline diff as a compact console report. */
export function formatBaselineDiff(diff: BaselineDiff): string {
  const head = diff.passed
    ? "baseline OK — no significant regressions"
    : `baseline FAIL — ${String(diff.regressions.length)} regression(s)`;
  const lines = [head];
  for (const e of diff.entries) {
    lines.push(
      `  ${STATUS_MARK[e.status]} ${e.report}/${e.arm}/${e.metric}  ${describeVerdict(e.verdict)}`,
    );
  }
  return lines.join("\n");
}

/**
 * Read + parse a baseline file, or null if it doesn't exist yet. Internal since
 * v52: `assertNoRegression(current, { baseline: path })` reads it.
 */
export function readBaseline(path: string): BaselineFile | null {
  if (!existsSync(path)) return null;
  return parseBaselineFile(readFileSync(path, "utf-8"));
}

/**
 * Record reports into the committed baseline (pretty JSON, parent dirs
 * created), replacing entries of the same name and keeping the rest.
 * Internal since v52: `assertNoRegression(current, { baseline: path, update:
 * true })` writes it.
 */
export function writeBaseline(
  path: string,
  reports: readonly EvalReport[],
): void {
  const recorded = toBaselineFile(reports);
  // MERGE: several eval files share one baseline, keyed by report name, so a
  // re-record replaces this run's reports and keeps every other file's (#780).
  const merged: BaselineFile = {
    ...recorded,
    reports: { ...readBaseline(path)?.reports, ...recorded.reports },
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(merged, null, 2) + "\n");
}
