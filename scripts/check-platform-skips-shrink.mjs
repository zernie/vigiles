#!/usr/bin/env node
// .mjs, not .ts: Node 22.12, the supported floor, strips types only behind a flag, like every sibling here.
/**
 * `test/platform-skips/*.json` may only shrink, unless a commit of the change
 * declares why it grows (`Platform-Skips-Grow: <reason>` trailer) — checked
 * against the base branch's copies, because a list cannot vouch for itself (see
 * `scripts/lib/platform-skips-shrink.mjs`).
 *
 * Base: `GITHUB_BASE_REF` in CI (the `check` job checks out full history),
 * `origin/main` locally; the comparison point is the merge-base with HEAD.
 * A missing git or base ref fails rather than passes.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  GROW_TRAILER,
  newSkipEntries,
  shrinkProblems,
} from "./lib/platform-skips-shrink.mjs";
import { growthReasons } from "./lib/suppressions-shrink.mjs";

const DIR = "test/platform-skips";
const git = (...args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

// Only the identity is read: an older base list with other fields still counts.
const ListedSchema = z.array(
  z.object({ file: z.string(), name: z.string() }).loose(),
);

/** @param {string} text @param {string} where */
function parseList(text, where) {
  const parsed = ListedSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    console.error(
      `✗ platform-skips-shrink: ${where} is not a skip list:\n${parsed.error.message}`,
    );
    process.exit(1);
  }
  return parsed.data;
}

const ref = process.env.GITHUB_BASE_REF
  ? `origin/${process.env.GITHUB_BASE_REF}`
  : "origin/main";

let mergeBase;
try {
  mergeBase = git("merge-base", "HEAD", ref);
} catch (error) {
  console.error(
    `✗ platform-skips-shrink: cannot find the merge-base of HEAD and ${ref} (${String(error).split("\n")[0]}). ` +
      `Fetch the base branch (CI: actions/checkout with fetch-depth: 0).`,
  );
  process.exit(1);
}

const listsAt = (names, read) =>
  Object.fromEntries(
    names.map((n) => {
      const path = `${DIR}/${n}`;
      return [path, parseList(read(path), path)];
    }),
  );

const head = listsAt(
  readdirSync(DIR).filter((n) => n.endsWith(".json")),
  (path) => readFileSync(path, "utf8"),
);
const baseNames = git("ls-tree", "--name-only", `${mergeBase}:${DIR}`)
  .split("\n")
  .filter((n) => n.endsWith(".json"));
const base = listsAt(baseNames, (path) =>
  git("show", `${mergeBase}:${join(path)}`),
);
const at = `${ref} (${mergeBase.slice(0, 7)})`;

const added = newSkipEntries(base, head);
const reasons = growthReasons(
  git(
    "log",
    `--format=%(trailers:key=${GROW_TRAILER},valueonly)`,
    `${mergeBase}..HEAD`,
  ),
);
const problems = shrinkProblems(added, reasons);

if (added.length === 0) {
  console.log(`✓ platform-skips-shrink: ${DIR}/*.json only shrank against ${at}`);
  process.exit(0);
}
if (problems.length === 0) {
  console.log(
    `✓ platform-skips-shrink: ${String(added.length)} new skip(s) against ${at}, declared:`,
  );
  for (const r of reasons) console.log(`  ${GROW_TRAILER}: ${r}`);
  for (const e of added) console.log(`  + ${e.list}: ${e.file} :: ${e.name}`);
  process.exit(0);
}
console.error(
  `✗ platform-skips-shrink: ${String(added.length)} new skip(s) against ${at}:`,
);
for (const l of problems) console.error(l);
process.exit(1);
