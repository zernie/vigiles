/**
 * A dead path in the prose of a Codex project doc or skill: found the same by
 * the disk engine and the browser engine, from the files the Codex ADAPTER
 * returns (its project doc, its skills directory). The Claude Code twin is
 * `src/adapters/claude-code/instruction-references.test.ts`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { cleanupTmpDir, makeTmpDir } from "../../core/test-utils.js";
import { folderInstructionFiles } from "../../host/folder-instructions.io.js";
import { scanFiles } from "../../scan-files.js";
import { scanPlugin, type ScanReport } from "../../scan.js";
import { codexDialect } from "./dialect.js";
import { codexLayout } from "./layout.js";
import { diskView } from "../../host/disk-view.io.js";

const FILES = {
  "AGENTS.md": [
    "# Project",
    "",
    "Read [the guide](docs/guide.md) and [the old guide](docs/old.md).",
    "The entry is `src/app.ts`, not `src/main.ts`.",
    "> quoted: [x](docs/quoted.md)",
  ].join("\n"),
  "docs/guide.md": "g",
  "src/app.ts": "export {};",
  ".agents/skills/demo/SKILL.md": [
    "---",
    "name: demo",
    "description: Use when a demo is asked for.",
    "---",
    "",
    "See [the guide](../../../docs/guide.md) and [notes](../../../docs/Guide.md).",
  ].join("\n"),
  "web/AGENTS.md":
    "# Web\n\nThe app is [here](src/app.tsx); see [the guide](../docs/guide.md).",
} as const;

const tmps: string[] = [];
afterEach(() => {
  tmps.splice(0).forEach(cleanupTmpDir);
});

function repo(): string {
  const abs = makeTmpDir("codex-references");
  tmps.push(abs);
  for (const [rel, body] of Object.entries(FILES)) {
    mkdirSync(dirname(join(abs, rel)), { recursive: true });
    writeFileSync(join(abs, rel), body);
  }
  writeFileSync(
    join(abs, ".vigilesrc.json"),
    JSON.stringify({ harnesses: { codex: {} } }),
  );
  return abs;
}

const located = (r: ScanReport) =>
  r.deadReferences().map((d) => [d.from, d.line, d.token, d.resolution.kind]);

describe("dead references in a Codex repository, in both engines", () => {
  it("the project doc's and the skill's, located, and nothing else", () => {
    const abs = repo();
    const engines = [
      [
        "disk",
        scanPlugin(diskView(abs), codexLayout, codexDialect, {
          folderFiles: () => folderInstructionFiles(abs, codexLayout),
        }),
      ],
      ["browser", scanFiles(FILES, codexLayout, codexDialect, "x")],
    ] as const;
    for (const [name, r] of engines) {
      // Guards: the live link, the live span and the blockquote stay silent; a
      // folder's own AGENTS.md is read in both engines.
      expect([name, located(r)]).toEqual([
        name,
        [
          ["AGENTS.md", 3, "docs/old.md", "missing"],
          ["AGENTS.md", 4, "src/main.ts", "missing"],
          ["web/AGENTS.md", 3, "src/app.tsx", "missing"],
          [
            ".agents/skills/demo/SKILL.md",
            6,
            "../../../docs/Guide.md",
            "case-mismatch",
          ],
        ],
      ]);
    }
  });
});
