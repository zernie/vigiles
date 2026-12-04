/**
 * `allowedToolTypos` over a SKILL.md resolved under a dialect: the dialect
 * passed in decides the harness: the
 * key set decides whether `allowed-tools` is read at all, and the catalog
 * decides what counts as a slip. The rule module's own cases (what fires, what
 * stays silent) are in `../rules/` beside it.
 */
import { describe, expect, it } from "vitest";

// eslint-disable-next-line local/harness-scope -- defaultAdapter is only the shape of fakeDialect, which renames it and replaces its tools
import { ADAPTERS, defaultAdapter } from "../adapter-registry.js";
import type { HarnessDialect } from "./dialect.js";
import { resolveAllowedTools } from "./allowed-tools.js";
import { allowedToolTypos } from "./skill-allowed-tools.js";
import { skillToolVocabulary } from "./tool-contract.js";
import { vocabularyFromLists } from "./vocabulary.js";

const KEY = "allowed-tools";

/** A SKILL.md whose frontmatter carries `allowed-tools:` as written. */
function skill(allowed: string): string {
  return `---\nname: s\ndescription: A skill under test.\n${KEY}: ${allowed}\n---\n`;
}

/** `dialect` with its SKILL.md key set replaced. */
function withKeys(
  dialect: HarnessDialect,
  keys: readonly string[],
): HarnessDialect {
  return { ...dialect, skillFrontmatterKeys: keys };
}

/** A dialect that is not any shipped harness: one tool, `Zap`. */
function fakeDialect(keys: readonly string[]): HarnessDialect {
  return {
    ...withKeys(defaultAdapter.dialect, keys),
    name: "fake",
    subagentToolVocabulary: vocabularyFromLists("fake tool", "a test", ["Zap"]),
  };
}

/** The typos `allowedToolTypos` finds in `md` read under `dialect`. */
function skillAllowedToolTypos(md: string, dialect: HarnessDialect) {
  return allowedToolTypos(resolveAllowedTools(md, dialect));
}

/** One-edit slip of `name` that is not a prefix pair: its second letter swapped. */
function slipOf(name: string): string {
  const swap = name[1] === "q" ? "x" : "q";
  return `${name[0]}${swap}${name.slice(2)}`;
}

describe("allowedToolTypos — the dialect decides", () => {
  it("the catalog is the dialect's own", () => {
    const reads = fakeDialect(["name", "description", KEY]);
    // Guards: a tool only the fake catalog holds is the one suggested.
    expect(skillAllowedToolTypos(skill("Zep"), reads)).toEqual([
      { tool: "Zep", suggestion: "Zap" },
    ]);
    // Guards: a slip of a tool the fake catalog lacks is not judged by another harness's catalog.
    expect(skillAllowedToolTypos(skill("Bsh"), reads)).toEqual([]);
  });

  it("a dialect that does not read allowed-tools finds nothing, even on a real slip", () => {
    // Guards: the key set alone silences the same catalog and the same slip.
    expect(
      skillAllowedToolTypos(skill("Zep"), fakeDialect(["name", "description"])),
    ).toEqual([]);
  });

  it("every registered harness that ignores the key stays silent on a slip of its own tool", () => {
    const blind = ADAPTERS.filter(
      (a) => !a.dialect.skillFrontmatterKeys.includes(KEY),
    );
    // Guards: at least one shipped harness ignores the key, so the case is real.
    expect(blind.length).toBeGreaterThan(0);
    for (const adapter of blind) {
      const first = skillToolVocabulary(adapter.dialect).terms[0]?.name ?? "";
      const md = skill(slipOf(first));
      // Guards: the slip IS a finding once the same harness reads the key, so silence below is the key's doing.
      expect(
        skillAllowedToolTypos(
          md,
          withKeys(adapter.dialect, [
            ...adapter.dialect.skillFrontmatterKeys,
            KEY,
          ]),
        ),
        adapter.name,
      ).toHaveLength(1);
      // Guards: a field the harness ignores cannot hold a defect there.
      expect(skillAllowedToolTypos(md, adapter.dialect), adapter.name).toEqual(
        [],
      );
    }
  });
});
