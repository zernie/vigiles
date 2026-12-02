/**
 * The disk view on a real temporary directory with real symlinks: every
 * conformance case, the disk and map views agreeing on every case a map can
 * hold, the two projections against what `node:fs` answers, and every glob
 * `src/test-coverage.ts` really passes, captured from a run of it for each
 * registered layout and replayed through both views.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { GlobOptions as GlobSyncOptions } from "glob";
import { sortBy } from "remeda";
import { afterAll, describe, expect, it, vi } from "vitest";

import { ADAPTERS } from "../adapter-registry.js";
import {
  allCases,
  linkCases,
  observe,
  LINKED,
  TREE,
  type Fixture,
} from "../core/file-view-cases.js";
import {
  hookDiskOf,
  isDirectoryIn,
  listingOf,
  type GlobOptions,
} from "../core/file-view.js";
import { materializePrefix, type PluginLayout } from "../core/layout.js";
import { layered } from "../core/layered-view.js";
import { mapView } from "../core/map-view.js";
import { outputStyleHomes } from "../core/output-style.js";
import { makeTmpDir } from "../core/tmp-root.js";
import { excludeSet } from "../exclude.js";
import type { HookDisk } from "../hook-inventory.js";
import { DEFAULT_TEST_GLOBS } from "../source-kinds.js";
import { findUntestedSurfaces } from "../test-coverage.js";
import { diskView } from "./disk-view.io.js";

type GlobCall = readonly [string | readonly string[], GlobOptions];
const calls: { recording: boolean; seen: GlobCall[] } = {
  recording: false,
  seen: [],
};

/** glob's options as the port spells them; the scan passes no other keys. */
function portOptions(o: GlobSyncOptions): GlobOptions {
  const { ignore } = o;
  return {
    cwd: String(o.cwd),
    ignore: typeof ignore === "string" ? [ignore] : ignore,
    dot: o.dot,
    nodir: o.nodir,
    nocase: o.nocase,
  };
}

vi.mock("glob", async (importOriginal) => {
  const real = await importOriginal<typeof import("glob")>();
  return {
    ...real,
    globSync: (patterns: string | string[], opts: GlobSyncOptions) => {
      if (calls.recording) calls.seen.push([patterns, portOptions(opts)]);
      return real.globSync(patterns, opts);
    },
  };
});

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** The fixture on disk, files then links; the root is already a realpath. */
function materialize(fixture: Fixture): string {
  const dir = makeTmpDir("file-view");
  made.push(dir);
  const place = (rel: string): string => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    return join(dir, rel);
  };
  for (const [rel, text] of Object.entries(fixture.files)) {
    writeFileSync(place(rel), text);
  }
  for (const [rel, target] of Object.entries(fixture.links ?? {})) {
    symlinkSync(target, place(rel));
  }
  return dir;
}

const roots = new Map<Fixture, string>();
const rootOf = (fixture: Fixture): string => {
  const known = roots.get(fixture);
  if (known !== undefined) return known;
  const dir = materialize(fixture);
  roots.set(fixture, dir);
  return dir;
};

describe("diskView conformance", () => {
  it("runs every case, link cases included", () => {
    // Guards: the disk runs the whole list, so a case cannot hide from the disk.
    expect(allCases.length).toBeGreaterThan(linkCases.length);
    expect(linkCases.length).toBeGreaterThan(0);
  });

  it.each(allCases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    const dir = rootOf(c.fixture);
    // Guards: the disk view gives the answer each shared case expects.
    expect(observe(diskView(dir), c.probe, dir)).toEqual(c.expected);
    // Guards: an empty layer over the disk changes no answer.
    expect(observe(layered(diskView(dir), {}), c.probe, dir)).toEqual(
      c.expected,
    );
  });

  it("agrees with the map view on every non-link case", () => {
    const mapCases = allCases.filter((c) => !linkCases.includes(c));
    const disagreeing = mapCases.filter((c) => {
      const dir = rootOf(c.fixture);
      const onDisk = observe(diskView(dir), c.probe, dir);
      const inMap = observe(mapView(c.fixture.files, dir), c.probe, dir);
      return JSON.stringify(onDisk) !== JSON.stringify(inMap);
    });
    // Guards: diskView and mapView give identical outcomes on every non-link case.
    expect(disagreeing.map((c) => c.name)).toEqual([]);
    expect(mapCases.length).toBe(allCases.length - linkCases.length);
  });
});

