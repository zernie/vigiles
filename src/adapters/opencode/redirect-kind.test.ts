// OpenCode follows no `@` import, and loads `CLAUDE.md` only as a fallback
// when no `AGENTS.md` sits beside it — so on its own it never makes a redirect
// (#765), whether or not the fallback loads the file.
import { it, expect } from "vitest";
import { instructionKindOf, loaderOf } from "../../core/instruction-kind.js";
import { opencodeLayout as LAYOUT } from "./layout.js";

const kindIn = (files: Readonly<Record<string, string>>, path: string) =>
  instructionKindOf(
    {
      loaders: [loaderOf(LAYOUT)],
      read: (p) => files[p],
      isLinted: (p) => p in files,
      names: ["CLAUDE.md", "AGENTS.md"],
    },
    path,
    files[path] ?? "",
  );

const REAL = "Run the package tests before commit.\n";

it.each([
  [
    "with an AGENTS.md beside it (fallback suppressed)",
    { "CLAUDE.md": "@AGENTS.md\n", "AGENTS.md": REAL },
  ],
  [
    "alone (fallback loads it as text)",
    { "CLAUDE.md": "@docs/AGENTS.md\n", "docs/AGENTS.md": REAL },
  ],
])("a CLAUDE.md pointer %s is instructions", (_w, files) => {
  expect(kindIn(files, "CLAUDE.md").kind).toBe("instructions");
});
