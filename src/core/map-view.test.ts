/**
 * The map view answers every conformance case a map can hold (all but the
 * link cases), and its own rules: key insertion order, a key that is also a
 * directory, UTF-8 sizes, and glob's option semantics over the keys.
 */
import { describe, expect, it } from "vitest";

import { allCases, linkCases, observe } from "./file-view-cases.js";
import { globOver, mapView } from "./map-view.js";

const ROOT = "/repo";
const mapCases = allCases.filter((c) => !linkCases.includes(c));

describe("mapView conformance", () => {
  it("runs every case but the link cases", () => {
    // Guards: a filter that silently drops cases cannot pass as conformance.
    expect(mapCases.length).toBe(allCases.length - linkCases.length);
    expect(mapCases.length).toBeGreaterThan(0);
  });

  it.each(mapCases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    const view = mapView(c.fixture.files, ROOT);
    // Guards: the map view answers each shared case as the disk does.
    expect(observe(view, c.probe, ROOT)).toEqual(c.expected);
  });
});

describe("mapView order", () => {
  const view = mapView(
    { "z.md": "", "d/b.md": "", "a.md": "", "d/a.md": "" },
    ROOT,
  );

  it("lists in key insertion order", () => {
    const listed = view.list(ROOT);
    // Guards: mapView.list yields entries in key insertion order, never sorted.
    expect(
      listed.kind === "entries" && listed.entries.map((e) => e.name),
    ).toEqual(["z.md", "d", "a.md"]);
    const inner = view.list(`${ROOT}/d`);
    expect(
      inner.kind === "entries" && inner.entries.map((e) => e.name),
    ).toEqual(["b.md", "a.md"]);
  });

  it("globs in key insertion order", () => {
    // Guards: mapView.glob answers in key order, a directory where its first key puts it.
    expect(view.glob("**/*", { cwd: ROOT })).toEqual([
      "z.md",
      "d",
      "d/b.md",
      "a.md",
      "d/a.md",
    ]);
  });
});

describe("mapView keys", () => {
  it("keeps a key that is also an ancestor as a file, whatever the order", () => {
    const before = mapView({ a: "file", "a/b.md": "x" }, ROOT);
    const after = mapView({ "a/b.md": "x", a: "file" }, ROOT);
    for (const view of [before, after]) {
      // Guards: a file-vs-directory key conflict resolves to the file, independent of key order.
      expect(view.entry(`${ROOT}/a`)).toEqual({
        kind: "present",
        entry: { kind: "file", size: 4 },
      });
      expect(view.entry(`${ROOT}/a/b.md`)).toEqual({ kind: "missing" });
      expect(view.list(`${ROOT}/a`)).toEqual({ kind: "not-a-dir" });
    }
  });

  it("normalizes keys and accepts a root with a trailing slash", () => {
    const view = mapView({ "./x//y.md": "y" }, "/repo/");
    expect(view.root).toBe(ROOT);
    // Guards: a key spelled with "./" and "//" is the same path as its normal form.
    expect(view.read(`${ROOT}/x/y.md`)).toEqual({ kind: "text", text: "y" });
    expect(view.realpath(`${ROOT}/x/../x/y.md`)).toBe(`${ROOT}/x/y.md`);
  });

  it("answers missing outside its root", () => {
    const view = mapView({ "a.md": "" }, ROOT);
    // Guards: a path outside the root is missing, never resolved against the root.
    expect(view.entry("/other/a.md")).toEqual({ kind: "missing" });
    expect(view.list("/other")).toEqual({ kind: "missing" });
    expect(view.read("/other/a.md")).toEqual({ kind: "missing" });
    expect(view.realpath("/other/a.md")).toBeUndefined();
  });

  it("is rooted at / when given /", () => {
    const view = mapView({ "a.md": "a" }, "/");
    // Guards: the filesystem root is a root like any other.
    expect(view.read("/a.md")).toEqual({ kind: "text", text: "a" });
  });
});

