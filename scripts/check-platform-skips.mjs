#!/usr/bin/env node
// .mjs, not .ts: Node 22.12, the supported floor, strips types only behind a flag, like every sibling here.
/**
 * check-platform-skips.mjs — the gate a platform CI job (macOS) runs after vitest or `vigiles test --json`:
 *
 *   node scripts/check-platform-skips.mjs --report <vitest-json | vigiles-test-json> --expected <skip-list.json>
 *
 * Exits 1 when the run tested less than it claims (an unlisted skip, a stale list entry, a
 * failure, a file that failed to load, nothing passed) or when either file is missing or
 * malformed. The verdict itself is the pure `platformSkipVerdict` in lib/platform-skips.mjs;
 * this file only reads, prints, and sets the exit code. It does NOT replace vitest's own exit
 * code (the report leaves out unhandled errors) — the job fails on that separately.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  platformSkipVerdict,
  reportOf,
  SkipListSchema,
} from "./lib/platform-skips.mjs";

const { values } = parseArgs({
  options: { report: { type: "string" }, expected: { type: "string" } },
});
if (!values.report || !values.expected) {
  console.error(
    "usage: check-platform-skips.mjs --report <vitest-json | vigiles-test-json> --expected <skip-list.json>",
  );
  process.exit(1);
}

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    console.error(
      `✗ cannot read the ${what} at ${path}: ${e instanceof Error ? e.message : String(e)}`,
    );
    process.exit(1);
  }
}

const root = join(import.meta.dirname, "..");
const report = reportOf(readJson(values.report, "report"), root);
const parsed = SkipListSchema.safeParse(readJson(values.expected, "skip list"));
if (!parsed.success) {
  console.error(
    `✗ ${values.expected} is not a valid skip list:\n${parsed.error.message}`,
  );
  process.exit(1);
}

const { problems, skipped, notYet, passed } = platformSkipVerdict(
  report,
  parsed.data,
  root,
);

console.log(
  `${String(passed)} passed, ${String(skipped.length)} expected skip(s) from ${values.expected}:`,
);
for (const e of skipped)
  console.log(`  ⊘ [${e.kind}] ${e.file} :: ${e.name} — ${e.reason}`);
if (notYet.length > 0)
  console.log(
    `${String(notYet.length)} harness gap(s) declared in the tests with notYet:`,
  );
for (const g of notYet) console.log(`  ⊘ [not-yet] ${g.file} :: ${g.name}`);
if (problems.length > 0) {
  console.log(`\n✗ ${String(problems.length)} problem(s):`);
  for (const p of problems) console.log(`  ${p}`);
  process.exit(1);
}
console.log("\n✓ every skip is listed and every listed skip happened");
