/**
 * A skill's `allowed-tools:` entries, each resolved against the harness's tool
 * catalog: a MODEL fact about the loaded skill (what the harness reads, and
 * what each name means there), not a verdict. Core's rule port carries it on
 * every skill so a rule module can judge it; whether an entry is a defect is
 * the detectors' call (`./skill-allowed-tools.ts` reports one-edit typos).
 *
 * Harness scope comes from the dialect, never a harness name: a harness whose
 * `skillFrontmatterKeys` does not include `allowed-tools` ignores the field,
 * so its skills resolve to no entries. The list is read with the paren-aware
 * {@link frontmatterList}, so `Bash(git grep *)` stays one entry; its base
 * name is the part before `(`.
 */
import type { HarnessDialect } from "./dialect.js";
import { frontmatterList, readFrontmatter } from "./frontmatter-read.js";
import { skillToolVocabulary } from "./tool-contract.js";
import { classify, typoOf, type HarnessVocabulary } from "./vocabulary.js";

/** The frontmatter key this model reads. */
const KEY = "allowed-tools";

/**
 * How one `allowed-tools:` entry resolves against the harness: a tool the
 * dialect's catalog holds, an MCP tool, or a name it does not hold — with the
 * real name one edit away, when there is one. A FACT about the loaded skill,
 * read by whatever check needs it; whether an `unknown` entry is a defect is
 * {@link allowedToolTypos}'s call, not this type's.
 */
export type ToolResolution =
  | { readonly kind: "known" }
  | { readonly kind: "mcp" }
  | { readonly kind: "unknown"; readonly nearest: string | null }
  /** A name the harness no longer provides: not a typo of a live one. */
  | { readonly kind: "retired" };

/** One `allowed-tools:` entry of a skill, as the harness reads it. */
export interface AllowedToolEntry {
  /** The entry's base name as written (before any `(…)` restriction). */
  readonly tool: string;
  readonly resolution: ToolResolution;
}

/**
 * Every `allowed-tools:` entry of a SKILL.md, resolved against `dialect`'s
 * catalog. Empty when the harness does not read the key: a field it ignores
 * holds nothing it acts on.
 */
export function resolveAllowedTools(
  markdown: string,
  dialect: HarnessDialect,
): readonly AllowedToolEntry[] {
  if (!dialect.skillFrontmatterKeys.includes(KEY)) return [];
  const entries = frontmatterList(readFrontmatter(markdown), KEY) ?? [];
  const vocab = skillToolVocabulary(dialect);
  return entries.flatMap((raw): readonly AllowedToolEntry[] => {
    const tool = raw.split("(")[0].trim();
    if (tool === "") return [];
    if (dialect.mcpToolPattern.test(tool)) {
      return [{ tool, resolution: { kind: "mcp" } }];
    }
    return [{ tool, resolution: resolutionOf(vocab, tool) }];
  });
}

/** What the catalog says about one name, as an entry's resolution. */
function resolutionOf(vocab: HarnessVocabulary, tool: string): ToolResolution {
  const verdict = classify(vocab, tool);
  switch (verdict.kind) {
    case "unrecognised":
      return { kind: "unknown", nearest: typoOf(vocab, tool) };
    case "retired":
      return { kind: "retired" };
    case "available":
    case "withheld":
    case "conditional":
      return { kind: "known" };
    default: {
      const never: never = verdict;
      return never;
    }
  }
}
