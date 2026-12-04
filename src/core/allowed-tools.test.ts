/**
 * `resolveAllowedTools`: each `allowed-tools:` entry of a SKILL.md resolves to
 * one of three facts against the dialect's catalog (known, MCP, unknown with
 * its nearest real name), and a harness that ignores the key yields none.
 * Which of those is a defect is judged in `./skill-allowed-tools.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { ADAPTERS } from "../adapter-registry.js";
import { resolveAllowedTools } from "./allowed-tools.js";
import { skillToolVocabulary } from "./tool-contract.js";

const KEY = "allowed-tools";

/** A SKILL.md whose frontmatter carries `allowed-tools:` as written. */
function skill(allowed: string): string {
  return `---\nname: s\ndescription: A skill under test.\n${KEY}: ${allowed}\n---\n`;
}

const READERS = ADAPTERS.filter((a) =>
  a.dialect.skillFrontmatterKeys.includes(KEY),
);
const IGNORERS = ADAPTERS.filter(
  (a) => !a.dialect.skillFrontmatterKeys.includes(KEY),
);

describe("resolveAllowedTools", () => {
  it("resolves a real tool, an MCP tool and an unknown name", () => {
    // Guards: at least one shipped harness reads the key, so the cases run.
    expect(READERS.length).toBeGreaterThan(0);
    for (const { name, dialect } of READERS) {
      const real = skillToolVocabulary(dialect).terms[0]?.name ?? "";
      const md = skill(`${real}(x *), mcp__srv__do, Zzzzzzzzzz`);
      // Guards: each entry keeps its base name and gets the fact the catalog gives it.
      expect(resolveAllowedTools(md, dialect), name).toEqual([
        { tool: real, resolution: { kind: "known" } },
        { tool: "mcp__srv__do", resolution: { kind: "mcp" } },
        { tool: "Zzzzzzzzzz", resolution: { kind: "unknown", nearest: null } },
      ]);
    }
  });

  it("an unknown name one edit from a real tool carries that tool", () => {
    for (const { name, dialect } of READERS) {
      const real = skillToolVocabulary(dialect).terms[0]?.name ?? "";
      const slip = `${real[0]}${real[1] === "q" ? "x" : "q"}${real.slice(2)}`;
      // Guards: the nearest name is the fact a typo check reads.
      expect(resolveAllowedTools(skill(slip), dialect), name).toEqual([
        { tool: slip, resolution: { kind: "unknown", nearest: real } },
      ]);
    }
  });

  it("a harness that ignores the key resolves no entries", () => {
    // Guards: at least one shipped harness ignores the key, so the case is real.
    expect(IGNORERS.length).toBeGreaterThan(0);
    for (const { name, dialect } of IGNORERS) {
      // Guards: a field the harness does not read holds nothing it acts on.
      expect(resolveAllowedTools(skill("Bash, Bsh"), dialect), name).toEqual(
        [],
      );
    }
  });

  it("an entry with no tool name before its restriction is dropped", () => {
    for (const { name, dialect } of READERS) {
      // Guards: `(x *)` names no tool, so it resolves to nothing rather than an unknown "".
      expect(resolveAllowedTools(skill("(x *)"), dialect), name).toEqual([]);
    }
  });

  it("a skill without the key resolves no entries", () => {
    const bare = "---\nname: s\ndescription: A skill under test.\n---\n";
    for (const { name, dialect } of READERS) {
      // Guards: an absent list is an empty list, not an error.
      expect(resolveAllowedTools(bare, dialect), name).toEqual([]);
    }
  });
});
