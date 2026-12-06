/**
 * Every `docs/<path>.md` (and `docs/<path>.md#<anchor>`) that code points at exists.
 *
 * `npm run docs:links` checks links INSIDE markdown. A doc path written in a
 * source comment, a CLI message, a site component, a skill or typedoc.json is
 * invisible to it, so folding or renaming a doc page left such pointers dead
 * until a user followed one. This module reads those places and checks each
 * reference against the tree: the file must exist, and an anchor must match a
 * heading of that file.
 *
 * ONE implementation, TWO callers: `doc-paths-in-code.test.ts` (root suite:
 * src, skills, typedoc.json) and `site/scripts/check-doc-paths.ts` (site
 * suite: site/src). The site half runs site-side because the `root` CI filter
 * goes false for a site-only diff, so a root test reading site/ is skipped on
 * exactly the change that breaks it (#1061; `src/ci-path-filter.test.ts`
 * holds that invariant). The dependency points site → root, never back.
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
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import GithubSlugger from "github-slugger";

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

/** Files under `dir` (relative to `root`) that pass `keep`, skipping dependency and build folders. */
export function walk(
  root: string,
  dir: string,
  keep: (rel: string) => boolean,
): string[] {
  const out: string[] = [];
  const visit = (abs: string): void => {
    for (const name of readdirSync(abs)) {
      if (name === "node_modules" || name === "dist" || name === ".git") {
        continue;
      }
      const full = join(abs, name);
      if (statSync(full).isDirectory()) visit(full);
      else if (keep(relative(root, full))) out.push(relative(root, full));
    }
  };
  if (existsSync(join(root, dir))) visit(join(root, dir));
  return out;
}

/** TypeScript source that is neither a test nor a fixture. */
export const isSource = (rel: string): boolean =>
  /\.(ts|tsx|mts|cts)$/.test(rel) &&
  !/\.test\.(ts|tsx|mts|cts)$/.test(rel) &&
  !/(^|\/)fixtures?(\/|$)/.test(rel);

/**
 * Doc paths that source comments and strings use as EXAMPLES of a user's repo
 * (the linter's own fixtures for "a markdown link to docs/x.md"). They name no
 * page of this repository, so they are not pointers. The list is explicit, not
 * a pattern, so a pointer to a page that was folded or renamed here is still
 * caught: adding a real page name to it is the only way to hide one.
 */
export const EXAMPLE_PATHS: ReadonlySet<string> = new Set([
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

/** What one scan found: how many references and pointers it saw, and what is wrong. */
export interface DocPathsVerdict {
  readonly refs: number;
  readonly pointers: number;
  /** Pointers whose page or anchor does not exist. */
  readonly dead: readonly string[];
  /** Example paths that became real pages, which would silently exempt real pointers. */
  readonly liveExamples: readonly string[];
}

/** Check the doc pointers in `files` (relative to `root`), with `examples` exempt. */
export function checkDocPaths(
  root: string,
  files: readonly string[],
  examples: ReadonlySet<string>,
): DocPathsVerdict {
  const refs = files
    .filter((rel) => existsSync(join(root, rel)))
    .flatMap((rel) => docRefsIn(readFileSync(join(root, rel), "utf-8"), rel));
  const pointers = refs.filter((r) => !examples.has(r.doc));
  return {
    refs: refs.length,
    pointers: pointers.length,
    dead: deadRefs(pointers, root),
    liveExamples: [...examples].filter((d) => existsSync(join(root, d))),
  };
}
