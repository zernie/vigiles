/**
 * The per-file test-time budget's verdict: a file over the threshold is named,
 * an exception holds its file to a ceiling, and an exception the run no longer
 * needs is named so the list shrinks.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import {
  Budget,
  annotate,
  fileTimes,
  findingLine,
  judge,
} from "./test-file-budget.ts";

const budget: Budget = {
  thresholdSeconds: 30,
  exceptions: { "src/slow.test.ts": { ceilingSeconds: 60, issue: 438 } },
};

describe("judge", () => {
  it("is silent on a run within the budget", () => {
    // Guards: a run every file of which is fast reads as clean.
    expect(
      judge(budget, [
        { file: "src/a.test.ts", seconds: 2 },
        { file: "src/slow.test.ts", seconds: 45 },
      ]),
    ).toEqual([]);
  });

  it("names a file over the threshold", () => {
    // Guards: a new slow file is seen in the run that made it slow.
    expect(
      judge(budget, [
        { file: "src/a.test.ts", seconds: 31 },
        { file: "src/slow.test.ts", seconds: 45 },
      ]),
    ).toEqual([
      { kind: "over", file: "src/a.test.ts", seconds: 31, limit: 30 },
    ]);
  });

  it("holds an excepted file to its own ceiling", () => {
    // Guards: an exception is a ceiling, not a licence to grow.
    expect(judge(budget, [{ file: "src/slow.test.ts", seconds: 61 }])).toEqual([
      {
        kind: "over-ceiling",
        file: "src/slow.test.ts",
        seconds: 61,
        limit: 60,
        issue: 438,
      },
    ]);
  });

  it("names an exception whose file now meets the threshold", () => {
    // Guards: the list shrinks when a file gets fast; it is not kept "just in case".
    expect(judge(budget, [{ file: "src/slow.test.ts", seconds: 30 }])).toEqual([
      {
        kind: "stale",
        file: "src/slow.test.ts",
        seconds: 30,
        limit: 30,
        issue: 438,
      },
    ]);
  });

  it("names an exception the report does not have", () => {
    // Guards: a deleted or renamed file does not leave its exception behind.
    expect(judge(budget, [])).toEqual([
      { kind: "missing", file: "src/slow.test.ts", issue: 438 },
    ]);
  });

  it("lists the slowest file first", () => {
    const found = judge(budget, [
      { file: "src/b.test.ts", seconds: 31 },
      { file: "src/c.test.ts", seconds: 50 },
      { file: "src/slow.test.ts", seconds: 45 },
    ]);
    // Guards: the file worth fixing first is the first line read.
    expect(found.map((f) => f.file)).toEqual([
      "src/c.test.ts",
      "src/b.test.ts",
    ]);
  });
});

describe("fileTimes", () => {
  it("reads each file's wall-clock, relative to the root", () => {
    const report = {
      testResults: [
        { name: "/r/src/a.test.ts", startTime: 1000, endTime: 3500, x: 1 },
      ],
    };
    // Guards: seconds from vitest's millisecond stamps, by repo-relative path.
    expect(fileTimes(report, "/r")).toEqual([
      { file: join("src", "a.test.ts"), seconds: 2.5 },
    ]);
  });

  it("refuses a report without the fields it reads", () => {
    // Guards: a reporter change is an error, not an empty, clean run.
    expect(() => fileTimes({ testResults: [{ name: "a" }] }, "/r")).toThrow();
  });
});

describe("lines", () => {
  it("prints one line naming the file, and a GitHub warning for it", () => {
    const f = {
      kind: "over",
      file: "src/a.test.ts",
      seconds: 31.04,
      limit: 30,
    } as const;
    // Guards: the output contract a reader and the Actions log both parse.
    expect(findingLine(f)).toBe(
      "src/a.test.ts: 31.0 s, over the 30 s per-file budget",
    );
    expect(annotate(f)).toBe(
      "::warning file=src/a.test.ts,title=test-file-budget::src/a.test.ts: 31.0 s, over the 30 s per-file budget",
    );
  });
});

describe("test/file-budget.json", () => {
  const root = resolve(import.meta.dirname, "..");
  const real = Schema.decodeUnknownSync(Budget)(
    JSON.parse(readFileSync(join(root, "test", "file-budget.json"), "utf-8")),
  );

  it("names only files that exist, each above the threshold it excuses", () => {
    for (const [file, e] of Object.entries(real.exceptions)) {
      // Guards: an exception for a path nobody has, or one that excuses nothing.
      expect(() => readFileSync(join(root, file))).not.toThrow();
      expect(e.ceilingSeconds, file).toBeGreaterThan(real.thresholdSeconds);
    }
  });
});
