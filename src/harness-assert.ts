/**
 * testbud — runner-agnostic helpers for harness tests / evals.
 *
 * `runHarnessTest` and `runEval` are plain async functions that return data, so
 * they already work inside any runner (node:test, vitest, jest, mocha). These
 * helpers remove the last bit of boilerplate without coupling to a runner:
 *
 *   - `skip` — end a `*.harness.*` / `*.eval.*` script as a loud SKIPPED.
 *   Every assertion about a run is a check (src/check.ts):
 *   `assertChecks(r, [check.tool("Bash"), check.delivered()])`. The flat
 *   `assertToolUsed`-style forms, the boolean predicates and the last throwing
 *   assertions (`assertDelivered`, `assertEgressOnly`, `assertNoWrite`,
 *   `assertWroteOnly`) became `check.*` members in v50.
 *   - `testbudMatchers` — register with `expect.extend(testbudMatchers)` for
 *     `expect(...).toHaveCreated(...)` sugar. The signature is identical for
 *     vitest and jest, so the same object supports both.
 */
import type { HarnessTestResult } from "./harness-test.js";
import type { EvalReport } from "./core/eval-report.js";
import type { HookRunResult } from "./run-hook.js";
import { CannotTellError, evalChecks, type Check } from "./check.js";

function fail(message: string): never {
  throw new Error(message);
}

/**
 * Mark the current `*.harness.*` / `*.eval.*` SCRIPT as SKIPPED and exit, so
 * `testbud test` / `testbud eval` report a loud `⊘ SKIPPED` instead of a silent
 * `✓` — e.g. the deterministic tier when the `claude` CLI isn't installed. A skip
 * never fails the run. Exit 77 is the runner's `SKIP_EXIT_CODE` (run-scripts.ts).
 *
 * For standalone CLI-fallback scripts only — inside a runner (vitest / jest /
 * node:test) use that runner's own skip, not a process exit.
 *
 * @public
 */
/* v8 ignore start -- process.exit can't be exercised in-process (tested via a child in cli.test.ts / run-scripts.test.ts) */
export function skip(reason?: string): never {
  console.log(`SKIPPED${reason ? `: ${reason}` : ""}`);
  process.exit(77);
}
/* v8 ignore stop */

// --- jest / vitest matchers (expect.extend) --------------------------------

/**
 * What each matcher in {@link testbudMatchers} returns: the `{ pass, message }`
 * pair `expect.extend` reads.
 *
 * @public
 */
export interface MatcherOutput {
  /** Whether the assertion held. */
  pass: boolean;
  /** The failure text the runner prints, built only when it is shown. */
  message: () => string;
}

/** Whether a hook run blocked, or a throw when it decided nothing either way. */
function decidedBlock(r: HookRunResult): boolean {
  switch (r.verdict) {
    case "blocked":
      return true;
    case "allowed":
      return false;
    case "timed-out":
    case "inconclusive":
      throw new CannotTellError([
        {
          verdict: "unknown",
          message: `the hook run is ${r.verdict}, so it neither blocked nor allowed (exit ${String(r.exitCode)})`,
          harness: "runHook",
          why: `the hook run is ${r.verdict}`,
        },
      ]);
  }
}

/**
 * Custom matchers compatible with both vitest and jest. Register once:
 *
 *   import { expect } from "vitest"; // or "@jest/globals"
 *   import { testbudMatchers } from "testbud";
 *   expect.extend(testbudMatchers);
 *
 *   expect(result).toHaveCreated("RESULT");
 *   expect(report).toBeatBaseline("vanilla", "gated", "caught");
 *
 * @public
 */
export const testbudMatchers = {
  /** Assert a harness-test run left a file at `path` in its world, e.g. the artifact a skill should produce. */
  toHaveCreated(received: HarnessTestResult, path: string): MatcherOutput {
    const pass = received.file(path) !== null;
    return {
      pass,
      message: () => `expected the run ${pass ? "not " : ""}to create ${path}`,
    };
  },
  /**
   * Assert a `runHook` result blocked the event, the one-line check for a gate
   * hook. A run that decided nothing (timed out, or inconclusive) throws
   * {@link CannotTellError}, so neither `.toBlock()` nor `.not.toBlock()` is green.
   */
  toBlock(received: HookRunResult): MatcherOutput {
    const pass = decidedBlock(received);
    return {
      pass,
      message: () =>
        `expected the hook ${pass ? "not " : ""}to block (exit ${String(received.exitCode)}, decision ${String(received.decision)})`,
    };
  },
  /** Assert an eval arm beat the baseline arm on one metric by more than `by`, the A/B verdict of `runEval`. */
  // eslint-disable-next-line max-params -- jest/vitest matchers take positional args
  toBeatBaseline(
    received: EvalReport,
    baseline: string,
    arm: string,
    metric: string,
    by = 0,
  ): MatcherOutput {
    const a = received.arms[arm]?.metrics[metric];
    const b = received.arms[baseline]?.metrics[metric];
    if (a === undefined || b === undefined) {
      fail(`no data to compare ${arm} vs ${baseline} on ${metric}`);
    }
    const delta = a - b;
    const pass = delta > by;
    return {
      pass,
      message: () =>
        `expected ${arm} ${pass ? "not " : ""}to beat ${baseline} on ${metric} by > ${String(by)} (got ${delta.toFixed(3)})`,
    };
  },
  // The check-vocabulary veneer (Phase 1): ONE matcher works for EVERY check,
  // carrying the check's own failure message. `expect(r).toPass(tool("Bash"))`.
  // A check that cannot tell THROWS: a thrown matcher fails the assertion
  // whatever `.not` says, so "cannot tell" never reads as green.
  /** Assert one check passes on the value, failing with the check's own message; a check that cannot tell throws. */
  toPass<T>(received: T, check: Check<T>): MatcherOutput {
    const r = check.eval(received);
    if (r.verdict === "unknown") throw new CannotTellError([r]);
    return { pass: r.verdict === "pass", message: () => r.message };
  },
  /** Assert every check in a list passes, listing each failed one; any check that cannot tell throws. */
  toPassAll<T>(received: T, checks: readonly Check<T>[]): MatcherOutput {
    const results = evalChecks(received, checks);
    const unknown = results.filter((x) => x.verdict === "unknown");
    if (unknown.length > 0) throw new CannotTellError(unknown);
    const failed = results.filter((x) => x.verdict === "fail");
    return {
      pass: failed.length === 0,
      message: () =>
        failed.length === 0
          ? "all checks passed"
          : failed.map((f) => `  ✗ ${f.message}`).join("\n"),
    };
  },
};
