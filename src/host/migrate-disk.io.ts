/**
 * The machine's {@link MigrateDisk}: the files `testbud migrate` reads, writes
 * and moves. One syscall per method, nothing cached; the io layer, where
 * `node:fs` and `glob` are legal.
 */
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { globSync } from "glob";
import { sort } from "remeda";
import type { MigrateDisk } from "../core/migrate.js";

/** Whether `path` is a symbolic link; a dangling one is. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

const byName = (a: string, b: string): number => a.localeCompare(b);

/** The disk under the running process. */
export const nodeMigrateDisk: MigrateDisk = {
  exists: existsSync,
  read: (path) => readFileSync(path, "utf-8"),
  write: (path, text) => {
    writeFileSync(path, text);
  },
  rename: renameSync,
  list: (path) => sort(readdirSync(path), byName),
  linkTarget: (path) => (isLink(path) ? readlinkSync(path) : null),
  relink: (path, target) => {
    unlinkSync(path);
    symlinkSync(target, path);
  },
  files: (root, pattern, ignore) =>
    sort(
      globSync(pattern, {
        cwd: root,
        dot: true,
        nodir: true,
        posix: true,
        ignore,
      }),
      byName,
    ),
};
