/**
 * `folderInstructionFiles` — the disk walk reads each folder's own instruction
 * file and folder rule. A link at a declared path is read by its real path when
 * that stays inside the repository; a link out of it, or to `/`, is neither
 * read nor walked, and one real file reached twice is read once.
 */
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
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
});

describe("folderInstructionFiles: a folder rules dir that is a link", () => {
  it("a folder rules dir that links inside the repository is read under its own path", () => {
    const abs = tree({
      "shared/rules/shared.md": "shared rule",
      "packages/api/CLAUDE.md": "api",
      "packages/web/lib/x.ts": "",
    });
    mkdirSync(join(abs, "packages/web/.tool"), { recursive: true });
    symlinkSync("../../../shared/rules", join(abs, "packages/web/.tool/rules"));
    symlinkSync("../.tool", join(abs, "packages/web/lib/.tool"));
    // Guards: the linked dir is that folder's rules, so its file loads and is
    // weighed; a second, longer path to the same real dir adds no copy.
    expect(folderInstructionFiles(abs, LAYOUT)).toEqual({
      "packages/api/CLAUDE.md": "api",
      "packages/web/.tool/rules/shared.md": "shared rule",
    });
  });

  it("lists nothing under a rules dir that links out of the repository", () => {
    const outside = tree({ "a/b/c.md": "outside", "d/e.md": "outside" });
    const abs = tree({ "web/CLAUDE.md": "web", "web/.tool/rules/r.md": "r" });
    mkdirSync(join(abs, "q/.tool"), { recursive: true });
    symlinkSync(outside, join(abs, "q/.tool/rules"));
    symlinkSync("..", join(abs, "web/.tool/rules/up"));
    const listed: string[] = [];
    const fs = {
      readdirSync: (dir: string, o: { withFileTypes: true }) => {
        listed.push(dir);
        return readdirSync(dir, o);
      },
    };
    const files = folderInstructionFiles(abs, LAYOUT, fs);
    // Guards: the outward dir is refused before anything under it is listed
    // (a link to `/` cost 29 s), while the repository's own dirs are listed.
    expect({
      files: Object.keys(files),
      outside: listed.filter(
        (d) => d.startsWith(outside) || d.includes("/q/.tool/rules"),
      ),
      walkedRules: listed.some((d) => d.endsWith("web/.tool/rules")),
    }).toEqual({
      files: ["web/.tool/rules/r.md", "web/CLAUDE.md"],
      outside: [],
      walkedRules: true,
    });
  });
});

describe("folderInstructionFiles: no root", () => {
  it("a root that is not there reads nothing", () => {
    expect(folderInstructionFiles("/nonexistent-folder-walk", LAYOUT)).toEqual(
      {},
    );
  });
});
