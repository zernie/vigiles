/**
 * Every `.vigilesrc.json` snippet the CLI prints for the user to paste is a
 * config the real loader accepts (#764). The set of printers is the subject:
 * the audit hint once told the user to set `"harness"`, a key the schema had
 * replaced, so pasting the advice made `audit` and `lint` exit 2.
 *
 * Covered printers (there is no registry of printed snippets, so a new one is
 * added here by hand):
 *   - the ambiguous-harness notice (`resolveHarnessSelection`, adapter-registry)
 *   - the replaced-key migration message (`replacedKeyMessage`, config-migrations)
 *   - the hand-written instruction file remedies (`instruction-remedies`)
 *
 * A snippet is the JSON from the first `{` of a printed line to its end, read
 * with `JSON.parse`; the line is the printer's own contract to end with it.
 */
import { describe, it, expect } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  ADAPTERS,
  adapterForInstructionFile,
  resolveDeclaredHarnesses,
  resolveHarnessSelection,
} from "./adapter-registry.js";
import type { HarnessAdapter } from "./core/adapter.js";
import { configFor } from "./core/config-schema.js";
import { REPLACED_KEYS, replacedKeyMessage } from "./core/config-migrations.js";
import { handWrittenInstructionRemedy } from "./core/instruction-remedies.js";
import { cleanupTmpDir, makeTmpDir } from "./core/tmp-root.js";
import { RULES, RULE_GROUPS } from "./rules/index.js";

/** The config built over the shipped rule set, as the CLI builds it. */
const CONFIG = configFor(RULES, RULE_GROUPS);

/** Each config snippet printed in `text`, parsed. */
function snippetsIn(text: string): unknown[] {
  return text
    .split("\n")
    .filter((line) => line.includes("{"))
    .map((line): unknown => JSON.parse(line.slice(line.indexOf("{"))));
}

/** The harness names a parsed snippet declares, if it declares any. */
function declaredHarnesses(
  snippet: unknown,
): Readonly<Record<string, object>> | undefined {
  const parsed = CONFIG.parse(snippet);
  return parsed.success ? parsed.data.harnesses : undefined;
}

/** The harness that reads `file` as its instruction file. */
function harnessOf(file: string): HarnessAdapter {
  const adapter = adapterForInstructionFile(file);
  if (adapter === undefined) throw new Error(`no harness reads ${file}`);
  return adapter;
}

/** Write `rel` under `dir`, creating its parents. */
function put(dir: string, rel: string, content: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

/** The notice a repo with OWN files of two harnesses prints (#1025). */
function ambiguousNotice(): string {
  const dir = makeTmpDir("snippets");
  try {
    for (const file of ["CLAUDE.md", "AGENTS.md"])
      put(dir, harnessOf(file).layout.manifestPath, "");
    const sel = resolveHarnessSelection({ root: dir });
    return sel.kind === "several" ? sel.notice : "";
  } finally {
    cleanupTmpDir(dir);
  }
}

describe("every config snippet the CLI prints is a config the loader accepts", () => {
  it("the ambiguous-harness notice declares the detected harnesses under `harnesses`", () => {
    const snippets = snippetsIn(ambiguousNotice());
    expect(snippets).toHaveLength(1);
    // Guards: the hint names a key the schema accepts (#764), never "harness".
    expect(CONFIG.parse(snippets[0]).success).toBe(true);
    const names = Object.keys(declaredHarnesses(snippets[0]) ?? {});
    expect(names.length).toBeGreaterThan(1);
    // Guards: each name is a real harness, not a placeholder.
    expect(
      resolveDeclaredHarnesses(".", declaredHarnesses(snippets[0])).map(
        (d) => d.adapter.name,
      ),
    ).toEqual(names);
  });

  it("the replaced-key message's example is a config the loader accepts", () => {
    const harnessKey = REPLACED_KEYS.filter((k) => k.key === "harness");
    const names = ADAPTERS.map((a) => a.name);
    const msg = replacedKeyMessage(harnessKey, names);
    const snippets = snippetsIn(msg);
    expect(snippets).toHaveLength(1);
    expect(CONFIG.parse(snippets[0]).success).toBe(true);
  });

  it("every hand-written instruction file remedy is a config the loader accepts", () => {
    for (const path of ["notes/CLAUDE.md", "CLAUDE.md"]) {
      const snippets = snippetsIn(handWrittenInstructionRemedy(path));
      expect(snippets).toHaveLength(3);
      snippets.forEach((snippet) => {
        expect(CONFIG.parse(snippet).success).toBe(true);
      });
    }
  });
});
