/**
 * Files a checkout lacks ON PURPOSE: what a `.gitignore` keeps out of git, and
 * a local file made from a committed template beside it. The dead-reference
 * detector (`./instruction-references.ts`) asks this module before it calls a
 * path dead, because a pointer to such a file is right on the author's machine
 * and absent everywhere else. Pure: the `.gitignore` text and the listing are
 * handed in.
 *
 * Only LITERAL `.gitignore` entries are applied, each from the directory its
 * file sits in, as git reads them. A pattern (`*.log`), a negation (`!keep`)
 * and their order are not: `ignore`, the library that implements git's rules,
 * is not a dependency of this package, and half of git's semantics would hide
 * real files. The cost is a missed silence, never a wrong one.
 */
import { groupBy } from "remeda";

import type { DirListing } from "./instruction-imports.js";

/** Where the `.gitignore` files are: its text in a repo-relative directory (`""` is the root). */
export interface KeptOutTree {
  /**
   * The text of the `.gitignore` in a repo-relative directory, or `undefined`
   * when it has none.
   */
  readonly gitignore: (dir: string) => string | undefined;
}

/** The repo-relative directory of `path` (`""` for a file at the root). */
export const dirOf = (path: string): string => {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
};

/** The directories above `path`, nearest first, ending with the root `""`. */
export function ancestors(path: string): readonly string[] {
  const dir = dirOf(path);
  return dir === "" ? [""] : [dir, ...ancestors(dir)];
}

/**
 * One `.gitignore`'s literal entries, parsed once: `rooted` names a path from
 * the file's own directory (`/cache`, `web/tmp`), `anywhere` a name at any
 * depth (`scratch`). Each maps to whether it names a DIRECTORY only (every
 * entry for it ends in `/`, as git reads `build/`).
 */
export interface IgnoreSet {
  readonly rooted: ReadonlyMap<string, boolean>;
  readonly anywhere: ReadonlyMap<string, boolean>;
}

/** The `.gitignore` text as an {@link IgnoreSet}; parse it once per directory, not per path. */
export function ignoreSetOf(gitignore: string | undefined): IgnoreSet {
  const parsed = literalIgnores(gitignore).map((e) => ({
    rooted: e.startsWith("/") || e.slice(0, -1).includes("/"),
    name: e.replace(/^\//, "").replace(/\/$/, ""),
    dirOnly: e.endsWith("/"),
  }));
  const mapOf = (rooted: boolean): ReadonlyMap<string, boolean> =>
    new Map(
      Object.entries(
        groupBy(
          parsed.filter((e) => e.rooted === rooted),
          (e) => e.name,
        ),
      ).map(([name, group]) => [name, group.every((e) => e.dirOnly)]),
    );
  return { rooted: mapOf(true), anywhere: mapOf(false) };
}

/**
 * Whether one of `keys` is in `names`: every key but the last names a
 * directory above the path, so any entry covers it; the last is the path
 * itself, covered by a directory-only entry only when it is a directory.
 */
function covered(
  names: ReadonlyMap<string, boolean>,
  keys: readonly string[],
  isDir: boolean,
): boolean {
  const last = keys[keys.length - 1] ?? "";
  return (
    keys.slice(0, -1).some((k) => names.has(k)) ||
    (names.has(last) && (isDir || names.get(last) === false))
  );
}

/** Whether `rel` (relative to the `.gitignore`'s directory) is an entry of `set` or under one. */
function inSet(rel: string, set: IgnoreSet, isDir: boolean): boolean {
  const segments = rel.split("/");
  const prefixes = segments.map((_, i) => segments.slice(0, i + 1).join("/"));
  return (
    covered(set.rooted, prefixes, isDir) ||
    covered(set.anywhere, segments, isDir)
  );
}

/**
 * Whether `path` is a literal entry, or under one, of the `.gitignore` of any
 * directory above it, each entry read from its own directory as git does.
 * `ignores` gives a directory's parsed {@link IgnoreSet} (memoize it: the walk
 * asks once per path). `isDir` is false only for a path known to be a file
 * (the tree walk knows); a path that may not exist is taken as either.
 */
export function isGitignored(
  path: string,
  ignores: (dir: string) => IgnoreSet,
  isDir = true,
): boolean {
  return ancestors(path).some((dir) =>
    inSet(dir === "" ? path : path.slice(dir.length + 1), ignores(dir), isDir),
  );
}

/**
 * The marks a committed template of a local file carries: `pr-decisions.md` is
 * filled from `pr-decisions.template.md`, `.env` from `.env.example`.
 */
const TEMPLATE_MARKS: readonly string[] = [
  ...["template", "example", "sample", "dist", "tmpl"],
];

/**
 * Whether `path`'s directory holds a template of it (`<stem>.<mark>.<ext>` or
 * `<name>.<mark>`): the file is made from it locally and is absent from a
 * checkout on purpose.
 */
export function hasTemplateSibling(path: string, list: DirListing): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const [stem, ext] =
    dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const names = new Set(list(dirOf(path)).map((e) => e.name));
  return TEMPLATE_MARKS.some(
    (m) => names.has(`${stem}.${m}${ext}`) || names.has(`${name}.${m}`),
  );
}

/**
 * The literal entries of a `.gitignore`'s text: neither a comment, a negation
 * nor a pattern (`*`, `?`, `[`), so each one names exactly one path. A pattern
 * is left out rather than half-implemented: the cost is a missed silence, not
 * a wrong one.
 */
export function literalIgnores(
  gitignore: string | undefined,
): readonly string[] {
  return (gitignore ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#") && !l.startsWith("!"))
    .filter((l) => !/[*?[\\]/.test(l));
}
