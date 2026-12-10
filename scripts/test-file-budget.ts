/**
 * The per-file test-time budget: reads vitest's JSON report and names every
 * test file that ran longer than the budget in `test/file-budget.json`.
 *
 * It WARNS, it never fails on a duration: test time is a goal, not a gate
 * (docs/contributing/rules.md#test-time-goal), and a file's seconds move with
 * the runner's load. A file over budget is printed by name so the slow file is
 * seen in the run that made it slow. Only input it cannot read (a missing
 * report, a malformed budget) exits 1.
 *
 * The budget file holds one threshold and a list of exceptions. Each exception
 * names a file that is over the threshold today, the issue that tracks it, and
 * a ceiling it must stay under. The list only shrinks: an exception whose file
 * now meets the threshold, or that the report no longer has, is printed as
 * stale so it gets removed.
 *
 *   node scripts/test-file-budget.ts --report vitest-report.json
 *   node scripts/test-file-budget.ts --report vitest-report.json --format=github
 *
 * Why and the numbers: docs/contributing/ci-speed.md.
 */
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Schema } from "effect";

const Exception = Schema.Struct({
  ceilingSeconds: Schema.Number,
  issue: Schema.Int,
});

/** `test/file-budget.json`. */
export const Budget = Schema.Struct({
  thresholdSeconds: Schema.Number,
  exceptions: Schema.Record(Schema.String, Exception),
});
export type Budget = typeof Budget.Type;

/** The fields of vitest's JSON report this reads. */
const Report = Schema.Struct({
  testResults: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      startTime: Schema.Number,
      endTime: Schema.Number,
    }),
  ),
});

/** One test file's wall-clock, by its path relative to the repo root. */
export interface FileTime {
  readonly file: string;
  readonly seconds: number;
}

/** What the budget says about one file. */
export type Finding =
  | {
      readonly kind: "over";
      readonly file: string;
      readonly seconds: number;
      readonly limit: number;
    }
  | {
      readonly kind: "over-ceiling";
      readonly file: string;
      readonly seconds: number;
      readonly limit: number;
      readonly issue: number;
    }
  | {
      readonly kind: "stale";
      readonly file: string;
      readonly seconds: number;
      readonly limit: number;
      readonly issue: number;
    }
  | { readonly kind: "missing"; readonly file: string; readonly issue: number };

/** Every file's seconds from a parsed vitest JSON report. */
export function fileTimes(report: unknown, root: string): FileTime[] {
  const parsed = Schema.decodeUnknownSync(Report)(report);
  return parsed.testResults.map((r) => ({
    file: relative(root, r.name),
    seconds: (r.endTime - r.startTime) / 1000,
  }));
}

/** A file with an exception: over its ceiling, stale, or fine. */
function judgeListed(
  threshold: number,
  e: { readonly ceilingSeconds: number; readonly issue: number },
  t: FileTime,
): Finding | null {
  if (t.seconds > e.ceilingSeconds)
    return {
      kind: "over-ceiling",
      ...t,
      limit: e.ceilingSeconds,
      issue: e.issue,
    };
  if (t.seconds <= threshold)
    return { kind: "stale", ...t, limit: threshold, issue: e.issue };
  return null;
}

/** One file against the budget: a finding, or null when it is within it. */
function judgeFile(budget: Budget, t: FileTime): Finding | null {
  const exception = Object.hasOwn(budget.exceptions, t.file)
    ? budget.exceptions[t.file]
    : undefined;
  if (exception !== undefined)
    return judgeListed(budget.thresholdSeconds, exception, t);
  return t.seconds > budget.thresholdSeconds
    ? { kind: "over", ...t, limit: budget.thresholdSeconds }
    : null;
}

/** Every finding for one run, slowest first, then the exceptions it lacks. */
export function judge(budget: Budget, times: readonly FileTime[]): Finding[] {
  const seen = new Set(times.map((t) => t.file));
  const found = [...times]
    .sort((a, b) => b.seconds - a.seconds)
    .flatMap((t) => judgeFile(budget, t) ?? []);
  const missing: Finding[] = Object.entries(budget.exceptions)
    .filter(([file]) => !seen.has(file))
    .map(([file, e]) => ({ kind: "missing", file, issue: e.issue }));
  return [...found, ...missing];
}

/** One line for one finding; the why lives in the doc the header names. */
export function findingLine(f: Finding): string {
  switch (f.kind) {
    case "over":
      return `${f.file}: ${f.seconds.toFixed(1)} s, over the ${String(f.limit)} s per-file budget`;
    case "over-ceiling":
      return `${f.file}: ${f.seconds.toFixed(1)} s, over its ${String(f.limit)} s exception ceiling (#${String(f.issue)})`;
    case "stale":
      return `${f.file}: ${f.seconds.toFixed(1)} s, within the ${String(f.limit)} s budget; remove its exception (#${String(f.issue)})`;
    case "missing":
      return `${f.file}: not in the report; remove its exception (#${String(f.issue)})`;
  }
}

/** A finding as a GitHub Actions warning annotation on the file. */
export function annotate(f: Finding): string {
  return `::warning file=${f.file},title=test-file-budget::${findingLine(f)}`;
}

/* v8 ignore start -- the CLI edge: argv, two file reads, stdout. */
function main(): number {
  const { values } = parseArgs({
    options: {
      report: { type: "string" },
      budget: { type: "string", default: "test/file-budget.json" },
      format: { type: "string", default: "text" },
    },
  });
  if (values.report === undefined) {
    console.error("test-file-budget: pass --report <vitest JSON report>");
    return 1;
  }
  const root = process.cwd();
  const read = (p: string): unknown =>
    JSON.parse(readFileSync(resolve(root, p), "utf-8"));
  const budget = Schema.decodeUnknownSync(Budget)(read(values.budget));
  const findings = judge(budget, fileTimes(read(values.report), root));
  const line = values.format === "github" ? annotate : findingLine;
  for (const f of findings) console.log(line(f));
  console.log(
    `test-file-budget: ${String(findings.length)} finding(s); a goal, not a gate (docs/contributing/ci-speed.md)`,
  );
  return 0;
}

if (import.meta.filename === process.argv[1]) process.exitCode = main();
/* v8 ignore stop */
