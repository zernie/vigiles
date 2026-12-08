/**
 * The audit VERDICT engine — a header sentence + per-recommendation `pointsIfFixed`,
 * both derived by RE-SCORING, never by a hardcoded template with a fake number.
 *
 * The audit scorer ({@link auditScore}) is pure and deterministic: `overall` is
 * `100 − Σ(graded penalties)` (clamped to [0,100]) and the letter grade comes from
 * fixed thresholds (A ≥90 … F <60). Because it's pure, we can answer two "what if"
 * questions by RUNNING it again with a single recommendation's finding(s) removed
 * and diffing the `overall`:
 *
 *   1. `pointsIfFixed` per recommendation — the exact number of overall points the
 *      grade gains if THAT one fix is applied (so a fix card can show `+N pts` and
 *      sort by it). Computed as `overall(report − thisFinding) − overall(report)`.
 *   2. A verdict `sentence` for the report header — e.g. "Two fixes away
 *      from an A." — where the COUNT is the minimal number of fixes whose COMBINED
 *      removal actually crosses the next grade threshold (a real cumulative
 *      re-score), and `pointsToNextGrade` is the real threshold gap.
 *
 * Every recommendation maps 1:1 to exactly one graded finding (see `optimize` /
 * `explainScore`): each is a single deduction of a known weight, so removing it
 * lowers the penalty by that weight (modulo the [0,100] clamp). We remove the
 * finding by its detector + content (matched against the given recommendation),
 * NOT by reproducing `explainScore`'s ordering — so this stays aligned with the
 * `recommendations` array the caller passes, by index.
 *
 * Pure over its inputs (the same pieces `buildAuditReport` already has): no fs, no
 * clock, no model, no mutation of the caller's report.
 *
 * LIMITATION (documented, not fabricated): some graded penalties have NO
 * corresponding recommendation (a hard lethal-trifecta contract, an MCP server
 * that can't start, a `disallowedTools` typo, an invalid model/color, unresolved
 * skill resources, an invisible skill, a misplaced plugin dir, an ineffective /
 * never-firing hook). Those cannot be "fixed" through a recommendation here, so
 * they never contribute to `pointsIfFixed` and can make `fixesToNextGrade` null
 * (the gap can't be closed by the deterministic fix list alone) — in which case
 * the verdict leads with the dominant blocking finding instead. The
 * fixes-to-next-grade count uses a greedy largest-delta-first ordering; that is
 * provably minimal when penalties are additive (the common case, away from the
 * score-0 clamp) and a close upper bound otherwise.
 */

import {
  auditScore,
  type AuditScore,
  type ScoredAudit,
} from "./audit-score.js";
import type { Recommendation } from "./optimize.js";
import {
  byCost,
  deductionCount,
  deductionLine,
  emptyMachineFinding,
  gradeFor,
  pluralizeLabel,
  reportDeductions,
  ringDeductions,
  GRADED_RINGS,
  type Deduction,
  type PluginScore,
} from "./score-core.js";
import type { ScanReport, ScanAgent, ScanSkill, ScanHook } from "./scan.js";
import type { GradedView } from "./core/apply-rules.js";

/**
 * The inputs the verdict needs — exactly the pieces {@link buildAuditReport}
 * already holds. `score` is the authoritative base (`overall` + `grade`) the
 * report displays; `report` is re-scored with a finding removed to diff against
 * it; `recommendations` is the array whose indices `perRecommendation` aligns to.
 */
export interface VerdictInput {
  /** The graded view: an ungraded group's findings never reach the verdict. */
  readonly report: GradedView<ScanReport>;
  readonly score: AuditScore;
  readonly recommendations: readonly Recommendation[];
}

/** {@link VerdictInput} once the score is known to have a grade. */
interface ScoredInput extends VerdictInput {
  readonly score: ScoredAudit;
}

/** One recommendation's overall-points gain if its single fix is applied. */
export interface RecommendationPoints {
  /** Index into the input `recommendations` array. */
  readonly index: number;
  /**
   * `overall(report − thisFinding) − overall(report)` — always ≥ 0 (removing a
   * penalty can only raise or hold the score). Can be 0 when the score is clamped
   * at 0 (removing one weight still leaves the penalty ≥ 100).
   */
  readonly pointsIfFixed: number;
}

