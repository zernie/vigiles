/**
 * The disk view: the machine's {@link FileView}, over a directory on disk.
 *
 * Every answer is one or two syscalls, made when asked. Nothing is cached: a
 * caller that writes files between two questions (a behavioural scan runs the
 * agent between scans) gets the disk as it is now.
 *
 * Semantics are `src/fs-walk.ts`'s: `lstat` describes the ENTRY (is it a
 * link?), `stat` describes what a link points at, and `realpath` names it.
 * Paths absent for an ordinary reason (`ENOENT`, `ENOTDIR`) are `missing`;
 * any other failure (a loop of links, `ELOOP`; a name too long,
 * `ENAMETOOLONG`) is `unreadable` with its code, never folded into `missing`.
 * `list` answers in readdir order; `glob` is glob's `globSync` verbatim.
 *
 * The io layer: `node:fs` and `glob` are legal here and nowhere on the scan
 * path above it.
 */
import {
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  type Stats,
} from "node:fs";
import { join, resolve } from "node:path";
import { globSync } from "glob";

import type {
  EntryOutcome,
  FileView,
  GlobOptions,
  IgnoreTest,
  LinkTarget,
  ListOutcome,
  ReadOutcome,
  ViewEntry,
} from "../core/file-view.js";

/** Codes that mean "nothing is there", not "something is there and fails". */
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

function codeOf(e: unknown): string {
  return e instanceof Error && "code" in e && typeof e.code === "string"
    ? e.code
    : "EUNKNOWN";
}

type Failure =
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly code: string };

function failure(e: unknown): Failure {
  const code = codeOf(e);
  return ABSENT.has(code) ? { kind: "missing" } : { kind: "unreadable", code };
}

/** What a link points at, through the link; `dangling` when it resolves nowhere. */
function linkTarget(path: string): LinkTarget {
  try {
    const st = statSync(path);
    const real = realpathSync(path);
    if (st.isFile()) return { kind: "file", size: st.size, real };
    return st.isDirectory() ? { kind: "dir", real } : { kind: "other", real };
  } catch {
    return { kind: "dangling" };
  }
}

function viewEntry(path: string, st: Readonly<Stats>): ViewEntry {
  if (st.isSymbolicLink())
    return {
      kind: "symlink",
      target: readlinkSync(path),
      resolved: linkTarget(path),
    };
  if (st.isFile()) return { kind: "file", size: st.size };
  return st.isDirectory() ? { kind: "dir" } : { kind: "other" };
}

function entry(path: string): EntryOutcome {
  try {
    return { kind: "present", entry: viewEntry(path, lstatSync(path)) };
  } catch (e) {
    return failure(e);
  }
}

function list(dir: string): ListOutcome {
  try {
    const names = readdirSync(dir);
    return {
      kind: "entries",
      entries: names.flatMap((name) => {
        const at = entry(join(dir, name));
        return at.kind === "present" ? [{ name, entry: at.entry }] : [];
      }),
    };
  } catch (e) {
    return codeOf(e) === "ENOTDIR" ? { kind: "not-a-dir" } : failure(e);
  }
}

function read(path: string): ReadOutcome {
  try {
    return { kind: "text", text: readFileSync(path, "utf8") };
  } catch (e) {
    return codeOf(e) === "EISDIR" ? { kind: "not-a-file" } : failure(e);
  }
}

function realpath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function isPatternList(
  x: readonly string[] | IgnoreTest,
): x is readonly string[] {
  return Array.isArray(x);
}

/** glob's `globSync`, from the port's options: copies of the lists, nothing added. */
function globOn(
  patterns: string | readonly string[],
  opts: GlobOptions,
): readonly string[] {
  const { ignore } = opts;
  return globSync(typeof patterns === "string" ? patterns : [...patterns], {
    cwd: opts.cwd,
    ignore:
      ignore === undefined || !isPatternList(ignore) ? ignore : [...ignore],
    dot: opts.dot,
    nodir: opts.nodir,
    nocase: opts.nocase,
    withFileTypes: false,
  });
}

/** The disk under `dir`, as a {@link FileView}. Stateless. */
export function diskView(dir: string): FileView {
  return { root: resolve(dir), entry, list, read, realpath, glob: globOn };
}
