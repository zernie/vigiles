import type { ReactNode } from "react";
import type { AuditReport } from "@vigiles/report-view";
import { formatAuditScore, gradeDerivation } from "@engine/audit-score";
import { formatRecommendations } from "@engine/optimize";

/**
 * An EXCERPT of what `npx vigiles audit` prints, made by the CLI's own printers
 * from the same AuditReport fields, so no line is retyped here. Lines are cut,
 * never edited: the "Harness audit" header, the advisory Tested and Evaluated
 * rings (the Tests and Evals section's subject) and the scan block, which needs
 * the scan itself and is not in an AuditReport. The grade line and its
 * arithmetic are the CLI's, because the arithmetic ignores advisory rings.
 * `AuditTerminal.browser.test.tsx` holds the excerpt to a subsequence of the
 * full print.
 */

type Tone = "bad" | "warn" | "good" | "fix" | "muted";

/** Paints a span in a tone, or returns the text as is. */
export type Ink = (tone: Tone, text: string) => string;

const CLASS: Record<Tone, string> = {
  bad: "t-bad",
  warn: "t-warn",
  good: "t-ok",
  fix: "t-ok",
  muted: "t-mut",
};

const TONES = Object.keys(CLASS) as Tone[];
// Private-use code points this module alone writes, then reads back in `Line`.
const OPEN = "";
const MID = "";
const CLOSE = "";

const marked: Ink = (tone, text) =>
  `${OPEN}${String(TONES.indexOf(tone))}${MID}${text}${CLOSE}`;

/** No colour: the Copy button and the tests. */
export const noInk: Ink = (_tone, text) => text;

/** One printed line as spans, from the delimiters `marked` wrote. */
function Line({ text }: { text: string }): ReactNode {
  const parts: ReactNode[] = [];
  let rest = text;
  let key = 0;
  for (;;) {
    const at = rest.indexOf(OPEN);
    const mid = rest.indexOf(MID, at);
    const end = rest.indexOf(CLOSE, mid);
    // No complete span left (or a malformed one): the rest is plain text.
    if (at === -1 || mid === -1 || end === -1) {
      parts.push(rest);
      return <>{parts}</>;
    }
    parts.push(rest.slice(0, at));
    const tone = TONES[Number(rest.slice(at + 1, mid))] ?? "muted";
    parts.push(
      <span key={key++} className={CLASS[tone]}>
        {rest.slice(mid + 1, end)}
      </span>,
    );
    rest = rest.slice(end + 1);
  }
}

/** The fixes as the CLI prints them (it prints them without colour too). */
function fixesText(report: AuditReport): string {
  return formatRecommendations({
    dir: report.meta.dir,
    score: report.score.overall,
    grade: report.score.grade,
    derivation: gradeDerivation(report.score),
    recommendations: report.recommendations,
    empty: report.score.empty,
  });
}

/** The excerpt, line by line. */
export function auditLines(report: AuditReport, ink: Ink): string[] {
  const graded = {
    ...report.score,
    categories: report.score.categories.filter((c) => !c.advisory),
  };
  // The first two lines are the "Harness audit" header and a blank: cut.
  const rings = formatAuditScore(graded, ink).split("\n").slice(2);
  const fixes = fixesText(report);
  return [
    `${ink("muted", "$")} npx vigiles audit`,
    ...rings,
    ...(fixes ? ["", ...fixes.split("\n")] : []),
  ];
}

/** The excerpt with no colour, for the Copy button. */
export function plainText(report: AuditReport): string {
  return auditLines(report, noInk).join("\n");
}

// A line's own indent: leading spaces plus one tree or ring glyph and its space.
const PREFIX = /^ *(?:[└⚠→●◑○✗?] +)?/u;

/** How many columns a wrapped line's continuation sits in, under its own text. */
export function hangOf(line: string): number {
  return PREFIX.exec(line)?.[0].length ?? 0;
}

/** The text `marked` wrote, without its delimiters. */
function unmark(line: string): string {
  return line.replace(new RegExp(`${OPEN}\\d+${MID}|${CLOSE}`, "gu"), "");
}

/** The excerpt, tinted, inside a `<Term>`. A long line wraps under its own
 *  text (a hanging indent), not at column 0, so the tree stays readable. */
export function AuditLines({ report }: { report: AuditReport }) {
  return (
    <pre>
      {auditLines(report, marked).map((l, i) => {
        const hang = hangOf(unmark(l));
        return (
          <div
            key={i}
            data-hang={hang}
            style={{ paddingLeft: `${hang}ch`, textIndent: `-${hang}ch` }}
          >
            {l === "" ? "\u00a0" : <Line text={l} />}
          </div>
        );
      })}
    </pre>
  );
}
