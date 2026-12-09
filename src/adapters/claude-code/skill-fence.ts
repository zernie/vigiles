/**
 * How Claude Code keeps a skill's `purity: "pure"` promise: a FORKED skill plus a
 * companion agent whose `tools:` is the allowed set.
 *
 * MEASURED, not assumed (`./skill-fence-delivery.test.ts`, CC 2.1.187 and
 * 2.1.332): a `context: fork` skill runs in the subagent its `agent:` line
 * names, with that agent's tools and no others; without the line it runs as the
 * general-purpose agent with every tool. So the fence is the pair, and this
 * module writes both halves.
 *
 * The author writes Claude Code's own words in the entry — `context: "fork"`
 * and the forked `agent`, whose `tools` are the held set — and this module
 * decides from those options alone whether they keep `pure`. That decision is
 * the authority: the entry's type shows the same answer earlier, in an editor,
 * but a spec reaches compile without a type check.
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
import { createRequire } from "node:module";
import { basename, dirname } from "node:path";

import type {
  AgentFileOnDisk,
  ForkReading,
  SkillFenceLowering,
  SkillFencePort,
  SkillFenceRequest,
  SkillFileOnDisk,
} from "../../core/skill-fence.js";
import {
  droppedByHarness,
  frontmatterAtStart,
  frontmatterList,
  frontmatterScalar,
  loadedFields,
  loadFrontmatter,
} from "../../core/frontmatter-read.js";
import type { SkillTarget } from "../../core/spec.js";
import { requireSpecHostFormat } from "../../core/spec-host-format.js";
import {
  claudeCodeBuiltinAgentTools,
  claudeCodeDialect,
  claudeCodeSideEffectingTools,
  type ClaudeCodeReadOnlyTool,
} from "./dialect.js";
import { claudeCodeLayout } from "./layout.js";

const HARNESS = claudeCodeLayout.name;
const ROOT = claudeCodeLayout.userSurfaceRoot ?? "";
const SKILLS = `${ROOT}/${claudeCodeLayout.surfaces.skill ?? "skills"}`;
const AGENTS = `${ROOT}/${claudeCodeLayout.surfaces.agent ?? "agents"}`;

/**
 * The options a Claude Code harness entry carries, in Claude Code's own
 * frontmatter words.
 *
 * @beta
 */
export interface ClaudeCodeSkillOptions {
  /** The skill's `model:` — with a fork, the forked agent's model. */
  readonly model?: string;
  /** Run the skill in a forked subagent; inline, a skill keeps every tool. */
  readonly context: "fork";
  /** The forked agent. Its `tools` are exactly the tools the skill may use. */
  readonly agent: {
    readonly tools: readonly [
      ClaudeCodeReadOnlyTool,
      ...ClaudeCodeReadOnlyTool[],
    ];
  };
}

// ES module: `require` does not exist; this one loads zod on the first compile of a fenced skill,
// so the hook runtime, which reaches this module through the adapter, never pays for it (zod is
// 95 files and no hook decision needs it).
const require = createRequire(import.meta.url);

/**
 * Options cross the spec host as JSON, so they are parsed again on this side.
 * Strict at both levels: a misspelt key is refused, never dropped. Bound to
 * {@link ClaudeCodeSkillOptions} by `./skill-fence.test.ts`. A function, so the schema is built on
 * first use.
 */
export const SkillOptionsSchema = () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- `require` returns any; the same lazy-load wrapper as core/frontmatter-read.ts
  const { z } = require("zod") as typeof import("zod");
  return z
    .object({
      model: z.string().min(1).optional(),
      context: z.literal("fork").optional(),
      agent: z
        .object({ tools: z.array(z.string()).min(1) })
        .strict()
        .optional(),
    })
    .strict();
};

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

type Kept =
  | {
      readonly kind: "keeps";
      readonly tools: readonly string[];
      readonly model: string | undefined;
    }
  | { readonly kind: "refused"; readonly message: string };

