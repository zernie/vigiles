/**
 * The AuditReport wire types — a MIRROR of the CLI's `src/audit-report.ts` (+
 * `audit-score.ts` / `optimize.ts`). This sub-package builds independently, so it
 * can't import the CLI's source; the contract is versioned (`meta.schemaVersion`)
 * and additive-only, and the CLI's `report-schema-parity` test asserts these stay
 * in sync. Keep them aligned when the schema changes.
 */
export type CategoryKey =
  | "Truthfulness"
  | "Triggering"
  | "Structure"
  | "Safety"
  /** DETERMINISTIC harness coverage — free, milliseconds, every push. */
  | "Tested"
  /** REAL-MODEL eval coverage — paid, minutes, scheduled. Does a skill FIRE? */
  | "Evaluated";

export interface CategoryScore {
  key: CategoryKey;
  score: number | null;
  weight: number;
  /**
   * Advisory categories (e.g. Tested) are shown but EXCLUDED from the overall
   * grade — an untested surface is a hardening signal, not breakage. The report
   * renders an advisory ring neutrally (a muted "advisory" label), never as a
   * failing/red ring that appears to drag the grade.
   */
  advisory?: boolean;
  /**
   * `score: null` because this run never ASKED the question — distinct from `null`
   * meaning "nothing to assess" (plain n/a) and from a measured `0`. Rendering an
   * unasked question as a zero reports the absence of a check as the result of
   * one. Carries a finding naming the command that would measure it.
   */
  notMeasured?: boolean;
  findings: string[];
  /** The findings above that are shown but never charged (advisory); absent when none. */
  advisoryFindings?: string[];
  /**
   * The ring holds a finding that means a surface is definitively dead. Its
   * `score` stays what it charges (the graded rings add up to the headline);
   * its BAND is held below healthy — see `ringBand` (lib/band.ts), the mirror
   * of the CLI's `ringBandScore`.
   */
  deadSurface?: true;
}

/**
 * The ring's number as the reader sees it — THREE labels, never two. Mirror of
 * the CLI's `categoryScoreLabel` (src/audit-score.ts); keep them in step.
 */
export function categoryScoreLabel(c: CategoryScore): string {
  if (c.score !== null) return String(c.score);
  return c.notMeasured ? "not measured" : "n/a";
}

/**
 * How many findings a category carries. A category with no score (`n/a`, `not
 * measured`) carries the REASON it has none, not findings, so it counts zero;
 * the CLI prints that reason as a note beside `n/a`, never as a finding.
 */
export function findingCount(c: CategoryScore): number {
  return c.score === null ? 0 : c.findings.length;
}

/**
 * The headline and its rings, in two shapes told apart by `grade` (v6): a
 * scored audit carries a number and a letter; an unscored one carries `null`
 * for both, because there was nothing testbud checks.
 */
export type AuditScore = ScoredAudit | UnscoredAudit;

interface AuditScoreRings {
  categories: CategoryScore[];
  /**
   * The repo has an instruction file but NO skill, agent or command was read —
   * distinct from `empty` (nothing at all) and from a real graded harness. The
   * grade is computed over the instruction file alone, so a renderer that prints
   * the number without this qualifier repeats #240's headline: a confident A for
   * a harness the tool never saw.
   */
  instructionsOnly: boolean;
  /**
   * Present only when the confident-breakage cap BINDS: the graded rings sum
   * to `summed`, and `overall` reads `at` because a surface is dead.
   */
  cap?: { summed: number; at: number };
}

/** An audit with something to grade. */
export interface ScoredAudit extends AuditScoreRings {
  overall: number;
  grade: "A" | "B" | "C" | "D" | "F";
  empty: false;
}

/**
 * Nothing testbud checks: every ring n/a, and no headline. One variant per
 * reason: nothing loads at all (`empty`), or only LSP servers load.
 */
export type UnscoredAudit =
  | Unscored<"no-surface", true>
  | Unscored<"lsp-only", false>;

interface Unscored<
  K extends string,
  E extends boolean,
> extends AuditScoreRings {
  overall: null;
  grade: null;
  empty: E;
  instructionsOnly: false;
  /** Why there is no grade. */
  notScored: { kind: K };
}

/** One recommendation's overall-points gain if its single fix is applied. */
export interface RecommendationPoints {
  /** Index into the `recommendations` array. */
  index: number;
  /** `overall(report − thisFinding) − overall(report)`, always ≥ 0. */
  pointsIfFixed: number;
}

