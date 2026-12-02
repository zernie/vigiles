import { describe, it, expect } from "vitest";
import { platformSkipVerdict, SkipListSchema } from "./platform-skips.mjs";

/**
 * Tests for `scripts/lib/platform-skips.mjs` — the verdict over a platform job's vitest report.
 * Every failure mode has both halves: it fires on the planted defect AND stays silent on the
 * legitimate input next door, because a gate whose success is silence cannot be told from dead.
 */

const root = "/repo";
const entry = {
  file: "src/sandbox.test.ts",
  name: "bubblewrap confines writes",
  kind: "impossible" as const,
  reason: "bubblewrap is Linux-only",
};

function report(
  ...suites: { file: string; status?: string; tests: [string, string][] }[]
) {
  return {
    testResults: suites.map((s) => ({
      name: `${root}/${s.file}`,
      status: s.status ?? "passed",
      assertionResults: s.tests.map(([fullName, status]) => ({
        fullName,
        status,
      })),
    })),
  };
}

const passing = {
  file: "src/a.test.ts",
  tests: [["works", "passed"]] as [string, string][],
};
const listedSkip = {
  file: entry.file,
  tests: [[entry.name, "skipped"]] as [string, string][],
};

describe("platformSkipVerdict", () => {
  it("is silent on a run whose only skip is listed", () => {
    // Guards: the legitimate case stays green, so every red below means something.
    const v = platformSkipVerdict(report(passing, listedSkip), [entry], root);
    expect(v.problems).toEqual([]);
    expect(v.skipped).toEqual([entry]);
  });

  it("fires on a skip the list does not name", () => {
    // Guards: an unlisted skip is red, never a silent green.
    const v = platformSkipVerdict(report(passing, listedSkip), [], root);
    expect(v.problems).toEqual([expect.stringContaining("unlisted skip")]);
  });

  it("fires on a failed test", () => {
    // Guards: a failure is red even when every skip is listed.
    const v = platformSkipVerdict(
      report(
        passing,
        { file: "src/c.test.ts", tests: [["breaks", "failed"]] },
        listedSkip,
      ),
      [entry],
      root,
    );
    expect(v.problems).toEqual([
      expect.stringContaining("failed: src/c.test.ts :: breaks"),
    ]);
  });

  it("fires on a file that failed to load, and not on an empty file that loaded", () => {
    // Guards: an import error reports no assertions, only a failed suite.
    const broken = platformSkipVerdict(
      report(passing, listedSkip, {
        file: "src/b.test.ts",
        status: "failed",
        tests: [],
      }),
      [entry],
      root,
    );
    expect(broken.problems).toEqual([
      expect.stringContaining("failed to load: src/b.test.ts"),
    ]);
    const fine = platformSkipVerdict(
      report(passing, listedSkip, {
        file: "src/b.test.ts",
        status: "passed",
        tests: [],
      }),
      [entry],
      root,
    );
    expect(fine.problems).toEqual([]);
  });

  it("reads pending and todo as not finished, never as a skip", () => {
    // Guards: vitest maps an unfinished run/queued test to `pending`; a crash must not satisfy a listed skip.
    for (const status of ["pending", "todo"]) {
      const v = platformSkipVerdict(
        report(passing, { file: entry.file, tests: [[entry.name, status]] }),
        [entry],
        root,
      );
      expect(v.problems).toContainEqual(
        expect.stringContaining(`did not finish (${status})`),
      );
      expect(v.problems).toContainEqual(
        expect.stringContaining("stale entry, not in the report"),
      );
    }
  });

  it("fires on a listed entry that now passes", () => {
    // Guards: a stale list hides the next real skip behind its name.
    const v = platformSkipVerdict(
      report(passing, { file: entry.file, tests: [[entry.name, "passed"]] }),
      [entry],
      root,
    );
    expect(v.problems).toEqual([
      expect.stringContaining("stale entry, it passed here"),
    ]);
  });

  it("fires on a listed entry missing from the report", () => {
    // Guards: a renamed or deleted test cannot leave its entry behind.
    const v = platformSkipVerdict(report(passing), [entry], root);
    expect(v.problems).toEqual([
      expect.stringContaining("stale entry, not in the report"),
    ]);
  });

  it("fires when nothing passed, and stays silent when one test did", () => {
    // Guards: a run of only skips tested nothing.
    expect(
      platformSkipVerdict(report(listedSkip), [entry], root).problems,
    ).toEqual([expect.stringContaining("no test passed")]);
    expect(platformSkipVerdict(report(passing), [], root).problems).toEqual([]);
  });
});

describe("SkipListSchema", () => {
  it("accepts a well-formed entry and refuses an unknown kind or an extra key", () => {
    // Guards: the list is data with a schema, so a typo is refused, not silently ignored.
    expect(SkipListSchema.safeParse([entry]).success).toBe(true);
    expect(
      SkipListSchema.safeParse([{ ...entry, kind: "flaky" }]).success,
    ).toBe(false);
    expect(SkipListSchema.safeParse([{ ...entry, extra: 1 }]).success).toBe(
      false,
    );
    expect(SkipListSchema.safeParse([{ ...entry, reason: "" }]).success).toBe(
      false,
    );
  });
});
