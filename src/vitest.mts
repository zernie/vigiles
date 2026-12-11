// 🔴 PUBLIC ENTRY POINT `testbud/vitest` — every export here is a promise to users. The default for a
// symbol is INTERNAL. It is exported only if (a) a NAMED external consumer uses it, or (b) it is
// a deliberate extension point listed in STABILITY.md (the adapter kit is the example). "Might
// be useful" is neither. Review point: the diff of `api-surface/testbud-vitest.api.md`, which
// `npm run api:check` fails on.
/* eslint-disable max-params, @typescript-eslint/no-explicit-any --
   The matcher signatures mirror the runtime testbudMatchers (positional args),
   and `Matchers<T = any>` must match @vitest/expect's generic default to merge. */
/**
 * testbud — vitest integration (opt-in). ESM, because vitest is ESM-only.
 *
 * Importing this entry registers the testbud matchers AND augments vitest's
 * types so `toHaveCreated` / `toBeatBaseline` type-check.
 *
 *   // vitest.config.ts →  test: { setupFiles: ["testbud/vitest"] }
 *   // …or at the top of a test file:
 *   import "testbud/vitest";
 *
 *   expect(result).toHaveCreated("DONE");
 *   expect(report).toBeatBaseline("vanilla", "gated", "caught");
 *
 * vitest is an optional peer dependency — only vitest users load this entry.
 */
import { expect } from "vitest";
import { testbudMatchers } from "./harness-assert.js";
import type { Check } from "./check.js";

expect.extend(testbudMatchers);

declare module "@vitest/expect" {
  interface Matchers<T = any> {
    toHaveCreated(path: string): T;
    toBlock(): T;
    toBeatBaseline(
      baseline: string,
      arm: string,
      metric: string,
      by?: number,
    ): T;
    toPass(check: Check<any>): T;
    toPassAll(checks: readonly Check<any>[]): T;
  }
}
