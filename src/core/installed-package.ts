/**
 * installed-package.ts — does a skill come from a package installed into this
 * repository's `node_modules`, and if so, which one? (#752)
 *
 * `vigiles init` links each shipped skill as `.claude/skills/<name>` →
 * `node_modules/vigiles/skills/<name>`, so the harness loads it in every clone.
 * Those skills are the package's work: grading them in the repo's Safety ring
 * dropped a clean repo from A to C on the first `init`.
 *
 * 🔴 A WRONG "dependency" IS A SILENT GREEN, so the test is narrow. The REAL
 * path (every link resolved) must lie inside `<root>/node_modules/`, and the
 * nearest `package.json` above it inside that folder names the package. So:
 *
 *   own workspace package   node_modules/@me/ops → packages/ops: the real path
 *                           is `packages/ops/…`, outside node_modules → own
 *   a committed folder      tools/node_modules/x: not the root's node_modules → own
 *   a hoisted install       ../../node_modules/…: outside the root → own (graded)
 *   pnpm                    node_modules/.pnpm/vigiles@1/node_modules/vigiles/… →
 *                           the nearest package.json names `vigiles`
 *   anything unreadable     → own
 *
 * Known gap: a repository that COMMITS its root `node_modules/` can make its own
 * file look installed. `npm ci` deletes that folder before installing.
 */
import { dirname, join, relative, sep } from "node:path";

import type { FileView } from "./file-view.js";

/** The `name` of the `package.json` at `dir`, when it reads as one. */
function packageName(
  view: Pick<FileView, "read">,
  dir: string,
): string | undefined {
  const at = view.read(join(dir, "package.json"));
  if (at.kind !== "text") return undefined;
  try {
    return nameField(JSON.parse(at.text));
  } catch {
    return undefined;
  }
}

/** A non-empty string `name` field of a parsed JSON value. */
function nameField(parsed: unknown): string | undefined {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const name: unknown = "name" in parsed ? parsed.name : undefined;
  return typeof name === "string" && name !== "" ? name : undefined;
}

/** The nearest package name from `dir` up to, not including, `stop`. */
function nearestPackage(
  view: Pick<FileView, "read">,
  dir: string,
  stop: string,
): string | undefined {
  if (dir === stop || !dir.startsWith(stop + sep)) return undefined;
  return packageName(view, dir) ?? nearestPackage(view, dirname(dir), stop);
}

/**
 * The installed package a skill directory comes from, or `undefined` when the
 * skill is the repository's own (see the module header for every case).
 */
export function installedPackageOf(
  view: Pick<FileView, "read" | "realpath">,
  root: string,
  skillDir: string,
): string | undefined {
  const base = view.realpath(root);
  const real = view.realpath(skillDir);
  if (base === undefined || real === undefined) return undefined;
  const modules = join(base, "node_modules");
  if (relative(modules, real).split(sep)[0] === "..") return undefined;
  return nearestPackage(view, real, modules);
}
