/**
 * `deadReferences` — a path named in prose is dead only when no base resolves
 * it. Each kind has both halves: a planted defect that fires and the clean
 * twin that stays silent.
 */
import { describe, it, expect } from "vitest";

import { type DirListing, listingOfPaths } from "./instruction-imports.js";
import {
  deadReferences,
  type ReferenceSource,
  type ReferenceTree,
} from "./instruction-references.js";

/**
 * A listing over repo-relative paths, where a path ending in `/` is an empty
 * directory (`listingOfPaths` takes files only).
 */
function treeOf(
  paths: readonly string[],
  gitignores: Readonly<Record<string, string>> = {},
) {
  const base = listingOfPaths(paths);
  const list: DirListing = (dir) => base(dir).filter((e) => e.name !== "");
  const gitignore = (dir: string): string | undefined => gitignores[dir];
  return { list, gitignore } satisfies ReferenceTree;
}

const never = (): boolean => false;

const src = (path: string, text: string, more = {}): ReferenceSource => ({
  path,
  text,
  ...more,
});

const tokens = (
  sources: readonly ReferenceSource[],
  tree: ReferenceTree,
): readonly string[] =>
  deadReferences(sources, tree, never).map((d) => d.token);

const TREE = treeOf([
  "CLAUDE.md",
  "docs/guide.md",
  "docs/Setup.md",
  "src/core/a.ts",
  "packages/web/package.json",
  "packages/web/src/app.ts",
  "packages/web/README.md",
  "skills/demo/SKILL.md",
  "skills/demo/scripts/run.sh",
  "tools/x/deep/only.md",
]);

describe("deadReferences — missing", () => {
  it("a link to a file nowhere in the tree is reported, with its line", () => {
    const text = "# T\n\nSee [the doc](docs/gone.md).";
    // Guards: the whole finding — where, what, and why.
    expect(deadReferences([src("CLAUDE.md", text)], TREE, never)).toEqual([
      {
        from: "CLAUDE.md",
        line: 3,
        token: "docs/gone.md",
        via: "link",
        resolution: { kind: "missing" },
      },
    ]);
  });

  it("the clean twin: a link to a file that exists is silent", () => {
    expect(tokens([src("CLAUDE.md", "[d](docs/guide.md)")], TREE)).toEqual([]);
  });

  it("a code span into an existing directory, to a missing file, is reported", () => {
    expect(tokens([src("CLAUDE.md", "Run `src/core/b.ts`.")], TREE)).toEqual([
      "src/core/b.ts",
    ]);
  });

  it("a code span into a directory the repository lacks is silent (another repository's tree)", () => {
    expect(tokens([src("CLAUDE.md", "copy `repro/tools/x.py`")], TREE)).toEqual(
      [],
    );
  });

  it("a code span into a missing subdirectory of an existing one is silent", () => {
    expect(tokens([src("CLAUDE.md", "`src/old/b.ts`")], TREE)).toEqual([]);
  });

  it("a link is not gated: a link into a missing directory is reported", () => {
    expect(tokens([src("CLAUDE.md", "[x](repro/tools/x.py)")], TREE)).toEqual([
      "repro/tools/x.py",
    ]);
  });
});

describe("deadReferences — directories, hints, dedupe", () => {
  it("a missing directory link is reported, an existing one is fine", () => {
    expect(tokens([src("CLAUDE.md", "[a](docs/) [b](nope/)")], TREE)).toEqual([
      "nope/",
    ]);
  });

  it("a moved hint names the one file of that name", () => {
    const [d] = deadReferences(
      [src("CLAUDE.md", "[x](guides/only.md)")],
      TREE,
      never,
    );
    expect(d?.resolution).toEqual({
      kind: "missing",
      moved: "tools/x/deep/only.md",
    });
  });

  it("no hint when the name is not unique", () => {
    const tree = treeOf(["a/x.md", "b/x.md"]);
    const [d] = deadReferences([src("CLAUDE.md", "[x](c/x.md)")], tree, never);
    expect(d?.resolution).toEqual({ kind: "missing" });
  });

  it("one finding per token per file; each file reports its own", () => {
    const text = "[x](gone.md)\n[y](gone.md)";
    const found = deadReferences(
      [src("CLAUDE.md", text), src("docs/guide.md", text)],
      TREE,
      never,
    );
    expect(found.map((d) => [d.from, d.line])).toEqual([
      ["CLAUDE.md", 1],
      ["docs/guide.md", 1],
    ]);
  });

  it("one finding per path: a link and a code span naming one file", () => {
    const text =
      "[a](./docs/gone.md) and `docs/gone.md#top`, then `docs/other.md`";
    // Guards: the dedupe key is the path, not the token as written.
    expect(tokens([src("CLAUDE.md", text)], TREE)).toEqual([
      "./docs/gone.md",
      "docs/other.md",
    ]);
  });

  it("a source handed in twice is read once", () => {
    const s = src("CLAUDE.md", "[x](gone.md)");
    expect(tokens([s, s], TREE)).toEqual(["gone.md"]);
  });
});

