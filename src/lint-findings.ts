/**
 * The findings `lint` prints, as ONE list — the single owner of the run's totals
 * (#767, after #183).
 *
 * 🔴 WHY A LIST AND NOT COUNTERS. The summary line used to be computed from
 * per-rule counters kept beside the printing, and the two drifted: a rule could
 * print `⚠` lines it never counted (`require-instructions-spec` at "warn":
 * two lines, "0 finding(s)") or print twelve `✗` lines and count one (the same
 * rule at "error"). A second counter kept in step with the printer drifts the
 * moment someone forgets it. Here the printer and the count read the same
 * record: a finding line is printed ONLY by {@link emitFinding}, which records
 * it, and the totals are a fold over the records. The glyph is derived from the
 * kind, so a `✗` that is not an error cannot be written either.
 *
 * Three kinds, one per glyph:
 * - `error` (`✗`) and `warning` (`⚠`) are findings, summed into the total;
 * - `unchecked` (`?`) is a reference the run could NOT check (no evidence, not a
 *   pass and not a failure, #946). It is its own bucket, never a finding, so it
 *   neither inflates the total nor disappears from it.
 *
 * A line may stand for several findings (`3 surface(s) with no test`); it then
 * carries its `count`, and the totals add that — the line says the number, so a
 * reader can still reconcile the summary with what they see.
 *
 * Silent runs (`--json`, `--summary`) still RECORD every finding and print none,
 * so the JSON's `findings` list and its `totals` come from the same records as
 * the human log.
 *
 * Three OUTCOMES, typed apart:
 * - a FINDING carries the id of the rule that produced it (`rule` is required,
 *   so a check without an id cannot produce one) and is graded by that rule's
 *   configured level;
 * - a FATAL result is not a finding and has no rule: the run could not trust
 *   its input (a compiled file edited after compile, a path argument that does
 *   not exist). It is always printed, never configurable, and always exits 2 —
 *   like a parse error in a linter;
 * - a NOTE (`ℹ`, `·`) is printed by its caller and never recorded or counted.
 */
export type FindingKind = "error" | "warning" | "unchecked";

/**
 * One finding line `lint` printed (or, when silent, would have printed). `R` is
 * the rule-id type the composition root hands in, so a finding names a rule of
 * the shipped set.
 */
export interface PrintedFinding<R extends string = string> {
  /** The rule that produced it. */
  readonly rule: R;
  readonly kind: FindingKind;
  /** The line's text after its glyph, exactly as printed. */
  readonly message: string;
  /** How many findings the line stands for; 1 unless it states a count. */
  readonly count: number;
}

/** A fatal result: not a finding, no rule, always exit 2. */
export interface FatalResult {
  readonly message: string;
}

export interface FindingTotals {
  /** errors + warnings. */
  readonly findings: number;
  readonly errors: number;
  readonly warnings: number;
  /** References the run could not check — not findings. */
  readonly unchecked: number;
  /** Fatal results — not findings; any one exits 2. */
  readonly fatal: number;
}

/** The glyph a kind is printed with. */
export function markFor(kind: FindingKind): "✗" | "⚠" | "?" {
  switch (kind) {
    case "error":
      return "✗";
    case "warning":
      return "⚠";
    case "unchecked":
      return "?";
  }
}

/** A rule severity's finding kind. */
export function kindOfSeverity(sev: "error" | "warn"): "error" | "warning" {
  return sev === "error" ? "error" : "warning";
}

/**
 * A grouped line's items (one per file or surface, each graded by its own
 * `overrides` level), as one count per finding kind present. A group records one
 * finding per kind, so a mixed group is never promoted to its worst level.
 */
export function countsByKind(
  items: readonly { readonly sev: "error" | "warn" }[],
): readonly { readonly kind: "error" | "warning"; readonly count: number }[] {
  return (["error", "warn"] as const)
    .map((sev) => ({
      kind: kindOfSeverity(sev),
      count: items.filter((i) => i.sev === sev).length,
    }))
    .filter((g) => g.count > 0);
}

