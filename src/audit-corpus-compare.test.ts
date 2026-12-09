/**
 * The audit corpus verdict (src/audit-corpus-compare.ts) on hand-made runs:
 * an unchanged run is silent, and every kind of drift — grade, count, a new
 * or gone finding, a known false positive that stopped occurring, a unit, an
 * exit code, a commit, a repository that could not be fetched — is reported.
 * Regenerating keeps the `known` labels whose findings still occur.
 */
import { describe, expect, it } from "vitest";

import {
  ROOT_UNIT,
  type AuditOutput,
  type CorpusEntry,
  type Expected,
  type RepoOutcome,
} from "./audit-corpus.js";
import {
  compareCorpus,
  knownEntries,
  MAX_UNFETCHABLE,
  regenerateExpected,
} from "./audit-corpus-compare.js";

const SHA = "a".repeat(40);
const entry = (repo: string, sha = SHA): CorpusEntry => ({ repo, sha });
const dirOf = (e: CorpusEntry): string =>
  `/corpus/${e.repo.replace("/", "__")}`;
const DEAD = (n: number): string => `${String(n)} dead dir(s) → delete them`;

/** A root audit with the given grade and Structure lines. */
function audit(
  grade: string,
  score: number,
  structure: readonly string[],
): AuditOutput {
  return {
    meta: { kind: "audit" },
    score: {
      overall: score,
      grade,
      categories: [{ key: "Structure", findings: structure }],
    },
  };
}

interface Run {
  readonly repo?: string;
  readonly output?: AuditOutput;
  readonly exit?: number;
  readonly sha?: string;
}
const BASE = audit("B", 80, [DEAD(1)]);
const audited = (r: Run = {}): RepoOutcome => ({
  kind: "audited",
  entry: entry(r.repo ?? "o/r", r.sha),
  exit: r.exit ?? 0,
  output: r.output ?? BASE,
});
const gone = (n: number): RepoOutcome => ({
  kind: "unfetchable",
  entry: entry(`o/gone${String(n)}`),
  reason: "git fetch: not our ref",
});

/** The expectation for `o/r` at BASE, with its one finding labelled known. */
const labelled = (): Expected => ({
  repos: {
    "o/r": {
      sha: SHA,
      exit: 0,
      units: {
        [ROOT_UNIT]: {
          grade: "B",
          score: 80,
          findings: [
            {
              ring: "Structure",
              kind: "dead dir(s)",
              count: 1,
              known: "#1120",
            },
          ],
        },
      },
    },
  },
});

const compare = (expected: Expected, outcomes: readonly RepoOutcome[]) =>
  compareCorpus(expected, outcomes, dirOf);

describe("compareCorpus: findings", () => {
  it("is silent when the run matches", () => {
    expect(compare(labelled(), [audited()])).toEqual({
      problems: [],
      skipped: [],
    });
  });

  it("reports a changed grade, a changed count and a new finding, one line each", () => {
    const moved = audit("C", 70, [DEAD(2), "1 dead hook"]);
    const { problems } = compare(labelled(), [audited({ output: moved })]);
    expect(problems).toHaveLength(3);
    expect(problems.every((p) => p.startsWith("o/r › ."))).toBe(true);
  });

  it("names the issue when a known false positive stops occurring", () => {
    const { problems } = compare(labelled(), [
      audited({ output: audit("A", 90, []) }),
    ]);
    // Guards: the ratchet — a fixed known false positive fails until its entry goes.
    expect(problems).toContainEqual(expect.stringContaining("#1120"));
  });
});

describe("compareCorpus: repositories", () => {
  it("reports a repository at another commit, an unexpected one and a stale one", () => {
    const twoProblems = compare(labelled(), [
      audited({ sha: "b".repeat(40) }),
      audited({ repo: "o/new" }),
    ]);
    expect(twoProblems.problems).toHaveLength(2);
    expect(compare(labelled(), []).problems).toEqual([
      expect.stringContaining("o/r"),
    ]);
  });

  it("reports an exit change, a gone unit and a new one", () => {
    const plugins = [
      { dir: `${dirOf(entry("o/r"))}/p`, issues: [], score: 100, grade: "A" },
    ];
    const output: AuditOutput = { meta: { kind: "leaderboard" }, plugins };
    expect(
      compare(labelled(), [audited({ output, exit: 1 })]).problems,
    ).toHaveLength(3);
  });

  it("skips an unfetchable repository by name, and fails past the limit", () => {
    // Guards: a skip is named and counted, never a silent pass.
    expect(compare({ repos: {} }, [gone(1)])).toEqual({
      problems: [],
      skipped: [expect.stringContaining("o/gone1")],
    });
    const many = Array.from({ length: MAX_UNFETCHABLE + 1 }, (_, i) => gone(i));
    expect(compare({ repos: {} }, many).problems).toHaveLength(1);
  });
});

describe("regenerateExpected", () => {
  it("carries a known label onto the finding that still occurs", () => {
    const next = regenerateExpected(labelled(), [audited()], dirOf);
    expect(next).toEqual(labelled());
    expect(knownEntries(next)).toEqual([expect.stringContaining("#1120")]);
  });

  it("drops a known label whose finding is gone, and keeps an unfetchable repository", () => {
    const fixed = regenerateExpected(
      labelled(),
      [audited({ output: audit("A", 90, []) })],
      dirOf,
    );
    expect(knownEntries(fixed)).toEqual([]);
    const kept = regenerateExpected(
      labelled(),
      [{ ...gone(0), entry: entry("o/r") }, gone(1)],
      dirOf,
    );
    expect(kept).toEqual(labelled());
  });
});
