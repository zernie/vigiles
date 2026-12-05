/**
 * Typed Claude Code authoring surface — the compile-time half of the purity
 * contract, bound to the Claude Code tool vocabulary.
 *
 * The core `experimental_agent()` / `skill()` builders (`vigiles/spec`) are generic over a
 * tool `ToolVocabulary` that DEFAULTS to fully-open (`string` at every purity
 * level), so they accept any tools — backwards-compatible, harness-agnostic.
 * This module re-binds them to the CONCRETE Claude Code vocabulary derived from
 * `claudeCodeDialect`, so authoring a spec with an invalid `purity`×`tools`
 * combination is a `tsc` error at EDIT TIME, before any vigiles command runs:
 *
 *   import { experimental_agent } from "vigiles/harness/claude-code";
 *
 *   experimental_agent({ purity: "pure", tools: ["Read", "Bash"] });
 *   //                                       ^^^^^^ tsc error — Bash side-effecting
 *
 *   experimental_agent({ purity: "bounded", tools: ["Read", "Write"] }); // OK
 *   experimental_agent({ purity: "bounded", tools: ["Read", "Bash"] });
 *   //                                          ^^^^^^ tsc error — no name bounds a shell
 *   experimental_agent({ purity: "bounded", tools: ["mcp__x__y"] });
 *   //                                  ^^^^^^^^^^^ tsc error — MCP not decidable
 *
 *   experimental_agent({ tools: ["anything", "mcp__x__y"] }); // no purity → open, OK
 *
 * This is a STRICT ADDITION to the compile check: `purityViolations`
 * (`vigiles compile`) reads the same `unboundedTools` the bounded type is built
 * from, so the type and the compile refuse the same tools and the compile stays
 * the universal backstop for an untyped import.
 *
 * The CC literal tool names live ONLY in this adapter (and the dialect it reads
 * from), never in core — the hexagonal boundary that keeps the domain
 * harness-agnostic.
 */
import {
  experimental_agent as coreAgent,
  experimental_skill as coreSkill,
  type AgentBuilder,
  type SkillBuilder,
  type ToolVocabulary,
} from "../../core/spec.js";
import type {
  ClaudeCodeReadOnlyTool,
  ClaudeCodeBoundedTool,
} from "./dialect.js";

/**
 * The Claude Code tool vocabulary, split by the purity floor that admits each
 * tool (mirrors the runtime ladder in `core/effects.ts`):
 * - `readOnly`: tools a `pure` unit may declare (Read/Grep/Glob/…).
 * - `bounded`:  every built-in tool except the unbounded ones (Bash,
 *   PowerShell, Monitor, Agent, Task, Skill).
 *
 * @public
 */
export interface ClaudeCodeToolVocabulary extends ToolVocabulary {
  readonly readOnly: ClaudeCodeReadOnlyTool;
  readonly bounded: ClaudeCodeBoundedTool;
}

/**
 * The Claude Code subagent root: the core builder, typed against the Claude Code
 * tool catalog, so the purity floor is enforced AT COMPILE TIME. Identical to the
 * core `experimental_agent()` at runtime (it IS the core builder); the only
 * difference is the `tools` constraint, from instantiating `AgentBuilder` with
 * {@link ClaudeCodeToolVocabulary}. It carries the same vocabulary members, and it
 * must: they stopped being standalone exports when the vocabulary moved onto the
 * root, so an author who picked this door would otherwise have no way to reach
 * them.
 *
 * @experimental
 *
 * @beta
 */
export const experimental_agent: AgentBuilder<ClaudeCodeToolVocabulary> =
  coreAgent;

/**
 * Author a skill spec with its `tools` checked against the Claude Code tool
 * vocabulary at compile time, so a misspelled or unavailable tool is a type
 * error. The core builder at runtime, typed by instantiating `SkillBuilder` with
 * {@link ClaudeCodeToolVocabulary}; it carries the same `.input` / `.step`
 * helpers, so one import is enough for one skill. The name may change in any
 * release.
 *
 * @experimental
 *
 * @beta
 */
export const experimental_skill: SkillBuilder<ClaudeCodeToolVocabulary> =
  coreSkill;