describe("globOver", () => {
  const candidates = [
    { path: "/r/a.md", dir: false },
    { path: "/r/a.md", dir: false },
    { path: "/r", dir: true },
    { path: "/elsewhere/b.md", dir: false },
  ];

  it("keeps the first of duplicates and drops the cwd and paths outside it", () => {
    // Guards: globOver never returns the cwd itself, a path outside it, or a duplicate.
    expect(globOver(candidates, "**", { cwd: "/r" })).toEqual(["a.md"]);
  });

  it("strips a leading ./ from an ignore pattern, as glob does", () => {
    // Guards: "./a.md" in ignore drops a.md, as glob's Ignore does.
    expect(
      globOver(candidates, "*.md", { cwd: "/r", ignore: ["./a.md"] }),
    ).toEqual([]);
  });

  it("ignores everything under a bare ** pattern", () => {
    const nested = [{ path: "/r/d/x.md", dir: false }];
    // Guards: a pattern that is only "**" ignores the children of the cwd too.
    expect(globOver(nested, "**/*.md", { cwd: "/r", ignore: ["**"] })).toEqual(
      [],
    );
  });

  it("applies nocase to the ignore patterns too", () => {
    const upper = [{ path: "/r/A.md", dir: false }];
    // Guards: under nocase an ignore pattern matches regardless of case, as glob's Ignore does.
    expect(
      globOver(upper, "*.md", { cwd: "/r", ignore: ["a.md"], nocase: true }),
    ).toEqual([]);
    expect(globOver(upper, "*.md", { cwd: "/r", ignore: ["a.md"] })).toEqual([
      "A.md",
    ]);
  });
});

describe("a directory ignored through its trailing slash", () => {
  // The ignore asks a path as `rel` and as `rel/`, so a pattern may name a
  // directory with or without its slash. Pinned before the minimatch bump,
  // whose matcher treats an empty last path portion (`a/b/`) differently.
  const tree = [
    { path: "/r/dir", dir: true },
    { path: "/r/dir/x.md", dir: false },
    { path: "/r/dir/sub", dir: true },
    { path: "/r/dir/sub/y.md", dir: false },
    { path: "/r/keep.md", dir: false },
  ];
  const rest = (ignore: string[]) =>
    globOver(tree, "**", { cwd: "/r", ignore });

  it("drops the directory and its children for dir/**", () => {
    // Guards: `dir/**` ignores `dir` itself (asked as `dir/`) and everything below it.
    expect(rest(["dir/**"])).toEqual(["keep.md"]);
  });

  it("drops only the directory itself for dir/ and dir, as glob's Ignore does", () => {
    const kept = ["dir/x.md", "dir/sub", "dir/sub/y.md", "keep.md"];
    // Guards: without a trailing `**` the children stay; only `rel` and `rel/` are asked.
    expect(rest(["dir/"])).toEqual(kept);
    expect(rest(["dir"])).toEqual(kept);
  });

  it("keeps a file that only shares the directory's name prefix", () => {
    const near = [
      { path: "/r/dir", dir: true },
      { path: "/r/dirty.md", dir: false },
    ];
    // Guards: a trailing-slash pattern never matches a sibling with the same prefix.
    expect(globOver(near, "**", { cwd: "/r", ignore: ["dir/"] })).toEqual([
      "dirty.md",
    ]);
  });
});

describe("mapView escaping keys", () => {
  it("drops a key whose .. leaves the root", () => {
    const view = mapView({ "../x.md": "out", "in/../y.md": "in" }, ROOT);
    // Guards: a key that escapes the root is never read as a path inside it.
    expect(view.entry(`${ROOT}/x.md`)).toEqual({ kind: "missing" });
    expect(view.read(`${ROOT}/y.md`)).toEqual({ kind: "text", text: "in" });
  });
});
