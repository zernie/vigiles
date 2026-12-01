/**
 * The map view: a {@link FileView} over an in-memory map of repo-relative
 * paths to text — what the browser engine holds, and the cheapest view a test
 * can build.
 *
 * Its rules, each pinned by a case in `./file-view-cases.ts` or its own test:
 *
 * - Directories are implied by the keys (`a/b.md` makes `a` a directory); the
 *   root is always a directory. A key that is also an ancestor of another key
 *   is a file, and the keys beneath it are dropped: a disk cannot hold both,
 *   and the choice does not depend on key order.
 * - A file's size is its UTF-8 byte length, as `stat` would give it.
 * - No links and no special files: it never yields `symlink` or `other`, and
 *   nothing in it is `unreadable`.
 * - `list` and `glob` answer in KEY INSERTION ORDER (a directory where the
 *   first key below it puts it), never sorted: the order is the source's, as
 *   readdir's is on disk.
 * - `glob` is minimatch over the keys with glob's own option semantics
 *   ({@link globOver}). Browser-safe: no `node:*`, no `glob`.
 */
import { Minimatch, minimatch } from "minimatch";
import { unique } from "remeda";

import {
  ancestorsOf,
  joinUnder,
  relInside,
  relativeUnder,
  type DirEnt,
  type EntryOutcome,
  type FileView,
  type GlobOptions,
  type IgnoreCandidate,
  type IgnoreTest,
  type ListOutcome,
  type ReadOutcome,
  type ViewEntry,
} from "./file-view.js";

/** One path a glob may return: absolute, and whether it is a directory. */
export interface GlobCandidate {
  readonly path: string;
  readonly dir: boolean;
}

/**
 * glob's string `ignore`, rebuilt on minimatch (glob's `Ignore` class needs
 * glob itself). Same rules: patterns match with `dot: true`, a path is asked
 * as `relative` and as `relative/`, and a pattern ending in `**` also ignores
 * the children of what it matches. Relative patterns only.
 */
function patternIgnore(
  patterns: readonly string[],
  nocase: boolean,
): IgnoreTest {
  const matchers = patterns.map((p) => ({
    m: new Minimatch(p.replace(/^(\.\/)+/, ""), {
      dot: true,
      nocase,
      nocomment: true,
      nonegate: true,
    }),
    children: p === "**" || p.endsWith("/**"),
  }));
  const asked = (c: IgnoreCandidate): string => c.relative() || ".";
  return {
    ignored: (c) =>
      matchers.some(({ m }) => m.match(asked(c)) || m.match(`${asked(c)}/`)),
    childrenIgnored: (c) =>
      matchers.some(({ m, children }) => children && m.match(`${asked(c)}/`)),
  };
}

/** The ignore glob would apply for these options. */
function ignoreOf(opts: GlobOptions): IgnoreTest {
  const { ignore } = opts;
  if (ignore === undefined) return {};
  return isPatternList(ignore)
    ? patternIgnore(ignore, opts.nocase ?? false)
    : ignore;
}

function isPatternList(
  x: readonly string[] | IgnoreTest,
): x is readonly string[] {
  return Array.isArray(x);
}

/**
 * Whether a cwd-relative path is dropped by `ignore`, as glob's walker drops
 * it: the path itself is `ignored`, or a directory the walk passed through on
 * the way (the cwd included) has its children ignored.
 */
function droppedBy(ignore: IgnoreTest, cwd: string, rel: string): boolean {
  const at = (r: string): IgnoreCandidate => ({
    relative: () => r,
    fullpath: () => joinUnder(cwd, r),
  });
  return (
    ignore.ignored?.(at(rel)) === true ||
    ["", ...ancestorsOf(rel)].some(
      (dir) => ignore.childrenIgnored?.(at(dir)) === true,
    )
  );
}

/**
 * glob's answer over a list of candidate paths, in candidate order: each one
 * under `opts.cwd`, relative to it, matching a pattern under minimatch with
 * glob's `dot` and `nocase` (unset: false), not a directory when `nodir`, and
 * not dropped by `ignore`. Duplicates keep their first place. Shared by the
 * map and layered views. Unlike glob, it never returns the cwd itself (glob
 * answers `.` for a bare `**`); no scan glob asks that.
 */
