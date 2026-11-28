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

/** Whether `rel` (relative to the `.gitignore`'s directory) is a literal entry or under one. */
function matchesEntry(rel: string, entry: string): boolean {
  const anchored = entry.startsWith("/") || entry.slice(0, -1).includes("/");
  const name = entry.replace(/^\//, "").replace(/\/$/, "");
  return anchored
    ? rel === name || rel.startsWith(`${name}/`)
    : rel.split("/").includes(name);
}

/**
 * Whether `path` is a literal entry, or under one, of the `.gitignore` of any
 * directory above it, each entry read from its own directory as git does.
 */
export function isGitignored(
  path: string,
  gitignore: KeptOutTree["gitignore"],
): boolean {
  return ancestors(path).some((dir) => {
    const rel = dir === "" ? path : path.slice(dir.length + 1);
    return literalIgnores(gitignore(dir)).some((e) => matchesEntry(rel, e));
  });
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
