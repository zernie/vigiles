// 🔴 PUBLIC ENTRY POINT `testbud/jest` — every export here is a promise to users. The default for a
// symbol is INTERNAL. It is exported only if (a) a NAMED external consumer uses it, or (b) it is
// a deliberate extension point listed in STABILITY.md (the adapter kit is the example). "Might
// be useful" is neither. Review point: the diff of `api-surface/testbud-jest.api.md`, which
// `npm run api:check` fails on.
/* eslint-disable max-params, @typescript-eslint/no-explicit-any --
   The matcher signatures mirror the runtime testbudMatchers (positional args);
   `Check<any>` matches the runtime generic for the type-only augmentation. */
/**
 * testbud — jest integration (opt-in).
 *
 * Importing this entry registers the testbud matchers AND augments jest's types
 * so `toHaveCreated` / `toBeatBaseline` type-check.
 *
 *   // jest.config.js →  setupFilesAfterEnv: ["testbud/jest"]
 *   // …or at the top of a test file:
 *   import "testbud/jest";
 *
 *   expect(result).toHaveCreated("DONE");
 *   expect(report).toBeatBaseline("vanilla", "gated", "caught");
 *
 * jest is an optional peer dependency — only jest users load this entry.
 */
import { expect } from "@jest/globals";
import { testbudMatchers } from "./harness-assert.js";
import type { Check } from "./check.js";

expect.extend(testbudMatchers);

declare module "@jest/expect" {
  interface Matchers<R> {
    toHaveCreated(path: string): R;
    toBlock(): R;
    toBeatBaseline(
      baseline: string,
      arm: string,
      metric: string,
      by?: number,
    ): R;
    toPass(check: Check<any>): R;
    toPassAll(checks: readonly Check<any>[]): R;
  }
}
