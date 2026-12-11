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
  const root = process.env.TESTBUD_TEST_ROOT;
  // Guards: the global setup ran and named its root.
  expect(root).toBeDefined();
  if (root === undefined) return;
  // Guards: a stray `rm -rf "$TMPDIR"/*` or `~` write lands in the root only.
  expect(inside(tmpdir(), root)).toBe(true);
  expect(inside(homedir(), root)).toBe(true);
  // Guards: the root itself sits in the real temp dir, not in the real HOME.
  expect(inside(root, process.env.TESTBUD_REAL_TMPDIR ?? "")).toBe(true);
});

test("the Rust toolchain stays where it was installed, outside the throwaway root", () => {
  const root = process.env.TESTBUD_TEST_ROOT ?? "";
  // Guards: rustup's `cargo` finds its toolchain through RUSTUP_HOME and
  // CARGO_HOME, which default under HOME; with HOME moved and these unset,
  // `cargo clippy` fails and every clippy check reads as an unknown rule.
  for (const name of ["RUSTUP_HOME", "CARGO_HOME"]) {
    const value = process.env[name];
    expect(value, name).toBeDefined();
    expect(inside(value ?? root, root), name).toBe(false);
  }
});