export interface Verdict {
  /** The header sentence — real numbers from the re-score + grade thresholds. */
  readonly sentence: string;
  /** The sentence's first clause, without the grade letter: the report's headline. */
  readonly headline: string;
  /** The rest of the sentence, for a smaller line under the headline; null when the headline is all of it. */
  readonly detail: string | null;
  /**
   * The ring finding the headline names, exactly as its ring prints it (the
   * ring's first line, since rings and the verdict share one ranking); null when
   * the headline names no finding.
   */
  readonly lead: string | null;
  /** The current letter grade (echoed from the base score). */
  readonly grade: PluginScore["grade"];
  /** Points to the next-higher grade band, or null when already an A. */
  readonly pointsToNextGrade: number | null;
  /**
   * The minimal number of deterministic fixes whose COMBINED removal crosses the
   * next grade threshold (real cumulative re-score, greedy largest-delta-first),
   * or null when the deterministic fix list can't close the gap (non-recommendation
   * penalties dominate) or the grade is already an A.
   */
  readonly fixesToNextGrade: number | null;
  readonly perRecommendation: readonly RecommendationPoints[];
}

// The grade-band FLOORS (A ≥90 … D ≥60; below 60 is F), mirroring gradeFor.
const GRADE_FLOORS = [60, 70, 80, 90] as const;

/** The smallest band floor strictly above `overall`, or null when already an A. */
function nextGradeFloor(overall: number): number | null {
  for (const floor of GRADE_FLOORS) {
    if (overall < floor) return floor;
  }
  return null;
}

const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
] as const;

/** Small counts read as words ("two"); larger ones fall back to digits. */
function numberWord(n: number): string {
  return n >= 0 && n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : String(n);
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}

function fixNoun(n: number): string {
  return n === 1 ? "fix" : "fixes";
}

function article(grade: string): string {
  return grade === "A" ? "an" : "a";
}

/** Remove the FIRST array element matching `pred`; returns a new array (or the
 * same reference when nothing matches, so unrelated re-scores are byte-identical). */
function removeFirst<T>(
  arr: readonly T[],
  pred: (t: T) => boolean,
): readonly T[] {
  const i = arr.findIndex(pred);
  if (i < 0) return arr;
  return [...arr.slice(0, i), ...arr.slice(i + 1)];
}

/**
 * Remove the first agent-issue the `pick` callback rewrites (it returns the
 * rewritten agent, or null when this agent has no matching issue). Stops after the
 * first hit so exactly one graded unit is dropped per call.
 */
function removeAgentIssue(
  report: ScanReport,
  agentName: string,
  pick: (a: ScanAgent) => ScanAgent | null,
): ScanReport {
  let done = false;
  const agents = report.agents.map((a): ScanAgent => {
    if (done || a.name !== agentName) return a;
    const next = pick(a);
    if (next !== null) {
      done = true;
      return next;
    }
    return a;
  });
  return done ? { ...report, agents } : report;
}

/**
 * Return a copy of `report` with the SINGLE finding behind `rec` neutralized —
 * matched by the recommendation's detector + its content (surface / rationale),
 * so it stays aligned with the caller's recommendation, not with `explainScore`'s
 * internal ordering. Each removal reduces exactly one graded penalty unit; an
 * unrecognized detector is a no-op (returns the report unchanged), so its
 * `pointsIfFixed` is an honest 0 rather than a fabricated number.
 */
