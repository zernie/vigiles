/**
 * The port's projections and path helpers: `listingOf` answers as the scan's
 * disk listing does, `hookDiskOf` as the `node:fs` reads of the hook scan did,
 * and the pure path arithmetic the map and layered views share.
 */
import { describe, expect, it } from "vitest";

import type { HookDisk } from "../hook-inventory.js";
import {
  ancestorsOf,
  hookDiskOf,
  joinUnder,
  listingOf,
  relInside,
  relativeUnder,
  type FileView,
  type LinkTarget,
  type ViewEntry,
} from "./file-view.js";
import { mapView } from "./map-view.js";

const ROOT = "/repo";
const view = mapView({ "a/x.md": "x", "b.md": "bee" }, ROOT);

/** A view whose root holds one entry per given name, for the kinds a map cannot hold. */
function stub(entries: Readonly<Record<string, ViewEntry>>): FileView {
  return {
    ...view,
    list: (dir) =>
      dir === ROOT
        ? {
            kind: "entries",
            entries: Object.entries(entries).map(([name, entry]) => ({
              name,
              entry,
            })),
          }
        : { kind: "unreadable", code: "ELOOP" },
    entry: (p) => {
      const name = p.slice(ROOT.length + 1);
      const entry = new Map(Object.entries(entries)).get(name);
      return entry === undefined ? view.entry(p) : { kind: "present", entry };
    },
  };
}

const link = (resolved: LinkTarget): ViewEntry => ({
  kind: "symlink",
  target: "t",
  resolved,
});

describe("listingOf", () => {
  it("lists a map's root and its subdirectories by repo-relative path", () => {
    const listing = listingOf(view);
    // Guards: "" is the root, a path below it is repo-relative, and nothing listable is [].
    expect(listing("")).toEqual([
      { name: "a", kind: "dir" },
      { name: "b.md", kind: "file" },
    ]);
    expect(listing("a")).toEqual([{ name: "x.md", kind: "file" }]);
    expect(listing("b.md")).toEqual([]);
    expect(listing("nope")).toEqual([]);
  });

  it("counts a link as its target and marks whether it stays inside", () => {
    const listing = listingOf(
      stub({
        in: link({ kind: "file", size: 1, real: `${ROOT}/b.md` }),
        out: link({ kind: "dir", real: "/elsewhere" }),
        gone: link({ kind: "dangling" }),
        dev: { kind: "other" },
      }),
    );
    // Guards: a link is its target's kind, "inside" only when its realpath is under the root's, dangling is "other" and "outside".
    expect(listing("")).toEqual([
      { name: "in", kind: "file", link: "inside" },
      { name: "out", kind: "dir", link: "outside" },
      { name: "gone", kind: "other", link: "outside" },
      { name: "dev", kind: "other" },
    ]);
    // Guards: an unreadable directory lists as empty, as the disk listing's catch did.
    expect(listing("a")).toEqual([]);
  });
});

describe("hookDiskOf", () => {
  // Guards: hookDiskOf is a drop-in for the hook scan's HookDisk (a compile-time check).
  const disk: HookDisk = hookDiskOf(view);

  it("answers exists, read and list as the node:fs reads did", () => {
    // Guards: exists is true for a file or a directory and false for nothing.
    expect([disk.exists(`${ROOT}/b.md`), disk.exists(`${ROOT}/a`)]).toEqual([
      true,
      true,
    ]);
    expect(disk.exists(`${ROOT}/nope`)).toBe(false);
    // Guards: read is the text, or "" for what is not a readable file.
    expect(disk.read(`${ROOT}/b.md`)).toBe("bee");
    expect(disk.read(`${ROOT}/a`)).toBe("");
    expect(disk.list(`${ROOT}/a`)).toEqual(["x.md"]);
    // Guards: list fails loudly for what is not a directory, as readdirSync did.
    expect(() => disk.list(`${ROOT}/nope`)).toThrow();
  });

  it("follows links for exists, as existsSync does", () => {
    const linked = hookDiskOf(
      stub({
        live: link({ kind: "dir", real: `${ROOT}/a` }),
        gone: link({ kind: "dangling" }),
      }),
    );
    // Guards: a link that resolves exists; a dangling one does not.
    expect(linked.exists(`${ROOT}/live`)).toBe(true);
    expect(linked.exists(`${ROOT}/gone`)).toBe(false);
  });
});

describe("path helpers", () => {
  it("relativeUnder applies . and .. and refuses a path outside", () => {
    // Guards: the root itself is "", a path below is relative, outside is undefined.
    expect(relativeUnder("/r", "/r")).toBe("");
    expect(relativeUnder("/r/", "/r/./a//b")).toBe("a/b");
    expect(relativeUnder("/r", "/r/a/../../x")).toBeUndefined();
    expect(relativeUnder("/r", "/rx/a")).toBeUndefined();
    expect(relativeUnder("/", "/a")).toBe("a");
  });

  it("joinUnder normalizes the root and appends", () => {
    // Guards: joinUnder spells "/" once and never doubles a separator from the root.
    expect(joinUnder("/r/", "a")).toBe("/r/a");
    expect(joinUnder("/", "a")).toBe("/a");
    expect(joinUnder("/r/./", "")).toBe("/r");
  });

  it("relInside normalizes a relative path and refuses an escape", () => {
    // Guards: a relative path that leaves its root is undefined, never read as inside.
    expect(relInside("/r", "./a//b/../c")).toBe("a/c");
    expect(relInside("/r", "../x")).toBeUndefined();
    expect(relInside("/r", ".")).toBe("");
  });

  it("ancestorsOf lists proper ancestors outermost first", () => {
    // Guards: ancestors exclude the path itself and the root.
    expect(ancestorsOf("a/b/c")).toEqual(["a", "a/b"]);
    expect(ancestorsOf("a")).toEqual([]);
  });
});
