import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";

import { existingDangerousPaths } from "./dangerous-paths.io.js";

function tree(files: readonly string[]): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vigiles-danger-")));
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "x");
  }
  return root;
}

test("finds srt's names down to its depth, nested repositories included", () => {
  const root = tree([
    ".bashrc",
    "src/index.ts",
    ".git/hooks/pre-commit",
    ".git/config",
    ".git/HEAD",
    "pkg/.git/config",
    "a/b/.git/hooks/post-merge",
    "a/b/c/.mcp.json",
    "a/b/c/d/.mcp.json",
    "node_modules/x/.bashrc",
    ".vscode/settings.json",
  ]);
  // Guards: a caller-dir run protects the same paths srt protects in its own cwd.
  expect(existingDangerousPaths(root)).toEqual(
    [
      ".bashrc",
      ".git/config",
      ".git/hooks",
      ".vscode",
      "a/b/.git/hooks",
      "a/b/c/.mcp.json",
      "pkg/.git/config",
    ]
      .map((p) => join(root, p))
      .sort((a, b) => a.localeCompare(b)),
  );
});

test("depth counts the folders above a dangerous name, so a repository three folders down is covered", () => {
  const root = tree([
    "l1/.git/config",
    "l1/.git/hooks/pre-commit",
    "l1/l2/.git/config",
    "l1/l2/.git/hooks/pre-commit",
    "l1/l2/l3/.git/config",
    "l1/l2/l3/.git/hooks/pre-commit",
    "l1/l2/l3/l4/.git/config",
    "a/b/c/.bashrc",
    "a/b/c/d/.bashrc",
    "x/y/z/.idea/workspace.xml",
    "x/y/z/w/.vscode/settings.json",
  ]);
  // Guards: a repository and an rc file at the same folder depth are both
  // denied, three folders down, and neither one folder further (P1-3).
  expect(existingDangerousPaths(root)).toEqual(
    [
      "a/b/c/.bashrc",
      "l1/.git/config",
      "l1/.git/hooks",
      "l1/l2/.git/config",
      "l1/l2/.git/hooks",
      "l1/l2/l3/.git/config",
      "l1/l2/l3/.git/hooks",
      "x/y/z/.idea",
    ]
      .map((p) => join(root, p))
      .sort((a, b) => a.localeCompare(b)),
  );
});

test("a link is listed by name and never followed", () => {
  const outside = tree([".bashrc"]);
  const root = tree([]);
  symlinkSync(outside, join(root, "linked"));
  symlinkSync(join(outside, ".bashrc"), join(root, ".profile"));
  expect(existingDangerousPaths(root)).toEqual([join(root, ".profile")]);
});

test("a missing directory has nothing to deny", () => {
  expect(existingDangerousPaths(join(tmpdir(), "vigiles-no-such-dir"))).toEqual(
    [],
  );
});
