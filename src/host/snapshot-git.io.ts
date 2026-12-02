/**
 * The git calls of a harness-test snapshot (`./snapshot.io.ts`), and its
 * commit mode. Two environments, never mixed:
 *
 * - `user(dir)`: the user's own git with the user's config ON and every
 *   inherited `GIT_*` dropped. Used only to LIST (`ls-files`, `check-attr`):
 *   these run no filter driver and no hook, and the user's ignores are the
 *   point.
 * - `vigiles(dir)`: config off (`./git-env.io.ts`). Used to read stored bytes
 *   (`ls-tree`, `cat-file`) and for everything run in the copy.
 *
 * Commit mode writes a commit's STORED bytes: no attribute, no filter. A path
 * a filter (LFS) owns stores a pointer, so it is refused rather than handed to
 * the run as content.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { WorkspaceRefusal } from "../core/world-refusal.js";
import { gitEnv } from "./git-env.io.js";

/** A refusal raised inside the snapshot, caught at its edge. */
export class SnapshotRefusal extends Error {
  constructor(readonly refusal: WorkspaceRefusal) {
    super(refusal.kind);
  }
}

/** Where a git process runs, with which environment and stdin. */
export interface GitCall {
  readonly cwd: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly input?: string;
}

const MAX_BUFFER = 1024 * 1024 * 1024;

/** Run git; its stdout. Throws on a non-zero exit. */
export function git(call: GitCall, args: readonly string[]): Buffer {
  return execFileSync("git", args, {
    cwd: call.cwd,
    env: call.env,
    input: call.input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: MAX_BUFFER,
  });
}

/** The user's git: their config on, every inherited `GIT_*` dropped. */
export const user = (cwd: string, input?: string): GitCall => ({
  cwd,
  env: Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  ),
  ...(input === undefined ? {} : { input }),
});

/** vigiles's git: the user's global and system config off. */
export const vigiles = (cwd: string, input?: string): GitCall => ({
  cwd,
  env: gitEnv(),
  ...(input === undefined ? {} : { input }),
});

/** NUL-separated output, empty fields dropped. */
export const split0 = (b: Buffer): readonly string[] =>
  b
    .toString("utf-8")
    .split("\0")
    .filter((s) => s !== "");

/** One `ls-files -s` / `ls-tree` entry. */
export interface Entry {
  readonly mode: string;
  readonly sha: string;
  readonly path: string;
}

/** One `<mode> <sha> <stage>\t<path>` or `<mode> <type> <sha>\t<path>` line. */
function parseEntry(line: string): Entry {
  const tab = line.indexOf("\t");
  const [mode = "", ...rest] = line.slice(0, tab).split(" ");
  const sha = rest.find((r) => r.length >= 40) ?? "";
  return { mode, sha, path: line.slice(tab + 1) };
}

/** Entries by path: a conflicted path lists one line per stage, kept once. */
export function parseEntries(lines: readonly string[]): readonly Entry[] {
  const byPath = new Map(
    lines.map((l) => parseEntry(l)).map((e) => [e.path, e]),
  );
  return [...byPath.values()];
}

export const GITLINK = "160000";

/** Refuse when `dir/path` holds no checked-out repository. */
export function refuseUnlessCheckedOut(dir: string, path: string): void {
  if (!existsSync(join(dir, path, ".git")))
    throw new SnapshotRefusal({ kind: "submodule-not-checked-out", path });
}

/**
 * The paths of `paths` a filter owns at `ref` (`check-attr filter` set to
 * anything). The attributes are read from `ref`'s tree (`--source`, git 2.40),
 * not the working tree, which may have dropped the rule since.
 */
function filteredPaths(
  dir: string,
  ref: string,
  paths: readonly string[],
): readonly string[] {
  if (paths.length === 0) return [];
  const out = split0(
    git(user(dir, paths.join("\0")), [
      "check-attr",
      `--source=${ref}`,
      "-z",
      "--stdin",
      "filter",
    ]),
  );
  // Triples: path, attribute, value.
  return paths.filter((_, i) => {
    const value = out[i * 3 + 2];
    return value !== "unspecified" && value !== "unset";
  });
}

/** One blob of a `cat-file --batch` stream at `at`: its bytes and where the next starts. */
function nextBlob(
  out: Buffer,
  at: number,
): { readonly bytes: Buffer; readonly next: number } {
  const nl = out.indexOf(0x0a, at);
  const size = Number(out.subarray(at, nl).toString("utf-8").split(" ")[2]);
  return {
    bytes: out.subarray(nl + 1, nl + 1 + size),
    next: nl + 1 + size + 1,
  };
}

/** The stored bytes of each blob, in order, from one `cat-file --batch`. */
function readBlobs(dir: string, shas: readonly string[]): readonly Buffer[] {
  if (shas.length === 0) return [];
  const out = git(vigiles(dir, `${shas.join("\n")}\n`), [
    "cat-file",
    "--batch",
  ]);
  // Each header names its blob's size, so blob n starts where n-1 ended.
  return shas.reduce<{ readonly at: number; readonly blobs: Buffer[] }>(
    (acc) => {
      const blob = nextBlob(out, acc.at);
      // eslint-disable-next-line functional/immutable-data -- a local accumulator: blob n starts where n-1 ended, so the walk is sequential, and copying the array per blob is quadratic
      acc.blobs.push(blob.bytes);
      return { at: blob.next, blobs: acc.blobs };
    },
    { at: 0, blobs: [] },
  ).blobs;
}

function writeBlob(dest: string, e: Entry, bytes: Buffer): void {
  const to = join(dest, e.path);
  mkdirSync(dirname(to), { recursive: true });
  if (e.mode === "120000") symlinkSync(bytes.toString("utf-8"), to);
  else writeFileSync(to, bytes, { mode: e.mode === "100755" ? 0o755 : 0o644 });
}

/** Refuse a commit whose blobs a filter (LFS) owns: the stored bytes are pointers. */
function refuseFiltered(
  dir: string,
  ref: string,
  blobs: readonly Entry[],
): void {
  const paths = filteredPaths(
    dir,
    ref,
    blobs.map((e) => e.path),
  );
  if (paths.length > 0)
    throw new SnapshotRefusal({ kind: "filtered-content-in-commit", paths });
}

/** `ref`'s stored bytes of `dir`, written into `dest`; submodules at their own commit. */
export function copyCommit(dir: string, ref: string, dest: string): void {
  const entries = parseEntries(
    split0(git(vigiles(dir), ["ls-tree", "-r", "-z", ref])),
  );
  const blobs = entries.filter((e) => e.mode !== GITLINK);
  refuseFiltered(dir, ref, blobs);
  const bytes = readBlobs(
    dir,
    blobs.map((e) => e.sha),
  );
  blobs.forEach((e, i) => {
    writeBlob(dest, e, bytes[i] ?? Buffer.alloc(0));
  });
  entries
    .filter((e) => e.mode === GITLINK)
    .forEach((e) => {
      refuseUnlessCheckedOut(dir, e.path);
      copyCommit(join(dir, e.path), e.sha, join(dest, e.path));
    });
}
