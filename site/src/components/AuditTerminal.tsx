import type { ReactNode } from "react";
import type { AuditReport } from "@testbud/report-view";
import {
  formatAuditScore,
  type AuditScore,
  type CategoryScore,
} from "@engine/audit-score";
import { groupLine } from "@engine/core/finding-groups";

/**
 * An EXCERPT of what `npx testbud audit` prints, made by the CLI's own printers
 * from the same AuditReport fields, so no line is retyped here. Lines are cut,
 * never edited: the "Harness audit" header, the advisory Tested and Evaluated
 * rings (the Tests and Evals section's subject), every finding after the first
 * {@link FINDINGS_SHOWN} (the full report has them), the fixes, and the scan
 * block, which needs the scan itself and is not in an AuditReport. The grade
 * line and its arithmetic are the CLI's, because the arithmetic ignores
 * advisory rings. `AuditTerminal.browser.test.tsx` holds the excerpt to a
 * subsequence of the full print.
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

/** How many findings the landing terminal prints before "Open the full report". */
export const FINDINGS_SHOWN = 2;

/** One ring's findings: a line of its own, or a group the CLI lays out in parts. */
type Finding =
  | { k: "line"; text: string }
  | { k: "group"; group: NonNullable<CategoryScore["groups"]>[number] };

/** A ring's findings in the order the CLI prints them: lines, then groups. */
function findingsOf(c: CategoryScore): Finding[] {
  const groups = c.groups ?? [];
  const grouped = new Set(groups.map(groupLine));
  return [
    ...c.findings
      .filter((f) => !grouped.has(f))
      .map((text): Finding => ({ k: "line", text })),
    ...groups.map((group): Finding => ({ k: "group", group })),
  ];
}

/** A ring holding only `kept` of its findings. */
function ringWith(c: CategoryScore, kept: readonly Finding[]): CategoryScore {
  const groups = kept.flatMap((f) => (f.k === "group" ? [f.group] : []));
  return {
    ...c,
    findings: kept.map((f) => (f.k === "line" ? f.text : groupLine(f.group))),
    groups: groups.length > 0 ? groups : undefined,
  };
}

/** The points a ring lost: what the grade line subtracts for it. */
function pointsLost(c: CategoryScore): number {
  return 100 - (c.score ?? 100);
}

/** A ring's charged findings: the advisory ones never take a slot. */
function gradedFindings(c: CategoryScore): Finding[] {
  const ungraded = new Set(c.advisoryFindings ?? []);
  return findingsOf(c).filter((f) => f.k === "group" || !ungraded.has(f.text));
}

/**
 * The graded rings with only `n` CHARGED findings: one from each ring first,
 * rings by the points they lost (largest first, ties keep print order), then a
 * second from each ring if slots are left, and so on; within a ring, print
 * order. The kept findings still print in the CLI's own order. An
 * unscored ring's reason is not a finding (it says why there is no score), so
 * it always stays and costs nothing.
 */
export function capFindings(
  categories: readonly CategoryScore[],
  n: number,
): CategoryScore[] {
  const byLoss = categories
    .map((c, at) => ({ c, at }))
    .filter(({ c }) => c.score !== null)
    .sort((a, b) => pointsLost(b.c) - pointsLost(a.c) || a.at - b.at);
  const picked = byLoss
    .flatMap(({ c, at }, rank) =>
      gradedFindings(c).map((f, round) => ({ f, at, rank, round })),
    )
    .sort((a, b) => a.round - b.round || a.rank - b.rank)
    .slice(0, n);
  const kept = new Map<number, Finding[]>();
  for (const { f, at } of picked) kept.set(at, [...(kept.get(at) ?? []), f]);
  return categories.map((c, at) =>
    c.score === null ? c : ringWith(c, kept.get(at) ?? []),
  );
}

/** The excerpt, line by line. */
export function auditLines(report: AuditReport, ink: Ink): string[] {
  const score = report.score as AuditScore;
  const graded = {
    ...score,
    categories: capFindings(
      score.categories.filter((c) => !c.advisory),
      FINDINGS_SHOWN,
    ),
  };
  // The first two lines are the "Harness audit" header and a blank: cut.
  const rings = formatAuditScore(graded, ink).split("\n").slice(2);
  return [`${ink("muted", "$")} npx testbud audit`, ...rings];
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
