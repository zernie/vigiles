/**
 * The ONE place this repository binds its harness registry to its tests
 * (vigiles#991). A harness-facing test writes
 *
 *     suite("what it checks", { "<harness>": body, "<other>": body });
 *
 * or, when every cell is the same body, `sharedSuite("what it checks", body)`,
 * and the compiler demands a cell for every adapter in `ADAPTERS`, so adding an
 * adapter turns every such suite red until it is covered or marked
 * `notYet("#<issue>")`. "Every harness" means `ADAPTERS`; a prototype adapter
 * that is not registered there is not in a suite.
 *
 * `local/harness-scope` refuses the other ways a test reaches one harness
 * (`defaultAdapter`, `ADAPTERS[0]`, `ADAPTERS.find`, a concrete adapter import)
 * everywhere but here and the adapter's own directory.
 */
import { describe, expect, it } from "vitest";

import { ADAPTERS } from "../adapter-registry.js";
import {
  bindHarnessSuite,
  bindSharedSuite,
  type IssueRef,
  type TestRegistrar,
} from "../harness-suite.js";

export { notYet } from "../harness-suite.js";

declare module "vitest" {
  interface TaskMeta {
    /**
     * Set on a `notYet` cell's skipped test: the issue tracking the gap. The
     * JSON reporter writes it beside the test, and the macOS job's skip check
     * (`scripts/lib/platform-skips.mjs`) accepts the skip on it, so a declared
     * harness gap needs no second entry in `test/platform-skips/`.
     */
    notYet?: IssueRef;
  }
}

/** vitest, as the suite's framework port. */
export const vitestRegistrar: TestRegistrar = {
  describe: (title, body) => {
    describe(title, body);
  },
  // Skipped by option rather than `it.skip`, with a body that states the gap,
  // so lifting the skip without covering the harness fails.
  skip: (title, issue) => {
    it(title, { skip: true, meta: { notYet: issue } }, () => {
      expect.fail(`${title}: this harness is not covered yet`);
    });
  },
};

/** `suite(title, cells)`: one describe per registered adapter. */
export const suite = bindHarnessSuite(vitestRegistrar, ADAPTERS);

/** `sharedSuite(title, body)`: the same body as every registered adapter's cell. */
export const sharedSuite = bindSharedSuite(vitestRegistrar, ADAPTERS);
