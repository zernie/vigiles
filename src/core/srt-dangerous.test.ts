/**
 * The mirrored dangerous-path list against srt's own dist (drift), and the
 * matcher over the shapes srt protects.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";

import {
  DANGEROUS_FILES,
  getDangerousDirectories,
} from "@anthropic-ai/sandbox-runtime/dist/sandbox/sandbox-utils.js";

import {
  DANGEROUS_HOLDER_DEPTH,
  SRT_DANGEROUS_DIRS,
  SRT_DANGEROUS_FILES,
  SRT_DENY_DEPTH,
  isDangerousEntry,
} from "./srt-dangerous.js";

const SRT_DIST = join(
  dirname(
    createRequire(import.meta.url).resolve(
      "@anthropic-ai/sandbox-runtime/package.json",
    ),
  ),
  "dist",
  "sandbox",
);

/** The numeric initialiser of a top-level `const <name>` in a JS file, read through its parser. */
function constNumber(file: string, name: string): number | undefined {
  const src = ts.createSourceFile(
    file,
    readFileSync(file, "utf-8"),
    ts.ScriptTarget.Latest,
  );
  const decl = src.statements
    .filter(ts.isVariableStatement)
    .flatMap((s) => [...s.declarationList.declarations])
    .find((d) => ts.isIdentifier(d.name) && d.name.text === name);
  const init = decl?.initializer;
  return init !== undefined && ts.isNumericLiteral(init)
    ? Number(init.text)
    : undefined;
}

describe("the mirrored list matches srt's dist", () => {
  test("files and directories", () => {
    // Guards: a new srt that protects another name fails here, not silently.
    expect(SRT_DANGEROUS_FILES).toEqual(DANGEROUS_FILES);
    expect(SRT_DANGEROUS_DIRS).toEqual(getDangerousDirectories());
  });

  test("the search depth", () => {
    // Guards: testbud's own walk is never shallower than srt's (srt counts
    // path segments, so its constant over-states how many folders it reaches).
    expect(SRT_DENY_DEPTH).toBeLessThanOrEqual(DANGEROUS_HOLDER_DEPTH);
    expect(
      constNumber(
        join(SRT_DIST, "linux-sandbox-utils.js"),
        "DEFAULT_MANDATORY_DENY_SEARCH_DEPTH",
      ),
    ).toBe(SRT_DENY_DEPTH);
  });
});

describe("isDangerousEntry", () => {
  test.each([
    ".bashrc",
    "pkg/.mcp.json",
    "a/b/.gitconfig",
    ".vscode",
    "pkg/.idea",
    "a/.git/hooks",
    "a/b/.git/config",
    "x/.CLAUDE/Commands",
  ])("%s is protected", (rel) => {
    expect(isDangerousEntry(rel)).toBe(true);
  });

  test.each(["src/index.ts", "README.md", ".git", ".git/HEAD", "my.bashrc"])(
    "%s is not",
    (rel) => {
      expect(isDangerousEntry(rel)).toBe(false);
    },
  );
});
