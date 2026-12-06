/**
 * Tests for `harnesses.test-support.ts`, the binding of the harness suite to
 * vitest: what a `notYet` cell's skipped test hands to a reporter.
 */
import { describe, expect, it } from "vitest";

import { vitestRegistrar } from "./harnesses.test-support.js";

const TITLE = "fixture: a notYet skip, never run — #1031";

describe("vitestRegistrar.skip", () => {
  vitestRegistrar.skip(TITLE, "#1031");

  it("registers a skipped test that carries its issue as meta.notYet", ({
    task,
  }) => {
    const skipped = task.suite?.tasks.find((t) => t.name === TITLE);
    // Guards: the macOS skip check reads meta.notYet from the JSON report; without it every notYet cell is an unlisted skip there (#1031).
    expect(skipped?.mode).toBe("skip");
    expect(skipped?.meta.notYet).toBe("#1031");
  });
});
