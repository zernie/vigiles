/**
 * The global setup beside it (`throwaway-env.ts`): every test in this run
 * sees a temp dir and a HOME inside one throwaway root, never the machine's
 * own. A hook that escapes its sandbox in a test deletes only that root.
 */
import { homedir, tmpdir } from "node:os";
import { relative, isAbsolute } from "node:path";
import { expect, test } from "vitest";

/** Whether `path` is `root` or inside it. */
function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

test("the temp dir and HOME of every test are inside the run's throwaway root", () => {
  const root = process.env.VIGILES_TEST_ROOT;
  // Guards: the global setup ran and named its root.
  expect(root).toBeDefined();
  if (root === undefined) return;
  // Guards: a stray `rm -rf "$TMPDIR"/*` or `~` write lands in the root only.
  expect(inside(tmpdir(), root)).toBe(true);
  expect(inside(homedir(), root)).toBe(true);
  // Guards: the root itself sits in the real temp dir, not in the real HOME.
  expect(inside(root, process.env.VIGILES_REAL_TMPDIR ?? "")).toBe(true);
});
