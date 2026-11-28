/**
 * The disk side of the skill fence (pure half: `src/core/skill-fence.ts`): read
 * the agent files a companion's name could resolve against, and a compiled
 * companion's current bytes. `compile` and `lint` both read through here, so
 * they see the same agents.
 *
 * The walk does NOT honour `.vigilesrc.json#exclude`, unlike the walks that
 * decide what vigiles reports on. This one models what the HARNESS resolves an
 * agent name against, and the harness does not read vigiles's config: an
 * excluded agent directory still wins a name lookup, and an excluded hand-written
 * file at the companion's path would still be overwritten. Only directories no
 * harness loads agents from are skipped.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { globSync } from "glob";

import {
  frontmatterScalar,
  readFrontmatter,
} from "../core/frontmatter-read.js";
import type { AgentFileOnDisk } from "../core/skill-fence.js";

/** Never an agent home: dependencies and git's own store. */
const NOT_AGENT_HOMES = ["**/node_modules/**", "**/.git/**"];

/** Every agent file under `globs`, repo-relative with `/` separators. */
export function readFenceAgents(
  globs: readonly string[],
  root: string,
): readonly AgentFileOnDisk[] {
  const paths = globs.flatMap((g) =>
    globSync(g, { cwd: root, dot: true, ignore: NOT_AGENT_HOMES }),
  );
  return [...new Set(paths.map((p) => p.split(sep).join("/")))]
    .sort((a, b) => a.localeCompare(b))
    .map((path) => {
      const content = readFileSync(resolve(root, path), "utf-8");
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
