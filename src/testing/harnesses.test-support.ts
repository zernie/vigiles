/**
 * The ONE place this repository binds its harness registry to its tests
 * (vigiles#991). A harness-facing test writes
 *
 *     suite("what it checks", { "<harness>": body, "<other>": body });
 *
 * or, when every cell is the same body, `sharedSuite("what it checks", body)`,
 * and the compiler demands a cell for every adapter in `ADAPTERS`, so adding an
 * adapter turns every such suite red until it is covered or marked
 * `notYet("#<issue>", gap)`. "Every harness" means `ADAPTERS`; a prototype adapter
 * that is not registered there is not in a suite.
 *
 * `local/harness-scope` refuses the other ways a test reaches one harness
 * (`defaultAdapter`, `ADAPTERS[0]`, `ADAPTERS.find`, a concrete adapter import)
 * everywhere but here and the adapter's own directory.
 */
import { describe, it } from "vitest";

import { ADAPTERS } from "../adapter-registry.js";
import {
  bindHarnessSuite,
  bindSharedSuite,
  type TestRegistrar,
} from "../harness-suite.js";

export { notYet } from "../harness-suite.js";

/** vitest, as the suite's framework port. */
export const vitestRegistrar: TestRegistrar = {
  describe: (title, body) => {
    describe(title, body);
  },
  // A notYet cell's expected-failure test. The suite decides pass or fail
  // (`provesGap` in harness-suite.ts), so every runner bound here behaves alike.
  // Generous timeout: a body whose gap closed may go on to drive a real binary.
  test: (title, body) => {
    it(title, body, 300_000);
  },
};

/** `suite(title, cells)`: one describe per registered adapter. */
export const suite = bindHarnessSuite(vitestRegistrar, ADAPTERS);

/** `sharedSuite(title, body)`: the same body as every registered adapter's cell. */
export const sharedSuite = bindSharedSuite(vitestRegistrar, ADAPTERS);