function withFindingRemoved(
  report: ScanReport,
  rec: Recommendation,
): ScanReport {
  switch (rec.detector) {
    case "description-overlap": {
      // surface is the "a ↔ b" pair; drop that overlap (feeds the W_OVERLAP count).
      const descriptionOverlaps = removeFirst(
        report.descriptionOverlaps,
        (o) => `${o.a} ↔ ${o.b}` === rec.surface,
      );
      return { ...report, descriptionOverlaps };
    }
    case "skill-frontmatter": {
      // Flip the matched skill's hasDescription — the only field the noDesc penalty
      // reads — without dropping the skill (keeps Safety's assessable count intact).
      let flipped = false;
      const skills = report.skills.map((s): ScanSkill => {
        if (!flipped && s.name === rec.surface && !s.hasDescription) {
          flipped = true;
          return { ...s, hasDescription: true };
        }
        return s;
      });
      return flipped ? { ...report, skills } : report;
    }
    case "subagent-tool-contract":
      return removeAgentIssue(report, rec.surface, (a) => {
        const toolIssues = removeFirst(
          a.toolIssues,
          (t) => t.message === rec.rationale,
        );
        return toolIssues !== a.toolIssues ? { ...a, toolIssues } : null;
      });
    case "mcp-tool-resolves":
      return removeAgentIssue(report, rec.surface, (a) => {
        const mcpToolIssues = removeFirst(
          a.mcpToolIssues,
          (m) => m.message === rec.rationale,
        );
        return mcpToolIssues !== a.mcpToolIssues
          ? { ...a, mcpToolIssues }
          : null;
      });
    case "hook-events": {
      const hookEventIssues = removeFirst(
        report.hookEventIssues,
        (h) => h.message === rec.rationale,
      );
      return hookEventIssues !== report.hookEventIssues
        ? { ...report, hookEventIssues }
        : report;
    }
    case "hook-script-exists": {
      // Flip the matched missing hook to "ok" (the missingHooks penalty reads status).
      let flipped = false;
      const hooks = report.hooks.map((h): ScanHook => {
        if (!flipped && h.script === rec.surface && h.status === "missing") {
          flipped = true;
          return { ...h, status: "ok" };
        }
        return h;
      });
      return flipped ? { ...report, hooks } : report;
    }
    case "subagent-frontmatter": {
      const frontmatterIssues = removeFirst(
        report.frontmatterIssues,
        (f) => f.kind === "agent" && f.path === rec.surface,
      );
      return frontmatterIssues !== report.frontmatterIssues
        ? { ...report, frontmatterIssues }
        : report;
    }
    default:
      // Unknown detector — can't map it to a graded finding; no-op (honest 0 delta).
      return report;
  }
}

/** Re-score `report` with EVERY listed recommendation's finding removed at once. */
function overallWithout(
  report: ScanReport,
  recs: readonly Recommendation[],
): number {
  let cur = report;
  for (const rec of recs) cur = withFindingRemoved(cur, rec);
  return overallOf(cur);
}

/**
 * The headline of a report re-scored with findings removed. Removing a finding
 * never removes a surface, so a report that was scored stays scored.
 */
function overallOf(report: GradedView<ScanReport>): number {
  const s = auditScore(report);
  /* v8 ignore next -- unreachable: the caller's report was scored, see above */
  return s.grade === null ? 0 : s.overall;
}

/**
 * The single largest blocking deduction (max cost — `points`, else `n × weight`), for the
 * issue-forward verdict when the fix list can't close the grade gap. Tie-break by
 * heavier per-item weight, then the report's own deduction order.
 */
function dominantDeduction(report: ScanReport): Deduction | null {
  return (
    reportDeductions(report)
      .filter((d) => d.n > 0)
      .sort(byCost)[0] ?? null
  );
}

/**
 * Minimal number of fixes whose COMBINED removal reaches `targetOverall`, applying
 * recommendations largest-`pointsIfFixed`-first (index-asc tie-break) and
 * re-scoring the growing set each step. Provably minimal when penalties are
 * additive (away from the score-0 clamp); a tight upper bound otherwise. Null when
 * removing every recommendation still doesn't reach the target.
 */
function fixesToReach(
  report: ScanReport,
  recommendations: readonly Recommendation[],
  perRec: readonly RecommendationPoints[],
  targetOverall: number,
): number | null {
  const order = [...perRec].sort(
    (a, b) => b.pointsIfFixed - a.pointsIfFixed || a.index - b.index,
  );
  const chosen: Recommendation[] = [];
  for (const p of order) {
    chosen.push(recommendations[p.index]);
    if (overallWithout(report, chosen) >= targetOverall) return chosen.length;
  }
  return null;
}