export function globOver(
  candidates: readonly GlobCandidate[],
  patterns: string | readonly string[],
  opts: GlobOptions,
): readonly string[] {
  const list = typeof patterns === "string" ? [patterns] : patterns;
  const mmOpts = { dot: opts.dot ?? false, nocase: opts.nocase ?? false };
  const ignore = ignoreOf(opts);
  // A directory is also asked as `rel/`: glob's walker matches `a` for `a/**`.
  const asked = (rel: string, dir: boolean): readonly string[] =>
    dir ? [rel, `${rel}/`] : [rel];
  const matches = (rel: string, dir: boolean): boolean =>
    list.some((p) => asked(rel, dir).some((r) => minimatch(r, p, mmOpts))) &&
    !droppedBy(ignore, opts.cwd, rel);
  return unique(
    candidates.flatMap((c) => {
      const rel = relativeUnder(opts.cwd, c.path);
      const wanted =
        rel !== undefined && rel !== "" && !(opts.nodir === true && c.dir);
      return wanted && matches(rel, c.dir) ? [rel] : [];
    }),
  );
}

/** UTF-8 byte length, what `stat` reports for the same text on disk. */
export function byteSize(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The keys that survive: normalized, inside `at`, and none below another key. */
function keptFiles(
  files: Readonly<Record<string, string>>,
  at: string,
): ReadonlyMap<string, string> {
  const all = new Map(
    Object.entries(files).flatMap(([k, v]) => {
      const rel = relInside(at, k);
      return rel === undefined || rel === "" ? [] : [[rel, v] as const];
    }),
  );
  return new Map(
    [...all].filter(([k]) => !ancestorsOf(k).some((a) => all.has(a))),
  );
}

/** What a map view knows: its root, its files, and every path in key order. */
interface MapIndex {
  readonly at: string;
  readonly kept: ReadonlyMap<string, string>;
  /** Directories and files, in key insertion order. */
  readonly order: readonly string[];
  readonly dirs: ReadonlySet<string>;
}

function indexOf(
  files: Readonly<Record<string, string>>,
  root: string,
): MapIndex {
  const at = joinUnder(root, "");
  const kept = keptFiles(files, at);
  const order = unique([...kept.keys()].flatMap((k) => [...ancestorsOf(k), k]));
  const dirs = new Set(order.filter((p) => !kept.has(p)));
  return { at, kept, order, dirs };
}

function entryAt(ix: MapIndex, rel: string): ViewEntry | undefined {
  const text = ix.kept.get(rel);
  if (text !== undefined) return { kind: "file", size: byteSize(text) };
  return rel === "" || ix.dirs.has(rel) ? { kind: "dir" } : undefined;
}

/** The repo-relative path of `path` when something is there. */
function relOf(ix: MapIndex, path: string): string | undefined {
  const rel = relativeUnder(ix.at, path);
  return rel !== undefined && entryAt(ix, rel) !== undefined ? rel : undefined;
}

function children(ix: MapIndex, dir: string): readonly DirEnt[] {
  const prefix = dir && `${dir}/`;
  return ix.order
    .filter((p) => p.slice(0, p.lastIndexOf("/") + 1) === prefix)
    .map((p) => {
      const text = ix.kept.get(p);
      return {
        name: p.slice(p.lastIndexOf("/") + 1),
        entry:
          text === undefined
            ? { kind: "dir" }
            : { kind: "file", size: byteSize(text) },
      };
    });
}

function entryIn(ix: MapIndex, path: string): EntryOutcome {
  const rel = relOf(ix, path);
  const entry = rel === undefined ? undefined : entryAt(ix, rel);
  return entry === undefined ? { kind: "missing" } : { kind: "present", entry };
}

function listIn(ix: MapIndex, dir: string): ListOutcome {
  const rel = relOf(ix, dir);
  if (rel === undefined) return { kind: "missing" };
  return ix.kept.has(rel)
    ? { kind: "not-a-dir" }
    : { kind: "entries", entries: children(ix, rel) };
}

function readIn(ix: MapIndex, path: string): ReadOutcome {
  const rel = relOf(ix, path);
  if (rel === undefined) return { kind: "missing" };
  const text = ix.kept.get(rel);
  return text === undefined ? { kind: "not-a-file" } : { kind: "text", text };
}

/** A view of `files` (repo-relative path → text) as if they sat under `root`. */
export function mapView(
  files: Readonly<Record<string, string>>,
  root: string,
): FileView {
  const ix = indexOf(files, root);
  const candidates = ix.order.map((p) => ({
    path: joinUnder(ix.at, p),
    dir: ix.dirs.has(p),
  }));
  return {
    root: ix.at,
    entry: (path) => entryIn(ix, path),
    list: (dir) => listIn(ix, dir),
    read: (path) => readIn(ix, path),
    realpath: (path) => {
      const rel = relOf(ix, path);
      return rel === undefined ? undefined : joinUnder(ix.at, rel);
    },
    glob: (patterns, opts) => globOver(candidates, patterns, opts),
  };
}
