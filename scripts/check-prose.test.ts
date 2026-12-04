/**
 * The prose ratchet's verdict: a file may only lose Vale errors, a new file has
 * none, and a gain must be written back to the baseline.
 */
import { describe, expect, it } from "vitest";
import { nextBaseline, proseVerdict } from "./check-prose.ts";

describe("proseVerdict", () => {
  it("passes when every file matches its baseline", () => {
    // Guards: a clean tree reads as clean.
    expect(proseVerdict({ "docs/a.md": 3 }, { "docs/a.md": 3 })).toEqual({
      grew: [],
      shrank: [],
    });
  });

  it("fails a file that gained an error", () => {
    // Guards: grandfathered prose cannot get worse.
    const v = proseVerdict({ "docs/a.md": 3 }, { "docs/a.md": 4 });
    expect(v.grew).toEqual([{ file: "docs/a.md", allowed: 3, now: 4 }]);
  });

  it("fails a file missing from the baseline that has any error", () => {
    // Guards: new pages and the clean README must stay at zero.
    const v = proseVerdict({}, { "docs/new.md": 1 });
    expect(v.grew).toEqual([{ file: "docs/new.md", allowed: 0, now: 1 }]);
  });

  it("flags a gain that was not written back", () => {
    // Guards: a fixed file cannot silently regain errors up to its old count.
    const v = proseVerdict(
      { "docs/a.md": 3, "docs/gone.md": 2 },
      { "docs/a.md": 1 },
    );
    expect(v.shrank).toEqual([
      { file: "docs/a.md", allowed: 3, now: 1 },
      { file: "docs/gone.md", allowed: 2, now: 0 },
    ]);
    expect(v.grew).toEqual([]);
  });
});

describe("nextBaseline", () => {
  it("keeps only files that still have errors, sorted", () => {
    // Guards: a clean file leaves the baseline, so it is held at zero from then on.
    expect(
      nextBaseline({ "docs/b.md": 2, "README.md": 0, "docs/a.md": 1 }),
    ).toEqual({
      "docs/a.md": 1,
      "docs/b.md": 2,
    });
  });
});
