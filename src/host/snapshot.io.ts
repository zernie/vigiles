/**
 * The machine side of a harness-test world: carry out the plan of
 * `src/core/harness-world.ts` by copying a project (and each extension that
 * lives outside it) into the run directory, then digest the copy.
 *
 * The rule: the USER's own git, with the user's own config, decides which
 * paths are copied; vigiles decides nothing about ignores and runs nothing
 * that hashes or filters in the user's repo.
 *
 * - Listing (`./snapshot-git.io.ts` `user`): `ls-files -s` (tracked, with
 *   modes), `ls-files -o --exclude-standard` (untracked, not ignored),
 *   `ls-files -d` (deleted in the work tree, skipped). So `.gitignore`,
 *   `.git/info/exclude` and `core.excludesFile` all apply.
 * - Copying is byte for byte, so no attribute (`export-ignore`,
 *   `export-subst`) and no filter (LFS) runs: the run sees the bytes on disk.
 * - A gitlink (a submodule) and an untracked nested repo are recursed with
 *   their own `ls-files`, so their own ignores apply.
 * - A link that leaves the copy refuses the run; the check walks the built
 *   copy (`escapingLinks`), before any ignored path is copied through it.
 * - The digest is computed IN THE COPY with the user's config off: `git
 *   init`, `update-index --add`, `write-tree`, then a commit with a fixed
 *   author and date, so `git status` in the copy is clean and the tree id
 *   names exactly the bytes the run saw.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import * as Result from "effect/Result";

import type {
  PlannedExtension,
  PlannedProject,
} from "../core/harness-world.js";
import type { RelPath } from "../core/project.js";
import type { WorkspaceRefusal } from "../core/world-refusal.js";
import { escapingLinks } from "./link-probe.io.js";
import {
  copyCommit,
  git,
  GITLINK,
  parseEntries,
  refuseUnlessCheckedOut,
  SnapshotRefusal,
  split0,
  user,
  vigiles,
} from "./snapshot-git.io.js";

/** A copy's digest (its git tree id), or why it could not be made. */
export type SnapshotResult = Result.Result<string, WorkspaceRefusal>;

function isWorkTree(dir: string): boolean {
  try {
    git(user(dir), ["rev-parse", "--is-inside-work-tree"]);
    return true;
  } catch {
    return false;
  }
}

function refuseUnlessWorkTree(dir: string): void {
  if (!isWorkTree(dir))
    throw new SnapshotRefusal({ kind: "not-a-git-work-tree", dir });
}

/** Copy one path as it is on disk: a link stays a link, a file keeps its mode. */
function copyEntry(src: string, dest: string, path: string): void {
  const from = join(src, path);
  const st = lstatSync(from, { throwIfNoEntry: false });
  if (st === undefined) return;
  const to = join(dest, path);
  mkdirSync(dirname(to), { recursive: true });
  if (st.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
  else if (st.isFile()) copyFileSync(from, to);
}

/** Recurse into a submodule or nested repo, or refuse one not checked out. */
function copyNested(src: string, dest: string, path: string): void {
  refuseUnlessCheckedOut(src, path);
  copyWorkTree(join(src, path), join(dest, path));
}

const listed = (src: string, args: readonly string[]): readonly string[] =>
  split0(git(user(src), ["ls-files", "-z", ...args]));

/** The working tree of `src` as its git lists it, copied into `dest`. */
function copyWorkTree(src: string, dest: string): void {
  const tracked = parseEntries(listed(src, ["-s"]));
  const deleted = new Set(listed(src, ["-d"]));
  // A gitlink with no work tree is listed as deleted too; it must reach copyNested.
  tracked
    .filter((t) => t.mode === GITLINK || !deleted.has(t.path))
    .forEach((e) => {
      if (e.mode === GITLINK) copyNested(src, dest, e.path);
      else copyEntry(src, dest, e.path);
    });
  listed(src, ["-o", "--exclude-standard"]).forEach((path) => {
    if (path.endsWith("/")) copyNested(src, dest, path.slice(0, -1));
    else copyEntry(src, dest, path);
  });
}

/** Every file and link under `root`, relative, without any `.git`. */
function filesUnder(root: string, rel = ""): readonly string[] {
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
    if (e.name === ".git") return [];
    const path = rel === "" ? e.name : `${rel}/${e.name}`;
    return e.isDirectory() ? filesUnder(root, path) : [path];
  });
}

const FIXED_DATE = "2000-01-01T00:00:00Z";