const refused = (message: string): Kept => ({ kind: "refused", message });

/**
 * Whether these options keep `purity: "pure"` on Claude Code — the one
 * runtime answer, recomputed from the options at compile and never taken from
 * the entry's type.
 */
function keepsPure(options: SkillFenceRequest["options"]): Kept {
  const parsed = SkillOptionsSchema().safeParse(options);
  if (!parsed.success) return refused(invalidOptions(parsed.error.issues[0]));
  const { context, agent, model } = parsed.data;
  if (context !== "fork") {
    return refused(
      `\`purity: "pure"\` needs \`context: "fork"\` in the ${HARNESS} entry: an inline skill runs with every tool the session grants, and \`allowed-tools\` only pre-approves.`,
    );
  }
  if (agent === undefined) {
    return refused(
      `\`context: "fork"\` without \`agent\` runs the skill as the general-purpose agent, with every tool; give the fork its tools: \`agent: { tools: [...] }\`.`,
    );
  }
  return readOnlyOnly(agent.tools, model);
}

function invalidOptions(
  issue:
    | { readonly path: readonly PropertyKey[]; readonly message: string }
    | undefined,
): string {
  const where = issue === undefined ? "" : issue.path.map(String).join(".");
  const at = where === "" ? "" : ` at \`${where}\``;
  return `The ${HARNESS} entry's options are not valid${at}: ${issue?.message ?? "invalid"}.`;
}

function readOnlyOnly(
  tools: readonly string[],
  model: string | undefined,
): Kept {
  const loose = tools.filter((t) => !READ_ONLY.has(t));
  if (loose.length === 0) return { kind: "keeps", tools, model };
  const named = loose.map((t) => `"${t}"`).join(", ");
  return refused(
    `\`purity: "pure"\` allows only the names of tools that read, exactly; ${named} is not one of them.`,
  );
}

