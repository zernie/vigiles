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
 * descends into — never `node_modules`, and never through a symbolic link
 * on the way down. A link AT a declared path is read by its real path: a
 * folder rules dir that links to `shared/rules` inside the repository is that
 * folder's rules, and its files load. A link whose real path leaves the
 * repository, or resolves nowhere, is neither read nor walked; the same real
 * file reached twice is read once, at the path with no link on it first.
 * Absent `folderInstructionFiles` ⇒ nothing is walked.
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
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { globSync, type FSOption } from "glob";
import { sortBy, uniqueBy } from "remeda";

import {
  folderNamePatterns,
  folderRulesHomePattern,
  type FolderLayout,
} from "../core/folder-instructions.js";

/** A repo-relative path with the real absolute path it resolves to. */
interface Resolved {
  readonly rel: string;
  readonly real: string;
}

/** The real path of `rel` when it resolves inside `realRoot`, else `undefined`. */
function realInside(realRoot: string, rel: string): string | undefined {
  try {
    const real = realpathSync(join(realRoot, rel));
    const up = relative(realRoot, real);
    return up.startsWith("..") || isAbsolute(up) ? undefined : real;
  } catch {
    return undefined;
  }
}

/**
 * Each path resolved inside the repository, one per real path: a path with no
 * link on it first, then the shortest, then by name.
 */
function onePerReal(
  realRoot: string,
  rels: readonly string[],
): readonly Resolved[] {
  const resolved = rels.flatMap((rel) => {
    const real = realInside(realRoot, rel);
    return real === undefined ? [] : [{ rel, real }];
  });
  const ranked = sortBy(
    resolved,
    (r) => r.real !== join(realRoot, r.rel),
    (r) => r.rel.length,
    (r) => r.rel,
  );
  return uniqueBy(ranked, (r) => r.real);
}

/** The text of a resolved regular file, or `undefined`. */
function readFile(r: Resolved): string | undefined {
  try {
    return statSync(r.real).isFile()
      ? readFileSync(r.real, "utf-8")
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

/** The walk's glob options: no dot-directory, no link followed, no `node_modules`. */
function walkOptions(cwd: string, fs: Readonly<FSOption> | undefined) {
  return {
    cwd,
    posix: true,
    dot: false,
    follow: false,
    ignore: "**/node_modules/**",
    ...(fs === undefined ? {} : { fs }),
  } as const;
}

/**
 * Each rule file under a folder's own rules dir. The dir is checked BEFORE
 * anything is listed under it: one that leaves the repository is skipped, and
 * two that are one real dir are walked once, so a link to `/` or a loop costs
 * one `stat`.
 */
function folderRuleFiles(
  realRoot: string,
  home: string,
  fs: Readonly<FSOption> | undefined,
): readonly string[] {
  const homes = globSync(home, walkOptions(realRoot, fs));
  return onePerReal(realRoot, homes).flatMap(({ rel, real }) =>
    globSync("**/*.md", { ...walkOptions(real, fs), nodir: true }).map(
      (sub) => `${rel}/${sub}`,
    ),
  );
}

/**
 * Each folder instruction file below `root`, path → text. `fs` reaches glob
 * only, so a test can watch which directories the walk lists.
 */
export function folderInstructionFiles(
  root: string,
  layout: Readonly<FolderLayout>,
  fs?: Readonly<FSOption>,
): Readonly<Record<string, string>> {
  const names = folderNamePatterns(layout);
  const realRoot = realRootOf(root);
  if (names.length === 0 || realRoot === undefined) return {};
  const home = folderRulesHomePattern(layout);
  const named = globSync([...names], {
    ...walkOptions(realRoot, fs),
    nodir: true,
  }).filter((rel) => rel.includes("/"));
  const ruled = home === null ? [] : folderRuleFiles(realRoot, home, fs);
  const files = onePerReal(realRoot, [...named, ...ruled]).flatMap((r) => {
    const text = readFile(r);
    return text === undefined ? [] : [[r.rel, text] as const];
  });
  return Object.fromEntries(sortBy(files, ([rel]) => rel));
}
