/**
 * THE RULE SET — every lint rule testbud ships, in one tuple, assembled here in
 * the outer rule layer and handed to core by the composition roots
 * (`src/cli-main.ts`, the browser demo's entry). Core declares the port
 * (`../core/rule.ts`) and never imports this file; `boundaries` refuses it.
 *
 * A rule is a module `./<id>.ts` (`defineRule`), imported here and listed in
 * {@link RULES}. The rules not yet migrated to their own module are ROWS below,
 * which is why this one file may spell every id (`local/no-rule-ids` exempts
 * it); each row leaves when its rule becomes a module (vigiles#390).
 *
 * The order is the config schema's key order — the JSON Schema an editor reads
 * and the "Known: …" list an unknown rule name gets both follow it.
 *
 * Adding a rule: its module (or row), its line in `RULES`, its
 * `docs/rules/<id>.md` and its row in `docs/verifying-instruction-files.md`.
 * `./index.test.ts` fails on a missing doc, matrix row or group.
 */
/* eslint-disable sonarjs/no-duplicate-string -- a table of rule rows repeats its column values ("edit", a bucket, a surface); a constant per cell would hide the row. */
import { z } from "zod";

import {
  stringList,
  type RulesConfigOf,
  type TestbudConfigOf,
} from "../core/config-schema.js";
import { defineRule, type RuleSpec } from "../core/rule.js";
import { RULE_GROUPS, type RuleGroupName } from "./groups.js";
import { instructionImportResolves } from "./instruction-import-resolves.js";
import { contextTruncation } from "./context-truncation.js";
export { onDemandLimitOptions } from "./context-truncation.js";
import { skillResourceResolves } from "./skill-resource-resolves.js";
import { skillAllowedToolsTypo } from "./skill-allowed-tools-typo.js";
import { instructionReferenceResolves } from "./instruction-reference-resolves.js";

export { RULE_GROUPS };

/** Min % thresholds for the `coverage` rule. */
const coverageThresholds = z
  .object({
    /** Min % of enabled linter rules with `enforce()` declarations. */
    linterRules: z.number().optional(),
    /** Min % of npm scripts documented in spec commands. */
    scripts: z.number().optional(),
  })
  .strict();

/**
 * Discovery options shared by the `untested-*` rules. `include` is where tests
 * live — a real option of the rule. Skipping paths is not: that is `overrides`
 * with the rule off.
 */
const testCoverageConfig = z
  .object({
    include: stringList.optional(),
    testExtension: z.string().optional(),
  })
  .strict();

/**
 * Options for `context-creep`.
 *
 * `limits` overrides the harness's own limit for a part, in the harness's unit
 * (characters for Claude Code, bytes for Codex): `instructions` (the selected
 * output style counts with them) and `skill-listing`. A part left out keeps
 * the harness's number. Going over a limit is a finding the baseline store can
 * accept; `max` is the opt-in ABSOLUTE ceiling on the scored instructions that
 * no baseline lifts. Each value is a positive integer: `0` would put every
 * repository with an instruction file over, and `"40000"` is a string the
 * author meant as a number.
 */
