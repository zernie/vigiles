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

describe("the landing terminal stops after the first findings", () => {
  for (const f of FEATURED) {
    it(f.slug, () => {
      const score = f.report.score as AuditScore;
      const graded = score.categories.filter((c) => !c.advisory);
      const scored = graded.filter((c) => c.score !== null);
      const total = capFindings(scored, Infinity).reduce(
        (n, c) => n + c.findings.length,
        0,
      );
      const unscored = graded.reduce(
        (n, c) => n + (c.score === null ? c.findings.length : 0),
        0,
      );
      const shown = auditLines(f.report, noInk).filter((l) =>
        FINDING_LINE.test(l),
      ).length;
      // Guards: the cap drifting off the data (a hand-cut slice of one example),
      // or an unscored ring's reason spending the budget.
      expect(shown).toBe(Math.min(total, FINDINGS_SHOWN) + unscored);
      // Guards: a ring's score bar cut along with its findings.
      for (const c of graded)
        expect(
          auditLines(f.report, noInk).some((l) => l.includes(` ${c.key} `)),
        ).toBe(true);
    });
  }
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