/**
 * The audit verdict — a header sentence + per-recommendation `pointsIfFixed`,
 * both derived by re-scoring (mirror of the CLI's `src/audit-verdict.ts`).
 */
export interface Verdict {
  /** The header sentence — real numbers from the re-score + grade thresholds. */
  sentence: string;
  /** The sentence's first clause, no grade letter. Absent in reports written before it existed. */
  headline?: string;
  /** The rest of the sentence, shown smaller under the headline; null when there is none. */
  detail?: string | null;
  /** The ring finding the headline names, as its ring prints it; null when none. */
  lead?: string | null;
  /** The current letter grade (echoed from the base score); `null` when not scored. */
  grade: "A" | "B" | "C" | "D" | "F" | null;
  /** Points to the next-higher grade band, or null when already an A. */
  pointsToNextGrade: number | null;
  /**
   * Minimal number of deterministic fixes whose combined removal crosses the
   * next grade threshold, or null when the fix list can't close the gap / an A.
   */
  fixesToNextGrade: number | null;
  perRecommendation: RecommendationPoints[];
}

export type OptimizeAction = "fix" | "differentiate";

export interface Recommendation {
  surface: string;
  action: OptimizeAction;
  rationale: string;
  fix: string;
  detector: string;
  confidence: "likely" | "possible";
}

export interface AuditInventory {
  skills: number;
  agents: number;
  hooks: number;
  commands: number;
  /**
   * Output styles shipped, or `"not-supported"` when the harness has none.
   * Absent when there are none to report, and in a report from before styles
   * were counted.
   */
  outputStyles?: number | "not-supported";
  mcp: boolean;
  untested: number;
  /**
   * The per-tier split behind `untested`, emitted since the Evaluated ring landed: surfaces with no
   * deterministic harness, and surfaces whose firing was never measured. Optional because a report
   * produced before the split carries neither, and the view must still render an older artifact.
   *
   * 🔴 These reached the ENGINE's inventory and not this mirror, so `sample.ts` set two fields the
   * type did not have. It went unnoticed because CI typechecks the root project and `test/types` and
   * never `-p site/tsconfig.json` — the same shape as every other defect in this PR: a check that
   * exists, passes, and does not cover the thing that broke.
   */
  untestedHarness?: number;
  unevaluated?: number;
}

export interface BrokenRef {
  kind: "enforce" | "file" | "cmd" | "dir";
  ref: string;
  issue: string;
}

export interface AdoptabilityResult {
  total: number;
  broken: number;
  brokenRefs: BrokenRef[];
}

export interface AdoptableSurface {
  path: string;
  command: string;
}

export interface Adoptable {
  surfaces: AdoptableSurface[];
  createAllCommand: string;
}

export interface LedgerDenial {
  label: string;
  reason: string;
}

export interface LedgerCount {
  kind: string;
  count: number;
}

/** The flight-recorder summary — what the harness actually did in real sessions. */
export interface LedgerSummary {
  total: number;
  counts: LedgerCount[];
  denials: number;
  recentDenials: LedgerDenial[];
}

export interface RuleInventoryItem {
  intent: string;
  linter: string;
  matched: string;
  rule: string;
  configState: "in-config" | "not-in-config" | "preset-maybe" | "contradiction";
  configFix: string;
}

export type RuleCategory = "reuse" | "hook" | "meta" | "semantic" | "unrouted";
export type RuleMechanism = "config-line" | "hook" | "prose" | "synthesize";

/** One segmented, deterministically-routed rule (mirror of the CLI's RoutedRule). */
export interface RoutedRule {
  text: string;
  quote: string;
  file?: string;
  lineStart: number;
  lineEnd: number;
  confidence: "high" | "medium";
  category: RuleCategory;
  mechanism: RuleMechanism;
  rule?: string;
  linter?: string;
  /** reuse via the dynamic catalog: whether the rule is currently ENABLED in the
   * repo's config. `false` = "documented but OFF" (the sharp finding). */
  enabled?: boolean;
  /** "marker" = an explicit `**Enforced by:**`/`**Guard:**`/`**Guidance only**`
   * marker (definitive); "heuristic" = the Tier-A segmenter. */
  source?: "marker" | "heuristic";
}

/** A bullet the segmenter did NOT treat as a rule, with the reason. */
export interface SkippedBullet {
  text: string;
  file?: string;
  lineStart: number;
  lineEnd: number;
  reason: "index" | "description" | "leadin" | "no-signal" | "section";
}