export const contextCreepOptions = z
  .object({
    max: z.number().int().positive().optional(),
    limits: z
      .object({
        instructions: z.number().int().positive().optional(),
        "skill-listing": z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * Thresholds for `compile-budget`, in characters. Each one left out keeps its
 * built-in default; `0` turns that one budget off.
 */
const compileBudgetThresholds = z
  .object({
    /** One `commands` description. */
    maxEntryChars: z.number().optional(),
    /** One named prose section. */
    maxSectionChars: z.number().optional(),
    /** The whole rendered Rules section. */
    maxRulesChars: z.number().optional(),
  })
  .strict();

/** Every rule, in the config schema's key order. */
export const RULES = [
  defineRule({
    id: "spec-refs",
    group: "structural",
    bucket: "external-decidable",
    surface: ["instruction"],
    defaultSeverity: "error",
    cure: "edit",
    summary:
      "A compiled instruction file whose spec references a file/script that no longer exists.",
    detector: "compileInstructionFile",
  }),
  // The twins of `spec-refs`: the same references, declared by a mark in the
  // markdown instead of a builder in a spec (read in spec-managed files too, #974).
  defineRule({
    id: "mark-refs",
    group: "structural",
    bucket: "external-decidable",
    surface: ["instruction"],
    defaultSeverity: "error",
    cure: "edit",
    summary:
      "A testbud:enforce, testbud:file or testbud:cmd mark in an instruction file names a linter rule that exists and is on, a file that exists, a command that runs.",
    detector: "verifyMarkdownModeRules",
  }),
  defineRule({
    id: "symbol-refs",
    group: "structural",
    bucket: "external-decidable",
    surface: ["instruction"],
    defaultSeverity: "error",
    cure: "edit",
    summary:
      "A file-qualified symbol reference (path.ext#symbol) in an instruction file names a file that defines that symbol.",
    detector: "verifySymbolRefs",
  }),
  defineRule({
    id: "mcp-refs",
    group: "structural",
    bucket: "external-decidable",
    surface: ["instruction"],
    defaultSeverity: "error",
    cure: "edit",
    summary:
      "A testbud:mcp server#tool mark in an instruction file names a tool its declared MCP server lists.",
    detector: "verifyMcpRefs",
  }),
  defineRule({
    id: "orphan-docs",
    group: "nudge",
    bucket: "heuristic-behavioral",
    surface: ["docs"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "Opt-in: a doc in a configured dir (default docs/) that no other .md references.",
    detector: "findOrphanDocs",
  }),
  defineRule({
    id: "duplicate-rules",
    group: "nudge",
    bucket: "heuristic-behavioral",
    surface: ["instruction"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "Near-duplicate rules within one spec (NCD similarity) — two rules saying the same thing.",
    detector: "findDuplicateRules",
  }),
  defineRule({
    id: "require-instructions-spec",
    group: "structural",
    bucket: "external-decidable",
    surface: ["instruction"],
    // Off until a repo opts into specs (#766): `lint` checks the file a user
    // hand-edits as it is. `testbud:recommended`, which `init` writes, gates it.
    defaultSeverity: "off",
    cure: { cli: "init" },
    summary: "A .spec.ts exists behind each CLAUDE.md / AGENTS.md.",
    detector: "spec-presence (cli)",
  }),
  defineRule({
    id: "require-skill-spec",
    // Off by default and curable only through `experimental_skill`, so it
    // never gates: `nudge`, beside `hand-written-hook`.
    group: "nudge",
    bucket: "external-decidable",
    surface: ["skill"],
    defaultSeverity: "off",
    cure: { export: "experimental_skill" },
    summary: "A .spec.ts exists behind each SKILL.md (opt-in).",
    detector: "spec-presence (cli)",
  }),
  defineRule({
    id: "coverage",
    group: "workflow",
    bucket: "external-decidable",
    surface: ["instruction"],
    defaultSeverity: "off",
    cure: "edit",
    summary: "The spec covers ≥ threshold of linter rules / npm scripts.",
    detector: "analyzeCoverage",
    options: coverageThresholds,
  }),
  defineRule({
    id: "untested-skill",
    group: "workflow",
    bucket: "external-decidable",
    surface: ["skill"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A SKILL.md ships with a test or eval.",
    detector: "findUntestedSurfaces",
    options: testCoverageConfig,
  }),
  defineRule({
    id: "untested-subagent",
    group: "workflow",
    bucket: "external-decidable",
    surface: ["subagent"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A subagent (agents/*.md) ships with a test or eval.",
    detector: "findUntestedSurfaces",
    options: testCoverageConfig,
  }),
  defineRule({
    id: "untested-hook",
    group: "workflow",
    bucket: "external-decidable",
    surface: ["hook"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A compiled hook's program ships with a test or eval.",
    detector: "findUntestedSurfaces",
    options: testCoverageConfig,
  }),
  defineRule({
    id: "untested-output-style",
    group: "workflow",
    bucket: "external-decidable",
    surface: ["output-style"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "An output style ships with a test or eval.",
    detector: "findUntestedSurfaces",
    options: testCoverageConfig,
  }),
  defineRule({
    id: "unmarked-refs",
    group: "nudge",
    bucket: "heuristic-behavioral",
    surface: ["instruction"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "Code-shaped refs in an instruction file are marked (verifiable).",
    detector: "collectRefIssues",
  }),
  defineRule({
    id: "subagent-tool-contract",
    group: "structural",
    bucket: "structural-closed",
    surface: ["subagent"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A subagent's tools: are all real (no never-available / typo).",
    detector: "verifyToolContract / scoredIssues",
    upstreamPrevention:
      "typed experimental_agent() vocabulary + compileAgent — an unknown tool is a tsc/compile error",
  }),
  defineRule({
    id: "hook-events",
    group: "structural",
    bucket: "structural-closed",
    surface: ["hook"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A hook's event name is one the harness defines (it can fire).",
    detector: "verifyHookEvents / scoredIssues",
    upstreamPrevention: "compiled hook on: is dialect-validated at compile",
  }),
  defineRule({
    id: "subagent-frontmatter",
    group: "structural",
    bucket: "structural-closed",
    surface: ["subagent"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A subagent has required name/description + valid model/color.",
    detector: "frontmatterIssuesFor",
    upstreamPrevention: "compileAgent emits the required frontmatter",
  }),
  defineRule({
    id: "mcp-config",
    group: "structural",
    bucket: "structural-closed",
    surface: ["mcp"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A declared MCP server can start (has a command or url).",
    detector: "serverIssues",
  }),
  defineRule({
    id: "skill-frontmatter",
    group: "nudge",
    bucket: "structural-closed",
    surface: ["skill"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "A SKILL.md declares an explicit name + description (reliable trigger).",
    detector: "skillMetaIssuesFor",
    upstreamPrevention: "skill() compiler emits name + description",
  }),
  defineRule({
    id: "mcp-tool-resolves",
    // A nudge, not structural (#1107): the server may come from the user's or
    // the project's MCP config, which is outside the repo, so "undeclared here"
    // is not "dead" and the finding must never gate.
    group: "nudge",
    bucket: "heuristic-behavioral",
    surface: ["subagent", "mcp"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A subagent's mcp__server__tool names a declared server.",
    detector: "verifyMcpToolServers",
  }),
  defineRule({
    id: "hook-script-exists",
    group: "structural",
    bucket: "external-decidable",
    surface: ["hook"],
    defaultSeverity: "warn",
    cure: { cli: "compile" },
    summary:
      "A file a compiled hook line needs (runtime, program, stamp) exists.",
    detector: "scanHookScripts over the hook inventory (status 'missing')",
    upstreamPrevention:
      "a compiled hook is self-contained (no external script)",
  }),
  instructionImportResolves,
  defineRule({
    id: "hand-written-hook",
    // OFF: its only cure is a compiled hook, an experimental API
    // (docs/experimental.md); it joins `structural` when they leave it.
    group: "nudge",
    bucket: "heuristic-behavioral",
    surface: ["hook"],
    defaultSeverity: "off",
    cure: { export: "experimental_defineHook" },
    summary:
      "A hook line testbud did not write is named: a static reader cannot verify it, so compile it.",
    detector:
      "scanHookScripts over the hook inventory (handWritten: no planned line matches)",
    upstreamPrevention: "a compiled hook's line is written by compile itself",
    legacy: { scanField: "handWrittenHooks" },
  }),
  defineRule({
    id: "disallowed-tools-contract",
    group: "structural",
    bucket: "structural-closed",
    surface: ["subagent"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A disallowedTools: entry isn't a typo that blocks nothing.",
    detector: "disallowedToolIssues",
    upstreamPrevention:
      "typed experimental_agent() vocabulary (a typo is a tsc error)",
  }),
  defineRule({
    id: "description-overlap",
    group: "structural",
    bucket: "heuristic-behavioral",
    surface: ["skill"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "Two model-invocable skills aren't near-identical (wrong one fires).",
    detector: "findDescriptionOverlaps",
  }),
  defineRule({
    id: "skill-description-budget",
    group: "nudge",
    bucket: "heuristic-behavioral",
    surface: ["skill"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "A model-invocable skill's description isn't so long the trigger is buried.",
    detector: "findDescriptionBudgetIssues",
  }),
  defineRule({
    id: "compile-budget",
    group: "structural",
    // Exact once a threshold is chosen: a length or a count read off the spec
    // and its rendered output. The threshold is the judgment: the default stays
    // `warn`, and `testbud:recommended` sets `error`.
    bucket: "structural-closed",
    surface: ["instruction"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "A compiled instruction file stays within its size budgets (command entries, sections, the Rules total).",
    detector: "checkContentBudgets",
    upstreamPrevention:
      "compile measures the spec before writing; a render policy (enforce render, guidance details) meets a budget without deleting a rule",
    options: compileBudgetThresholds,
  }),
  defineRule({
    id: "frontmatter-valid",
    group: "nudge",
    bucket: "heuristic-behavioral",
    surface: ["skill", "subagent"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "A --- block parses as YAML (js-yaml is stricter than some loaders).",
    detector: "malformedFrontmatterFor",
    upstreamPrevention: "the spec compiler emits valid frontmatter",
  }),
  defineRule({
    id: "mcp-hook-target-resolves",
    group: "structural",
    bucket: "external-decidable",
    surface: ["hook", "mcp"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "A type:mcp_tool hook action is complete + names a declared server.",
    detector: "verifyMcpHookTargets",
  }),
  defineRule({
    id: "lethal-trifecta",
    group: "nudge",
    bucket: "structural-closed",
    surface: ["skill", "subagent"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "No unit's tools hold all three lethal-trifecta legs at once.",
    detector: "lethalTrifectaIssues",
  }),
  skillResourceResolves,
  instructionReferenceResolves,
  skillAllowedToolsTypo,
  defineRule({
    id: "skill-missing-fence",
    group: "nudge",
    bucket: "structural-closed",
    surface: ["skill"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A SKILL.md opens with a --- fence (else it loads as inert body).",
    detector: "skillMissingFence",
    upstreamPrevention: "skill() compiler always emits the fence",
  }),
  defineRule({
    id: "plugin-dir-layout",
    group: "nudge",
    bucket: "external-decidable",
    surface: ["plugin"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "No functional surface dir is nested inside the manifest dir.",
    detector: "pluginDirLayoutIssues",
    upstreamPrevention: "init scaffolds surfaces at the plugin root",
  }),
  defineRule({
    id: "delegation-trifecta",
    group: "nudge",
    bucket: "structural-closed",
    surface: ["subagent"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "No subagent's (own ∪ delegated) capability forms a trifecta.",
    detector: "delegationTrifectaIssues",
  }),
  defineRule({
    id: "hook-block-ineffective",
    group: "nudge",
    bucket: "structural-closed",
    surface: ["hook"],
    defaultSeverity: "warn",
    cure: "edit",
    summary: "A hook that looks like it blocks actually can (event + field).",
    detector: "hookBlockIssues",
    upstreamPrevention:
      "compiled hooks — deny compiles to exit 2; the field/exit code is never hand-written",
  }),
  defineRule({
    id: "hook-matcher",
    group: "nudge",
    bucket: "structural-closed",
    surface: ["hook"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "A hook matcher fires as written (no tool-name typo, no MCP pattern that reaches nothing or misses real server names).",
    detector: "hookMatcherIssues",
    upstreamPrevention: "compiled hook tool()/tools() matcher is typed",
  }),
  defineRule({
    id: "doc-refs",
    // OFF for a measured reason, not a rollout one: 0 true positives over
    // 2 582 markdown files — a fence in prose is a drawing of config.
    group: "nudge",
    bucket: "external-decidable",
    surface: ["docs"],
    defaultSeverity: "off",
    cure: "edit",
    summary:
      "Builder calls quoted in markdown ```ts fences resolve for real (opt-in: a fence is usually a drawing of config, not config).",
    detector: "findDocRefs",
  }),
  defineRule({
    id: "context-creep",
    group: "structural",
    bucket: "external-decidable",
    surface: ["instruction", "skill", "output-style"],
    defaultSeverity: "error",
    cure: "edit",
    summary:
      "What the harness loads at session start (instructions with the selected output style, the skill listing) is within the harness's own limits, or no larger than the size .testbud/baseline.json accepted.",
    detector: "checkAlwaysLoadedLimits",
    options: contextCreepOptions,
  }),
  contextTruncation,
  defineRule({
    id: "deprecated-key-files",
    // A deprecation notice: it must never gate, or upgrading testbud would turn
    // a consumer's CI red — the very thing the one-major window exists to avoid.
    group: "nudge",
    bucket: "structural-closed",
    surface: ["instruction"],
    defaultSeverity: "warn",
    cure: "edit",
    summary:
      "An instruction spec doesn't use the deprecated keyFiles (always-loaded file map).",
    detector: "findDeprecatedKeyFiles",
    upstreamPrevention: "the @deprecated keyFiles field is removed next major",
  }),
] as const satisfies readonly (RuleSpec & { readonly group: RuleGroupName })[];

/** A rule id of the shipped set. */
export type RuleId = (typeof RULES)[number]["id"];

/** The shipped set's `rules`, each id with its own options type. */
export type RulesConfig = RulesConfigOf<typeof RULES>;

/** The shipped set's parsed `.testbudrc.json` — the root's precise config type. */
export type TestbudConfig = TestbudConfigOf<RulesConfig>;