describe("deadReferences — case mismatch", () => {
  it("a file present only under another letter case is its own kind", () => {
    const [d] = deadReferences(
      [src("CLAUDE.md", "[s](docs/setup.md)")],
      TREE,
      never,
    );
    expect(d?.resolution).toEqual({
      kind: "case-mismatch",
      actual: "docs/Setup.md",
    });
  });

  it("a directory present only under another letter case too", () => {
    const [d] = deadReferences([src("CLAUDE.md", "[s](Docs/)")], TREE, never);
    expect(d?.resolution).toEqual({ kind: "case-mismatch", actual: "docs" });
  });

  it("the clean twin: the exact spelling is silent", () => {
    expect(tokens([src("CLAUDE.md", "[s](docs/Setup.md)")], TREE)).toEqual([]);
  });
});

describe("deadReferences — every base", () => {
  it("the file's own directory", () => {
    expect(tokens([src("docs/guide.md", "[s](Setup.md)")], TREE)).toEqual([]);
  });

  it("the repository root, from a nested file", () => {
    expect(tokens([src("docs/guide.md", "`src/core/a.ts`")], TREE)).toEqual([]);
  });

  it("a parent-relative path", () => {
    expect(tokens([src("docs/guide.md", "[c](../CLAUDE.md)")], TREE)).toEqual(
      [],
    );
    expect(tokens([src("docs/guide.md", "`../src/core/a.ts`")], TREE)).toEqual(
      [],
    );
  });

  it("the nearest package root", () => {
    const from = "packages/web/docs/notes.md";
    const tree = treeOf([
      "packages/web/package.json",
      "packages/web/src/app.ts",
      from,
    ]);
    expect(tokens([src(from, "`src/app.ts`")], tree)).toEqual([]);
    // Guards: the package root is what makes `src/` a directory of this tree —
    // a missing file there is reported from inside the package, and is
    // another repository's tree from outside it.
    expect(tokens([src(from, "`src/gone.ts`")], tree)).toEqual(["src/gone.ts"]);
    expect(tokens([src("other/notes.md", "`src/gone.ts`")], tree)).toEqual([]);
  });

  it("a source's own roots (a skill's directory)", () => {
    const from = "skills/demo/SKILL.md";
    const text = "\n\nsee [run](scripts/run.sh)";
    expect(tokens([src(from, text, { roots: ["skills/demo"] })], TREE)).toEqual(
      [],
    );
  });

  it("a suffix match anywhere in the tree", () => {
    expect(tokens([src("CLAUDE.md", "[r](web/README.md)")], TREE)).toEqual([]);
  });

  it("a path climbing out of the repository is not judged", () => {
    expect(tokens([src("CLAUDE.md", "[x](../../outside.md)")], TREE)).toEqual(
      [],
    );
  });
});

describe("deadReferences — what it cannot see", () => {
  it("a literal .gitignore entry, anchored or not", () => {
    const tree = treeOf(["CLAUDE.md"], { "": "/secrets/\nscratch" });
    const text = "[a](secrets/k.md) [b](x/scratch/n.md) [c](gone.md)";
    expect(tokens([src("CLAUDE.md", text)], tree)).toEqual(["gone.md"]);
  });

  it("each directory's .gitignore is read once, however many paths sit under it", () => {
    const base = treeOf(
      ["CLAUDE.md", "a/b/one.md", "a/b/two.md", "a/c/three.md", "d/four.md"],
      { "": "/secrets/\nscratch", a: "/cache/" },
    );
    const reads: string[] = [];
    const tree: ReferenceTree = {
      list: base.list,
      gitignore: (dir) => {
        reads.push(dir);
        return base.gitignore(dir);
      },
    };
    const text = "[a](x/y/gone.md) [b](z/gone.md) [c](a/b/gone.md)";
    deadReferences([src("CLAUDE.md", text)], tree, never);
    // Guards: the parsed entries are kept per directory (3000 entries in 200
    // directories took 43 s when each path re-parsed each ancestor's file).
    expect(reads.length).toBe(new Set(reads).size);
  });

  it("an anchored entry matches only from the root", () => {
    const tree = treeOf(["CLAUDE.md"], { "": "/secrets" });
    expect(tokens([src("CLAUDE.md", "[a](x/secrets/k.md)")], tree)).toEqual([
      "x/secrets/k.md",
    ]);
  });

  it("an entry with a slash inside is anchored", () => {
    const tree = treeOf(["CLAUDE.md"], { "": "local/cache" });
    expect(tokens([src("CLAUDE.md", "[a](local/cache/x.md)")], tree)).toEqual(
      [],
    );
  });
});

