/**
 * The exit-code contract a CLI run ends with: the table in docs/cli.md#exit-codes.
 */
import { describe, expect, test } from "vitest";

import { EXIT, exitCodeFor } from "./exit-code.js";

describe("exitCodeFor", () => {
  test("maps each reason to its documented code", () => {
    // Guards: the documented contract — 0 clean, 1 a problem found, 2 a lint error, cannot run, or a hook deny.
    expect(
      Object.fromEntries(
        Object.values(EXIT).map((reason) => [reason, exitCodeFor(reason)]),
      ),
    ).toEqual({
      ok: 0,
      "problem-found": 1,
      "lint-error": 2,
      "cannot-run": 2,
      "hook-deny": 2,
    });
  });
});
