/**
 * Every `docs/<path>.md` (and `docs/<path>.md#<anchor>`) that code points at exists.
 *
 * `npm run docs:links` checks links INSIDE markdown. A doc path written in a
 * source comment, a CLI message, a site component, a skill or typedoc.json is
 * invisible to it, so folding or renaming a doc page left such pointers dead
 * until a user followed one. This test reads those places and checks each
 * reference against the tree: the file must exist, and an anchor must match a
 * heading of that file.
 *
 * Headings are read from the markdown AST (mdast), not a regex, and turned into
 * anchors with GitHub's slug algorithm (`github-slugger`, the one
 * `remark-validate-links` uses behind `docs:links`), including its `-1`, `-2`
 * suffixes for repeated headings.
 *
 * The references themselves are found with a pattern, because they sit in free
 * text (comments, strings, JSON), not in a structured language. A path with a
 * placeholder or glob character (`docs/rules/<id>.md`, `docs/**\/*.md`) never
 * matches the pattern, so it is not checked. Test files and fixtures are out of
 * scope: they write dead paths on purpose.
 */
import { describe, expect, test } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import GithubSlugger from "github-slugger";

const ROOT = resolve(__dirname, "..");

/** A doc reference in free text: `docs/<path>.md`, optionally `#<anchor>`. */
const DOC_REF =
  /(?<![A-Za-z0-9_-])(?:\.\.\/)*docs\/([A-Za-z0-9_\-/.]*[A-Za-z0-9_-]\.md)(?:#([A-Za-z0-9_-]+))?/g;

/** One reference found in a file: the doc path (root-relative), its anchor if any, and where. */
export interface DocRef {
  readonly doc: string;
  readonly anchor: string | undefined;
  readonly where: string;
}

/** Every doc reference in one file's text; `where` names the file. */
export function docRefsIn(text: string, where: string): readonly DocRef[] {
  return [...text.matchAll(DOC_REF)].map((m) => ({
    doc: `docs/${m[1] ?? ""}`,
    anchor: m[2],
    where,
  }));
}

/** The anchors GitHub gives the headings of a markdown document. */
export function anchorsOf(markdown: string): ReadonlySet<string> {
  const slugger = new GithubSlugger();
  const anchors = new Set<string>();
  for (const node of fromMarkdown(markdown).children) {
    if (node.type === "heading") anchors.add(slugger.slug(toString(node)));
  }
  return anchors;
}

/** The problems in a set of references, checked against the docs under `root`. */
export function deadRefs(
  refs: readonly DocRef[],
  root: string,
): readonly string[] {
  const anchorCache = new Map<string, ReadonlySet<string>>();
  const anchorsFor = (doc: string): ReadonlySet<string> => {
    const hit = anchorCache.get(doc);
    if (hit) return hit;
    const fresh = anchorsOf(readFileSync(join(root, doc), "utf-8"));
    anchorCache.set(doc, fresh);
    return fresh;
  };
  const problems: string[] = [];
  for (const { doc, anchor, where } of refs) {
    if (!existsSync(join(root, doc))) {
      problems.push(`${where}: ${doc} does not exist`);
    } else if (anchor !== undefined && !anchorsFor(doc).has(anchor)) {
      problems.push(`${where}: ${doc} has no heading for #${anchor}`);
    }
  }
  return problems;
}

/** Files under `dir` (root-relative) that pass `keep`, skipping dependency and build folders. */
function walk(dir: string, keep: (rel: string) => boolean): string[] {
  const out: string[] = [];
  const visit = (abs: string): void => {
    for (const name of readdirSync(abs)) {
      if (name === "node_modules" || name === "dist" || name === ".git") {
        continue;
      }
      const full = join(abs, name);
      if (statSync(full).isDirectory()) visit(full);
      else if (keep(relative(ROOT, full))) out.push(relative(ROOT, full));
    }
  };
  if (existsSync(join(ROOT, dir))) visit(join(ROOT, dir));
  return out;
}

const isSource = (rel: string): boolean =>
  /\.(ts|tsx|mts|cts)$/.test(rel) &&
  !/\.test\.(ts|tsx|mts|cts)$/.test(rel) &&
  !/(^|\/)fixtures?(\/|$)/.test(rel);

/**
 * The site's own code. `site/src/demo/` is out: it fetches and grades OTHER
 * people's repositories, so the `docs/…` paths in it (and in its recorded
 * reports) name files of those repositories, not of this one.
 */
const isSiteSource = (rel: string): boolean =>
  isSource(rel) && !rel.startsWith("site/src/demo/");

/**
 * Doc paths that source comments and strings use as EXAMPLES of a user's repo
 * (the linter's own fixtures for "a markdown link to docs/x.md"). They name no
 * page of this repository, so they are not pointers. The list is explicit, not
 * a pattern, so a pointer to a page that was folded or renamed here is still
 * caught: adding a real page name to it is the only way to hide one.
 */
const EXAMPLE_PATHS: ReadonlySet<string> = new Set([
  "docs/./a.md",
  "docs/./style.md",
  "docs//a.md",
  "docs/AGENTS.md",
  "docs/CLAUDE.md",
  "docs/INDEX.md",
  "docs/Style.md",
  "docs/a.md",
  "docs/architecture.md",
  "docs/foo.md",
  "docs/gone.md",
  "docs/guide.md",
  "docs/rules/x.md",
  "docs/style.md",
  "docs/x.md",
  "docs/y.md",
]);

/** The files whose doc pointers this test owns. */
function scannedFiles(): string[] {
  return [
    ...walk("src", isSource),
    ...walk("site/src", isSiteSource),
    ...walk("skills", (rel) => rel.endsWith(".md")),
    "typedoc.json",
  ].filter((rel) => existsSync(join(ROOT, rel)));
}

describe("doc paths named in code", () => {
  test("every docs/<path>.md[#anchor] in src, site/src, skills and typedoc.json resolves", () => {
    const refs = scannedFiles().flatMap((rel) =>
      docRefsIn(readFileSync(join(ROOT, rel), "utf-8"), rel),
    );
    expect(refs.length).toBeGreaterThan(0);
    const pointers = refs.filter((r) => !EXAMPLE_PATHS.has(r.doc));
    expect(pointers.length).toBeGreaterThan(0);
    expect(deadRefs(pointers, ROOT)).toEqual([]);
  });

  test("the example list names no page that exists", () => {
    // A listed path that became a real page would silently exempt real pointers.
    expect([...EXAMPLE_PATHS].filter((d) => existsSync(join(ROOT, d)))).toEqual(
      [],
    );
  });

  // Guards: the check is not inert. A dead path and a dead anchor are each caught,
  // and a live path with a live anchor is not.
  test("fires on a dead path and a dead anchor, stays silent on a live one", () => {
    const live = docRefsIn(
      "see docs/cli.md#exit-codes and docs/cli.md",
      "fixture.ts",
    );
    expect(deadRefs(live, ROOT)).toEqual([]);

    const dead = docRefsIn(
      "see docs/no-such-page.md and docs/cli.md#no-such-heading-anywhere",
      "fixture.ts",
    );
    expect(deadRefs(dead, ROOT)).toEqual([
      "fixture.ts: docs/no-such-page.md does not exist",
      "fixture.ts: docs/cli.md has no heading for #no-such-heading-anywhere",
    ]);
  });

  test("placeholders and globs are not references", () => {
    expect(
      docRefsIn("docs/rules/<id>.md docs/**/*.md docs/${x}.md", "f"),
    ).toEqual([]);
  });

  test("repeated headings get GitHub's numeric suffixes", () => {
    expect([...anchorsOf("# A\n\n## Same\n\n## Same\n")]).toEqual([
      "a",
      "same",
      "same-1",
    ]);
  });
});