describe("diskView links", () => {
  it("reports a linked dir and a dangling link as what they are", () => {
    const dir = rootOf(LINKED);
    const view = diskView(dir);
    // Guards: diskView reports a symlinked dir as kind "symlink" with resolved "dir" and the realpath, and a dangling link as resolved "dangling".
    expect(view.entry(join(dir, ".h/skills/x"))).toEqual({
      kind: "present",
      entry: {
        kind: "symlink",
        target: "../../skills/x",
        resolved: { kind: "dir", real: join(dir, "skills/x") },
      },
    });
    expect(view.entry(join(dir, "dangling.md"))).toEqual({
      kind: "present",
      entry: {
        kind: "symlink",
        target: "nowhere.md",
        resolved: { kind: "dangling" },
      },
    });
  });

  it("calls a name too long unreadable, not missing", () => {
    const dir = rootOf(TREE);
    const long = join(dir, "x".repeat(300));
    // Guards: ENAMETOOLONG is its own outcome on every read, never folded into missing.
    expect(diskView(dir).entry(long)).toEqual({
      kind: "unreadable",
      code: "ENAMETOOLONG",
    });
    expect(diskView(dir).list(long)).toEqual({
      kind: "unreadable",
      code: "ENAMETOOLONG",
    });
    expect(diskView(dir).read(long)).toEqual({
      kind: "unreadable",
      code: "ENAMETOOLONG",
    });
  });
});

describe("projections over the disk", () => {
  const dir = (): string => rootOf(LINKED);
  const paths = [
    "real.md",
    "file-link.md",
    "dangling.md",
    "loop",
    "dev-null",
    ".h/skills/x",
    ".h/skills/x/SKILL.md",
    "nope",
  ];

  it("hookDiskOf answers exists and read as node:fs does", () => {
    const disk: HookDisk = hookDiskOf(diskView(dir()));
    const fsRead = (p: string): string => {
      try {
        return readFileSync(p, "utf8");
      } catch {
        return "";
      }
    };
    for (const rel of paths) {
      const abs = join(dir(), rel);
      // Guards: hookDiskOf.exists follows links like existsSync, and read falls back to "".
      expect([rel, disk.exists(abs), disk.read(abs)]).toEqual([
        rel,
        existsSync(abs),
        fsRead(abs),
      ]);
    }
  });

  it("isDirectoryIn answers as statSync().isDirectory() does", () => {
    const isDir = isDirectoryIn(diskView(dir()));
    const fsIsDir = (p: string): boolean => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    };
    for (const rel of [...paths, ".h/skills", ""]) {
      const abs = join(dir(), rel);
      // Guards: isDirectoryIn reads through a link, and a missing or looping path is not a directory.
      expect([rel, isDir(abs)]).toEqual([rel, fsIsDir(abs)]);
    }
  });
});

