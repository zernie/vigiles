/**
 * `folderInstructionFiles` — the disk walk reads each folder's own instruction
 * file and folder rule, and nothing reached through a symbolic link: a link out
 * of the repository, or to `/`, is neither read nor walked.
 */
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { cleanupTmpDir, makeTmpDir } from "../core/test-utils.js";
import { folderInstructionFiles } from "./folder-instructions.io.js";

const LAYOUT = {
  folderInstructionFiles: ["CLAUDE.md"],
  rulesDir: "rules",
  userSurfaceRoot: ".tool",
};

const tmps: string[] = [];
afterEach(() => {
  tmps.splice(0).forEach(cleanupTmpDir);
});

function tree(files: Readonly<Record<string, string>>): string {
  const abs = makeTmpDir("folder-walk");
  tmps.push(abs);
  Object.entries(files).forEach(([rel, body]) => {
    mkdirSync(dirname(join(abs, rel)), { recursive: true });
    writeFileSync(join(abs, rel), body);
  });
  return abs;
}

describe("folderInstructionFiles", () => {
  it("reads the repository's own folder files, never one through a link", () => {
    const outside = tree({
      "CLAUDE.md": "outside",
      ".tool/rules/x.md": "outside rule",
      "deep/.tool/rules/y.md": "outside deep rule",
    });
    const abs = tree({
      "CLAUDE.md": "root",
      "web/CLAUDE.md": "web",
      "web/.tool/rules/a.md": "rule",
    });
    symlinkSync(outside, join(abs, "ext"));
    symlinkSync(join(abs, "web"), join(abs, "loop"));
    mkdirSync(join(abs, "api"));
    symlinkSync(join(abs, "gone.md"), join(abs, "api/CLAUDE.md"));
    // Guards: a link out of the repository, a link back into it and a
    // dangling one give nothing; the real folder files are read once, at
    // their own path.
    expect(folderInstructionFiles(abs, LAYOUT)).toEqual({
      "web/.tool/rules/a.md": "rule",
      "web/CLAUDE.md": "web",
    });
  });

  it("a root that is not there reads nothing", () => {
    expect(folderInstructionFiles("/nonexistent-folder-walk", LAYOUT)).toEqual(
      {},
    );
  });
});