describe("deadReferences — what it cannot see: other trees", () => {
  it("a committed file in a fixture tree resolves only from a base, never by suffix", () => {
    const tree = treeOf(["CLAUDE.md", "fixtures/kit/a.md", "vendor/lib/b.md"]);
    const text = "[a](fixtures/kit/a.md) [b](kit/a.md) [c](lib/b.md)";
    // Guards: the documented limit — a root-relative path into the tree
    // resolves, a suffix of it does not.
    expect(tokens([src("CLAUDE.md", text)], tree)).toEqual([
      "kit/a.md",
      "lib/b.md",
    ]);
  });

  it("a submodule: a directory holding .git, or an empty one", () => {
    const tree = treeOf(["CLAUDE.md", "vendor/lib/.git", "vendor/empty/"]);
    const text = "[a](vendor/lib/x.md) [b](vendor/empty/y.md) [c](vendor/z.md)";
    expect(tokens([src("CLAUDE.md", text)], tree)).toEqual(["vendor/z.md"]);
  });

  it("a link into an output directory", () => {
    expect(tokens([src("CLAUDE.md", "[d](dist/index.html)")], TREE)).toEqual(
      [],
    );
  });

  it("output directories are not walked for a suffix match", () => {
    const tree = treeOf(["CLAUDE.md", "dist/docs/api.md"]);
    expect(tokens([src("CLAUDE.md", "[a](docs/api.md)")], tree)).toEqual([
      "docs/api.md",
    ]);
  });
});

describe("deadReferences — kept out of the checkout on purpose", () => {
  it("a gitignored path is not walked; a file named like a directory-only entry is", () => {
    const tree = treeOf(["CLAUDE.md", "pkg/tools/run", "pkg/cache/b.md"], {
      pkg: "/tools/run/\n/cache/\n",
    });
    // Guards: `/tools/run/` names a directory, so the FILE pkg/tools/run still
    // satisfies the suffix match; pkg/cache/ is ignored and does not.
    expect(
      tokens([src("CLAUDE.md", "[r](tools/run) [c](cache/b.md)")], tree),
    ).toEqual(["cache/b.md"]);
  });

  it("a nested .gitignore's entry, read from its own directory", () => {
    const tree = treeOf(["CLAUDE.md", "web/CLAUDE.md"], {
      web: "/cache/\nstate.json",
    });
    const text =
      "[a](web/cache/x.md) [b](web/sub/state.json) [c](cache/y.md) [d](web/gone.md)";
    // Guards: a nested entry hides what is under its own directory, and only that.
    expect(tokens([src("CLAUDE.md", text)], tree)).toEqual([
      "cache/y.md",
      "web/gone.md",
    ]);
  });

  it("a local file beside its committed template", () => {
    const tree = treeOf([
      "CLAUDE.md",
      "notes/decisions.template.md",
      "config/.env.example",
      "config/app.json.dist",
    ]);
    const text =
      "[a](notes/decisions.md) [b](config/.env) [c](config/app.json) [d](notes/plan.md)";
    // Guards: a template sibling hides the file it is filled into, not its neighbours.
    expect(tokens([src("CLAUDE.md", text)], tree)).toEqual(["notes/plan.md"]);
  });
});

describe("deadReferences — scope", () => {
  it("an excluded source is not read", () => {
    const found = deadReferences(
      [src("CLAUDE.md", "[x](gone.md)"), src("docs/guide.md", "[y](gone.md)")],
      TREE,
      (p) => p === "CLAUDE.md",
    );
    expect(found.map((d) => d.from)).toEqual(["docs/guide.md"]);
  });

  it("a token another rule owns is left to it — one reference, one finding", () => {
    const from = "skills/demo/SKILL.md";
    const text = "[a](scripts/gone.sh) [b](scripts/other.sh)";
    const owned = new Set(["scripts/gone.sh"]);
    expect(
      tokens([src(from, text, { roots: ["skills/demo"], owned })], TREE),
    ).toEqual(["scripts/other.sh"]);
  });
});
