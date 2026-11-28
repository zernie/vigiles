/**
 * The disk side of the skill fence (pure half: `src/core/skill-fence.ts`): read
 * the agent files a companion's name could resolve against, and a compiled
 * companion's current bytes. `compile` and `lint` both read through here, so
 * they see the same agents.
 *
 * The walk honours `.vigilesrc.json#exclude` like every walk over the user's
 * repository: an excluded directory is one the user told vigiles not to read,
 * so a name clash inside it is not looked for.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { globSync, type IgnoreLike } from "glob";

import {
  frontmatterScalar,
  readFrontmatter,
} from "../core/frontmatter-read.js";
import type { AgentFileOnDisk } from "../core/skill-fence.js";

/** The two faces of the repo's `ExcludeSet` this walk uses. */
export interface RepoWalk {
  readonly root: string;
  readonly globIgnore: IgnoreLike;
}

/** Every agent file under `globs`, repo-relative with `/` separators. */
export function readFenceAgents(
  globs: readonly string[],
  excludes: RepoWalk,
): readonly AgentFileOnDisk[] {
  const paths = globs.flatMap((g) =>
    globSync(g, { cwd: excludes.root, dot: true, ignore: excludes.globIgnore }),
  );
  return [...new Set(paths.map((p) => p.split(sep).join("/")))]
    .sort((a, b) => a.localeCompare(b))
    .map((path) => {
      const content = readFileSync(resolve(excludes.root, path), "utf-8");
      return {
        path,
        name: frontmatterScalar(readFrontmatter(content), "name") ?? null,
        content,
      };
    });
}

/** A file's text, or null when it is not there. */
export function readIfPresent(root: string, path: string): string | null {
  const abs = resolve(root, path);
  return existsSync(abs) ? readFileSync(abs, "utf-8") : null;
}
