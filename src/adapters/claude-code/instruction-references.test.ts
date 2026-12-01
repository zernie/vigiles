/**
 * A dead path in the prose of a Claude Code instruction file or skill: found
 * the same by the disk engine and the browser engine, read from the files the
 * ADAPTER returned, and never reported twice for a reference the bundled-
 * resource rule already owns. The Codex twin is
 * `src/adapters/codex/instruction-references.test.ts`.
 */
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { deadReferences } from "../../core/instruction-references.js";
import { skillResourceIssues } from "../../core/skill-resources.js";
import { cleanupTmpDir, makeTmpDir } from "../../core/test-utils.js";
import { excludeSet } from "../../exclude.js";
import { folderInstructionFiles } from "../../host/folder-instructions.io.js";
import { RULES } from "../../rules/index.js";
import { scanFiles } from "../../scan-files.js";
import { scanPlugin, type ScanReport } from "../../scan.js";
import { claudeCodeDialect } from "./dialect.js";
import { claudeCodeLayout } from "./layout.js";
import { diskView } from "../../host/disk-view.io.js";

const SKILL = [
  "---",
  "name: demo",
  "description: Use when a demo is asked for.",
  "---",
  "",
  "Run [the script](scripts/gone.py) and read [the guide](../../../docs/guide.md).",
  "Then [the old doc](../../../docs/old.md).",
].join("\n");

const FILES = {
  "CLAUDE.md": [
    "# Project",
    "",
    "Read [the guide](docs/guide.md) and [the setup](docs/setup.md).",
    "Keys sit in [the vault](secrets/keys.md) and [notes](docs/local.md), kept out of git.",
    "Code lives in `src/app.ts`; the old entry was `src/main.ts`.",
    "",
    "```",
    "[not prose](docs/fenced.md)",
    "```",
  ].join("\n"),
  ".gitignore": "# local\n/secrets/\n",
  "docs/.gitignore": "/local.md\n",
  "docs/guide.md": "g",
  "docs/Setup.md": "s",
  "src/app.ts": "export {};",
  ".claude/skills/demo/SKILL.md": SKILL,
  "web/CLAUDE.md":
    "# Web\n\nThe app is [here](src/app.tsx); see [the guide](../docs/guide.md).",
  "vendor/kit/CLAUDE.md": "Read [the kit's notes](notes/kit.md).",
} as const;

const tmps: string[] = [];
afterEach(() => {
  tmps.splice(0).forEach(cleanupTmpDir);
});

function repo(files: Readonly<Record<string, string>>): string {
  const abs = makeTmpDir("cc-references");
  tmps.push(abs);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(abs, rel)), { recursive: true });
    writeFileSync(join(abs, rel), body);
  }
  return abs;
}

const engines = (abs: string): readonly (readonly [string, ScanReport])[] => [
  [
    "disk",
    scanPlugin(diskView(abs), claudeCodeLayout, claudeCodeDialect, {
      folderFiles: () => folderInstructionFiles(abs, claudeCodeLayout),
    }),
  ],
  ["browser", scanFiles(FILES, claudeCodeLayout, claudeCodeDialect, "x")],
];

const located = (r: ScanReport) =>
  r.deadReferences().map((d) => [d.from, d.line, d.token, d.resolution.kind]);

/** How many of a rule's findings name the skill's missing script; -1 for no such rule module. */
function namingGone(
  rule: (typeof RULES)[number] | undefined,
  r: ScanReport,
): number {
  if (rule === undefined || !("findings" in rule)) return -1;
  return rule.findings(r).filter((f) => f.message.includes("scripts/gone.py"))
    .length;
}

describe("dead references in a Claude Code repository, in both engines", () => {
  it("the instruction file's and the skill's, located, and nothing else", () => {
    for (const [name, r] of engines(repo(FILES))) {
      // Guards: a live link, a live code span, a path gitignored at the root or
      // in a nested .gitignore, a fenced link and a vendored folder file stay
      // silent; a folder's own CLAUDE.md is read; a case-only miss is its own kind.
      expect([name, located(r)]).toEqual([
        name,
        [
          ["CLAUDE.md", 3, "docs/setup.md", "case-mismatch"],
          ["CLAUDE.md", 5, "src/main.ts", "missing"],
          ["web/CLAUDE.md", 3, "src/app.tsx", "missing"],
          [
            ".claude/skills/demo/SKILL.md",
            7,
            "../../../docs/old.md",
            "missing",
          ],
        ],
      ]);
    }
  });

  it("a reference the bundled-resource rule owns gives one finding across both rules", () => {
    const owner = RULES.find((x) => x.detector === skillResourceIssues.name);
    const self = RULES.find((x) => x.detector === deadReferences.name);
    for (const [name, r] of engines(repo(FILES))) {
      const naming = [owner, self].map((rule) => namingGone(rule, r));
      // Guards: the owner reports it, and this rule leaves it alone.
      expect([name, naming]).toEqual([name, [1, 0]]);
    }
  });
});