/** Which verdict a report gets: decided once, read by the sentence and the headline. */
type VerdictCase =
  | { readonly k: "unscored"; readonly why: string; readonly empty: boolean }
  | { readonly k: "clean" }
  | { readonly k: "a-fixes"; readonly n: number }
  | { readonly k: "a-flagged"; readonly dom: Deduction }
  | { readonly k: "a" }
  | { readonly k: "reach"; readonly fixes: number; readonly next: string }
  | {
      readonly k: "below";
      readonly grade: string;
      readonly points: number;
      readonly next: string;
    }
  | {
      readonly k: "blocked";
      readonly grade: string;
      readonly dom: Deduction;
      readonly next: string;
    };

/** The verdict for a report already graded A (nothing blocks the next band). */
function aCase(input: ScoredInput): VerdictCase {
  const { score, recommendations, report } = input;
  // Already an A: nothing is BLOCKING the grade — but "A" is not "flawless". Only
  // claim "clean" at a real 100 (zero graded deductions); when graded findings
  // pulled the score below 100, name them so the verdict never contradicts a
  // finding the report shows (the superpowers "92 but structurally clean" bug).
  if (score.overall === 100) return { k: "clean" };
  if (recommendations.length > 0)
    return { k: "a-fixes", n: recommendations.length };
  // Graded findings, but no auto-fix maps to them — name the dominant one so an
  // A never reads as flawless while the report shows a real finding.
  const dom = dominantDeduction(report);
  return dom === null ? { k: "a" } : { k: "a-flagged", dom };
}

function verdictCase(
  input: ScoredInput,
  pointsToNextGrade: number | null,
  fixesToNextGrade: number | null,
): VerdictCase {
  const { score, report } = input;
  if (pointsToNextGrade === null) return aCase(input);
  // The next band's grade is gradeFor(its FLOOR); the floor is base + the gap.
  const next = gradeFor(score.overall + pointsToNextGrade);
  // Reachable by the deterministic fix list: fix-count-forward (the actionable framing).
  if (fixesToNextGrade !== null)
    return { k: "reach", fixes: fixesToNextGrade, next };
  // Not reachable by recommendations alone — lead with the dominant blocking finding.
  const dom = dominantDeduction(report);
  return dom === null
    ? { k: "below", grade: score.grade, points: pointsToNextGrade, next }
    : { k: "blocked", grade: score.grade, dom, next };
}

/** "fixing everything vigiles can fix still leaves it below a B" */
function stillBelow(next: string): string {
  return `fixing everything vigiles can fix still leaves it below ${article(next)} ${next}`;
}

/** The verdict for a machine with nothing vigiles grades. */
function unscoredSentence(c: {
  readonly why: string;
  readonly empty: boolean;
}): string {
  return c.empty
    ? "No loadable harness surface — nothing to grade yet."
    : `Not scored — ${c.why}.`;
}

/** The one-sentence verdict the terminal prints. */
function sentenceOf(c: VerdictCase): string {
  switch (c.k) {
    case "unscored":
      return unscoredSentence(c);
    case "clean":
      return "A — clean. Nothing blocking, nothing flagged.";
    case "a-fixes":
      return `A — nothing blocks the grade; ${numberWord(c.n)} deterministic ${fixNoun(c.n)} would harden it further.`;
    case "a-flagged":
      return `A — nothing blocks the grade, but ${deductionLine(c.dom)} ${c.dom.n === 1 ? "is" : "are"} flagged — worth fixing.`;
    case "a":
      return "A — nothing blocks the grade.";
    case "reach":
      return `${capitalize(numberWord(c.fixes))} ${fixNoun(c.fixes)} away from ${article(c.next)} ${c.next}.`;
    case "below":
      return `${c.grade} — ${String(c.points)} points below ${article(c.next)} ${c.next}.`;
    case "blocked":
      return `${c.grade} — ${deductionLine(c.dom)}; ${stillBelow(c.next)}.`;
  }
}

/** A deduction as a headline: its count and short label; the rest goes below. */
function headlineOf(d: Deduction): {
  readonly headline: string;
  readonly explain: string | null;
} {
  return {
    headline: `${deductionCount(d)} ${pluralizeLabel(d.n, d.short ?? d.label)}`,
    explain: d.short === undefined ? null : (d.explain ?? null),
  };
}

