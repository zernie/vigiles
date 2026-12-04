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
  type AgentSpec,
  type AgentSpecInput,
  type SkillSpec,
  type SkillSpecInput,
  type AuthoredPurity,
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
 * Define a Claude Code subagent with the purity floor enforced AT COMPILE TIME
 * against the Claude Code tool catalog. Identical to the core `experimental_agent()` at
 * runtime (it IS the core builder); the only difference is the typed `tools`
 * constraint. `P` is inferred from the literal `purity` field.
 */
function agentSpec<const P extends AuthoredPurity | undefined = undefined>(
  spec: AgentSpecInput<P, ClaudeCodeToolVocabulary>,
): AgentSpec {
  return coreAgent<P, ClaudeCodeToolVocabulary>(spec);
}

/**
 * The Claude Code subagent root. Carries the SAME vocabulary members as the core
 * builder, and it must: they stopped being standalone exports when the vocabulary
 * moved onto the root, so an author who picked this door would otherwise have no
 * way to reach them — the same asymmetry `experimental_skill.input()` closed.
 *
 * @experimental
 *
 * @beta
 */
export const experimental_agent = Object.assign(agentSpec, {
  /** Type a subagent's return value as a success shape and an error shape, so a pipeline can check its handoffs at compile time. */
  result: coreAgent.result,
  /** Make a railway step that dispatches one subagent, optionally with a task hint and the input it `needs`. */
  delegate: coreAgent.delegate,
  /** Compose subagents into an ordered railway with an error branch and retries; compiles to an orchestrator command. */
  railway: coreAgent.railway,
  /** Declare the fields a pipeline step reads from the previous step's success payload. */
  needs: coreAgent.needs,
  /** Pair a typed agent with the input it `needs`, as one step of `pipe`. */
  pipeStep: coreAgent.pipeStep,
  /** Begin a step-by-step typed pipeline from its first step, which needs nothing upstream. */
  start: coreAgent.start,
  /** Append one step to a typed pipeline; a handoff that does not line up fails `tsc`. */
  andThen: coreAgent.andThen,
  /** Chain a producer and its steps in one call; the pipeline does not compile if a handoff does not line up. */
  pipe: coreAgent.pipe,
});

/**
 * Define a Claude Code skill with the purity floor enforced AT COMPILE TIME
 * against the Claude Code tool catalog. Identical to the core
 * `experimental_skill()` at runtime; the typed `tools` constraint is the only
 * difference.
 *
 * Carries the same `.input` / `.step` helpers as the core builder, and it must:
 * those two stopped being standalone exports when the helper vocabulary moved
 * onto the skill builder, so an author who picked this door would otherwise have
 * no way to reach them. Before the move they came from `vigiles/spec` — a second
 * import for one skill, which is the asymmetry this closes rather than a cost it
 * introduces.
 *
 * @experimental
 */
function skillSpec<const P extends AuthoredPurity | undefined = undefined>(
  spec: SkillSpecInput<P, ClaudeCodeToolVocabulary>,
): SkillSpec {
  return coreSkill<P, ClaudeCodeToolVocabulary>(spec);
}

/**
 * Author a skill spec with its `tools` checked against the Claude Code tool vocabulary at compile time, so a
 * misspelled or unavailable tool is a type error. The typed counterpart of the plain `skill()`. The name may
 * change in any release.
 *
 * @experimental
 *
 * @beta
 */
export const experimental_skill = Object.assign(skillSpec, {
  /** Declare an argument the skill takes; compiles to the argument hint and an Arguments entry. */
  input: coreSkill.input,
  /** Declare an ordered skill step with an optional gate that must pass before the next one. */
  step: coreSkill.step,
});
