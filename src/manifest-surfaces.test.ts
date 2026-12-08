/**
 * The manifest path rules (src/manifest-surfaces.ts) over in-memory
 * readers: what a listed path loads as, and which listed paths are refused.
 * Harness-free: the layout below is a test layout, and every harness's own
 * shapes are held through the loader in src/plugin-loader.test.ts (#1098).
 */
import { describe, expect, test } from "vitest";

import { manifestOverlays, type OverlayReaders } from "./manifest-surfaces.js";
import type { PluginLayout } from "./core/layout.js";

type Reason = "missing" | "not-a-file" | "not-a-dir";

/** Readers over a flat file map rooted at `/p`: a directory is any path prefix. */
function readers(
  files: Readonly<Record<string, string>>,
  excluded: (path: string) => boolean = () => false,
): OverlayReaders<Reason> {
  const at = (path: string): string => path.slice("/p/".length);
  const under = (dir: string): readonly (readonly [string, string])[] =>
    Object.entries(files)
      .filter(([k]) => dir === "/p" || k.startsWith(`${at(dir)}/`))
      .map(([k, v]) => [dir === "/p" ? k : k.slice(at(dir).length + 1), v]);
  return {
    root: "/p",
    rootName: "p",
    excluded,
    kindOf: (path) => {
      if (Object.hasOwn(files, at(path))) return "file";
      return path === "/p" || under(path).length > 0 ? "dir" : "missing";
    },
    readDir: (dir) => ({
      files: Object.fromEntries(under(dir)),
      notLoaded: [],
    }),
    readFile: (path) =>
      Object.hasOwn(files, at(path))
        ? { text: files[at(path)] ?? "" }
        : { failure: "missing" },
    missing: "missing",
    notAFile: "not-a-file",
    notADir: "not-a-dir",
  };
}

/** A test layout declaring one key of each entry kind. */
const layout = {
  manifestPath: "manifest.json",
  surfaces: { skill: "skills", agent: "agents", command: "commands" },
  manifestSurfaces: {
    agent: { key: "agents", combine: "replaces", entries: "file" },
    skill: {
      key: "skills",
      combine: "adds",
      entries: "dir",
      entryMarker: "ENTRY.md",
    },
    command: {
      key: "commands",
      combine: "replaces",
      entries: "file-or-dir",
      namedObject: true,
    },
  },
} as const satisfies Pick<
  PluginLayout,
  "manifestPath" | "surfaces" | "manifestSurfaces"
>;

const overlays = (
  manifest: Readonly<Record<string, unknown>>,
  files: Readonly<Record<string, string>>,
) => manifestOverlays(layout, manifest, readers(files));

const one = (
  manifest: Readonly<Record<string, unknown>>,
  files: Readonly<Record<string, string>>,
) => {
  const [first, ...rest] = overlays(manifest, files);
  expect(rest).toEqual([]);
  if (!first) throw new Error("no overlay");
  return first;
};

describe("manifestOverlays", () => {
  test("a key the manifest does not set yields no overlay", () => {
    // Guards: an unset key replacing its default folder with nothing.
    expect(overlays({ name: "p" }, {})).toEqual([]);
  });

  test("listed files load under their own names, with their real path", () => {
    const o = one(
      { agents: ["./a.md", "./sub/b.md"] },
      { "a.md": "A", "sub/b.md": "B" },
    );
    expect(o).toMatchObject({ surface: "agents", combine: "replaces" });
    expect(o.tree.files).toEqual({ "a.md": "A", "b.md": "B" });
    expect(o.tree.origin).toEqual({ "a.md": "/p/a.md", "b.md": "/p/sub/b.md" });
  });

  test("a single path is read like a list of one", () => {
    expect(one({ agents: "./a.md" }, { "a.md": "A" }).tree.files).toEqual({
      "a.md": "A",
    });
  });
});

describe("manifestOverlays: directories, named entries, refusals", () => {
  test("a directory holding the entry marker is one entry, named by its folder", () => {
    const o = one(
      { skills: ["./extra/two", "./pack", "."] },
      {
        "extra/two/ENTRY.md": "two",
        "pack/three/ENTRY.md": "three",
        "ENTRY.md": "root",
      },
    );
    // Guards: a skill folder flattened, a folder of skills keyed off one name,
    // or "." keyed by nothing.
    expect(o.tree.files).toMatchObject({
      "two/ENTRY.md": "two",
      "three/ENTRY.md": "three",
      "p/ENTRY.md": "root",
    });
  });

  test("the object form takes a source file or inline content", () => {
    const o = one(
      {
        commands: {
          about: { content: "hi" },
          build: { source: "./b.md" },
          bad: 1,
        },
      },
      { "b.md": "build" },
    );
    expect(o.tree.files).toEqual({ "about.md": "hi", "build.md": "build" });
    expect(o.tree.origin["about.md"]).toBe("/p/manifest.json");
  });
});

describe("manifestOverlays: refusals", () => {
  test("refused paths are reported with the harness's reason, never loaded", () => {
    const o = one(
      { agents: ["a.md", "./../x.md", "./dir", "./gone.md", 7] },
      { "a.md": "A", "dir/c.md": "C" },
    );
    expect(o.tree.files).toEqual({});
    expect(o.tree.notLoaded.map((n) => n.reason)).toEqual([
      { kind: "manifest-path", problem: "not-dot-relative" },
      { kind: "manifest-path", problem: "escapes-plugin" },
      "not-a-file",
      "missing",
    ]);
  });

  test("an excluded listed path is skipped, not refused", () => {
    const o = manifestOverlays(
      layout,
      { agents: ["./a.md", "./b.md"] },
      readers({ "a.md": "A", "b.md": "B" }, (p) => p === "/p/b.md"),
    );
    // Guards: a manifest listing that slips a file past `exclude` (#1103).
    expect(o[0]?.tree).toEqual({
      files: { "a.md": "A" },
      origin: { "a.md": "/p/a.md" },
      notLoaded: [],
    });
  });

  test("a directory-only key refuses a file", () => {
    const o = one({ skills: ["./ENTRY.md"] }, { "ENTRY.md": "x" });
    expect(o.tree.notLoaded.map((n) => n.reason)).toEqual(["not-a-dir"]);
  });

  test("a layout that lists no manifest surfaces reads none", () => {
    const bare = { ...layout, manifestSurfaces: undefined };
    expect(
      manifestOverlays(bare, { agents: ["./a.md"] }, readers({ "a.md": "A" })),
    ).toEqual([]);
  });
});
