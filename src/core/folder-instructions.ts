/**
 * WHICH paths are a folder's own instruction file for a layout: each name the
 * layout declares in `folderInstructionFiles` at any depth below the root, and
 * each rule file in a folder's own rules dir (`pkg/.claude/rules/x.md`). The
 * root's own files are the launch-time read, so a match needs a folder.
 *
 * Pure, so the disk walk (`src/host/folder-instructions.io.ts`) and the browser
 * twin's filter over its file map ({@link folderInstructionsInMap}) run the
 * same globs: never through a dot-directory a pattern does not name, never
 * through `node_modules`.
 */
import { minimatch } from "minimatch";
import { sortBy } from "remeda";

import { rulesHome, type PluginLayout } from "./layout.js";

/** The layout fields the folder walk reads. */
export type FolderLayout = Pick<
  PluginLayout,
  "folderInstructionFiles" | "rulesDir" | "userSurfaceRoot"
>;

/**
 * The globs the walk runs: each declared name at any depth, and each rule file
 * in a folder's own rules dir — the root's is the launch read, so a folder
 * segment must come first. No declared name ⇒ no walk at all.
 */
export function folderInstructionPatterns(
  layout: Readonly<FolderLayout>,
): readonly string[] {
  const names = layout.folderInstructionFiles ?? [];
  if (names.length === 0) return [];
  const home = rulesHome(layout);
  // `**` FIRST: glob follows no symbolic link for a leading `**`, and one for a
  // later one, so `*/**/…` walked a link to `/` (20 s on a 20k-file repository).
  const rules = home === null ? [] : [`**/*/${home}/**/*.md`];
  return [...names.map((n) => `**/${n}`), ...rules];
}

/** Whether a repo-relative path is a folder instruction file of the layout. */
function isFolderInstruction(
  path: string,
  patterns: readonly string[],
): boolean {
  return (
    path.includes("/") &&
    !path.split("/").includes("node_modules") &&
    patterns.some((p) => minimatch(path, p, { dot: false }))
  );
}

/** The folder instruction files in a file map (path → text), the disk walk's twin. */
export function folderInstructionsInMap(
  files: Readonly<Record<string, string>>,
  layout: Readonly<FolderLayout>,
): Readonly<Record<string, string>> {
  const patterns = folderInstructionPatterns(layout);
  const kept = Object.entries(files).filter(([p]) =>
    isFolderInstruction(p, patterns),
  );
  return Object.fromEntries(sortBy(kept, ([p]) => p));
}
