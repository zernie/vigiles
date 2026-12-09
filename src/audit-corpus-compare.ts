/**
 * The audit corpus's verdict (#1126): a run of the corpus (src/audit-corpus.ts)
 * against the committed expectation. Every change is a problem — a grade, a
 * score, an exit code, a unit, a finding or its count — and an unfetchable
 * repository is a named skip, never a pass; past MAX_UNFETCHABLE of them the
 * corpus has rotted and the run fails.
 *
 * A finding wrong under an open issue carries `known: "#N"`. It is expected
 * like any other; when it stops occurring the problem names the issue, and the
 * entry has to go (a ratchet). Regenerating carries each label onto the
 * finding that still occurs and drops the rest. Pure.
 */
import { entries, sortBy, unique } from "remeda";

import {
  keyOf,
  resultOf,
  type CorpusEntry,
  type Expected,
  type Finding,
  type RepoOutcome,
  type RepoResult,
  type Unit,
} from "./audit-corpus.js";

/** More unfetchable repositories than this fails the run. */
export const MAX_UNFETCHABLE = 3;

/** The run's verdict: what changed, and what was skipped, by name. */
export interface CorpusVerdict {
  readonly problems: readonly string[];
  readonly skipped: readonly string[];
}

/** Where a corpus entry's clone is: the comparison keys plugins by it. */
export type DirOf = (e: CorpusEntry) => string;

const REGENERATE = "regenerate with UPDATE_CORPUS=1";

/** A record's value, typed as possibly absent. */
const at = <T>(r: Readonly<Record<string, T>>, k: string): T | undefined =>
  Object.hasOwn(r, k) ? r[k] : undefined;

const sorted = (keys: readonly string[]): readonly string[] =>
  sortBy(unique(keys), (k) => k);

function show(f: Finding): string {
  const ring = f.ring === undefined ? "" : `[${f.ring}] `;
  return `${ring}"${f.kind}" ×${String(f.count)}`;
}

function goneLine(where: string, was: Finding): string {
  if (was.known === undefined) return `${where}: finding gone ${show(was)}`;
  return (
    `${where}: known false positive ${was.known} no longer occurs: ${show(was)} — ` +
    `remove the entry (UPDATE_CORPUS=1 drops it) and close ${was.known} if it is fixed`
  );
}

function countLine(
  where: string,
  was: Finding,
  now: Finding,
): readonly string[] {
  if (was.count === now.count) return [];
  const known = was.known === undefined ? "" : ` (known ${was.known})`;
  return [`${where}: ${show(was)} → ×${String(now.count)}${known}`];
}

function findingChange(
  where: string,
  pair: { readonly was?: Finding; readonly now?: Finding },
): readonly string[] {
  const { was, now } = pair;
  if (was === undefined)
    return now === undefined ? [] : [`${where}: new finding ${show(now)}`];
  return now === undefined
    ? [goneLine(where, was)]
    : countLine(where, was, now);
}

function gradeLine(where: string, was: Unit, now: Unit): readonly string[] {
  if (was.grade === now.grade && was.score === now.score) return [];
  const g = (u: Unit): string => `${String(u.grade)} (${String(u.score)})`;
  return [`${where}: grade ${g(was)} → ${g(now)}`];
}

function unitChanges(where: string, was: Unit, now: Unit): readonly string[] {
  const before = new Map(was.findings.map((f) => [keyOf(f), f]));
  const after = new Map(now.findings.map((f) => [keyOf(f), f]));
  return [
    ...gradeLine(where, was, now),
    ...sorted([...before.keys(), ...after.keys()]).flatMap((k) =>
      findingChange(where, { was: before.get(k), now: after.get(k) }),
    ),
  ];
}

function unitPresence(
  where: string,
  was?: Unit,
  now?: Unit,
): readonly string[] {
  if (was === undefined)
    return now === undefined
      ? []
      : [
          `${where}: new unit, grade ${String(now.grade)}, ${String(now.findings.length)} finding(s)`,
        ];
  return now === undefined
    ? [`${where}: unit gone`]
    : unitChanges(where, was, now);
}