/** The totals, folded from the printed findings — the only way they are computed. */
export function findingTotals(
  list: readonly PrintedFinding[],
  fatal: readonly FatalResult[] = [],
): FindingTotals {
  const sum = (kind: FindingKind): number =>
    list.filter((f) => f.kind === kind).reduce((n, f) => n + f.count, 0);
  const errors = sum("error");
  const warnings = sum("warning");
  return {
    findings: errors + warnings,
    errors,
    warnings,
    unchecked: sum("unchecked"),
    fatal: fatal.length,
  };
}

/**
 * The human log's last line. The unchecked and fatal buckets show only when
 * non-empty; every `✗` line is an error or a fatal result, so the two add up.
 */
export function summaryLine(totals: FindingTotals, exitCode: number): string {
  const unchecked =
    totals.unchecked > 0 ? `, ${String(totals.unchecked)} not checked` : "";
  const fatal = totals.fatal > 0 ? `, ${String(totals.fatal)} fatal` : "";
  return (
    `${String(totals.findings)} finding(s): ${String(totals.errors)} error, ` +
    `${String(totals.warnings)} warning${unchecked}${fatal} — exit ${String(exitCode)}`
  );
}

// --- the run's ledger: the effect edge ---------------------------------------

/**
 * The open ledger of the `lint` run in progress, or none outside one. Module
 * state on purpose: the finding lines are printed from ~40 checks across several
 * modules, and threading a sink through each signature is what let one of them
 * slip past the count before. Outside a run (`check`, `audit`), a finding is
 * printed and not recorded, so those commands print exactly what they did.
 */
type Ledger = {
  readonly findings: PrintedFinding[];
  readonly fatal: FatalResult[];
};
// eslint-disable-next-line functional/no-let -- the one open run; set and cleared only by withFindingLedger.
let open: Ledger | undefined;

/**
 * Run `fn` with a fresh ledger and return what it recorded. Not re-entrant:
 * `lint` runs once per process.
 */
export async function withFindingLedger<T>(fn: () => Promise<T>): Promise<{
  readonly value: T;
  readonly findings: readonly PrintedFinding[];
  readonly fatal: readonly FatalResult[];
}> {
  // The run's accumulators, read once at the end.
  const recorded: Ledger = { findings: [], fatal: [] };
  open = recorded;
  try {
    const value = await fn();
    return {
      value,
      findings: [...recorded.findings],
      fatal: [...recorded.fatal],
    };
  } finally {
    open = undefined;
  }
}

/**
 * Print one finding line and record it. The ONLY way a `✗`/`⚠`/`?` finding
 * line reaches `lint`'s output, so the summary cannot miss one.
 *
 * `prefix` is what stands before the glyph (indentation, or a blank line for
 * the per-file hash lines); `silent` suppresses the print, never the record.
 */
export function emitFinding(
  finding: Readonly<{ rule: string; kind: FindingKind; message: string }>,
  opts: {
    readonly silent: boolean;
    readonly count?: number;
    readonly prefix?: string;
  },
): void {
  recordFinding(finding, opts.count);
  if (!opts.silent)
    console.log(
      `${opts.prefix ?? "  "}${markFor(finding.kind)} ${finding.message}`,
    );
}

/**
 * Print one fatal line and record it. Not a finding: no rule, no level — any
 * one exits 2.
 */
export function emitFatal(
  message: string,
  opts: { readonly silent: boolean; readonly prefix?: string },
): void {
  // eslint-disable-next-line functional/immutable-data -- the run's accumulator.
  open?.fatal.push({ message });
  if (!opts.silent) console.log(`${opts.prefix ?? "  "}✗ ${message}`);
}

/**
 * Record a finding whose line a multi-line renderer prints (a grouped block, a
 * per-file block). The renderer must open that line with {@link markFor} of the
 * same `kind`; prefer {@link emitFinding} for a one-line finding.
 */
export function recordFinding(
  finding: Readonly<{ rule: string; kind: FindingKind; message: string }>,
  count = 1,
): void {
  // eslint-disable-next-line functional/immutable-data -- the run's accumulator.
  open?.findings.push({ ...finding, count });
}