describe("projections over the disk, listing", () => {
  const dir = (): string => rootOf(LINKED);

  it("hookDiskOf lists as readdirSync does, and throws where it throws", () => {
    const disk = hookDiskOf(diskView(dir()));
    const skills = join(dir(), ".h/skills/x");
    // Guards: hookDiskOf.list gives readdir's names in readdir's order.
    expect(disk.list(dir())).toEqual(readdirSync(dir()));
    expect(disk.list(skills)).toEqual(readdirSync(skills));
    // Guards: listing a file fails loudly, as readdirSync did.
    expect(() => disk.list(join(dir(), "real.md"))).toThrow();
  });

  it("listingOf counts a link as its target and marks where it leads", () => {
    const listing = listingOf(diskView(dir()));
    const byName = new Map(listing("").map((e) => [e.name, e] as const));
    // Guards: listingOf matches the scan's own listing — a link is its target, dangling is "other", outside the root is "outside".
    expect(byName.get("file-link.md")).toEqual({
      name: "file-link.md",
      kind: "file",
      link: "inside",
    });
    expect(byName.get("dangling.md")).toEqual({
      name: "dangling.md",
      kind: "other",
      link: "outside",
    });
    expect(byName.get("loop")).toEqual({
      name: "loop",
      kind: "other",
      link: "outside",
    });
    expect(byName.get("dev-null")).toEqual({
      name: "dev-null",
      kind: "other",
      link: "outside",
    });
    expect(byName.get("real.md")).toEqual({ name: "real.md", kind: "file" });
    expect(listing(".h/skills")).toEqual([
      { name: "x", kind: "dir", link: "inside" },
    ]);
    // Guards: a directory that cannot be listed is an empty listing.
    expect(listing("nope")).toEqual([]);
  });
});

/** A repository laid out for `layout`: a match and a near miss for each glob the coverage scan makes. */
function coverageFixture(layout: PluginLayout): Fixture {
  const prefix = materializePrefix(layout);
  const homes = (dir: string | undefined): readonly string[] =>
    dir === undefined ? [] : [dir, ...(prefix ? [`${prefix}/${dir}`] : [])];
  const under = (dir: string | undefined, rels: readonly string[]) =>
    homes(dir).flatMap((h) => rels.map((r) => `${h}/${r}`));
  const paths = [
    ...under(layout.surfaces.skill, [
      "a/SKILL.md",
      "a/deep/SKILL.md",
      "a/a.eval.mjs",
    ]),
    ...under(layout.surfaces.agent, ["r.md", "t/l.md", "r.spec.ts"]),
    ...outputStyleHomes(layout).flatMap((h) => [
      `${h}/s.md`,
      `${h}/.d.md`,
      `${h}/sub/t.md`,
    ]),
    "t/u.harness.mjs",
    "up/U.HARNESS.mjs", // not beside t/u.harness.mjs: one file on macOS
    ".d/v.harness.mjs",
    "node_modules/p/w.harness.mjs",
    "bench/b.eval.mjs",
    "tests/a/evals/e.yaml",
  ];
  return { files: Object.fromEntries(paths.map((p) => [p, p])) };
}

const sorted = (xs: readonly string[]): readonly string[] =>
  sortBy(xs, (x) => x);

describe.each(ADAPTERS.map((a) => [a.name, a.layout] as const))(
  "the globs test-coverage really passes, %s layout",
  (_, layout) => {
    it("give the same paths on disk and in a map", () => {
      const fixture = coverageFixture(layout);
      const dir = materialize(fixture);
      calls.recording = true;
      calls.seen.length = 0;
      findUntestedSurfaces(diskView(dir), {
        basePath: dir,
        layout,
        hooks: false,
      });
      findUntestedSurfaces(diskView(dir), {
        basePath: dir,
        layout,
        hooks: false,
        include: [...DEFAULT_TEST_GLOBS, "tests/{surface}/evals/*.yaml"],
        excludes: excludeSet(dir, ["bench"]),
      });
      calls.recording = false;
      const replayed = calls.seen.map(([patterns, opts]) => ({
        patterns,
        disk: sorted(diskView(dir).glob(patterns, opts)),
        map: sorted(mapView(fixture.files, dir).glob(patterns, opts)),
      }));
      // Guards: the capture saw the scan's globs, and each one matched something.
      expect(replayed.length).toBeGreaterThanOrEqual(4);
      // A layout without a surface globs with no patterns (no agents): nothing to match.
      const asked = replayed.filter((r) => r.patterns.length > 0);
      expect(asked.filter((r) => r.disk.length === 0)).toEqual([]);
      // Guards: on every glob the coverage scan makes, the map view answers as glob does on disk.
      expect(replayed.map((r) => r.map)).toEqual(replayed.map((r) => r.disk));
    });
  },
);