/** The report's headline (the first clause, no grade letter) and the line under it. */
function partsOf(c: VerdictCase): {
  readonly headline: string;
  readonly detail: string | null;
} {
  switch (c.k) {
    case "a-fixes":
      return {
        headline: "Nothing blocks the grade.",
        detail: `${capitalize(numberWord(c.n))} deterministic ${fixNoun(c.n)} would harden it further.`,
      };
    case "a-flagged": {
      const h = headlineOf(c.dom);
      return {
        headline: h.headline,
        detail: [
          h.explain,
          "Nothing blocks the grade, but they are worth fixing.",
        ]
          .filter((x) => x !== null)
          .join(" "),
      };
    }
    case "blocked": {
      const h = headlineOf(c.dom);
      return {
        headline: h.headline,
        detail: [h.explain, `${capitalize(stillBelow(c.next))}.`]
          .filter((x) => x !== null)
          .join(" "),
      };
    }
    case "clean":
      return {
        headline: "Clean.",
        detail: "Nothing blocking, nothing flagged.",
      };
    case "a":
      return { headline: "Nothing blocks the grade.", detail: null };
    case "below":
      return {
        headline: `${String(c.points)} points below ${article(c.next)} ${c.next}.`,
        detail: null,
      };
    case "unscored":
    case "reach":
      // These sentences carry no grade letter: the headline is the whole sentence.
      return { headline: sentenceOf(c), detail: null };
  }
}

/** The verdict's words: the sentence, the headline and detail, and the line it names. */
function textOf(c: VerdictCase, input: VerdictInput) {
  return { sentence: sentenceOf(c), ...partsOf(c), lead: leadOf(c, input) };
}

/** The ring line the verdict's dominant finding prints as, when it names one. */
function leadOf(c: VerdictCase, input: VerdictInput): string | null {
  if (c.k !== "blocked" && c.k !== "a-flagged") return null;
  const rings = ringDeductions(input.report);
  const key = GRADED_RINGS.find((k) => rings[k].some((d) => d.id === c.dom.id));
  const ring = input.score.categories.find((r) => r.key === key);
  const line = deductionLine(c.dom);
  // A session row folded into its group prints as that group, the ring's first line.
  return ring?.findings.includes(line) === true
    ? line
    : (ring?.findings[0] ?? null);
}

/**
 * Compute the audit verdict + per-recommendation `pointsIfFixed` by re-scoring.
 * Pure and deterministic over its inputs. `perRecommendation` is index-aligned to
 * the input `recommendations`.
 */
export function computeVerdict(input: VerdictInput): Verdict {
  const { score } = input;
  return score.grade === null
    ? unscoredVerdict(input, score.empty)
    : scoredVerdict({ ...input, score });
}

/** Nothing vigiles checks: no grade, no next band, no fix moves a number. */
function unscoredVerdict(input: VerdictInput, empty: boolean): Verdict {
  const c: VerdictCase = {
    k: "unscored",
    why: emptyMachineFinding(input.report),
    empty,
  };
  return {
    ...textOf(c, input),
    grade: null,
    pointsToNextGrade: null,
    fixesToNextGrade: null,
    perRecommendation: input.recommendations.map((_, index) => ({
      index,
      pointsIfFixed: 0,
    })),
  };
}

function scoredVerdict(input: ScoredInput): Verdict {
  const { report, score, recommendations } = input;
  const base = score.overall;

  const perRecommendation: RecommendationPoints[] = recommendations.map(
    (rec, index) => {
      const after = overallOf(withFindingRemoved(report, rec));
      // Removing a penalty can only raise or hold the score; clamp negatives to 0
      // to defend against any future non-monotonic scorer change.
      return { index, pointsIfFixed: Math.max(0, after - base) };
    },
  );

  const nextFloor = nextGradeFloor(base);
  const pointsToNextGrade = nextFloor === null ? null : nextFloor - base;
  const fixesToNextGrade =
    nextFloor === null
      ? null
      : fixesToReach(report, recommendations, perRecommendation, nextFloor);

  const c = verdictCase(input, pointsToNextGrade, fixesToNextGrade);

  return {
    ...textOf(c, input),
    grade: score.grade,
    pointsToNextGrade,
    fixesToNextGrade,
    perRecommendation,
  };
}
