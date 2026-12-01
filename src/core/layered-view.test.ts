/**
 * The layered view: an empty layer changes nothing, a layer over nothing is a
 * map, the merged order is pinned, and a planned path lands where the disk
 * would put it — under a linked directory it is present at the link path and
 * at the real path (#380).
 */
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { diskView } from "../host/disk-view.io.js";
import { allCases, linkCases, observe } from "./file-view-cases.js";
import type { FileView } from "./file-view.js";
import { layered } from "./layered-view.js";
import { mapView } from "./map-view.js";
import { makeTmpDir } from "./tmp-root.js";

const ROOT = "/repo";
const mapCases = allCases.filter((c) => !linkCases.includes(c));

describe("layered conformance", () => {
  it("runs every case a map can hold", () => {
    // Guards: a filter that silently drops cases cannot pass as conformance.
    expect(mapCases.length).toBe(allCases.length - linkCases.length);
    expect(mapCases.length).toBeGreaterThan(0);
  });

  it.each(mapCases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    const files = c.fixture.files;
    // Guards: an empty layer over a map answers as the map does.
    expect(observe(layered(mapView(files, ROOT), {}), c.probe, ROOT)).toEqual(
      c.expected,
    );
    // Guards: every file planned over nothing answers as a map of those files does.
    expect(observe(layered(mapView({}, ROOT), files), c.probe, ROOT)).toEqual(
      c.expected,
    );
  });
});

describe("layered merge", () => {
  const base = mapView({ "a/x.md": "1", "a/y.md": "2", "b.md": "b" }, ROOT);
  const view = layered(base, { "a/new.md": "n", "a/x.md": "replaced" });

  it("lists the base's entries in place, then the planned ones", () => {
    const listed = view.list(`${ROOT}/a`);
    // Guards: merged order is base order (a planned file replacing its namesake in place), then planned order.
    expect(listed).toEqual({
      kind: "entries",
      entries: [
        { name: "x.md", entry: { kind: "file", size: 8 } },
        { name: "y.md", entry: { kind: "file", size: 1 } },
        { name: "new.md", entry: { kind: "file", size: 1 } },
      ],
    });
  });

  it("globs the base's matches first, then the planned ones", () => {
    // Guards: glob gives base matches in base order, then planned paths new to the base.
    expect(view.glob("**/*.md", { cwd: ROOT })).toEqual([
      "a/x.md",
      "a/y.md",
      "b.md",
      "a/new.md",
    ]);
  });

  it("lets the plan win over the base", () => {
    // Guards: a planned file's text replaces the base's at the same path.
    expect(view.read(`${ROOT}/a/x.md`)).toEqual({
      kind: "text",
      text: "replaced",
    });
    expect(view.read(`${ROOT}/b.md`)).toEqual({ kind: "text", text: "b" });
  });
});

describe("layered edges", () => {
  const base = mapView({ "a/x.md": "1", "a/y.md": "2", "b.md": "b" }, ROOT);

  it("drops a planned path that leaves the root or names it", () => {
    const escaped = layered(base, { "../x.md": "x", ".": "root" });
    // Guards: a key whose .. leaves the root plans nothing, inside or out.
    expect(escaped.entry(`${ROOT}/x.md`)).toEqual({ kind: "missing" });
    expect(escaped.entry("/x.md")).toEqual({ kind: "missing" });
    expect(escaped.read(ROOT)).toEqual({ kind: "not-a-file" });
  });

  it("plans a directory over a base file, and keeps a base link to a dir", () => {
    const linkToDir = {
      kind: "present",
      entry: {
        kind: "symlink",
        target: "elsewhere",
        resolved: { kind: "dir", real: "/elsewhere" },
      },
    } as const;
    const linked: FileView = {
      ...base,
      entry: (p) => (p === `${ROOT}/d` ? linkToDir : base.entry(p)),
    };
    const planned = layered(linked, { "b.md/x.md": "x", "d/y.md": "y" });
    // Guards: a planned directory shows as a directory where the base has a file.
    expect(planned.entry(`${ROOT}/b.md`)).toEqual({
      kind: "present",
      entry: { kind: "dir" },
    });
    // Guards: a planned directory where the base links to a directory keeps the link.
    expect(planned.entry(`${ROOT}/d`)).toEqual(linkToDir);
    expect(planned.realpath(`${ROOT}/d`)).toBe(`${ROOT}/d`);
  });
});

describe("layered under a linked directory (#380)", () => {
  const dir = makeTmpDir("layered");
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, "skills/x"), { recursive: true });
  writeFileSync(join(dir, "skills/x/SKILL.md"), "s");
  mkdirSync(join(dir, ".h/skills"), { recursive: true });
  symlinkSync("../../skills/x", join(dir, ".h/skills/x"));
  const view = layered(diskView(dir), { ".h/skills/x/new.md": "n" });
  const atLink = join(dir, ".h/skills/x/new.md");
  const atReal = join(dir, "skills/x/new.md");

  it("is present at the link path and the real path", () => {
    const file = { kind: "present", entry: { kind: "file", size: 1 } };
    // Guards: a path added by layered() under a linked dir is present at the link path and the real path, and realpath agrees.
    expect(view.entry(atLink)).toEqual(file);
    expect(view.entry(atReal)).toEqual(file);
    expect(view.realpath(atLink)).toBe(atReal);
    expect(view.realpath(atReal)).toBe(atReal);
  });

  it("is listed in both directories and globbed at both spellings", () => {
    const names = (d: string): readonly string[] => {
      const listed = view.list(join(dir, d));
      return listed.kind === "entries" ? listed.entries.map((e) => e.name) : [];
    };
    // Guards: the link's directory and the real directory list the planned file after the base's.
    expect(names(".h/skills/x")).toEqual(["SKILL.md", "new.md"]);
    expect(names("skills/x")).toEqual(["SKILL.md", "new.md"]);
    // Guards: glob finds the planned file at the spelling it was written and at the real one.
    expect(view.glob(".h/skills/*/new.md", { cwd: dir })).toEqual([
      ".h/skills/x/new.md",
    ]);
    expect(view.glob("skills/*/new.md", { cwd: dir })).toEqual([
      "skills/x/new.md",
    ]);
  });

  it("refuses to list a planned file", () => {
    // Guards: a planned file is not a directory, whatever is below it on disk.
    expect(view.list(atLink)).toEqual({ kind: "not-a-dir" });
  });
});
