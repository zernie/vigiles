/**
 * Which markdown files under an agents directory a harness REGISTERS as
 * subagents — a harness fact, recorded on the dialect
 * (`HarnessDialect.experimental_agentFiles`) and read by the scan before any
 * agent is counted, charged or graded.
 *
 * The answer depends on SCOPE. Claude Code reads a file in a project's own
 * agents directory with no `name` as documentation and skips it, while a
 * plugin's agents directory loads every file, unnamed ones under their file
 * name. Measured on claude 2.1.340, 2026-12-09, from the agent list a session's
 * `init` event reports: in project scope only the named files registered; in
 * plugin scope every file did, `README` included. Counting the project README
 * as an agent charged it "missing required frontmatter", told the author to
 * name it, and counted it in the Safety ring (#1123).
 *
 * A dialect without the rules keeps the old reading: every file is an agent,
 * so an adapter written before this field behaves as it did.
 */
import {
  loadFrontmatter,
  loadedFields,
  type FrontmatterDialect,
} from "./frontmatter-read.js";
import type { PluginLayout } from "./layout.js";

/**
 * Where an agent file sits: under the layout's user surface root (a project's
 * own directory), or anywhere else the layout reads agents from (a plugin).
 *
 * @public
 */
export type AgentFileScope = "project" | "plugin";

/**
 * What the harness does with a file in an agents directory whose frontmatter
 * has no `name`: reads it as documentation and skips it, or registers it.
 *
 * @public
 */
export type UnnamedAgentFile = "documentation" | "agent";

/**
 * A harness's agent-registration rules, with the vendor artifact they were
 * read from.
 *
 * @public
 */
export interface AgentFileRules {
  /** What an unnamed file is, per scope. */
  readonly unnamed: Readonly<Record<AgentFileScope, UnnamedAgentFile>>;
  /** e.g. `"code.claude.com/docs/en/sub-agents, read 2026-12-09"`. */
  readonly capturedFrom: string;
}

/** The one dialect fact {@link agentFileVerdict} reads, beside the frontmatter rules. */
export interface AgentFileDialect extends FrontmatterDialect {
  readonly experimental_agentFiles?: AgentFileRules;
}

/** Whether the harness registers a file as an agent, and why not when it does not. */
export type AgentFileVerdict =
  | { readonly kind: "agent" }
  | { readonly kind: "documentation"; readonly scope: AgentFileScope };

/** The layout facts a scope is read from. */
type ScopeLayout = Pick<PluginLayout, "surfaces" | "userSurfaceRoot">;

/** The scope of an agent file, by its repo-relative path on disk. */
export function agentFileScope(
  repoPath: string,
  layout: ScopeLayout,
): AgentFileScope {
  const home = layout.userSurfaceRoot;
  return home !== undefined && repoPath.startsWith(`${home}/`)
    ? "project"
    : "plugin";
}

/**
 * Whether the harness registers this file as an agent. Only a file with no
 * `name` is in question; one whose frontmatter the harness drops is still an
 * attempt at an agent, and the malformed-frontmatter check speaks for it.
 */
export function agentFileVerdict(
  markdown: string,
  scope: AgentFileScope,
  dialect: AgentFileDialect,
): AgentFileVerdict {
  const rules = dialect.experimental_agentFiles;
  if (rules?.unnamed[scope] !== "documentation") return { kind: "agent" };
  const verdict = loadFrontmatter(markdown, dialect);
  if (verdict.kind === "dropped") return { kind: "agent" };
  return hasName(loadedFields(verdict).data)
    ? { kind: "agent" }
    : { kind: "documentation", scope };
}

/** A `name` the harness can read: present and not blank. */
function hasName(data: Readonly<Record<string, unknown>> | null): boolean {
  const name = data?.name;
  if (name === undefined || name === null) return false;
  return typeof name !== "string" || name.trim() !== "";
}

/** One line for a file the harness reads as documentation. */
export function describeAgentNotLoaded(path: string): string {
  return `${path}: not loaded, no \`name\` in its frontmatter — the harness reads it as documentation, not a subagent`;
}

/**
 * What is wrong with a dialect's rules against its layout, one line each:
 * rules with no agent surface to apply to, a project rule with no project
 * scope, no `capturedFrom`. Read by the adapter conformance kit.
 */
export function agentFileRuleProblems(
  rules: AgentFileRules | undefined,
  layout: ScopeLayout,
): readonly string[] {
  if (rules === undefined) return [];
  return [
    ...(layout.surfaces.agent === undefined
      ? ["the layout has no agent surface for the rules to apply to"]
      : []),
    ...(layout.userSurfaceRoot === undefined
      ? [
          "needs `layout.userSurfaceRoot`: without it no file is in project scope",
        ]
      : []),
    ...(rules.capturedFrom.trim() === ""
      ? ["needs `capturedFrom`: the vendor page or probe it was read from"]
      : []),
  ];
}
