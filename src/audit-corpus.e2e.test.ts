/**
 * The audit corpus run (#1126): `vigiles audit --json` over every repository
 * in `test/audit-corpus/corpus.json`, compared with
 * `test/audit-corpus/expected.json` (src/audit-corpus.ts reduces a report,
 * src/audit-corpus-compare.ts compares).
 *
 * Runs only when `VIGILES_AUDIT_CORPUS` names a directory to keep the clones
 * in (`<owner>__<repo>`). A clone that is missing or at another commit is
 * fetched at its pinned SHA, which needs the network; one that cannot be
 * fetched is a named skip, and more than MAX_UNFETCHABLE of them fail the
 * run. Without the variable the test reports NOT RUN and is skipped, so the
 * ordinary sweep never touches the network.
 *
 * `UPDATE_CORPUS=1` rewrites expected.json from this run instead of comparing
 * (the regenerated file is the reviewed diff, like the scan goldens), keeping
 * each `known` label whose finding still occurs. Needs the built CLI.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";

import {
  AuditOutputSchema,
  CorpusSchema,
  ExpectedSchema,
  type CorpusEntry,
  type RepoOutcome,
} from "./audit-corpus.js";
import {
  compareCorpus,
  knownEntries,
  regenerateExpected,
} from "./audit-corpus-compare.js";
import { REPO_ROOT } from "./core/test-utils.js";

const CORPUS_DIR = process.env.VIGILES_AUDIT_CORPUS;
const UPDATE = process.env.UPDATE_CORPUS === "1";
const DATA = join(REPO_ROOT, "test", "audit-corpus");
const EXPECTED = join(DATA, "expected.json");
const CLI = join(REPO_ROOT, "dist", "cli.js");
const MAX_BUFFER = 512 * 1024 * 1024;
/** One git step or one audit; a hung fetch then becomes a named skip, not a hung job. */
const STEP_TIMEOUT = 180_000;
const NOT_RUN =
  "⊘ NOT RUN: audit corpus (#1126) — set VIGILES_AUDIT_CORPUS=<dir> to fetch and audit the pinned repositories";
const TITLE = UPDATE
  ? "regenerates expected.json"
  : "audits every repository as expected.json says";

interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run a command to completion; a non-zero exit is a result, not a rejection. Git keeps the real HOME's config. */
function run(cmd: string, args: readonly string[]): Promise<Ran> {
  const env = {
    ...process.env,
    HOME: process.env.VIGILES_REAL_HOME ?? process.env.HOME,
    GIT_TERMINAL_PROMPT: "0",
  };
  const options = {
    env,
    maxBuffer: MAX_BUFFER,
    timeout: STEP_TIMEOUT,
    encoding: "utf8",
  } as const;
  return new Promise((done) => {
    execFile(cmd, args, options, (error, stdout, stderr) => {
      const code =
        typeof error?.code === "number" ? error.code : Number(error !== null);
      done({ code, stdout, stderr });
    });
  });
}

const read = <A>(schema: Schema.Codec<A>, path: string): A =>
  Schema.decodeUnknownSync(schema)(JSON.parse(readFileSync(path, "utf8")));

const cloneDir = (root: string, e: CorpusEntry): string =>
  join(root, e.repo.replace("/", "__"));

const lastLine = (s: string): string => s.trim().split("\n").at(-1) ?? "";

/** Fetch one repository at its SHA unless the clone is already there: the failure, or null. */
async function ensureClone(
  dir: string,
  e: CorpusEntry,
): Promise<string | null> {
  const head = await run("git", ["-C", dir, "rev-parse", "HEAD"]);
  if (head.code === 0 && head.stdout.trim() === e.sha) return null;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const steps = [
    ["init", "-q"],
    ["remote", "add", "origin", `https://github.com/${e.repo}.git`],
    ["fetch", "-q", "--depth", "1", "origin", e.sha],
    ["checkout", "-q", "FETCH_HEAD"],
  ];
  for (const step of steps) {
    const r = await run("git", ["-C", dir, ...step]);
    if (r.code !== 0) return `git ${step.join(" ")}: ${lastLine(r.stderr)}`;
  }
  return null;
}

async function outcomeOf(root: string, e: CorpusEntry): Promise<RepoOutcome> {
  const dir = cloneDir(root, e);
  const failed = await ensureClone(dir, e);
  if (failed !== null) return { kind: "unfetchable", entry: e, reason: failed };
  const harness = e.harness === undefined ? [] : [`--harness=${e.harness}`];
  const flags = ["--json", "--no-interactive", "--no-html", "--no-open"];
  const r = await run(process.execPath, [
    CLI,
    "audit",
    ...flags,
    ...harness,
    dir,
  ]);
  if (r.stdout.trim() === "") {
    const why = `exit ${String(r.code)}: ${lastLine(r.stderr)}`;
    throw new Error(`${e.repo}: audit printed no JSON (${why})`);
  }
  const output = Schema.decodeUnknownSync(AuditOutputSchema)(
    JSON.parse(r.stdout),
  );
  return { kind: "audited", entry: e, exit: r.code, output };
}

function report(head: string, lines: readonly string[]): void {
  const body = lines.map((l) => `  ${l}\n`).join("");
  if (lines.length > 0) process.stderr.write(`${head}\n${body}`);
}

async function runCorpus(root: string): Promise<void> {
  const dirOf = (e: CorpusEntry): string => cloneDir(root, e);
  const corpus = read(CorpusSchema, join(DATA, "corpus.json"));
  const expected = read(ExpectedSchema, EXPECTED);
  const outcomes = await Effect.runPromise(
    Effect.forEach(corpus, (e) => Effect.promise(() => outcomeOf(root, e)), {
      concurrency: Math.max(2, availableParallelism()),
    }),
  );
  const verdict = compareCorpus(expected, outcomes, dirOf);
  const skips = String(verdict.skipped.length);
  report(
    `⊘ SKIPPED ${skips} corpus repositories that could not be fetched:`,
    verdict.skipped,
  );
  if (UPDATE) {
    const next = regenerateExpected(expected, outcomes, dirOf);
    writeFileSync(EXPECTED, `${JSON.stringify(next, null, 2)}\n`);
    report("known false positives still expected:", knownEntries(next));
  }
  const problems = UPDATE ? [] : verdict.problems;
  expect(
    problems,
    `the audit corpus moved (${String(problems.length)} change(s)); if every change is intended, ` +
      "regenerate with UPDATE_CORPUS=1 and review the diff of test/audit-corpus/expected.json",
  ).toEqual([]);
}

// A loud skip, never a silent pass: the reporter and stderr both say why nothing ran.
if (CORPUS_DIR === undefined)
  process.stderr.write(`⚠ src/audit-corpus.e2e.test.ts: ${NOT_RUN}\n`);
it(
  CORPUS_DIR === undefined ? NOT_RUN : TITLE,
  async (ctx) => {
    if (CORPUS_DIR === undefined) ctx.skip(NOT_RUN);
    else await runCorpus(resolve(CORPUS_DIR));
  },
  8 * 60_000,
);
