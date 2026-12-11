import { describe, it, expect } from "vitest";
import {
  platformSkipVerdict,
  reportOf,
  SkipListSchema,
} from "./platform-skips.mjs";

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
  ...suites: {
    file: string;
    status?: string;
    tests: [string, string, Record<string, unknown>?][];
  }[]
) {
  return {
    testResults: suites.map((s) => ({
      name: `${root}/${s.file}`,
      status: s.status ?? "passed",
      assertionResults: s.tests.map(([fullName, status, meta]) => ({
        fullName,
        status,
        meta: meta ?? {},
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

  it("accepts a skip a notYet cell declared in the test code, and returns it", () => {
    const gap = {
      file: "src/harness-test.test.ts",
      tests: [
        ["run codex: not yet — #1014", "skipped", { notYet: "#1014" }],
      ] as [string, string, Record<string, unknown>][],
    };
    // Guards: a declared harness gap needing a second, hand-kept entry in the platform list (#1031).
    const v = platformSkipVerdict(report(passing, gap), [], root);
    expect(v.problems).toEqual([]);
    expect(v.notYet).toEqual([
      {
        file: gap.file,
        name: "run codex: not yet — #1014",
        issue: "#1014",
      },
    ]);
  });

  it("fires on a skip whose notYet is not an issue reference", () => {
    const vague = {
      file: "src/a.test.ts",
      tests: [["later", "skipped", { notYet: "soon" }]] as [
        string,
        string,
        Record<string, unknown>,
      ][],
    };
    // Guards: any meta string passing for a declared gap.
    const v = platformSkipVerdict(report(passing, vague), [], root);
    expect(v.problems).toEqual([expect.stringContaining("unlisted skip")]);
    expect(v.notYet).toEqual([]);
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

describe("reportOf: a testbud test --json document", () => {
  const run = (...files: [string, string][]) => ({
    schemaVersion: 1,
    kind: "test",
    files: files.map(([file, outcome]) => ({
      file,
      outcome,
      exitCode: 0,
      checks: 1,
    })),
  });
  const listed = (file: string, name: string) => ({
    file,
    name,
    kind: "known-defect" as const,
    reason: "verifies nothing on every OS",
  });
  const verdict = (doc: unknown, expected: ReturnType<typeof listed>[] = []) =>
    platformSkipVerdict(
      reportOf(doc, root) as Parameters<typeof platformSkipVerdict>[0],
      expected,
      root,
    );

  it("passes a vitest report through unchanged", () => {
    const vitest = report(passing);
    // Guards: the unit job's report is read as before.
    expect(reportOf(vitest, root)).toBe(vitest);
  });

  it("is silent on passing scripts and a listed script that ran no checks", () => {
    const doc = run(["a.harness.mjs", "pass"], ["v.harness.mjs", "vacuous"]);
    expect(
      verdict(doc, [listed("v.harness.mjs", "(ran no checks)")]).problems,
    ).toEqual([]);
  });

  it("fires on a script that newly ran no checks, failed, skipped or did not load", () => {
    const doc = run(
      ["a.harness.mjs", "pass"],
      ["v.harness.mjs", "vacuous"],
      ["f.harness.mjs", "fail"],
      ["s.harness.mjs", "skip"],
      ["n.harness.mjs", "not-loaded"],
    );
    // Guards: each outcome other than pass needs a list entry or turns the job red.
    expect(verdict(doc).problems).toEqual([
      "unlisted skip: v.harness.mjs :: (ran no checks)",
      "failed: f.harness.mjs :: (script)",
      "unlisted skip: s.harness.mjs :: (script)",
      "file failed to load: n.harness.mjs",
    ]);
  });

  it("fires on a listed no-checks script that now has checks: the entry is stale", () => {
    const doc = run(["a.harness.mjs", "pass"], ["v.harness.mjs", "pass"]);
    // Guards: a fixed defect cannot keep its entry, which would hide the next one.
    expect(
      verdict(doc, [listed("v.harness.mjs", "(ran no checks)")]).problems,
    ).toEqual([
      "stale entry, not in the report: v.harness.mjs :: (ran no checks)",
    ]);
  });
});