/** The deterministic State-B routing preview (mirror of the CLI's RuleRouting). */
export interface RuleRouting {
  segmented: number;
  counts: Record<RuleCategory, number>;
  rules: RoutedRule[];
  /** Rule-ish bullets below the confidence bar — surfaced for review. */
  possible?: RoutedRule[];
  /** Bullets confidently not treated as rules, each with a reason. */
  skipped?: SkippedBullet[];
}

/** One finding of a rule (`kind: "note"` is informational, never counted). */
export interface RuleFinding {
  kind: "finding" | "note";
  path: string;
  line?: number;
  subject: string;
  message: string;
}

/** One rule that is on, and what it found (possibly nothing). */
export interface RuleResult {
  rule: string;
  findings: RuleFinding[];
}

/** An ungraded rule group's block. Its heading and line come IN the data
 *  (the group's own `label`/`blurb`), so this mirror holds no group's words. */
export interface UngradedGroup {
  group: string;
  label: string;
  blurb?: string;
  rules: RuleResult[];
}

export interface AuditReport {
  meta: {
    schemaVersion: number;
    tool: string;
    kind: "audit";
    testbudVersion: string;
    harness: string;
    /** Why that harness: `--harness=`, `.testbudrc.json`, or the file that is its own evidence. */
    harnessBasis?: string;
    dir: string;
    generatedAt?: string;
    /** The audit machine's sandbox: host state, never scored. Not rendered yet. */
    host?: {
      sandbox:
        | { kind: "usable" }
        | {
            kind: "unusable";
            missing: { kind: string; text: string }[];
            cure: string[];
          }
        | { kind: "not-probed" };
    };
  };
  score: AuditScore;
  /** The verdict-led header data + per-recommendation `pointsIfFixed`. */
  verdict: Verdict;
  recommendations: Recommendation[];
  inventory: AuditInventory;
  /** The ungraded rule groups — checks shipped but not measured reliable
   *  enough to grade on. One block per group with a rule the run turned on;
   *  absent when none. NEVER scored: each shown in a block of its own. */
  ungraded?: UngradedGroup[];
  /** The located findings of the graded rules that report one per place —
   *  the same findings the rings count, each with its file and line. Only
   *  rules that found something; absent when none did. */
  findings?: RuleResult[];
  /** The adoption preview — present only when the model-gated tier ran. */
  adoptability?: AdoptabilityResult;
  /**
   * Surfaces that exist but aren't spec-managed yet, each with its adopt command,
   * plus a "create all" command. Drives the "Create spec" / "Create all specs"
   * command-emit affordances. Present only when there's something to adopt.
   */
  adoptable?: Adoptable;
  /**
   * The flight-recorder summary from the local ledger (`.testbud/runs.jsonl`) —
   * counts + recent denials of what the harness actually did. Present only when
   * something is recorded.
   */
  observations?: LedgerSummary;
  /**
   * Prose rules in the harness that map to an off-the-shelf lint rule, and
   * whether that rule is already in the config (the one-line-config-fix nudge).
   * Deterministic, no model. Present only when at least one intent resolved.
   */
  rulesInventory?: RuleInventoryItem[];
  /** The deterministic State-B routing preview — segmented rules + category counts. */
  ruleRouting?: RuleRouting;
  /**
   * What the harness loads at session start before any decision, per part
   * (instructions · selected output style · skill listing), in the harness's
   * own unit. Present whenever the harness publishes an instruction budget.
   */
  contextCost?: ContextCostReport;
}

/** One file's share of an always-loaded part. */
export interface AlwaysLoadedFile {
  path: string;
  size: number;
}

export type LoadedPartName = "output-style" | "skill-listing";

/** One part — only a `counted` part has a size; every other kind is why not. */
export type AlwaysLoadedPart =
  | {
      part: "instructions" | LoadedPartName;
      kind: "counted";
      total: number;
      files: AlwaysLoadedFile[];
    }
  | { part: LoadedPartName; kind: "none" | "not-supported" | "not-modelled" }
  | { part: "output-style"; kind: "unresolved"; name: string };

export interface AlwaysLoadedReport {
  unit: "chars" | "bytes";
  total: number;
  parts: AlwaysLoadedPart[];
}

export interface ContextCostReport {
  alwaysLoaded: AlwaysLoadedReport;
}
