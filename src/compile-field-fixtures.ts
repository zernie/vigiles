/**
 * The per-field spec fixtures `compile-lints-clean.test.ts` compiles: one per
 * skill and agent spec field, plus the helpers the test's per-kind fixtures share. Test data, kept out of the test so the
 * test file stays readable; nothing in the library imports it.
 */
import { entries } from "remeda";
import { join, resolve } from "node:path";

import type { HarnessAdapter } from "./core/adapter.js";
import type { PluginLayout } from "./core/layout.js";
import type { AgentSpec, SkillSpec } from "./core/spec.js";

const DIST = resolve(import.meta.dirname, "..", "dist");
export const SPEC = JSON.stringify(join(DIST, "core", "spec.js"));

/** Spec files to write (path → source) and the paths compile must write from them. */
export interface Fixture {
  readonly specs: Readonly<Record<string, string>>;
  readonly outputs: readonly string[];
}

/**
 * `<root>/<surface>`, skipping a root the layout does not have. A surface the
 * harness lacks (Codex has no subagent directory) falls back to a plain
 * `<surface>s` folder: compile still writes the file beside its spec, and the
 * railway fixtures need the agent spec to resolve its name.
 */
export const under = (
  layout: PluginLayout,
  surface: "skill" | "agent" | "command",
) =>
  [layout.userSurfaceRoot, layout.surfaces[surface] ?? `${surface}s`]
    .filter((part) => part !== undefined && part !== "")
    .join("/");

/** The dialect's built-in tools that have no side effect. */
export function readOnlyTools(adapter: HarnessAdapter): readonly string[] {
  const sideEffecting = adapter.dialect.sideEffectingTools ?? [];
  return adapter.dialect.builtinAgentTools.filter(
    (tool) => !sideEffecting.includes(tool),
  );
}

/** A spec's `purity`: a level, or absent when the spec declares none. */
export type Purity = "pure" | "dangerously-unrestricted" | undefined;

/** An agent spec; `tools` or `purity` absent means the spec declares none. */
export function agentSpec(
  name: string,
  tools: readonly string[] | undefined,
  purity: Purity,
): string {
  const toolsField = tools ? `, tools: ${JSON.stringify(tools)}` : "";
  const purityField = purity ? `, purity: ${JSON.stringify(purity)}` : "";
  return (
    `import { experimental_agent } from ${SPEC};\n` +
    `export default experimental_agent({ name: ${JSON.stringify(name)}, description: "Does the work."${toolsField}${purityField}, rules: {} });\n`
  );
}

// ── one fixture per spec field ───────────────────────────────────────────────

type SkillField = Exclude<keyof SkillSpec, "_specType">;
type AgentField = Exclude<keyof AgentSpec, "_specType">;

/**
 * How one spec field is exercised: the TypeScript source of its value, the
 * fields it needs beside it, the base fields it cannot coexist with, and any
 * file compile writes for it besides the spec's own output. `attested` says why
 * the case needs the author's `dangerously-unrestricted` opt-out: the audit lists
 * every such unit by design, so that case is held to lint only. `absent` is for a
 * field the harness has no use for; its reason is required, so a gap is stated,
 * never silent.
 */
type FieldCase<F extends string> =
  | {
      readonly value: string;
      readonly also?: Readonly<Partial<Record<F, string>>>;
      readonly drop?: readonly F[];
      readonly extraOutputs?: readonly string[];
      readonly attested?: string;
    }
  | { readonly absent: string };

/** The fields every skill fixture declares: the careful declaration above. */
type SkillBase = Extract<
  SkillField,
  "name" | "description" | "body" | "purity" | "tools" | "disallowedTools"
>;

/** The fields every agent fixture declares. */
type AgentBase = Extract<
  AgentField,
  "name" | "description" | "tools" | "purity" | "rules"
>;

/** One field's case per skill field not in the base. A new field without a case does not type-check. */
type SkillCases = {
  readonly [K in Exclude<SkillField, SkillBase>]-?: FieldCase<SkillField>;
};

/** One field's case per agent field not in the base. A new field without a case does not type-check. */
type AgentCases = {
  readonly [K in Exclude<AgentField, AgentBase>]-?: FieldCase<AgentField>;
};

const RESULT = `experimental_agent.result({ summary: "string" }, { reason: "string" })`;

/**
 * A description per skill case, each about something unrelated, so no two read
 * as near-duplicates to the description-overlap check.
 */
