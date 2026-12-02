// What counts as "nothing but import lines", decided by the parser's tokens.
import { describe, it, expect } from "vitest";
import { importOnlyTokens } from "./import-lines.js";

// Permissive on purpose: every refusal below must come from the parser, not here.
const isImport = (w: string): boolean => w.startsWith("@");

describe("importOnlyTokens", () => {
  it.each([
    ["one import", "@AGENTS.md\n", ["@AGENTS.md"]],
    ["two lines, a blank line, a BOM", "﻿@A.md\n\n@B.md\n", ["@A.md", "@B.md"]],
  ])("accepts %s", (_w, src, want) => {
    expect(importOnlyTokens(src, isImport)).toEqual(want);
  });

  it.each([
    // Guards: condition 1 — a block that is not a plain paragraph.
    ["a fenced block", "@AGENTS.md\n\n```\nnpm test\n```\n"],
    ["frontmatter", "---\nx: 1\n---\n@AGENTS.md\n"],
    ["a list item", "- @AGENTS.md\n"],
    // Guards: condition 2 — a line the parser swallows without a token.
    ["a link reference definition", "@AGENTS.md\n\n[//]: # (never push)\n"],
    // Guards: the line check splits the text the parser saw (CR is a break).
    ["a reference definition behind bare CRs", "@AGENTS.md\r\r[//]: # (x)\r"],
    ["a reference definition behind CRLF", "@AGENTS.md\r\n\r\n[//]: # (x)\r\n"],
    // Guards: condition 3 — raw source differs from the decoded text.
    ["an entity", "@AGENTS&#46;md\n"],
    ["inline code after the import", "@AGENTS.md `npm test`\n"],
    ["a word that is not a token", "@AGENTS.md\nnever push\n"],
    ["an empty file", ""],
  ])("refuses %s", (_w, src) => {
    expect(importOnlyTokens(src, isImport)).toBeUndefined();
  });
});
