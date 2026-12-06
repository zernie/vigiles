/**
 * Find the dangerous paths that already exist under a directory a confined
 * run may write (`caller-dir`), so each can be denied. The names and depth are
 * srt's (`src/core/srt-dangerous.ts`); this file only walks the disk.
 *
 * The walk uses `lstat` and never follows a link, skips `node_modules` as srt
 * does, and stops descending at a dangerous entry, which is denied whole. It
 * lists one level below srt's depth, as srt's ripgrep call does, so the
 * `.git/hooks` of a repository at the deepest level is still found.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { SRT_DENY_DEPTH, isDangerousEntry } from "../core/srt-dangerous.js";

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

/** Dangerous paths under `dir`, as absolute paths, deepest search `depth` levels. */
function walk(dir: string, rel: string, depth: number): readonly string[] {
  if (depth === 0) return [];
  return entries(join(dir, rel)).flatMap((name) => {
    const r = rel === "" ? name : `${rel}/${name}`;
    if (isDangerousEntry(r)) return [join(dir, r)];
    if (name === "node_modules" || !isRealDir(join(dir, r))) return [];
    return walk(dir, r, depth - 1);
  });
}

/** Every existing path under `dir` that srt would protect, absolute, sorted. */
export function existingDangerousPaths(dir: string): readonly string[] {
  return [...walk(dir, "", SRT_DENY_DEPTH + 1)].sort((a, b) =>
    a.localeCompare(b),
  );
}
