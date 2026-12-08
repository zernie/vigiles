/**
 * The landing terminal prints an EXCERPT of `npx vigiles audit`: lines are cut,
 * never edited or added. For every featured example, the excerpt (minus its
 * `$ npx vigiles audit` prompt line) must be an in-order subsequence of what the
 * CLI's own printers write for the same report: the full ring block, advisory
 * rings included, then a blank line and the fixes.
 */
import { describe, expect, it } from "vitest";
import type { AuditReport } from "@vigiles/report-view";
import { formatAuditScore, gradeDerivation } from "@engine/audit-score";
import { formatRecommendations } from "@engine/optimize";
import { FEATURED } from "@/demo/featured";
import {
  auditLines,
  capFindings,
  FINDINGS_SHOWN,
  hangOf,
  noInk,
} from "./AuditTerminal";
import type { AuditScore } from "@engine/audit-score";

/** Whether `part` appears in `whole` in order, gaps allowed. */
function isSubsequence(part: string[], whole: string[]): boolean {
  let at = 0;
  for (const line of whole) if (line === part[at]) at++;
  return at === part.length;
}

/** What `npx vigiles audit` prints for `report`, minus the scan block. */
function cliPrint(report: AuditReport): string[] {
  const fixes = formatRecommendations({
    dir: report.meta.dir,
    score: report.score.overall,
    grade: report.score.grade,
    derivation: gradeDerivation(report.score),
    recommendations: report.recommendations,
    empty: report.score.empty,
  });
  return [
    ...formatAuditScore(report.score, noInk).split("\n"),
    ...(fixes ? ["", ...fixes.split("\n")] : []),
  ];
}

describe("the landing terminal is an excerpt of the CLI print", () => {
  for (const f of FEATURED) {
    it(f.slug, () => {
      const [prompt, ...excerpt] = auditLines(f.report, noInk);
      expect(prompt).toBe("$ npx vigiles audit");
      // Guards: no line is retyped, added or reordered; the excerpt drops the
      // advisory rings, and the grade line must not move when it does.
      expect(isSubsequence(excerpt, cliPrint(f.report))).toBe(true);
      expect(excerpt.some((l) => l.startsWith("Harness health:"))).toBe(true);
    });
  }

  it("the check catches an edited line", () => {
    // Guards: the subsequence check fails on a retyped line (planted defect).
    const f = FEATURED[0];
    if (!f) throw new Error("no featured example");
    const [, ...excerpt] = auditLines(f.report, noInk);
    const edited = excerpt.map((l) =>
      l.startsWith("Harness health:") ? `${l} (edited)` : l,
    );
    expect(isSubsequence(edited, cliPrint(f.report))).toBe(false);
  });
});

/** A printed finding starts at column 7 with its tree or group glyph. */
const FINDING_LINE = /^ {7}[└⚠] /u;

/**
 * The oracle, written apart from `capFindings`: every charged finding as its
 * place in its ring and its ring's loss; each ring's first before any ring's
 * second, the largest loss first within a place, the first two kept.
 */
function expectedKept(score: AuditScore): string[] {
  const rings = score.categories.filter((c) => !c.advisory && c.score !== null);
  const all = rings.flatMap((c, ring) => {
    const ungraded = new Set(c.advisoryFindings ?? []);
    const full = capFindings([c], Infinity)[0];
    return (full?.findings ?? [])
      .filter((f) => !ungraded.has(f))
      .map((f, i) => ({ f, loss: 100 - (c.score ?? 100), ring, i }));
  });
  return all
    .sort((x, y) => x.i - y.i || y.loss - x.loss || x.ring - y.ring)
    .slice(0, FINDINGS_SHOWN)
    .map((x) => x.f)
    .sort();
}

describe("the landing terminal shows one charged finding per costliest ring", () => {
  for (const f of FEATURED) {
    it(f.slug, () => {
      const score = f.report.score as AuditScore;
      const graded = score.categories.filter((c) => !c.advisory);
      const kept = capFindings(graded, FINDINGS_SHOWN)
        .filter((c) => c.score !== null)
        .flatMap((c) => c.findings)
        .sort();
      // Guards: findings picked by print order, or an advisory one taking a slot
      // while a charged finding of a costlier ring is left out.
      expect(kept).toEqual(expectedKept(score));
      const unscored = graded.reduce(
        (n, c) => n + (c.score === null ? c.findings.length : 0),
        0,
      );
      const lines = auditLines(f.report, noInk);
      // Guards: the printed excerpt drifting from the chosen findings.
      expect(lines.filter((l) => FINDING_LINE.test(l)).length).toBe(
        kept.length + unscored,
      );
      // Guards: a ring's score bar cut along with its findings.
      for (const c of graded)
        expect(lines.some((l) => l.includes(` ${c.key} `))).toBe(true);
    });
  }
});

describe("an advisory finding never takes a slot", () => {
  it("while a charged finding of another ring is left out", () => {
    const ring = (
      key: "Structure" | "Safety",
      score: number,
      findings: string[],
      advisoryFindings?: string[],
    ) => ({ key, score, weight: 1, findings, advisoryFindings });
    const kept = capFindings(
      [
        ring(
          "Structure",
          90,
          ["dir misplaced", "agents inherit (advisory)"],
          ["agents inherit (advisory)"],
        ),
        ring("Safety", 95, ["trifecta"]),
      ],
      FINDINGS_SHOWN,
    ).flatMap((c) => c.findings);
    // Guards: the advisory line spending the second slot (#1093 review).
    expect(kept).toEqual(["dir misplaced", "trifecta"]);
  });
});

describe("each ring gives one finding before any ring gives a second", () => {
  it("even when the costliest ring has two charged findings", () => {
    const ring = (
      key: "Structure" | "Safety",
      score: number,
      findings: string[],
    ) => ({ key, score, weight: 1, findings });
    const kept = capFindings(
      [
        ring("Structure", 90, ["dir misplaced"]),
        ring("Safety", 86, ["trifecta units", "trifecta skills"]),
      ],
      FINDINGS_SHOWN,
    ).flatMap((c) => c.findings);
    // Guards: the costliest ring taking both slots (the davila7 case).
    expect(kept).toEqual(["dir misplaced", "trifecta units"]);
  });
});

describe("a wrapped line hangs under its own text", () => {
  it.each([
    ["       └ 1 functional dir misplaced", 9],
    ["       ⚠ no `tools:` line", 9],
    ["         → fix the YAML", 11],
    ["  ● Truthfulness   100", 4],
    ["  ? Evaluated  not measured", 4],
    ["         agent-expert · command-expert", 9],
    ["Harness health: C (76/100)", 0],
  ])("%j continues at column %i", (line, col) => {
    // Guards: a wrapped finding restarting at column 0, under the tree glyph.
    expect(hangOf(line)).toBe(col);
  });
});