/** Every difference between what a repository was expected to audit to and what it did. */
export function repoChanges(
  repo: string,
  was: RepoResult,
  now: RepoResult,
): readonly string[] {
  if (was.sha !== now.sha)
    return [
      `${repo}: expected.json is for ${was.sha}, corpus.json pins ${now.sha} — ${REGENERATE}`,
    ];
  const exit =
    was.exit === now.exit
      ? []
      : [`${repo}: exit ${String(was.exit)} → ${String(now.exit)}`];
  const units = sorted([...Object.keys(was.units), ...Object.keys(now.units)]);
  return [
    ...exit,
    ...units.flatMap((k) =>
      unitPresence(`${repo} › ${k}`, at(was.units, k), at(now.units, k)),
    ),
  ];
}

function outcomeChanges(
  expected: Expected,
  o: RepoOutcome,
  dirOf: DirOf,
): readonly string[] {
  if (o.kind === "unfetchable") return [];
  const was = at(expected.repos, o.entry.repo);
  if (was === undefined)
    return [`${o.entry.repo}: no expectation — ${REGENERATE}`];
  return repoChanges(o.entry.repo, was, resultOf(o, dirOf(o.entry)));
}

function staleLines(
  expected: Expected,
  outcomes: readonly RepoOutcome[],
): readonly string[] {
  const listed = new Set(outcomes.map((o) => o.entry.repo));
  return Object.keys(expected.repos)
    .filter((r) => !listed.has(r))
    .map(
      (r) => `${r}: expected.json has it, corpus.json does not — ${REGENERATE}`,
    );
}

function rotLine(skipped: number): readonly string[] {
  if (skipped <= MAX_UNFETCHABLE) return [];
  return [
    `${String(skipped)} repositories could not be fetched (at most ${String(MAX_UNFETCHABLE)} may be): ` +
      "replace them in corpus.json",
  ];
}

/** Compare a run with the expectation: every change is a problem, every unfetchable repository a named skip. */
export function compareCorpus(
  expected: Expected,
  outcomes: readonly RepoOutcome[],
  dirOf: DirOf,
): CorpusVerdict {
  const skipped = outcomes.flatMap((o) =>
    o.kind === "unfetchable"
      ? [`${o.entry.repo}@${o.entry.sha}: ${o.reason}`]
      : [],
  );
  return {
    problems: [
      ...outcomes.flatMap((o) => outcomeChanges(expected, o, dirOf)),
      ...staleLines(expected, outcomes),
      ...rotLine(skipped.length),
    ],
    skipped,
  };
}

/** Carry each `known` label forward onto the same finding of the new unit. */
function withKnown(now: Unit, was?: Unit): Unit {
  const known = new Map(
    (was?.findings ?? []).flatMap((f) =>
      f.known === undefined ? [] : [[keyOf(f), f.known] as const],
    ),
  );
  const label = (f: Finding): Finding => {
    const issue = known.get(keyOf(f));
    return issue === undefined ? f : { ...f, known: issue };
  };
  return { ...now, findings: now.findings.map(label) };
}

function regenerated(
  old: Expected,
  o: RepoOutcome,
  dirOf: DirOf,
): readonly (readonly [string, RepoResult])[] {
  const repo = o.entry.repo;
  const was = at(old.repos, repo);
  if (o.kind === "unfetchable") return was === undefined ? [] : [[repo, was]];
  const now = resultOf(o, dirOf(o.entry));
  const units = Object.fromEntries(
    entries(now.units).map(([k, u]) => [
      k,
      withKnown(u, was === undefined ? undefined : at(was.units, k)),
    ]),
  );
  return [[repo, { ...now, units }]];
}

/**
 * The expectation a run produces (`UPDATE_CORPUS=1`): each audited repository
 * replaced, its `known` labels carried onto the findings that still occur, an
 * unfetchable one kept as it was. A label whose finding is gone is dropped,
 * and so is the ratchet it held.
 */
export function regenerateExpected(
  old: Expected,
  outcomes: readonly RepoOutcome[],
  dirOf: DirOf,
): Expected {
  const repos = sortBy(
    outcomes.flatMap((o) => regenerated(old, o, dirOf)),
    ([r]) => r.toLowerCase(),
  );
  return { repos: Object.fromEntries(repos) };
}

/** Every `known` label in an expectation, one line each. */
export function knownEntries(expected: Expected): readonly string[] {
  return entries(expected.repos).flatMap(([repo, r]) =>
    entries(r.units).flatMap(([unit, u]) =>
      u.findings.flatMap((f) =>
        f.known === undefined
          ? []
          : [`${repo} › ${unit}: ${f.known} ${show(f)}`],
      ),
    ),
  );
}