describe("dead references on disk only", () => {
  it("a skill linked into the layout is read once, at the file it points to", () => {
    const abs = repo({
      "CLAUDE.md": "# P",
      "skills/demo/SKILL.md": SKILL.replaceAll("../../../", "../../"),
      "docs/guide.md": "g",
    });
    mkdirSync(join(abs, ".claude/skills"), { recursive: true });
    symlinkSync(join(abs, "skills/demo"), join(abs, ".claude/skills/demo"));
    const r = scanPlugin(diskView(abs), claudeCodeLayout, claudeCodeDialect);
    expect(located(r)).toEqual([
      ["skills/demo/SKILL.md", 7, "../../docs/old.md", "missing"],
    ]);
  });

  it("an excluded file is not read; the clean twin without the exclude is", () => {
    const abs = repo(FILES);
    const scan = (patterns: readonly string[]) =>
      scanPlugin(diskView(abs), claudeCodeLayout, claudeCodeDialect, {
        excludes: excludeSet(abs, patterns),
      })
        .deadReferences()
        .map((d) => d.from);
    expect(scan([])).toContain("CLAUDE.md");
    expect(scan(["CLAUDE.md"])).not.toContain("CLAUDE.md");
  });
});

describe("dead references on disk: the suffix-match walk", () => {
  it("never walks a symlink, a vendored tree or an excluded dir", () => {
    const outside = makeTmpDir("cc-references-outside");
    tmps.push(outside);
    mkdirSync(join(outside, "sub"), { recursive: true });
    writeFileSync(join(outside, "sub/only-outside.md"), "o");
    const abs = repo({
      "CLAUDE.md": [
        "# P",
        "",
        "[o](sub/only-outside.md) [v](lib/only-vendored.md)",
        "[x](lib/only-excluded.md) [k](lib/kept.md)",
      ].join("\n"),
      "vendor/kit/lib/only-vendored.md": "v",
      "scratch/lib/only-excluded.md": "x",
      "pkg/lib/kept.md": "k",
    });
    symlinkSync(abs, join(abs, "loop"));
    symlinkSync(abs, join(abs, "loop2"));
    symlinkSync(outside, join(abs, "ext"));
    const r = scanPlugin(diskView(abs), claudeCodeLayout, claudeCodeDialect, {
      excludes: excludeSet(abs, ["scratch"]),
    });
    // Guards: two loops terminate; a file behind an outward link, in a
    // vendored tree or in an excluded dir satisfies no suffix match, while a
    // file in the repository's own tree still does.
    expect(r.deadReferences().map((d) => d.token)).toEqual([
      "sub/only-outside.md",
      "lib/only-vendored.md",
      "lib/only-excluded.md",
    ]);
  });
});

describe("dead references on disk: a direct path through a link", () => {
  it("a direct path through a link out of the repository is unresolved", () => {
    const outside = makeTmpDir("cc-references-outside");
    tmps.push(outside);
    mkdirSync(join(outside, "sec"), { recursive: true });
    writeFileSync(join(outside, "sec/secret.md"), "s");
    writeFileSync(join(outside, "top.md"), "t");
    const abs = repo({
      "CLAUDE.md":
        "# P\n\n[x](ext/sec/secret.md) [s](in/sec/shared.md) `dl/SKILL.md`\n\n[t](top.md)\n",
      "shared/sec/shared.md": "s",
    });
    symlinkSync(outside, join(abs, "ext"));
    symlinkSync(join(abs, "shared"), join(abs, "in"));
    symlinkSync(join(abs, "nowhere/dl"), join(abs, "dl"));
    symlinkSync(join(outside, "top.md"), join(abs, "top.md"));
    const r = scanPlugin(diskView(abs), claudeCodeLayout, claudeCodeDialect);
    // Guards: a file the checkout does not hold is reported even when a link
    // on this machine reaches it, and so is a file under a link that resolves
    // nowhere; a link inside the repository still resolves.
    expect(located(r)).toEqual([
      ["CLAUDE.md", 3, "ext/sec/secret.md", "missing"],
      ["CLAUDE.md", 3, "dl/SKILL.md", "missing"],
      ["CLAUDE.md", 5, "top.md", "missing"],
    ]);
  });
});