/** The tree id of `dest`, committed in the copy with a fixed author and date. */
function digest(dest: string): string {
  const base = vigiles(dest);
  const call = {
    ...base,
    env: {
      ...base.env,
      GIT_AUTHOR_DATE: FIXED_DATE,
      GIT_COMMITTER_DATE: FIXED_DATE,
    },
  };
  const files = filesUnder(dest);
  git(call, ["init", "-q"]);
  const index = { ...call, input: files.join("\0") };
  git(index, ["update-index", "--add", "-z", "--stdin"]);
  const tree = git(call, ["write-tree"]).toString("utf-8").trim();
  const commit = git(call, ["commit-tree", tree, "-m", "vigiles snapshot"]);
  git(call, ["update-ref", "HEAD", commit.toString("utf-8").trim()]);
  return tree;
}

function refuseEscapingLinks(dest: string): void {
  const links = escapingLinks(dest);
  if (links.length > 0)
    throw new SnapshotRefusal({ kind: "link-outside-world", links });
}

/** Refuse an `includeIgnored` entry git tracks (already copied) or that is not there. */
function refuseInvalidIgnored(src: string, path: RelPath): void {
  const tracked = listed(src, ["--", path]).length > 0;
  if (tracked || !existsSync(join(src, path)))
    throw new SnapshotRefusal({
      kind: "include-ignored-invalid",
      path,
      why: tracked ? "tracked" : "missing",
    });
}

/** Byte-copy the named ignored paths; a link inside stays a link. */
function copyIgnored(
  src: string,
  dest: string,
  paths: readonly RelPath[],
): void {
  paths.forEach((path) => {
    refuseInvalidIgnored(src, path);
    cpSync(join(src, path), join(dest, path), {
      recursive: true,
      verbatimSymlinks: true,
    });
  });
}

function writeFiles(
  dest: string,
  files: readonly (readonly [RelPath, string])[],
): void {
  mkdirSync(dest, { recursive: true });
  files.forEach(([path, text]) => {
    mkdirSync(dirname(join(dest, path)), { recursive: true });
    writeFileSync(join(dest, path), text);
  });
}

interface TreeSource {
  readonly dir: string;
  readonly includeIgnored: readonly RelPath[];
  readonly ref?: string;
}

/** A work tree (or one commit of it) copied into `dest`, links checked, ignored paths carried. */
function copyTree(source: TreeSource, dest: string): void {
  refuseUnlessWorkTree(source.dir);
  mkdirSync(dest, { recursive: true });
  if (source.ref === undefined) copyWorkTree(source.dir, dest);
  else copyCommit(source.dir, source.ref, dest);
  refuseEscapingLinks(dest);
  copyIgnored(source.dir, dest, source.includeIgnored);
  refuseEscapingLinks(dest);
}

/**
 * A folder git does not track (a plugin packaged into a temp dir) has nothing
 * ignored, so its faithful copy is all of it. `includeIgnored` names nothing
 * there and is refused rather than dropped.
 */
function copyFolder(source: TreeSource, dest: string): void {
  const path = source.includeIgnored.at(0);
  if (path !== undefined)
    throw new SnapshotRefusal({
      kind: "include-ignored-invalid",
      path,
      why: "no-git",
    });
  cpSync(source.dir, dest, { recursive: true, verbatimSymlinks: true });
  refuseEscapingLinks(dest);
}

function snapshot(
  build: () => void,
  dest: string,
  // eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
): SnapshotResult {
  try {
    build();
    return Result.succeed(digest(dest));
  } catch (e) {
    if (e instanceof SnapshotRefusal) return Result.fail(e.refusal);
    throw e;
  }
}

/** Copy the planned project into `dest` (the run's project dir) and digest it. */
export function snapshotProject(
  project: PlannedProject,
  dest: string,
  // eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
): SnapshotResult {
  return snapshot(() => {
    if (project.kind === "fixture") {
      writeFiles(dest, project.files);
      return;
    }
    copyTree(project, dest);
    writeFiles(dest, project.overlay);
  }, dest);
}

/** Copy an extension that lives outside the project into its own dir and digest it. */
export function snapshotExtension(
  ext: PlannedExtension,
  // eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
): SnapshotResult {
  const source = { dir: ext.source, includeIgnored: ext.includeIgnored };
  return snapshot(() => {
    if (isWorkTree(ext.source)) copyTree(source, ext.loadDir);
    else copyFolder(source, ext.loadDir);
  }, ext.loadDir);
}
