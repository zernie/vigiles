// Claude Code follows `@` imports, so a file of import lines alone is a
// redirect (#765) — and anything else it would load beside the import keeps the
// file instructions, because the harness hands that text to the model.
import { describe, it, expect } from "vitest";
import { instructionKindOf, loaderOf } from "../../core/instruction-kind.js";
import { claudeCodeLayout as LAYOUT } from "./layout.js";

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

describe("Claude Code: what is a redirect", () => {
  it.each([
    ["root", "CLAUDE.md", "AGENTS.md"],
    ["nested", "packages/a/CLAUDE.md", "packages/a/AGENTS.md"],
  ])("a %s CLAUDE.md of `@AGENTS.md`", (_w, path, target) => {
    expect(kindIn({ [path]: "@AGENTS.md\n", [target]: REAL }, path)).toEqual({
      kind: "redirect",
      to: [target],
    });
  });

  it.each([
    ["a fenced block", "@AGENTS.md\n\n```\nnpm test\n```\n"],
    ["a link reference definition", "@AGENTS.md\n\n[//]: # (never push)\n"],
    ["a line of prose", "@AGENTS.md\n\nNever force-push.\n"],
  ])("the import plus %s is instructions", (_w, text) => {
    // Guards: the P0 — text the harness loads beside the import is never exempted.
    expect(
      kindIn({ "CLAUDE.md": text, "AGENTS.md": REAL }, "CLAUDE.md").kind,
    ).toBe("instructions");
  });
});
