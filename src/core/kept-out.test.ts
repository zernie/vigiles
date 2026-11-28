/**
 * `kept-out` — what a checkout lacks on purpose: a literal `.gitignore` entry
 * read from its own directory, and a local file beside its committed template.
 * Each has a planted case that fires and a clean twin that stays silent.
 */
import { describe, it, expect } from "vitest";

import { listingOfPaths } from "./instruction-imports.js";
import {
  hasTemplateSibling,
  isGitignored,
  literalIgnores,
} from "./kept-out.js";

describe("literalIgnores", () => {
  it("keeps literal entries; drops comments, negations, patterns and blanks", () => {
    const text =
      "# c\n/dist\nnode_modules/\n\n!keep\n*.log\na?b\n[x]\n  .env  ";
    // Guards: only an entry that names exactly one path is applied.
    expect(literalIgnores(text)).toEqual(["/dist", "node_modules/", ".env"]);
  });

  it("is empty without a file", () => {
    expect(literalIgnores(undefined)).toEqual([]);
  });
});

describe("isGitignored", () => {
  const files: Readonly<Record<string, string>> = {
    "": "/root-only\n",
    "web/app": "/cache/\nstate.json\n",
  };
  const at = (dir: string): string | undefined => files[dir];

  it.each([
    ["root-only/x.md", true],
    ["web/app/cache/x.md", true],
    ["web/app/deep/state.json", true],
    ["web/cache/x.md", false],
    ["cache/x.md", false],
    ["web/root-only/x.md", false],
  ] as const)("%s → %s", (path, hidden) => {
    // Guards: a nested entry is anchored at its own directory, a root one at the root.
    expect(isGitignored(path, at)).toBe(hidden);
  });

  it("an entry ending in a slash names a directory: a file of that name is not it", () => {
    const dirOnly = (dir: string): string | undefined =>
      dir === "" ? "build2/\n/tools/out/\n" : undefined;
    // Guards: git's rule — `build2/` ignores the directory and all under it,
    // never a file named build2; a name without the slash ignores both.
    expect([
      isGitignored("scripts/build2", dirOnly, false),
      isGitignored("tools/out", dirOnly, false),
      isGitignored("scripts/build2", dirOnly, true),
      isGitignored("tools/out", dirOnly, true),
      isGitignored("build2/x.md", dirOnly, false),
      isGitignored("tools/out/x.md", dirOnly, false),
      isGitignored("web/app/deep/state.json", at, false),
    ]).toEqual([false, false, true, true, true, true, true]);
  });
});

describe("hasTemplateSibling", () => {
  const list = listingOfPaths([
    "notes/decisions.template.md",
    "config/.env.example",
    "config/app.json.dist",
    "config/README",
  ]);

  it.each([
    ["notes/decisions.md", true],
    ["config/.env", true],
    ["config/app.json", true],
    ["notes/plan.md", false],
    ["config/README.md", false],
    ["other/decisions.md", false],
  ] as const)("%s → %s", (path, hidden) => {
    // Guards: a template hides the file it is filled into, never a neighbour.
    expect(hasTemplateSibling(path, list)).toBe(hidden);
  });
});
