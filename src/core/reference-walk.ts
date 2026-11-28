/**
 * The ONE walk of the whole tree the dead-reference detector makes: every path
 * a suffix match may land on (`web/README.md` resolves to
 * `packages/web/README.md`). Pure over the {@link DirListing} port, so the disk
 * engine and the browser twin walk the same way.
 *
 * 🔴 A SYMLINK IS LISTED, NEVER ENTERED. A link to `.` made the walk recurse
 * until the stack or the memory gave out (a 20k-file repository with one
 * `ln -s . loop` took 66.6 s, two loops did not finish in 120 s at 3.4 GB), and
 * a link out of the repository let a file elsewhere on the machine satisfy a
 * suffix match. The target of an in-repository link is walked where it really
 * is; an outward one is not this repository's to judge.
 *
 * Also left out: what a build or a package manager writes, a vendored or
 * fixture tree (its files are another repository's, and would satisfy a
 * suffix match a reader of THIS repository cannot follow), and whatever the
 * caller's `skip` names — `.vigilesrc.json#exclude` and the `.gitignore`.
 */
import type { DirEntry, DirListing } from "./instruction-imports.js";
import { OUTPUT_DIRS } from "./reference-shape.js";

/**
 * Directory names that hold another project's tree: a vendored copy, a test
 * fixture that names missing files on purpose, a package manager's store.
 */
export const FOREIGN_TREE_DIRS: ReadonlySet<string> = new Set([
  ...["vendor", "third_party", "third-party", "bower_components", "Pods"],
  ...[".yarn", "fixtures", "__fixtures__", "testdata"],
]);

/** What the walk reads: the listing, and the paths the caller keeps out. */
export interface WalkScope {
  readonly list: DirListing;
  /** A repo-relative path the walk must not return or enter; `isDir` says which kind it is. */
  readonly skip: (path: string, isDir: boolean) => boolean;
}

/** Whether the walk enters a directory it has listed. */
function enters(e: DirEntry): boolean {
  return (
    e.kind === "dir" &&
    e.link === undefined &&
    !OUTPUT_DIRS.has(e.name) &&
    !FOREIGN_TREE_DIRS.has(e.name)
  );
}

/**
 * Whether a listed entry is itself a path the walk returns: a file, or a link
 * it does not enter whose target is inside the repository. A link that leaves
 * it, or resolves nowhere, names nothing a checkout holds.
 */
function returned(e: DirEntry): boolean {
  if (e.link === "outside") return false;
  return e.kind !== "dir" || e.link !== undefined || enters(e);
}

/** Every file and directory path below `dir` the walk may return. */
export function treePaths(scope: WalkScope, dir = ""): readonly string[] {
  return scope.list(dir).flatMap((e) => {
    const p = dir === "" ? e.name : `${dir}/${e.name}`;
    if (scope.skip(p, e.kind === "dir") || !returned(e)) return [];
    return enters(e) ? [p, ...treePaths(scope, p)] : [p];
  });
}