function fenced(
  skillName: string,
  kept: Extract<Kept, { kind: "keeps" }>,
): SkillFenceLowering {
  const name = `${skillName}-fence`;
  return {
    kind: "fenced",
    skill: {
      context: "fork",
      agent: name,
      ...(kept.model === undefined ? {} : { model: kept.model }),
    },
    companionPath: `${AGENTS}/${name}.md`,
    companion: {
      _specType: "agent",
      name,
      description: `Runs the ${skillName} skill with read-only tools. Started by that skill; not for direct use.`,
      tools: [...kept.tools],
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
  const kept = keepsPure(request.options);
  return kept.kind === "keeps" ? fenced(request.skillName, kept) : kept;
}

/**
 * Tools that start another agent or skill, which runs with tools of its own: a
 * fork whose agent holds one is bounded by nothing this file can read.
 */
const SPAWNS: ReadonlySet<string> = new Set(["Agent", "Task", "Skill"]);

/** A tool entry's name without its `(pattern)`. */
const toolName = (raw: string): string => raw.split("(")[0]?.trim() ?? raw;

/**
 * The agent a forked skill runs in, read the way the fence was written: only a
 * project skill naming exactly one project agent by its `name:` is read; any
 * other shape may run with every tool, so it is `open`. A fork with no `agent:`
 * line, or a header that does not open the file, is `not-forked`: the skill is
 * then graded on its own frontmatter, like any unforked skill.
 *
 * Duplicates are counted over every agent directory in the tree, not only the
 * root one: Claude Code uses the definition closest to where the session
 * starts, so a second file answering to the name can win.
 */
function readFork(
  skill: SkillFileOnDisk,
  agentsOnDisk: readonly AgentFileOnDisk[],
): ForkReading {
  if (!frontmatterAtStart(skill.content)) return { kind: "not-forked" };
  const fm = loadedFields(loadFrontmatter(skill.content, claudeCodeDialect));
  const agent = frontmatterScalar(fm, "agent");
  if (frontmatterScalar(fm, "context") !== "fork" || agent === undefined)
    return { kind: "not-forked" };
  const home = homeOf(skill.path, basename(dirname(skill.path)));
  return home.kind === "project"
    ? answeringAgent(agent, agentsOnDisk)
    : { kind: "open", agent, why: "outside-project" };
}

/**
 * The project agent a fork's name resolves to. Any second file answering to
 * the name (by `name:` or file name, anywhere the harness looks) makes the
 * winner depend on where the session starts, so it reads as open.
 */
function answeringAgent(
  agent: string,
  agentsOnDisk: readonly AgentFileOnDisk[],
): ForkReading {
  const answering = agentsOnDisk.filter(
    (a) => loadedName(a) === agent || basename(a.path, ".md") === agent,
  );
  if (answering.length > 1) return { kind: "open", agent, why: "ambiguous" };
  const only = answering.at(0);
  return only !== undefined &&
    loadedName(only) === agent &&
    dirname(only.path) === AGENTS
    ? agentReading(agent, only)
    : { kind: "open", agent, why: "missing" };
}

/**
 * An agent's identity as Claude Code loads it (#1108): with a duplicate
 * `name:` key the last value wins, so the name a strict reader salvaged
 * from the file (`AgentFileOnDisk.name`) is never trusted here.
 */
function loadedName(file: AgentFileOnDisk): string | undefined {
  const fm = loadedFields(loadFrontmatter(file.content, claudeCodeDialect));
  return frontmatterScalar(fm, "name");
}

/**
 * The one project agent a fork names, read as its `tools:` contract. Claude
 * Code requires `name` and `description` (sub-agents docs, "Supported
 * frontmatter fields"); a file without a description, or whose header does not
 * open it, may not load as the agent at all, so the fork reads as open.
 */
function agentReading(agent: string, file: AgentFileOnDisk): ForkReading {
  // Read as Claude Code reads it (#1108): a block only a strict parser rejects
  // still bounds the fork, and only a block Claude Code drops is unreadable.
  const verdict = loadFrontmatter(file.content, claudeCodeDialect);
  const fm = loadedFields(verdict);
  if (
    !frontmatterAtStart(file.content) ||
    (frontmatterScalar(fm, "description") ?? "").trim() === ""
  )
    return { kind: "open", agent, why: "unloadable" };
  const tools = frontmatterList(fm, "tools");
  if (tools?.some((t) => SPAWNS.has(toolName(t))) === true)
    return { kind: "open", agent, why: "spawns" };
  return {
    kind: "agent",
    agent,
    path: file.path,
    tools,
    unreadable: droppedByHarness(verdict),
  };
}

/** The port this adapter registers. */
export const claudeCodeSkillFence: SkillFencePort = {
  agentGlobs: [`**/${AGENTS}/**/*.md`],
  lower,
  readFork,
};

/**
 * The Claude Code entry for a skill's `harnesses`:
 *
 *   purity: "pure",
 *   harnesses: [
 *     claudeCodeAdapter.experimental_skillTarget({
 *       context: "fork",
 *       agent: { tools: ["Read", "Grep"] },
 *     }),
 *   ],
 *
 * @experimental
 */
export function experimental_skillTarget(
  options: ClaudeCodeSkillOptions,
): SkillTarget {
  requireSpecHostFormat("skill-purity-1", `A ${HARNESS} skill entry`);
  // A copy, not a reference; every key is kept, so compile's strict parse
  // refuses a misspelt one from an untyped caller instead of dropping it. An
  // untyped caller can also omit `agent`, which compile then refuses by name.
  const agent: Partial<ClaudeCodeSkillOptions["agent"]> | undefined =
    options.agent;
  return {
    harness: HARNESS,
    options: {
      ...options,
      ...(agent?.tools === undefined
        ? {}
        : { agent: { ...agent, tools: [...agent.tools] } }),
    },
  };
}
