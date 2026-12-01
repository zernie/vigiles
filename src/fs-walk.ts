/**
 * The disk form of the walk policy's entry question, for the one reader that
 * still holds a path rather than a `FileView`: the hook sidecar reader
 * (`core/sidecar.ts`).
 *
 * The policy itself — `entryOfIn`, the root and skills-folder rules, and
 * why each exists — lives in `core/view-walk.ts`, over the file-view port. This
 * is the same answer from `lstat`/`stat` directly: a symlinked directory is
 * `"skip"`, a symlink to a file is the target's `"file"` and size, and anything
 * unreadable is `"skip"`.
 */
import { lstatSync, statSync } from "node:fs";

import type { Entry } from "./core/view-walk.js";

export type { Entry, EntryKind } from "./core/view-walk.js";

/** `entryOfIn` on the disk, by path. */
export function entryOf(path: string): Entry {
  try {
    if (lstatSync(path).isSymbolicLink()) {
      const target = statSync(path);
      return target.isFile()
        ? { kind: "file", size: target.size }
        : { kind: "skip", size: 0 };
    }
    const st = statSync(path);
    if (st.isDirectory()) return { kind: "dir", size: 0 };
    if (st.isFile()) return { kind: "file", size: st.size };
    return { kind: "skip", size: 0 };
  } catch {
    return { kind: "skip", size: 0 };
  }
}
