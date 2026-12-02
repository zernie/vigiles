// .mjs, not .ts: CI runs these scripts on Node 20, which cannot strip types, like every
// sibling under scripts/. The test beside it (`platform-skips.test.ts`) is TypeScript.
/**
 * The verdict over one platform's vitest JSON report: did this run test what it claims?
 *
 * A platform job (macOS today) cannot run every test — bubblewrap is Linux-only, some linter
 * CLIs are not installed. Those tests SKIP, and a skip reads green. This turns each skip into a
 * claim that must be on a committed list (`test/platform-skips/<platform>.json`), so a skip the
 * list does not name is a failure, and so is an entry that no longer skips (a stale list hides
 * the next real skip behind its name).
 *
 * WHAT IT COVERS: a failed test; a test file that failed to load (it reports no tests at all); a test that never finished (`pending`, `todo` — vitest maps an
 * unfinished `run`/`queued` to `pending`, so `pending` is never read as a skip); an unlisted skip;
 * a stale entry; a run that passed nothing.
 *
 * WHAT IT CANNOT SEE, stated so nobody reads a green as more than it is:
 * - The vitest EXIT CODE. The report's `success` leaves out unhandled errors (vitest 4.1.8
 *   computes it from failed suites and tests only), so the job must also fail on vitest's own
 *   exit. The workflow runs vitest as its own step, without `continue-on-error`.
 * - Tests never registered. A suite that registers ONE placeholder `it.skip(reason)` instead
 *   of its real tests when a tool is missing hides those tests from the report entirely; the
 *   list names the placeholder, not what it stands for.
 */
import { relative } from "node:path";
import { z } from "zod";

export const SkipListSchema = z
  .array(
    z
      .object({
        file: z.string().min(1),
        name: z.string().min(1),
        kind: z.enum(["impossible", "not-installed"]),
        reason: z.string().min(1),
      })
      .strict(),
  )
  .readonly();

/** @typedef {z.infer<typeof SkipListSchema>[number]} SkipEntry */

/**
 * @param {{ testResults: { name: string, status?: string, assertionResults: { fullName: string, status: string }[] }[] }} report
 * @param {readonly SkipEntry[]} expected
 * @param {string} root  the repo root, so report paths compare as repo-relative
 * @returns {{ problems: string[], skipped: SkipEntry[], passed: number }}
 */
export function platformSkipVerdict(report, expected, root) {
  const key = (file, name) => `${file}\u0000${name}`;
  const listed = new Map(expected.map((e) => [key(e.file, e.name), e]));
  const seenSkipped = new Set();
  const seenPassed = new Set();
  const problems = [];
  let passed = 0;

  for (const suite of report.testResults) {
    const file = relative(root, suite.name);
    // A file that fails to import reports NO assertions, only a failed suite.
    if (suite.status === "failed" && suite.assertionResults.length === 0)
      problems.push(`file failed to load: ${file}`);
    for (const t of suite.assertionResults) {
      const id = `${file} :: ${t.fullName}`;
      const k = key(file, t.fullName);
      switch (t.status) {
        case "passed":
          passed += 1;
          if (listed.has(k)) seenPassed.add(k);
          break;
        case "skipped":
          if (listed.has(k)) seenSkipped.add(k);
          else problems.push(`unlisted skip: ${id}`);
          break;
        case "failed":
          problems.push(`failed: ${id}`);
          break;
        default:
          problems.push(`did not finish (${t.status}): ${id}`);
      }
    }
  }

  for (const [k, e] of listed) {
    if (seenPassed.has(k))
      problems.push(`stale entry, it passed here: ${e.file} :: ${e.name}`);
    else if (!seenSkipped.has(k))
      problems.push(`stale entry, not in the report: ${e.file} :: ${e.name}`);
  }
  if (passed === 0) problems.push("no test passed: the run tested nothing");

  return {
    problems,
    skipped: expected.filter((e) => seenSkipped.has(key(e.file, e.name))),
    passed,
  };
}