const SKILL_DESCRIPTIONS: { readonly [K in keyof SkillCases]: string } = {
  argumentHint: "Use when a glob pattern must be matched against the tree.",
  inputs: "Use when sorting a handed-over list of invoices by amount.",
  disableModelInvocation: "Run by hand to rotate the nightly backup archive.",
  context: "Use when summarising yesterday's weather station readings.",
  agent: "Use when translating a recipe card from French into Spanish.",
  model: "Use when choosing a colour palette for a slide deck.",
  harnesses: "Use when counting migrating birds in a field survey log.",
  steps: "Use when checking a train timetable for missed connections.",
  postcondition: "Use when tuning a guitar string by its measured pitch.",
  result: "Use when grading a chess endgame puzzle from its final move.",
  output: "Use when estimating paint volume for a rectangular wall.",
  maxInlineCodeLines: "Use when pruning tomato plants during a dry July.",
};

/** `argumentHint` → `argument-hint`: a field name as a skill or agent name. */
const kebab = (field: string) =>
  field.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The `harnesses` case: a fence for this harness, or absent when it has none. */
function harnessesCase(adapter: HarnessAdapter): FieldCase<SkillField> {
  if (adapter.skillFence === undefined)
    return { absent: "this harness has no skill fence" };
  const fence = {
    harness: adapter.name,
    options: { context: "fork", agent: { tools: readOnlyTools(adapter) } },
  };
  return {
    value: JSON.stringify([fence]),
    drop: ["tools", "disallowedTools"],
    extraOutputs: [`${under(adapter.layout, "agent")}/f-harnesses-fence.md`],
  };
}

/** The skill cases no harness changes. */
const SKILL_CASES: Omit<SkillCases, "harnesses"> = {
  argumentHint: { value: `"<pattern>"` },
  inputs: { value: `[experimental_skill.input("pattern", "A glob.")]` },
  disableModelInvocation: { value: "true" },
  context: { value: `"fork"` },
  agent: {
    value: `"f-agent-target"`,
    also: { context: `"fork"`, purity: `"dangerously-unrestricted"` },
    attested:
      "a fork into an agent this skill does not write itself: compile cannot prove a level for it",
  },
  model: { value: `"sonnet"` },
  steps: {
    value: `[experimental_skill.step("Read the files."), experimental_skill.step("Report.", { gate: project("test") })]`,
  },
  postcondition: { value: `project("test")` },
  result: { value: `project("test")` },
  output: { value: RESULT, also: { context: `"fork"` } },
  maxInlineCodeLines: { value: "5" },
};

const skillCases = (adapter: HarnessAdapter): SkillCases => ({
  ...SKILL_CASES,
  harnesses: harnessesCase(adapter),
});

function agentCases(adapter: HarnessAdapter): AgentCases {
  const sideEffecting = adapter.dialect.sideEffectingTools ?? [];
  return {
    model: { value: `"sonnet"` },
    color: { value: `"blue"` },
    disallowedTools: { value: JSON.stringify(sideEffecting) },
    body: { value: `"Do the work and report it."` },
    sections: { value: `{ Notes: "Fixture." }` },
    output: { value: RESULT },
  };
}

/** `{ a: x, b: y }` from field sources. */
const objectSource = (fields: Readonly<Record<string, string>>) =>
  `{ ${Object.entries(fields)
    .map(([key, value]) => `${key}: ${value}`)
    .join(", ")} }`;

const IMPORTS = `import { experimental_skill, experimental_agent, guidance, project } from ${SPEC};\n`;

/** Which run holds a case: the audited set, or the lint-only set of attested opt-outs. */
export type Held = "audited" | "attested";

/** One spec surface's cases, how its base reads, where its files go, and its builder. */
interface Surface<F extends string, K extends F> {
  readonly cases: Readonly<Record<K, FieldCase<F>>>;
  readonly base: (
    field: K,
    name: string,
  ) => Readonly<Partial<Record<F, string>>>;
  readonly file: (name: string) => {
    readonly spec: string;
    readonly output: string;
  };
  readonly builder: string;
}

