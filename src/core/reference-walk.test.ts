/**
 * `treePaths` — the suffix match's walk of the whole tree terminates on a
 * symlink loop, never enters a link (a loop or another tree), and leaves out
 * what the caller skips and what a foreign or output tree holds. Each case has
 * its clean twin: a plain directory is still walked.
 */
import { describe, it, expect } from "vitest";

import type { DirEntry, DirListing } from "./instruction-imports.js";
import { treePaths } from "./reference-walk.js";

const file = (name: string): DirEntry => ({ name, kind: "file" });
const dir = (name: string, linked = false): DirEntry =>
  linked ? { name, kind: "dir", link: "inside" } : { name, kind: "dir" };
const linkTo = (
  name: string,
  kind: DirEntry["kind"],
  link: NonNullable<DirEntry["link"]>,
): DirEntry => ({ name, kind, link });

/** A tree whose `loop` is a link back to the root: every level lists the root again. */
const LOOPED: DirListing = (at) => {
  const last = at.slice(at.lastIndexOf("/") + 1);
  if (at === "" || last === "loop")
    return [file("CLAUDE.md"), dir("docs"), dir("loop", true)];
  return at.endsWith("docs") ? [file("guide.md")] : [];
};

const none = (): boolean => false;

describe("treePaths", () => {
  it("lists a symlinked directory but never enters it, so a loop terminates", () => {
    // Guards: `ln -s . loop` made the walk recurse until the stack gave out.
    expect(treePaths({ list: LOOPED, skip: none })).toEqual([
      "CLAUDE.md",
      "docs",
      "docs/guide.md",
      "loop",
    ]);
  });

  it("an outward link's tree is not walked, a plain directory's is", () => {
    const list: DirListing = (at) =>
      ({
        "": [
          dir("ext", true),
          dir("sub"),
          linkTo("out", "dir", "outside"),
          linkTo("top.md", "file", "outside"),
          linkTo("in.md", "file", "inside"),
        ],
        ext: [dir("sub")],
        "ext/sub": [file("only-outside.md")],
        out: [file("behind.md")],
        sub: [file("inside.md")],
      })[at] ?? [];
    // Guards: a file behind a link, or a link out of the repository itself,
    // cannot satisfy a suffix match; a link inside it can.
    expect(treePaths({ list, skip: none })).toEqual([
      "ext",
      "sub",
      "sub/inside.md",
      "in.md",
    ]);
  });

  it("leaves out what the caller skips, and foreign and output trees", () => {
    const list: DirListing = (at) =>
      ({
        "": [dir("vendor"), dir("dist"), dir("local"), dir("src")],
        vendor: [file("a.md")],
        dist: [file("b.md")],
        local: [file("c.md")],
        src: [file("d.md"), file("e.md")],
      })[at] ?? [];
    const skip = (p: string): boolean => p === "local" || p === "src/e.md";
    // Guards: an excluded or gitignored path, a vendored copy and build output
    // never satisfy a suffix match; the rest of the tree still does.
    expect(treePaths({ list, skip })).toEqual(["src", "src/d.md"]);
  });
});
