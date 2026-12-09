/**
 * Claude Code dialect facts that decide a verdict, pinned against the harness
 * they describe.
 *
 * FRONTMATTER LOADING (#1108). Every shape below was probed live on
 * `claude --version` → `2.1.340 (Claude Code)`, 2026-12-09: a throwaway plugin
 * (`.claude-plugin/plugin.json` + `agents/*.md` + `skills/<name>/SKILL.md`)
 * loaded with `claude -p "<list every pfm: subagent with its description and
 * tools, and every pfm: skill>" --plugin-dir <dir> --max-turns 1`. "loaded"
 * means the model listed the file's own name, description and tools; "dropped"
 * means an agent listed as "Agent from <plugin> plugin" with All tools (its
 * frontmatter ignored) or a skill missing from the listing. js-yaml rejects
 * every one of these blocks.
 *
 * | shape (agent unless noted)                                   | Claude Code 2.1.340              |
 * | ------------------------------------------------------------ | -------------------------------- |
 * | `description: Use when: the user asks for X`, `tools: Read`  | loaded, tools Read               |
 * | `argument-hint: [video-path] [interval-seconds] [output-dir]`| loaded, tools Read, Grep         |
 * | 1477-char description with `: `, `<example>`, `\n` escapes   | loaded, full text, model inherit |
 * | `: ` and ` #hashtag here` in one value                       | loaded, `#hashtag here` kept     |
 * | `: ` and a stray `"` mid-value                               | loaded                           |
 * | value opening with `{path} [n]`, `@mention`, a backtick      | loaded                           |
 * | `tools: Read, mcp: x`                                        | loaded, tools `Read, mcp:, x`    |
 * | `tools: [Read, Grep` (unclosed flow list)                    | loaded, tools `[Read, Grep`      |
 * | list items indented with a tab (`\t- Read`)                  | loaded, tools Read, Grep         |
 * | a key given twice                                            | loaded, the last value           |
 * | skill: `: ` in description, `[` hint, tab list, duplicate key| loaded                           |
 * | `description: "unclosed quote` (agent and skill)             | dropped                          |
 * | plain value continued on a column-0 line (agent and skill)   | dropped                          |
 * | `: ` value continued on an indented line                     | dropped                          |
 * | block scalar (`>`) whose lines are tab-indented              | dropped                          |
 * | value ending in a colon (`description: Use when:`)           | dropped                          |
 * | a key indented with a tab (`\ttools: Read`)                  | dropped                          |
 * | skill: plain value continued on indented lines holding `: `  | dropped                          |
 *
 * The issue adds 2.1.339 evidence from the debug log and the SDK `initialize`
 * response, including that a skill's `allowed-tools` from such a block is
 * applied. A new Claude Code version can move any row: re-probe before
 * changing a case, and never add a leniency no row proves.
 */
import { describe, test } from "vitest";
import assert from "node:assert/strict";

import { claudeCodeDialect } from "./dialect.js";
import {
  frontmatterList,
  frontmatterScalar,
  loadFrontmatter,
  loadedFields,
} from "../../core/frontmatter-read.js";

const block = (lines: string): string => `---\n${lines}\n---\nBody.\n`;
const LONG =
  "Use this agent when reviewing code: it hunts silent failures. Examples: <example>Context: the user wrote a try/catch. user: 'check it' assistant: 'I will use the agent'</example>\\n<example>Context: error handling. user: 'review' assistant: 'launching'</example> " +
  "More detail: errors must never be swallowed silently, note: fallbacks hide bugs. ".repeat(
    15,
  );

/** Shapes Claude Code 2.1.340 loaded, with the tools it listed. */
const LOADED: readonly {
  readonly shape: string;
  readonly md: string;
  readonly tools: readonly string[] | null;
}[] = [
  {
    shape: "`: ` inside a plain value",
    md: block(
      "name: a1\ndescription: Use when: the user asks for X\ntools: Read",
    ),
    tools: ["Read"],
  },
  {
    shape: "a value opening with `[` that is no flow list",
    md: block(
      "name: a2\ndescription: Bracket hint agent\nargument-hint: [video-path] [interval-seconds] [output-dir]\ntools: Read, Grep",
    ),
    tools: ["Read", "Grep"],
  },
  {
    shape: "a long description with `: ` and `<example>` blocks",
    md: block(
      `name: a3\ndescription: ${LONG}\nmodel: inherit\ntools: Read, Bash`,
    ),
    tools: ["Read", "Bash"],
  },
  {
    shape: "`: ` and a ` #` in one value",
    md: block("name: b4\ndescription: Use when: X #hashtag here\ntools: Read"),
    tools: ["Read"],
  },
  {
    shape: "`: ` and a stray quote mid-value",
    md: block("name: b8\ndescription: Use when: it's \"here\ntools: Read"),
    tools: ["Read"],
  },
  {
    shape: "a value opening with `{`",
    md: block(
      "name: b11\ndescription: Brace hint agent\nargument-hint: {path} [n]\ntools: Read",
    ),
    tools: ["Read"],
  },
  {
    shape: "a value opening with `@`",
    md: block("name: b12\ndescription: @mention starts this\ntools: Read"),
    tools: ["Read"],
  },
  {
    shape: "a value opening with a backtick",
    md: block("name: b14\ndescription: `code` starts this\ntools: Read"),
    tools: ["Read"],
  },
  {
    shape: "`: ` inside the tools value",
    md: block(
      "name: b13\ndescription: Colon in tools value\ntools: Read, mcp: x",
    ),
    tools: ["Read", "mcp:", "x"],
  },
  {
    shape: "an unclosed flow list, read as a string",
    md: block("name: b6\ndescription: Unclosed flow tools\ntools: [Read, Grep"),
    tools: ["[Read", "Grep"],
  },
  {
    shape: "list items indented with a tab",
    md: block(
      "name: b2\ndescription: Tab list agent\ntools:\n\t- Read\n\t- Grep",
    ),
    tools: ["Read", "Grep"],
  },
  {
    shape: "a duplicate key, the last value winning",
    md: block(
      "name: b15\ndescription: Dup tools agent\ntools: Bash\ntools: Read",
    ),
    tools: ["Read"],
  },
];

