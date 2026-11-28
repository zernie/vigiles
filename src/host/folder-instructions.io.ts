/**
 * Every FOLDER's own instruction file under `root` — the names the layout
 * declares in `folderInstructionFiles`, plus each rule file in a folder's own
 * rules dir (`pkg/.claude/rules/*.md`, from `rulesHome`) — with its contents,
 * keyed by repo-relative POSIX path. The root's own files are left out: those
 * are the launch-time read (`boundedInstructionFiles`).
 *
 * 🔴 THIS IS THE ONE UNBOUNDED WALK, AND THE REASON IS WEIGHT. The discovery
 * bound keeps registering an adapter from widening what vigiles reads; it also
 * kept a 153 KB folder file from ever being weighed. Such a file loads the
 * first time the agent reads a file in its folder and stays until compaction,
 * so its size is real. The walk is narrowed instead: only the declared paths,
 * never through a dot-directory (a `.claude/worktrees/*` checkout is a copy of
 * the repository, not a folder of it) — a declared path such as
 * `.claude/CLAUDE.md` names its own dot segment, which `**` still never
 * descends into — never `node_modules`, never a symlink. Absent
 * `folderInstructionFiles` ⇒ nothing is walked.
 *
 * 🔴 THE REPOSITORY'S `exclude` IS DELIBERATELY NOT A PARAMETER. What the
 * harness loads is decided by files `exclude` may name: a folder's
 * `CLAUDE.md` supersedes the `AGENTS.md` beside it whether or not vigiles
 * reports on it. So the walk reads every declared file, and `exclude` filters
 * only which findings are reported (`measureOnDemand` in `src/scan.ts`).
 *
 * I/O, so it lives here and the composition root hands the result to the
 * on-demand check (`measureOnDemand` in `src/scan.ts`).
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { globSync } from "glob";
import { sortBy } from "remeda";

import { folderInstructionPatterns } from "../core/folder-instructions.js";
import type { PluginLayout } from "../core/layout.js";

/**
 * The text of a regular file reached through no symbolic link, or `undefined`.
 * A link anywhere on the path (`ext/.claude/rules/a.md` with `ext` a link out of
 * the repository) leads to a file that is not this folder's.
 */
function readRegular(realRoot: string, rel: string): string | undefined {
  const abs = join(realRoot, rel);
  try {
    return realpathSync(abs) === abs && lstatSync(abs).isFile()
      ? readFileSync(abs, "utf-8")
      : undefined;
  } catch {
    return undefined;
  }
}

/** The root with its own links resolved, or `undefined` when it is not there. */
function realRootOf(root: string): string | undefined {
  try {
    return realpathSync(root);
  } catch {
    return undefined;
  }
}

/** Each folder instruction file below `root`, path → text. */
export function folderInstructionFiles(
  root: string,
  layout: Pick<
    PluginLayout,
    "folderInstructionFiles" | "rulesDir" | "userSurfaceRoot"
  >,
): Readonly<Record<string, string>> {
  const patterns = folderInstructionPatterns(layout);
  const realRoot = realRootOf(root);
  if (patterns.length === 0 || realRoot === undefined) return {};
  const paths = globSync([...patterns], {
    cwd: root,
    posix: true,
    nodir: true,
    dot: false,
    follow: false,
    ignore: ["**/node_modules/**"],
  }).filter((rel) => rel.includes("/"));
  return Object.fromEntries(
    sortBy(paths, (p) => p).flatMap((rel) => {
      const text = readRegular(realRoot, rel);
      return text === undefined ? [] : [[rel, text] as const];
    }),
  );
}
