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
 * The glob that finds each folder's own rules dir (`pkg/.claude/rules`), or
 * `null` when the layout has none or declares no folder file. A folder segment
 * comes first: the root's rules dir is the launch read. `**` leads, so glob
 * follows no symbolic link on the way; the dir itself may be one, and the disk
 * walk decides by its real path whether to read under it.
 */
export function folderRulesHomePattern(
  layout: Readonly<FolderLayout>,
): string | null {
  const home = rulesHome(layout);
  return (layout.folderInstructionFiles ?? []).length === 0 || home === null
    ? null
    : `**/*/${home}`;
}

/** The globs of the declared names, each at any depth (`**` leads, as above). */
export function folderNamePatterns(
  layout: Readonly<FolderLayout>,
): readonly string[] {
  return (layout.folderInstructionFiles ?? []).map((n) => `**/${n}`);
}

/**
 * Every file glob of the walk: each declared name at any depth, and each rule
 * file under a folder's own rules dir. No declared name ⇒ no walk at all.
 */
export function folderInstructionPatterns(
  layout: Readonly<FolderLayout>,
): readonly string[] {
  const home = folderRulesHomePattern(layout);
  return [
    ...folderNamePatterns(layout),
    ...(home === null ? [] : [`${home}/**/*.md`]),
  ];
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