/** Shapes Claude Code 2.1.340 dropped. */
const DROPPED: readonly { readonly shape: string; readonly md: string }[] = [
  {
    shape: "an unclosed quote",
    md: block('name: a4\ndescription: "unclosed quote agent\ntools: Read'),
  },
  {
    shape: "a plain value continued on a column-0 line",
    md: block(
      "name: a7\ndescription: Multi line plain value\ncontinued at column zero\ntools: Read",
    ),
  },
  {
    shape: "a `: ` value continued on an indented line",
    md: block(
      "name: b1\ndescription: Use when: x first line\n  continued here\ntools: Read",
    ),
  },
  {
    shape: "a block scalar indented with a tab",
    md: block(
      "name: b3\ndescription: >\n\tFolded with tab indent\ntools: Read",
    ),
  },
  {
    shape: "a value ending in a colon",
    md: block("name: b9\ndescription: Use when:\ntools: Read"),
  },
  {
    shape: "a key indented with a tab",
    md: block("name: b16\ndescription: Tab before key\n\ttools: Read"),
  },
  {
    // claude-octopus@5a9cab8 `flow-define`, probed as a skill.
    shape: "a plain value continued on indented lines holding `: `",
    md: block(
      'name: octo-define\ndescription: Multi-AI requirements scoping\n\n  PRIORITY TRIGGERS (always invoke): "octo define"\n\n  DO NOT use for: implementation tasks',
    ),
  },
];

describe("Claude Code reads frontmatter js-yaml rejects (#1108)", () => {
  for (const { shape, md, tools } of LOADED)
    test(`loaded: ${shape}`, () => {
      const verdict = loadFrontmatter(md, claudeCodeDialect);
      // Guards: Claude Code 2.1.340 loaded this shape, so vigiles must not report its fields as dropped.
      assert.equal(verdict.kind, "loaded-lenient");
      // Guards: the tools vigiles grades are the ones Claude Code listed.
      assert.deepEqual(frontmatterList(loadedFields(verdict), "tools"), tools);
    });

  for (const { shape, md } of DROPPED)
    test(`dropped: ${shape}`, () => {
      // Guards: Claude Code 2.1.340 ignored this block, so the existing error must keep firing.
      assert.equal(loadFrontmatter(md, claudeCodeDialect).kind, "dropped");
    });

  test("the long description is read whole, as Claude Code listed it", () => {
    const fields = loadedFields(
      loadFrontmatter(LOADED[2].md, claudeCodeDialect),
    );
    // Guards: the probe listed the full 1477-char text and `model: inherit`.
    assert.equal(frontmatterScalar(fields, "description"), LONG.trim());
    assert.equal(frontmatterScalar(fields, "model"), "inherit");
  });

  test("a duplicate description keeps the last value, as Claude Code listed it", () => {
    const fields = loadedFields(
      loadFrontmatter(
        block(
          "name: a6\ndescription: First duplicate description\ndescription: Second duplicate description\ntools: Read",
        ),
        claudeCodeDialect,
      ),
    );
    // Guards: the probe listed "Second duplicate description".
    assert.equal(
      frontmatterScalar(fields, "description"),
      "Second duplicate description",
    );
  });
});

describe("Claude Code reads skill frontmatter js-yaml rejects (#1108)", () => {
  test("the skill shapes load too", () => {
    const skill = (lines: string) =>
      loadFrontmatter(block(lines), claudeCodeDialect).kind;
    // Guards: s1, s2, s5 and s6 were listed with their own descriptions; s3 and s4 were missing.
    assert.equal(
      skill(
        "name: s1\ndescription: Skill use when: the user asks for Y\nallowed-tools: Read",
      ),
      "loaded-lenient",
    );
    assert.equal(
      skill(
        "name: s2\ndescription: Skill bracket hint\nargument-hint: [video-path] [interval-seconds] [output-dir]",
      ),
      "loaded-lenient",
    );
    assert.equal(
      skill("name: s5\ndescription: Skill tab list\nallowed-tools:\n\t- Read"),
      "loaded-lenient",
    );
    assert.equal(
      skill(
        "name: s6\ndescription: Skill first dup\ndescription: Skill second dup",
      ),
      "loaded-lenient",
    );
    assert.equal(
      skill(
        'name: s3\ndescription: "Skill unclosed quote\nallowed-tools: Read',
      ),
      "dropped",
    );
    assert.equal(
      skill(
        "name: s4\ndescription: Skill multi line plain\ncontinued at column zero",
      ),
      "dropped",
    );
  });
});
