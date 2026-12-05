/**
 * `skill-allowed-tools-typo` end to end over a SKILL.md: core resolves the
 * file's `allowed-tools` against an adapter's dialect (`resolveAllowedTools`),
 * and the rule module judges and phrases what it found. Fires on a one-edit slip of a real tool,
 * silent on every other entry. That the harness scope and the catalog come from
 * the dialect is pinned beside the detector (`../core/skill-allowed-tools.test.ts`).
 */
import { describe, expect, it } from "vitest";

// eslint-disable-next-line local/harness-scope -- the subject is how a finding reads over one catalog's names; the per-harness scope is pinned over every adapter in ../core/skill-allowed-tools.test.ts
import { defaultAdapter } from "../adapter-registry.js";
import type { HarnessDialect } from "../core/dialect.js";
import type { Finding } from "../core/rule.js";
import { resolveAllowedTools } from "../core/allowed-tools.js";
import { RULE_GROUPS } from "./groups.js";
import { skillAllowedToolsTypo } from "./skill-allowed-tools-typo.js";

const PATH = "skills/release/SKILL.md";
const KEY = "allowed-tools";

/** A SKILL.md whose frontmatter carries `allowed-tools:` as written. */
function skill(allowed: string): string {
  return `---\nname: release\ndescription: Cut a release of the package.\n${KEY}:${allowed}\n---\n\nBody.\n`;
}

/** The rule's findings for one SKILL.md read under `dialect`. */
function lint(
  md: string,
  dialect: HarnessDialect = defaultAdapter.dialect,
): readonly Finding[] {
  return skillAllowedToolsTypo.findings({
    instructionImportIssues: [],
    deadReferences: () => [],
    skills: [
      {
        name: "release",
        path: PATH,
        resourceIssues: [],
        allowedTools: resolveAllowedTools(md, dialect),
      },
    ],
  });
}

describe("skill-allowed-tools-typo — declaration", () => {
  it("is structural, warns by default, and is graded", () => {
    // Guards: a near miss of a real tool is a closed-vocabulary fact, so it may count toward the grade.
    expect(skillAllowedToolsTypo.group).toBe("structural");
    expect(skillAllowedToolsTypo.defaultSeverity).toBe("warn");
    expect(RULE_GROUPS[skillAllowedToolsTypo.group].graded).toBe(true);
  });
});

describe("skill-allowed-tools-typo — fires on a one-edit slip", () => {
  it("Bsh is a typo of Bash", () => {
    const found = lint(skill(" Bsh, Read"));
    // Guards: the finding names the file, the skill and the real tool meant.
    expect(found.map((f) => [f.kind, f.path, f.subject])).toEqual([
      ["finding", PATH, "release"],
    ]);
    // Guards: the message says what the slip costs and what to write instead.
    expect(found[0]?.message).toBe(
      'allowed-tools entry "Bsh" is not a tool, so it pre-approves nothing; did you mean "Bash"?',
    );
  });

  it("Reed is a typo of Read", () => {
    // Guards: a substitution slip is caught, not only a dropped letter.
    expect(lint(skill(" Reed")).map((f) => f.message)).toEqual([
      'allowed-tools entry "Reed" is not a tool, so it pre-approves nothing; did you mean "Read"?',
    ]);
  });

  it("a typo inside a YAML list is caught too", () => {
    // Guards: the list form goes through the same reader as the inline form.
    expect(lint(skill("\n  - Read\n  - Bsh"))).toHaveLength(1);
  });
});

describe("skill-allowed-tools-typo — silent on a correct or undecidable entry", () => {
  it.each([
    ["a real tool", " Bash"],
    ["a restricted grant with spaces", " Bash(git grep *)"],
    ["a grant whose argument looks like a tool", " Bash(task build)"],
    ["space-separated grants", " Bash(git add *) Bash(git status *) Read"],
    ["an MCP tool", " mcp__gh__get_issue"],
    ["a retired tool next to a real one by suffix", " LS"],
    ["an unknown tool with no near match", " BashOutput"],
    ["a real name plus a trailing letter", " Tasks"],
    ["an unknown tool far from every name", " MultiEdit"],
    ["a tool newer than the catalog", " NewToolFrom2027"],
    ["a case-only difference", " read"],
    ["a tool a subagent never gets but a skill may use", " AskUserQuestion"],
    ["a YAML list of real tools", "\n  - Read\n  - Grep"],
    ["an empty field", ""],
  ])("%s", (_why, allowed) => {
    // Guards: the rule claims only a one-edit typo; anything else stays silent.
    expect(lint(skill(allowed))).toEqual([]);
  });

  it("a skill with no allowed-tools key", () => {
    // Guards: an absent key is no list, not an empty finding set by accident.
    expect(lint("---\nname: a\ndescription: b\n---\n")).toEqual([]);
  });
});
