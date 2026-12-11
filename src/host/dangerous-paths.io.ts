/**
 * Find the dangerous paths that already exist under a directory a confined
 * run may write (`caller-dir`), so each can be denied. The names are srt's;
 * the depth is vigiles's own, counted in FOLDERS holding a dangerous name
 * (`DANGEROUS_HOLDER_DEPTH`, `src/core/srt-dangerous.ts`): a repository three
 * folders down (`a/b/c/.git/hooks`, `a/b/c/.git/config`) and an rc file in the
 * same folder (`a/b/c/.bashrc`) are both found. That is deeper than srt's own
 * walk, which stops at a repository one folder down; vigiles denies through its
 * own `denyWrite` list, so srt's depth does not bound it. This file only walks
 * the disk.
 *
 * The walk uses `lstat` and never follows a link, skips `node_modules` as srt
 * does, and stops descending at a dangerous entry, which is denied whole.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

import {
  DANGEROUS_HOLDER_DEPTH,
  MAX_DANGEROUS_SEGMENTS,
  dangerousHolderDepth,
} from "../core/srt-dangerous.js";

/** The entries of `dir`, or none when it cannot be read (gone, or no permission). */
function entries(dir: string): readonly string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function isRealDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Dangerous paths under `dir`, as absolute paths: each whose holding folder is
 * at most {@link DANGEROUS_HOLDER_DEPTH} folders down. `segments` is how many
 * more path segments the walk may still list.
 */
function walk(dir: string, rel: string, segments: number): readonly string[] {
  if (segments === 0) return [];
  return entries(join(dir, rel)).flatMap((name) => {
    const r = rel === "" ? name : `${rel}/${name}`;
    const holder = dangerousHolderDepth(r);
    if (holder !== undefined)
      return holder <= DANGEROUS_HOLDER_DEPTH ? [join(dir, r)] : [];
    if (name === "node_modules" || !isRealDir(join(dir, r))) return [];
    return walk(dir, r, segments - 1);
  });
}

/**
 * Every existing dangerous path under `dir` whose holding folder is at most
 * {@link DANGEROUS_HOLDER_DEPTH} folders down, absolute, sorted.
 */
export function existingDangerousPaths(dir: string): readonly string[] {
  // The deepest name to list is a multi-segment one (`.git/hooks`) held by a
  // folder at the deepest depth: that many folders, plus its own segments.
  return [
    ...walk(dir, "", DANGEROUS_HOLDER_DEPTH + MAX_DANGEROUS_SEGMENTS),
  ].sort((a, b) => a.localeCompare(b));
}
