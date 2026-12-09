/**
 * The audit corpus (#1126): what `vigiles audit --json` says about real public
 * plugin repositories at pinned SHAs, reduced to what a reviewer should see
 * move. src/audit-corpus-compare.ts compares it with the committed
 * expectation; src/audit-corpus.e2e.test.ts fetches and runs the corpus.
 *
 * A unit is the repository root (an audit) or one plugin of it (a
 * leaderboard row), keyed by its directory relative to the repository. Each
 * unit is its grade, its score and its graded findings as `kind` × `count`.
 * The kind is the finding's text without its names, its fix and its
 * standalone numbers, so a count that moves reads as a count change rather
 * than as a new finding.
 *
 * The JSON report carries no deduction id, so a finding's kind and count are
 * read off its printed line: a ring's groups are taken whole, every other
 * line by its leading count. Pure.
 */
import { relative } from "node:path";
import * as Schema from "effect/Schema";
import { groupBy, sortBy, sumBy } from "remeda";

import { groupLine } from "./core/finding-groups.js";

const SHA = /^[0-9a-f]{40}$/;

/** One corpus repository: where to fetch it, at which commit, under which harness. */
export const CorpusEntrySchema = Schema.Struct({
  repo: Schema.String.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/)),
  sha: Schema.String.check(Schema.isPattern(SHA)),
  /** Passed as `--harness=`; only where the CLI cannot tell on its own. */
  harness: Schema.optional(Schema.String),
});
export type CorpusEntry = typeof CorpusEntrySchema.Type;

/** `test/audit-corpus/corpus.json`. */
export const CorpusSchema = Schema.Array(CorpusEntrySchema);