/** The case's declaration: the base fields, what it needs, its field, minus what it drops. */
function declaredFields<F extends string, K extends F>(
  surface: Surface<F, K>,
  field: K,
  fieldCase: Readonly<Extract<FieldCase<F>, { value: string }>>,
): Readonly<Record<string, string>> {
  const dropped = new Set<string>(fieldCase.drop ?? []);
  const merged: Readonly<Record<string, string | undefined>> = {
    ...surface.base(field, `f-${kebab(field)}`),
    ...fieldCase.also,
    [field]: fieldCase.value,
  };
  return Object.fromEntries(
    Object.entries(merged).filter(
      (pair): pair is [string, string] =>
        pair[1] !== undefined && !dropped.has(pair[0]),
    ),
  );
}

/** One fixture per case held in `held`. */
function fieldFixtures<F extends string, K extends F>(
  surface: Surface<F, K>,
  held: Held,
): readonly Fixture[] {
  return entries(surface.cases).flatMap(([field, fieldCase]) => {
    if ("absent" in fieldCase) return [];
    if ((fieldCase.attested === undefined) !== (held === "audited")) return [];
    const { spec, output } = surface.file(`f-${kebab(field)}`);
    const declared = declaredFields(surface, field, fieldCase);
    const source = `${IMPORTS}export default ${surface.builder}(${objectSource(declared)});\n`;
    return [
      {
        specs: { [spec]: source },
        outputs: [output, ...(fieldCase.extraOutputs ?? [])],
      },
    ];
  });
}

/** The skill cases over the careful skill declaration. */
function skillSurface(
  adapter: HarnessAdapter,
): Surface<SkillField, keyof SkillCases> {
  const skills = under(adapter.layout, "skill");
  return {
    cases: skillCases(adapter),
    base: (field, name) => ({
      name: JSON.stringify(name),
      description: JSON.stringify(SKILL_DESCRIPTIONS[field]),
      body: `"Probe the output."`,
      purity: `"pure"`,
      tools: JSON.stringify(readOnlyTools(adapter)),
      disallowedTools: JSON.stringify(adapter.dialect.sideEffectingTools ?? []),
    }),
    file: (name) => ({
      spec: `${skills}/${name}/SKILL.md.spec.ts`,
      output: `${skills}/${name}/SKILL.md`,
    }),
    builder: "experimental_skill",
  };
}

/** The tools a careful agent declares, or none when the dialect has no read-only tool. */
function agentToolsOf(adapter: HarnessAdapter): readonly string[] | undefined {
  const readOnly = readOnlyTools(adapter);
  return readOnly.length > 0 ? readOnly : undefined;
}

/** The agent cases over the careful agent declaration. */
function agentSurface(
  adapter: HarnessAdapter,
): Surface<AgentField, keyof AgentCases> {
  const agents = under(adapter.layout, "agent");
  const tools = agentToolsOf(adapter);
  return {
    cases: agentCases(adapter),
    base: (_field, name) => ({
      name: JSON.stringify(name),
      description: `"Does the work for ${name}."`,
      ...(tools ? { tools: JSON.stringify(tools) } : {}),
      purity: tools ? `"pure"` : `"dangerously-unrestricted"`,
      // A non-empty rule set, so the rule-rendering branch of compile runs on every agent.
      rules: `{ "keep-answers-short": guidance("Keep each answer short.") }`,
    }),
    file: (name) => ({
      spec: `${agents}/${name}.md.spec.ts`,
      output: `${agents}/${name}.md`,
    }),
    builder: "experimental_agent",
  };
}

/**
 * Every skill and agent spec field, each in its own fixture over the careful
 * base declaration, so a finding names the field that drew it. The `attested`
 * cases are a set of their own, with the agent the `agent` case forks into.
 */
export function fieldSet(
  adapter: HarnessAdapter,
): Readonly<Record<Held, readonly Fixture[]>> {
  const agents = under(adapter.layout, "agent");
  const target = {
    specs: {
      [`${agents}/f-agent-target.md.spec.ts`]: agentOfName(
        "f-agent-target",
        agentToolsOf(adapter),
      ),
    },
    outputs: [`${agents}/f-agent-target.md`],
  };
  const held = (which: Held) => [
    ...fieldFixtures(skillSurface(adapter), which),
    ...fieldFixtures(agentSurface(adapter), which),
  ];
  return { audited: held("audited"), attested: [...held("attested"), target] };
}

/** The agent the `agent` skill case forks into. */
const agentOfName = (name: string, tools: readonly string[] | undefined) =>
  agentSpec(name, tools, tools ? "pure" : "dangerously-unrestricted");
