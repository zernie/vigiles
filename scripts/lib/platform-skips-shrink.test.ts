import { describe, expect, it } from "vitest";

import { newSkipEntries, shrinkProblems } from "./platform-skips-shrink.mjs";

const entry = (file: string, name: string, reason = "why") => ({
  file,
  name,
  kind: "impossible" as const,
  reason,
});

const base = {
  "test/platform-skips/a.json": [entry("src/x.test.ts", "one")],
  "test/platform-skips/b.json": [
    entry("src/y.test.ts", "two"),
    entry("src/y.test.ts", "three"),
  ],
};

describe("newSkipEntries — stays silent", () => {
  it("is empty when the lists are unchanged", () => {
    // Guards: an untouched list is not growth.
    expect(newSkipEntries(base, base)).toEqual([]);
  });

  it("is empty when an entry left a list, or a list was deleted", () => {
    const head = {
      "test/platform-skips/b.json": [entry("src/y.test.ts", "three")],
    };
    // Guards: shrinking is the direction the check exists to allow.
    expect(newSkipEntries(base, head)).toEqual([]);
  });

  it("is empty when only an entry's reason or kind was edited", () => {
    const head = {
      ...base,
      "test/platform-skips/a.json": [
        { ...entry("src/x.test.ts", "one", "a better reason"), kind: "known-defect" as const },
      ],
    };
    // Guards: an entry is the test it names, so rewording it is not a new skip.
    expect(newSkipEntries(base, head)).toEqual([]);
  });
});

describe("newSkipEntries — fires", () => {
  it("reports an entry new in an existing list", () => {
    const head = {
      ...base,
      "test/platform-skips/a.json": [
        entry("src/x.test.ts", "one"),
        entry("src/z.test.ts", "four"),
      ],
    };
    // Guards: a skip added to a list is the growth this check refuses.
    expect(newSkipEntries(base, head)).toEqual([
      { list: "test/platform-skips/a.json", file: "src/z.test.ts", name: "four" },
    ]);
  });

  it("reports every entry of a list new at head", () => {
    const head = {
      ...base,
      "test/platform-skips/c.json": [entry("src/w.test.ts", "five")],
    };
    // Guards: a new platform list cannot smuggle skips in under a new name.
    expect(newSkipEntries(base, head)).toEqual([
      { list: "test/platform-skips/c.json", file: "src/w.test.ts", name: "five" },
    ]);
  });

  it("reports an entry moved to another list", () => {
    const head = {
      "test/platform-skips/a.json": [
        entry("src/x.test.ts", "one"),
        entry("src/y.test.ts", "two"),
      ],
      "test/platform-skips/b.json": [entry("src/y.test.ts", "three")],
    };
    // Guards: the same test skipped on another platform is a new skip there.
    expect(newSkipEntries(base, head)).toEqual([
      { list: "test/platform-skips/a.json", file: "src/y.test.ts", name: "two" },
    ]);
  });
});

describe("shrinkProblems", () => {
  const added = [
    { list: "test/platform-skips/a.json", file: "src/z.test.ts", name: "four" },
  ];

  it("names each new entry and the fix when no commit declares the growth", () => {
    const lines = shrinkProblems(added, []);
    // Guards: the failure names the entry (list, file, test) so it can be acted on.
    expect(lines.join("\n")).toContain("src/z.test.ts");
    expect(lines.join("\n")).toContain("four");
    expect(lines.join("\n")).toContain("test/platform-skips/a.json");
  });

  it("is empty when nothing was added, or a commit declares the growth", () => {
    // Guards: silent on a list that only shrank, and on a declared growth.
    expect(shrinkProblems([], [])).toEqual([]);
    expect(shrinkProblems(added, ["needs a Docker daemon"])).toEqual([]);
  });
});
