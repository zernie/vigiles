/**
 * How Claude Code keeps a skill's `access` promise: a FORKED skill plus a
 * companion agent whose `tools:` is the allowed set.
 *
 * MEASURED, not assumed (`./skill-fence-delivery.test.ts`, CC 2.1.187 and
 * 2.1.332): a `context: fork` skill runs in the subagent its `agent:` line
 * names, with that agent's tools and no others; without the line it runs as the
 * general-purpose agent with every tool. So the fence is the pair, and this
 * module writes both halves.
 *
 * ONLY THE PROJECT HOME. A skill at `.claude/skills/<name>/SKILL.md` gets its
 * companion at `.claude/agents/<name>-fence.md`, which the skill can name
 * bare. A plugin's agents answer to a `plugin:` prefix, and a skill elsewhere
 * has no agents directory we know Claude Code resolves for it, so both are
 * refused: compile never writes a weaker fence than the promise.
 *
 * What this does NOT stop, and cannot from inside the repository: an agent of
 * the same name supplied by managed settings or the `--agents` flag outranks a
 * project agent. Those belong to whoever runs the session.
 */
import { z } from "zod";

import type {
  SkillFenceLowering,
  SkillFencePort,
  SkillFenceRequest,
} from "../../core/skill-fence.js";
import type { SkillTarget } from "../../core/spec.js";
import { requireSpecHostFormat } from "../../core/spec-host-format.js";
import {
  claudeCodeBuiltinAgentTools,
  claudeCodeSideEffectingTools,
  type ClaudeCodeReadOnlyTool,
} from "./dialect.js";
import { claudeCodeLayout } from "./layout.js";

const HARNESS = claudeCodeLayout.name;
const ROOT = claudeCodeLayout.userSurfaceRoot ?? "";
const SKILLS = `${ROOT}/${claudeCodeLayout.surfaces.skill ?? "skills"}`;
const AGENTS = `${ROOT}/${claudeCodeLayout.surfaces.agent ?? "agents"}`;

/**
 * The options a Claude Code harness entry carries.
 *
 * @beta
 */
export interface ClaudeCodeSkillOptions {
  /** Exactly the tools the skill may use. At least one. */
  readonly tools: readonly [
    ClaudeCodeReadOnlyTool,
    ...ClaudeCodeReadOnlyTool[],
  ];
}

/** Options cross the spec host as JSON, so they are parsed again on this side. */
const Options = z.object({ tools: z.array(z.string()).min(1) }).strict();

/**
 * The read-only names, exactly. An agent's `tools:` is ONE comma-separated
 * line, so an entry is accepted only when it IS a name: a `Read(pattern)` or a
 * stray comma would let a second tool through on the line we write.
 */
const SIDE_EFFECTING: ReadonlySet<string> = new Set(
  claudeCodeSideEffectingTools,
);
const READ_ONLY: ReadonlySet<string> = new Set(
  claudeCodeBuiltinAgentTools.filter((t) => !SIDE_EFFECTING.has(t)),
);

/** Where a skill sits, as far as finding its companion is concerned. */
type SkillHome =
  | { readonly kind: "project" }
  | { readonly kind: "plugin" }
  | { readonly kind: "elsewhere" };

function homeOf(skillPath: string, skillName: string): SkillHome {
  if (skillPath === `${SKILLS}/${skillName}/SKILL.md`)
    return { kind: "project" };
  return skillPath.startsWith(`${claudeCodeLayout.surfaces.skill ?? "skills"}/`)
    ? { kind: "plugin" }
    : { kind: "elsewhere" };
}

function refusedHome(home: SkillHome, skillPath: string): string | null {
  switch (home.kind) {
    case "project":
      return null;
    case "plugin":
      return `${skillPath} is a plugin skill; a fenced plugin skill is not supported yet, because its agents answer to a plugin prefix.`;
    case "elsewhere":
      return `${skillPath} is not at ${SKILLS}/<name>/SKILL.md, the one place a fence's companion agent is known to resolve.`;
  }
}

/** The tools the entry allows, or why they cannot keep `access: "read-only"`. */
function readOnlyTools(
  options: SkillFenceRequest["options"],
):
  | { readonly kind: "ok"; readonly tools: readonly string[] }
  | { readonly kind: "refused"; readonly message: string } {
  const parsed = Options.safeParse(options);
  if (!parsed.success) {
    const why = parsed.error.issues[0]?.message ?? "invalid";
    return {
      kind: "refused",
      message: `The ${HARNESS} entry needs \`tools\`: a non-empty list of tool names (${why}).`,
    };
  }
  const loose = parsed.data.tools.filter((t) => !READ_ONLY.has(t));
  if (loose.length === 0) return { kind: "ok", tools: parsed.data.tools };
  const named = loose.map((t) => `"${t}"`).join(", ");
  return {
    kind: "refused",
    message: `\`access: "read-only"\` allows only the names of tools that read, exactly; ${named} is not one of them.`,
  };
}

function fenced(
  skillName: string,
  tools: readonly string[],
): SkillFenceLowering {
  const name = `${skillName}-fence`;
  return {
    kind: "fenced",
    skill: { context: "fork", agent: name },
    companionPath: `${AGENTS}/${name}.md`,
    companion: {
      _specType: "agent",
      name,
      description: `Runs the ${skillName} skill with read-only tools. Started by that skill; not for direct use.`,
      tools: [...tools],
      purity: "pure",
      body: `You carry out the ${skillName} skill. Your tools are limited to the ones it may use.`,
    },
  };
}

function lower(request: SkillFenceRequest): SkillFenceLowering {
  const home = refusedHome(
    homeOf(request.skillPath, request.skillName),
    request.skillPath,
  );
  if (home !== null) return { kind: "refused", message: home };
  const tools = readOnlyTools(request.options);
  return tools.kind === "ok" ? fenced(request.skillName, tools.tools) : tools;
}

/** The port this adapter registers. */
export const claudeCodeSkillFence: SkillFencePort = {
  agentGlobs: [`**/${AGENTS}/**/*.md`],
  lower,
};

/**
 * The Claude Code entry for a skill's `harnesses`:
 *
 *   harnesses: [claudeCodeAdapter.experimental_skillTarget({ tools: ["Read", "Grep"] })]
 *
 * @experimental
 */
export function experimental_skillTarget(
  options: ClaudeCodeSkillOptions,
): SkillTarget {
  requireSpecHostFormat("skill-access-1", `A ${HARNESS} skill entry`);
  return { harness: HARNESS, options: { tools: [...options.tools] } };
}
