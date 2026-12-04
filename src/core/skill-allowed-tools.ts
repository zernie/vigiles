/**
 * A skill's `allowed-tools:` entry that is a one-character slip of a real tool
 * name (`Bsh` for `Bash`). The field PRE-APPROVES the tools it lists, so a
 * mistyped entry approves nothing and the agent stops on a permission prompt
 * the author meant to remove — silently, because the harness does not reject
 * an unknown name.
 *
 * WHAT IS REPORTED, AND WHY SO LITTLE. Only an entry that names no tool of the
 * dialect's vocabulary AND sits one edit from a real one. Everything else is
 * silent, on purpose:
 *
 *  - a name the vocabulary holds, under any status: the subagent table's
 *    `withheld`/`conditional` say what a SUBAGENT loses, and a skill runs in
 *    the main session ({@link skillToolVocabulary});
 *  - an MCP tool (the dialect's `mcpToolPattern`);
 *  - an unknown name with no near match (`MultiEdit`, `BashOutput`, a tool
 *    newer than the catalog): vigiles cannot tell a retired or new tool from
 *    an invented one, and this check claims only typos;
 *  - a case-only difference (`read`): whether the harness matches case-blind is
 *    unverified ({@link typoOf});
 *  - a real name with one letter added or dropped at the END (`LS` for `LSP`,
 *    `Tasks` for `Task`): tool names come and go by suffix across releases
 *    (`LS` was a tool and `LSP` is one now; `Task` sits beside `TaskGet`), so a
 *    prefix pair is the shape of distance 1 most likely to be a real name.
 *
 * Harness scope comes from the dialect, never a harness name: a harness whose
 * `skillFrontmatterKeys` does not include `allowed-tools` ignores the field,
 * so nothing in it can be a defect there.
 *
 * The list is read with the paren-aware {@link frontmatterList}, so
 * `Bash(git grep *)` stays one entry; its base name is the part before `(`.
 */
import type { HarnessDialect } from "./dialect.js";
import { frontmatterList, readFrontmatter } from "./frontmatter-read.js";
import { skillToolVocabulary } from "./tool-contract.js";
import { classify, typoOf } from "./vocabulary.js";

/** The frontmatter key this detector reads. */
const KEY = "allowed-tools";

/** One mistyped `allowed-tools:` entry and the real name it is a slip of. */
export interface AllowedToolTypo {
  /** The entry's base name as written (before any `(…)` restriction). */
  readonly tool: string;
  /** The real tool one edit away. */
  readonly suggestion: string;
}

/** True when one name is the other with letters added at the end. */
function isPrefixPair(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
}

/**
 * Every `allowed-tools:` entry of a SKILL.md that is a one-edit typo of a real
 * tool in `dialect`'s vocabulary. Empty when the harness does not read the key.
 */
export function skillAllowedToolTypos(
  markdown: string,
  dialect: HarnessDialect,
): readonly AllowedToolTypo[] {
  if (!dialect.skillFrontmatterKeys.includes(KEY)) return [];
  const entries = frontmatterList(readFrontmatter(markdown), KEY) ?? [];
  const vocab = skillToolVocabulary(dialect);
  return entries.flatMap((raw): readonly AllowedToolTypo[] => {
    const tool = raw.split("(")[0].trim();
    if (tool === "" || dialect.mcpToolPattern.test(tool)) return [];
    if (classify(vocab, tool).kind !== "unrecognised") return [];
    const suggestion = typoOf(vocab, tool);
    return suggestion === null || isPrefixPair(tool, suggestion)
      ? []
      : [{ tool, suggestion }];
  });
}
