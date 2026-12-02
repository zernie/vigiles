// Codex reads `AGENTS.md` as text and follows no `@` import, so to Codex a
// pointer is dead text and never a redirect (#765).
import { it, expect } from "vitest";
import { instructionKindOf, loaderOf } from "../../core/instruction-kind.js";
import { codexLayout as LAYOUT } from "./layout.js";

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

it("an AGENTS.md of `@CLAUDE.md` is instructions", () => {
  const files = { "AGENTS.md": "@CLAUDE.md\n", "CLAUDE.md": REAL };
  expect(kindIn(files, "AGENTS.md").kind).toBe("instructions");
});
