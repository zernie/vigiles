/**
 * Where compiled hooks and their stamps live — the one owner of these two
 * paths. A leaf module, so the writer (`compile`), the runtime and the
 * hook-line plan can all import it without importing each other.
 */

/** The directory `compile` reads hook sources from, repo-relative. */
export const HOOKS_DIR = ".vigiles/hooks";

/** A hook source in {@link HOOKS_DIR}, by its file name, as a repo-relative reference. */
export const hookRef = (name: string): string => `${HOOKS_DIR}/${name}`;

/**
 * The file name of a canonical repo-relative reference whose directory IS
 * {@link HOOKS_DIR}, else `undefined` — the one answer to "is this a hook-dir
 * entry?" for `compile`, the stamp repair line, `lint` and the scan, so they
 * cannot disagree on it (`one-detector-no-drift`). Canonical is what every
 * caller already holds (`normalizeHookRef`, a scan key): POSIX, no `./`, no `..`.
 */
export function hookDirEntry(ref: string): string | undefined {
  const slash = ref.lastIndexOf("/");
  const name = ref.slice(slash + 1);
  return ref.slice(0, slash) === HOOKS_DIR && name !== "" ? name : undefined;
}

/**
 * The stamp sidecar a hook's compile writes, as a repo-relative reference
 * (`.vigiles/hooks/<basename>.json`). `hookStampPath` resolves it; the hook-line
 * plan names it.
 */
export function hookStampRef(hookFile: string): string {
  // Either separator: a Windows path names the same sidecar.
  const base = hookFile.replace(/\\/g, "/").split("/").at(-1) ?? hookFile;
  return `${hookRef(base)}.json`;
}