const FindingSchema = Schema.Struct({
  /** The graded ring that printed it; absent for a leaderboard row, which has none. */
  ring: Schema.optional(Schema.String),
  kind: Schema.String,
  count: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  /** The open issue this finding is wrong under, wholly or in part. */
  known: Schema.optional(Schema.String.check(Schema.isPattern(/^#\d+$/))),
});
/** One graded finding of a unit, as kind × count. */
export type Finding = typeof FindingSchema.Type;

const UnitSchema = Schema.Struct({
  grade: Schema.NullOr(Schema.String),
  score: Schema.NullOr(Schema.Number),
  findings: Schema.Array(FindingSchema),
});
/** One audited unit: the repository root or one of its plugins. */
export type Unit = typeof UnitSchema.Type;

const RepoResultSchema = Schema.Struct({
  sha: Schema.String.check(Schema.isPattern(SHA)),
  exit: Schema.Number,
  units: Schema.Record(Schema.String, UnitSchema),
});
/** What one repository audits to at one commit. */
export type RepoResult = typeof RepoResultSchema.Type;

/** `test/audit-corpus/expected.json`. */
export const ExpectedSchema = Schema.Struct({
  repos: Schema.Record(Schema.String, RepoResultSchema),
});
export type Expected = typeof ExpectedSchema.Type;

// The part of `audit --json` read here; every other field is ignored.
const CategorySchema = Schema.Struct({
  key: Schema.String,
  advisory: Schema.optional(Schema.Boolean),
  findings: Schema.Array(Schema.String),
  advisoryFindings: Schema.optional(Schema.Array(Schema.String)),
  groups: Schema.optional(
    Schema.Array(
      Schema.Struct({
        problem: Schema.String,
        edit: Schema.String,
        names: Schema.Array(Schema.String),
      }),
    ),
  ),
});
const PluginSchema = Schema.Struct({
  dir: Schema.String,
  issues: Schema.Array(Schema.String),
  score: Schema.NullOr(Schema.Number),
  grade: Schema.NullOr(Schema.String),
});

/** The two shapes `audit --json` prints for one directory. */
export const AuditOutputSchema = Schema.Union([
  Schema.Struct({
    meta: Schema.Struct({ kind: Schema.Literal("audit") }),
    score: Schema.Struct({
      overall: Schema.NullOr(Schema.Number),
      grade: Schema.NullOr(Schema.String),
      categories: Schema.Array(CategorySchema),
    }),
  }),
  Schema.Struct({
    meta: Schema.Struct({ kind: Schema.Literal("leaderboard") }),
    plugins: Schema.Array(PluginSchema),
  }),
]);
export type AuditOutput = typeof AuditOutputSchema.Type;

/** What happened to one corpus repository in this run. */
export type RepoOutcome =
  | {
      readonly kind: "audited";
      readonly entry: CorpusEntry;
      readonly exit: number;
      readonly output: AuditOutput;
    }
  | {
      readonly kind: "unfetchable";
      readonly entry: CorpusEntry;
      readonly reason: string;
    };

/** The unit key of the repository root. */
export const ROOT_UNIT = ".";

const COUNTED = /^(\d+)(?: of \d+)? (.+)$/;

/** A finding's text with its standalone numbers as `N` (`python3` keeps its digit). */
const kindOf = (text: string): string => text.replace(/\b\d+\b/g, "N");

/** A printed finding line as kind × count: its leading count when it has one, else 1. */
export function findingOf(line: string, ring?: string): Finding {
  const problem = line.split(" → ")[0] ?? line;
  const m = COUNTED.exec(problem);
  const kind = kindOf(m?.[2] ?? problem);
  const count = m ? Number(m[1]) : 1;
  return ring === undefined ? { kind, count } : { ring, kind, count };
}

/** A finding's identity within a unit: its ring and its kind. */
export const keyOf = (f: Finding): string => `${f.ring ?? ""}\u0000${f.kind}`;

/** One finding per kind, counts summed, in a stable order. */
function merged(findings: readonly Finding[]): readonly Finding[] {
  const same = Object.values(groupBy(findings, keyOf));
  return sortBy(
    same.map(([first, ...rest]) => ({
      ...first,
      count: first.count + sumBy(rest, (f) => f.count),
    })),
    keyOf,
  );
}

type Category = typeof CategorySchema.Type;

/** The graded findings one ring printed: its groups whole, its other lines by count. */
function ringFindings(c: Category): readonly Finding[] {
  if (c.advisory === true) return [];
  const groups = c.groups ?? [];
  const skip = new Set([
    ...(c.advisoryFindings ?? []),
    ...groups.map(groupLine),
  ]);
  return [
    ...groups.map((g) => ({
      ring: c.key,
      kind: kindOf(g.problem),
      count: g.names.length,
    })),
    ...c.findings.filter((f) => !skip.has(f)).map((f) => findingOf(f, c.key)),
  ];
}

const ADVISORY = /\(advisory\)$/;

function pluginUnit(p: typeof PluginSchema.Type): Unit {
  const graded = p.issues.filter((i) => !ADVISORY.test(i));
  return {
    grade: p.grade,
    score: p.score,
    findings: merged(graded.map((i) => findingOf(i))),
  };
}

/** The units of one audit output, keyed by directory relative to `repoDir` (both absolute). */
export function unitsOf(
  output: AuditOutput,
  repoDir: string,
): Readonly<Record<string, Unit>> {
  if ("plugins" in output)
    return Object.fromEntries(
      output.plugins.map((p) => [
        relative(repoDir, p.dir) || ROOT_UNIT,
        pluginUnit(p),
      ]),
    );
  const { grade, overall, categories } = output.score;
  return {
    [ROOT_UNIT]: {
      grade,
      score: overall,
      findings: merged(categories.flatMap(ringFindings)),
    },
  };
}

/** One audited repository's result. */
export function resultOf(
  outcome: Extract<RepoOutcome, { kind: "audited" }>,
  repoDir: string,
): RepoResult {
  const { entry, exit, output } = outcome;
  return { sha: entry.sha, exit, units: unitsOf(output, repoDir) };
}
