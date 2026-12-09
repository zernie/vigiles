/**
 * `vigiles audit <dir>` — point vigiles at any plugin/repo and see what it ships
 * and what's broken, with **no model and no API key**.
 *
 * This is the deterministic substrate under the plugin/skill leaderboard
 * (research/divergent-bets.md #9) and the harness-aware scan
 * (research/agent-supply-chain-security.md #1): it re-aims the machinery that
 * already exists — `loadPlugin` (surfaces + dangling-ref/MCP/empty-machine
 * warnings), `parseAgentTools` (the declared tool contract), and
 * `findUntestedSurfaces` — into one read-only report. Behavioral checks that
 * need to RUN the plugin (observed egress under the sandbox, real trigger-rate)
 * stack on top later; this core stays pure so it runs anywhere in CI for free.
 */

import {
  instructionSpecState,
  type InstructionSpecState,
} from "./core/integrity-header.js";
import {
  instructionKindOf,
  loaderOf,
  type InstructionKind,
  type KindContext,
} from "./core/instruction-kind.js";
import { dirname, join, relative, resolve } from "node:path";

// The COMPOSITION-ROOT loader, not the `vigiles/harness/claude-code` wrapper: this
// module always passes a layout explicitly (it never wanted the wrapper's
// Claude Code default), and only the generic one takes the `ExcludeSet` that
// makes `.vigilesrc.json#exclude` reach surface discovery.
import { describeNotLoaded, loadPlugins } from "./plugin-loader.js";
import {
  hookDiskOf,
  isDirectoryIn,
  listingOf,
  type FileView,
  type HookReads,
} from "./core/file-view.js";
import {
  diskHookInventory,
  diskHookScan,
  type DependencyFiles,
} from "./hook-inventory.js";
// 🔴 THIS MODULE NO LONGER IMPORTS AN ADAPTER, and that is the point of the
// change rather than tidiness. It is listed as a harness-agnostic detector and
// it used to import `claudeCodeLayout` + `claudeCodeDialect` to DEFAULT five
// parameters with. Neither of the other two fences could see it —
// `boundaries/dependencies` deliberately leaves this file unclassified, and the
// CC-literal rule's `\.claude` needs the dot while this path spells
// `/claude-code/` — so it took a third rule to find, and two per-line disables
// to live with. The default belongs to the CALLER: the CLI already resolves an
// adapter before every one of these calls, and passing it is what removes the
// import rather than hiding it.
import { isEmptyMachine } from "./score-core.js";
import { groupFindings } from "./core/finding-groups.js";
import { groupBlock, plain, type Paint } from "./term-render.js";
import { brokenSkillRefs, formatSkillRefIssue } from "./skill-refs.js";
import {
  executableSourceDirs,
  materializePrefix,
  type PluginLayout,
} from "./core/layout.js";
import { excludedBy, type ExcludeSet } from "./exclude.js";
import { once } from "./core/once.js";
import {
  deadReferences,
  type DeadReference,
} from "./core/instruction-references.js";
import {
  referenceSources,
  type ReferenceSourceInput,
} from "./reference-sources.js";
import type { DeprecatedKeyFilesFinding } from "./deprecated-key-files.js";
import {
  KEYFILES_DOCS_URL,
  instructionFileOfSpec,
  keyFilesCost,
  keyFilesFix,
} from "./core/keyfiles.js";
import type { HarnessDialect } from "./core/dialect.js";
import type { ForkReading, SkillFileOnDisk } from "./core/skill-fence.js";
import type { ToolIssue } from "./core/tool-contract.js";
import {
  verifyHookEvents,
  scoredIssues,
  type HookEventIssue,
} from "./core/hook-events.js";
import {
  unreadConfigIssue,
  serverIssues,
  type McpIssue,
} from "./core/mcp-config.js";
import {
  serversIn,
  mcpServersFileOf,
  type McpFileSyntax,
  type McpServers,
  type McpServersFile,
} from "./core/mcp-servers-file.js";
import { agentPluginsMcpSources } from "./core/agent-plugins.js";
import { normalizeHooks, hookEventNames } from "./core/hook-normalize.js";
import type { DescriptionOverlap } from "./core/description-overlap.js";
import type { DescriptionBudgetIssue } from "./core/skill-description-budget.js";
import type { McpToolIssue } from "./core/mcp-tool.js";
import { verifyMcpHookTargets, type McpHookIssue } from "./core/mcp-hook.js";
import {
  conflictedHarnessConfigs,
  mergeConflictWarning,
} from "./core/merge-conflict.js";
import type { TrifectaFinding } from "./core/lethal-trifecta.js";
import {
  unregisteredAgentFiles,
  withoutAgents,
  type UnregisteredAgentFile,
} from "./unregistered-agents.js";
import type { StampCheck, StampReading } from "./core/compiled-stamp.js";
import { sha256short } from "./core/hash.js";
import type { SkillResourceFinding } from "./core/skill-resources.js";
import type { AllowedToolEntry } from "./core/allowed-tools.js";
import { instructionViews } from "./core/instruction-chain.js";
import { installedPackageOf } from "./core/installed-package.js";
import {
  checkOnDemandFiles,
  formatOnDemandOver,
  type OnDemandCheck,
} from "./core/on-demand-limits.js";
import {
  unresolvedImports,
  type DirListing,
  type UnresolvedImport,
} from "./core/instruction-imports.js";
import type { SkillFenceFinding } from "./core/skill-missing-fence.js";
import {
  pluginDirLayoutIssues,
  type PluginLayoutFinding,
} from "./core/plugin-dir-layout.js";
import {
  unclaimedSurfaceFindings,
  type UnclaimedSurfaceFinding,
} from "./core/surface-discovery.js";
import {
  boundedInstructionFiles,
  boundedSurfacePaths,
  alwaysLoadedFiles,
} from "./surface-discovery-fs.js";
import { REGISTERED_LAYOUTS } from "./layout-registry.js";
import type { DelegationTrifectaFinding } from "./core/delegation-trifecta.js";
import {
  hookBlockIssues,
  type HookBlockFinding,
} from "./core/hook-block-ineffective.js";
import {
  hookMatcherIssues,
  type HookMatcherFinding,
} from "./core/hook-matcher.js";
import {
  coverageCaveats,
  coverageEvidenceCounts,
  findUntestedSurfaces,
  type RunRecords,
  type UntestedReport,
} from "./test-coverage.js";
import {
  formatEvidence,
  inventoryCounts,
  unmeasuredHookLines,
  unmeasuredHooksNote,
  type EvidenceCounts,
} from "./coverage-evidence.js";
import type { PurityLevel, EffectSurface } from "./core/effects.js";
import {
  makeUnionClassifier,
  scanAgents,
  scanSkills,
  skillRefSources,
  scanHookScripts,
  type HookInventory,
  type HookLine,
  frontmatterIssuesFor,
  frontmatterValueIssuesFor,
  skillMetaIssuesFor,
  malformedFrontmatterFor,
  descriptionOverlapsFor,
  descriptionBudgetFor,
  collectSurfaceFindings,
  collectDelegationTrifecta,
  collectHookBlockEntries,
  collectHookMatchers,
  summarizePurity,
  detectOwnTestSignal,
  remapFindingPaths,
  collectVocabularyNotes,
  handWrittenHookMessage,
  type HandWrittenHook,
  type StaleHook,
} from "./scan-core.js";
import {
  weighInstructions,
  type InstructionWeight,
  type WeighedFile,
} from "./core/instruction-weight.js";
import {
  weighAlwaysLoaded,
  type AlwaysLoadedContext,
  type LoadedPart,
} from "./core/always-loaded.js";
import {
  checkAlwaysLoadedLimits,
  describeOver,
} from "./core/always-loaded-limits.js";
import {
  blockIneffectiveEventsOf,
  permissionDecisionEventsOf,
} from "./core/event-capability.js";
import type {
  FilteredScan,
  RuleResult,
  UngradedGroup,
} from "./core/apply-rules.js";
import type { Finding } from "./core/rule.js";

// Re-export the pure detectors (and their public types: SurfaceClassifier,
// SkillScanContext, handWrittenHookMessage, ...) that
// moved to the node-free `./scan-core.js`, so every existing consumer of
// `./scan.js` is unchanged — one detector, no drift.
export * from "./scan-core.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ScanSkill {
  readonly name: string;
  readonly path: string;
  readonly hasDescription: boolean;
  /**
   * The skill's effective description (frontmatter `description`, else the first
   * body paragraph — the same text the selector keys on), trimmed; `undefined`
   * when neither exists. Feeds the model trigger tier's auto-generated probes.
   */
  readonly description?: string;
  readonly userInvoked: boolean;
  /**
   * The installed package this skill comes from (a `node_modules` link `init`
   * made), absent for the repo's own skill. Such a skill is left out of the
   * Safety ring: its package grades it (#752).
   */
  readonly installedFrom?: string;
  /**
   * SKILL.md body references to a bundled file (`scripts/`/`references/`/`assets/`
   * or a relative markdown link with an extension) that don't resolve on disk
   * under the skill dir, each tagged `missing` or `repo-root-only`. Computed by
   * `skillResourceIssues()` (one detector, no drift); the rule module that
   * reports them (`src/rules/`) reads them through core's `ScanInput`.
   */
  readonly resourceIssues: readonly SkillResourceFinding[];
  /**
   * Its `allowed-tools:` entries, each resolved against the scanning adapter's
   * tool catalog (`resolveAllowedTools()`); empty where the harness does not
   * read the key. A fact, not a verdict: checks judge it.
   */
  readonly allowedTools: readonly AllowedToolEntry[];
  /**
   * Lethal-trifecta finding when a MODEL-INVOCABLE skill's `disallowed-tools:`
   * fence leaves all three legs standing (read-private + ingest-untrusted +
   * exfiltrate), else null. Computed by `skillTrifectaIssue()` — NOT bounded by
   * `allowed-tools:`, which is a pre-approval (measured 2026-08-11; see
   * `src/core/lethal-trifecta.ts`); that field only decides whether the skill
   * ADDS a leg tool itself. `fence` says whether the skill declared no fence
   * (`"none"`) or one that closes no leg (`"ineffective"`); `cause` says whether
   * the skill's own file or the session it inherits supplies the legs — only
   * the latter is reported once for the whole surface. A user-invoked skill is
   * excluded (it can't be selected by attacker content).
   */
  readonly trifecta: TrifectaFinding | null;
  /**
   * Set when the SKILL.md opens with frontmatter-looking keys (`name:`, …) but
   * has NO opening `---` fence, so the whole file loads as body — no name, no
   * description, no trigger (the skill is invisible). Computed by
   * `skillMissingFence()` (one detector, no drift).
   */
  readonly fenceIssue: SkillFenceFinding | null;
  /**
   * What vigiles's own stamp says about this file, when it is a compiled one:
   * whether it was hand-edited since compile, and whether the author's
   * `dangerously-unrestricted` opt-out is honoured. Absent for an unstamped
   * file, and wherever the host has no hash to judge a stamp with (the browser
   * twin) — there no opt-out is honoured.
   */
  readonly stamp?: StampReading;
}

export interface ScanAgent {
  readonly name: string;
  readonly path: string;
  /** Declared tool contract, or null when the agent ships no `tools:` (inherits all). */
  readonly tools: readonly string[] | null;
  /** Contract entries that don't resolve to a real built-in / MCP tool (typo, never-available). */
  readonly toolIssues: readonly ToolIssue[];
  /** MCP tool entries naming a server the plugin doesn't declare (can't resolve). */
  readonly mcpToolIssues: readonly McpToolIssue[];
  /**
   * ADVISORY tool findings — a real tool withheld only under a condition vigiles
   * cannot see, or a name not in its capture. Surfaced via `vocabularyNotes`,
   * never scored. Optional: absence is not a claim of zero.
   */
  readonly toolNotes?: readonly ToolIssue[];
  /** `disallowedTools:` block-list entries that are typos of a real tool (block nothing). */
  readonly disallowedToolIssues: readonly ToolIssue[];
  /**
   * Static effect-surface purity of the agent's declared tool contract.
   * - `"pure"` — no side-effecting tools (read-only, deterministically testable).
   * - `"bounded"` — has side-effecting tools (Edit/Write/…) but no Bash or unknown.
   * - `"unrestricted"` — has Bash, any MCP/unknown tool, or inherits-all (no contract).
   * Computed by `effectSurface()` from `src/core/effects.ts` — one detector, no drift.
   */
  readonly purity: PurityLevel;
  /**
   * The three tool buckets from `effectSurface()`: read-only, side-effecting, and
   * unknown-effect (MCP or unrecognized) tool names in the declared contract.
   */
  readonly effectBuckets: Pick<
    EffectSurface,
    "readOnly" | "sideEffecting" | "unknown"
  >;
  /**
   * Lethal-trifecta finding when the subagent's declared tools hold all three legs
   * (read-private + ingest-untrusted + exfiltrate), else null. An inherits-all
   * agent (no `tools:` line) is the "advisory" case. Computed by
   * `lethalTrifectaIssues()` (one detector, no drift).
   */
  readonly trifecta: TrifectaFinding | null;
  /**
   * What vigiles's own stamp says about this file, when it is a compiled one:
   * whether it was hand-edited since compile, and whether the author's
   * `dangerously-unrestricted` opt-out is honoured. Absent for an unstamped
   * file, and wherever the host has no hash to judge a stamp with (the browser
   * twin) — there no opt-out is honoured.
   */
  readonly stamp?: StampReading;
}

/** A lethal-trifecta finding tagged with the surface (subagent/skill) that holds it. */
/** One advisory vocabulary finding, tagged with the surface that carries it. */
export interface VocabularyNote {
  /** Where it was found — a hook event key, or an agent's path. */
  readonly where: string;
  readonly message: string;
}

export interface ScanTrifectaFinding {
  readonly path: string;
  readonly kind: "subagent" | "skill";
  readonly name: string;
  readonly finding: TrifectaFinding;
}

/** A missing-frontmatter-fence finding tagged with the skill path. */
export interface ScanSkillFenceFinding {
  readonly path: string;
  readonly name: string;
  readonly finding: SkillFenceFinding;
}

/** A delegation-trifecta finding tagged with the subagent path that holds it. */
export interface ScanDelegationFinding {
  readonly path: string;
  readonly finding: DelegationTrifectaFinding;
}

/** A skill/agent whose frontmatter is missing a required field (name / description). */
export interface FrontmatterIssue {
  readonly path: string;
  readonly kind: "skill" | "agent";
  readonly missing: readonly ("name" | "description")[];
  readonly message: string;
}

/**
 * A skill/agent whose `---` block exists but isn't valid YAML, by what the
 * harness does with it: `dropped` — it ignores every field; `loaded-lenient` —
 * it reads the block though a strict YAML parser rejects it (`strictError`), so
 * only other tools are affected and the finding is never more than a warning.
 */
export type FrontmatterParseIssue =
  | {
      readonly kind: "dropped";
      readonly path: string;
      readonly message: string;
    }
  | {
      readonly kind: "loaded-lenient";
      readonly path: string;
      readonly strictError: string;
      readonly message: string;
    };

/** An agent frontmatter field whose VALUE is invalid (a typo of a real model/color). */
export interface FrontmatterValueIssue {
  readonly path: string;
  readonly field: "model" | "color";
  readonly value: string;
  readonly suggestion: string;
  readonly message: string;
}

/**
 * A file a compiled hook line needs: `ok` = on disk; `missing` = absent;
 * `not-observable` = this engine cannot see the file at all, so absence proves
 * nothing (a `node_modules` path in the browser file-map engine, which is a
 * GitHub fetch and never holds dependencies).
 */
export type HookStatus = "ok" | "missing" | "not-observable";

export interface ScanHook {
  /** The hook line that names this file, as the config wrote it. */
  readonly command: string;
  readonly script: string;
  readonly status: HookStatus;
  /**
   * The hook EVENT this script is registered under (`PreToolUse`, `PostToolUse`,
   * `SessionStart`, …), when it can be determined from the canonical
   * object-keyed-by-event settings shape; `undefined` for a non-object/array
   * config. The safety battery uses it to test only the blocking-capable
   * `PreToolUse` guards — so a `SessionStart`/`PostToolUse` hook isn't unfairly
   * scored against "does it block rm -rf".
   */
  readonly event?: string;
}

/**
 * The repo's top-level instruction file (`CLAUDE.md` / `AGENTS.md`), if present.
 * Every cc/codex repo has one even when it ships no plugin surface, so `scan`
 * reports it — otherwise a plain instruction-only repo looks empty. `state` is
 * the one answer `lint` asks (spec-managed, opted out, a redirect, hand-written);
 * it is informational, NOT the `require-instructions-spec` gate (that's lint).
 */
export interface ScanInstructions {
  readonly file: string;
  readonly state: InstructionSpecState;
}

export interface ScanReport {
  readonly dir: string;
  /** The detected instruction file (CLAUDE.md/AGENTS.md), or null if none. */
  readonly instructions: ScanInstructions | null;
  readonly skills: readonly ScanSkill[];
  readonly agents: readonly ScanAgent[];
  /** The files compiled hook lines need, and whether each is on disk. */
  readonly hooks: readonly ScanHook[];
  /**
   * Every hook line the repo registers, each read by identity (compiled,
   * stale or hand-written). The one answer to "which hooks exist": the
   * `Hooks` block, the inventory count and the empty-surface test read it.
   */
  readonly hookInventory: HookInventory;
  /**
   * The hook lines vigiles did not write (a compiled hook's line is
   * `hook-runtime …`, read by its own template). Each one is a
   * `hook-script-exists` finding: a static reader cannot tell what a
   * hand-written line runs or whether it swallows its own failure.
   */
  readonly handWrittenHooks: readonly HandWrittenHook[];
  /**
   * Compiled lines that are no longer the line `compile` writes (edited, or
   * compiled by another version). `hook-script-exists` reports them.
   */
  readonly staleHooks: readonly StaleHook[];
  readonly commands: number;
  /**
   * Output styles found, exempt ones aside, or `"not-supported"` when the
   * harness has none — the inventory side of `untested-output-style`. Optional
   * so a hand-built report predating the field still type-checks.
   */
  readonly outputStyles?: number | "not-supported";
  readonly mcp: boolean;
  /**
   * The plugin declares Language Server Protocol (LSP) servers. The harness
   * loads them, so a plugin of nothing else is not an empty machine; vigiles
   * checks nothing in them, so they never earn a grade on their own. Optional
   * so a hand-built report predating the field still type-checks.
   */
  readonly lsp?: boolean;
  /**
   * Skills naming a sibling skill that does not exist (a near-miss of a real one
   * — a rename or a typo). Full sentences about prose; scored in Truthfulness.
   *
   * OPTIONAL because absence is not a claim: a producer that predates this field
   * (or a browser scan that has not been taught it) reports nothing rather than
   * reporting zero, the same `undefined`-vs-`[]` distinction the check counter
   * and `assertNoWrite` already draw.
   */
  readonly skillRefIssues?: readonly string[];
  /**
   * `@path` imports a loaded instruction file names that do not resolve — the
   * harness tries to load each and gets nothing. Scored in Truthfulness; read by
   * the instruction-import rule for its located findings.
   */
  readonly instructionImportIssues: readonly UnresolvedImport[];
  /**
   * Paths the prose of a loaded instruction file, skill, subagent or command
   * names that no base resolves — read by the dead-reference rule. Never scored.
   * Lazy and computed once: see `ScanInput` in `core/rule.ts`.
   */
  readonly deadReferences: () => readonly DeadReference[];
  /** Hooks registered under an event name the harness doesn't define (typo / dead). */
  readonly hookEventIssues: readonly HookEventIssue[];
  /**
   * ADVISORY vocabulary findings — names vigiles could not confirm, and real
   * names the platform withholds only under a condition it cannot see. Surfaced
   * and NEVER scored, which is the point: the two failure modes this replaced
   * were silence (which reads as approval and hides vigiles's own staleness) and
   * an error (which blames the user for our gap). Neither is a verdict, so these
   * get a third channel instead of a grade.
   *
   * OPTIONAL because absence is not a claim: a producer predating this field
   * reports nothing rather than reporting zero.
   */
  readonly vocabularyNotes?: readonly VocabularyNote[];
  /**
   * Files in an agents directory the harness reads as documentation and never
   * registers (#1123): left out of every agent check and named here, never
   * graded. OPTIONAL and absent when there are none, so a report without such
   * a file is unchanged.
   */
  readonly notLoadedAgents?: readonly UnregisteredAgentFile[];
  /** Skills/agents missing a required frontmatter field (name; agents also description). */
  readonly frontmatterIssues: readonly FrontmatterIssue[];
  /** Agent frontmatter fields with an invalid value (a typo of a real model/color). */
  readonly frontmatterValueIssues: readonly FrontmatterValueIssue[];
  /** Skills lacking an EXPLICIT name/description — a best-practice recommendation, not a defect. */
  readonly skillMetaIssues: readonly FrontmatterIssue[];
  /** Declared MCP servers that can't start (no command/url). */
  readonly mcpIssues: readonly McpIssue[];
  /** `type: mcp_tool` hook actions that are incomplete or target an undeclared server. */
  readonly mcpHookIssues: readonly McpHookIssue[];
  /** Pairs of model-invocable skills whose descriptions are near-identical (precision collision). */
  readonly descriptionOverlaps: readonly DescriptionOverlap[];
  /** Model-invocable skills whose description is so long the trigger signal is buried. */
  readonly descriptionBudgetIssues: readonly DescriptionBudgetIssue[];
  /**
   * Lethal-trifecta findings across subagents + model-invocable skills — a unit
   * holding all three legs (read-private + ingest-untrusted + exfiltrate). Each
   * carries the surface path + kind for reporting/annotations. Shared by `scan`
   * (the report) and the `lethal-trifecta` lint rule (one detector, no drift).
   */
  readonly trifectaFindings: readonly ScanTrifectaFinding[];
  /**
   * Skills whose frontmatter-looking opening has NO `---` fence, so they load as
   * pure body (invisible — no name/description/trigger). Shared by `scan` and the
   * `skill-missing-fence` lint rule (one detector, no drift).
   */
  readonly skillFenceIssues: readonly ScanSkillFenceFinding[];
  /**
   * Functional surface dirs (skills/agents/commands) nested INSIDE the manifest
   * dir (`.claude-plugin/`) where the harness can't see them. Shared by `scan`
   * and the `plugin-dir-layout` lint rule (one detector, no drift).
   */
  readonly pluginLayoutIssues: readonly PluginLayoutFinding[];
  /**
   * Surface directories found by SHAPE in the bounded root set that NO
   * registered harness claims — a harness sitting somewhere vigiles does not
   * read, reported instead of silently graded around (#240). Computed by
   * `core/surface-discovery.ts` from paths alone; shared with the browser twin
   * (one detector, no drift).
   */
  readonly unclaimedSurfaces: readonly UnclaimedSurfaceFinding[];
  /**
   * Lethal trifectas that EMERGE across a delegation edge — a subagent whose
   * effective (own ∪ delegated-to) capability holds all three legs though no
   * single unit does. Shared by `scan` and the `delegation-trifecta` lint rule
   * (one detector, no drift).
   */
  readonly delegationTrifecta: readonly ScanDelegationFinding[];
  /**
   * Hooks that LOOK like they block but silently don't — a block decision on a
   * non-blocking event, or the legacy `decision` field on a permission-gated
   * event (#19009, the #1 verified hook pain). Shared by `scan` and the
   * `hook-block-ineffective` lint rule (one detector, no drift). Empty when the
   * dialect doesn't declare its blocking-event semantics.
   */
  readonly hookBlockFindings: readonly HookBlockFinding[];
  /**
   * Hook `matcher` strings that don't fire as written — a tool-name typo, a
   * matcher that doesn't compile, an MCP pattern that matches no tool name or is
   * too narrow for real server naming, or an undeclared MCP server. Shared by
   * `scan` and the `hook-matcher` lint rule (one detector, no drift).
   */
  readonly hookMatcherFindings: readonly HookMatcherFinding[];
  /**
   * What the harness loads WITHOUT being asked, weighed in ITS OWN unit — and
   * what it does when that is too much. `null` when the adapter declares no
   * budget. Reported, never gated: both corpora this was built against sit near
   * four times the Claude Code threshold, and a rule that fails every real repo
   * on day one is switched off on day one.
   */
  readonly instructionWeight: InstructionWeight | null;
  /**
   * The ALWAYS-LOADED CONTEXT around that weight — the instructions plus the output
   * style the committed settings select and the skill listing, each in the
   * same unit (`core/always-loaded.ts`). Present exactly when
   * `instructionWeight` is: both engines build the pair as one
   * {@link AlwaysLoaded}. Kept as two fields here because the report is
   * filtered through `Omit`-based views, which do not distribute over a
   * union; the gate reads the pair through `MeasuredBundle`, which is one.
   */
  readonly alwaysLoaded?: AlwaysLoadedContext;
  /**
   * The files the harness loads on demand against its per-file cut — present
   * only when the caller asked for it (`audit`), see `scanPlugin`'s `onDemand`.
   */
  readonly onDemand?: OnDemandCheck;
  /**
   * Instruction specs still using the deprecated `keyFiles` — the
   * `deprecated-key-files` rule's own detector (`findDeprecatedKeyFiles`),
   * handed in through `opts` by `audit`, so `lint` and `audit` cannot
   * disagree. Advisory: printed with its fix, never scored.
   *
   * ABSENT when there are none, never `[]`, for the parity reason
   * `coverageCaveats` gives. ⚠️ The browser twin produces none: it would need the
   * TypeScript parser in the site bundle, and the demo does not fetch spec
   * sources. No vendored parity fixture carries a spec, so the gate stays
   * byte-identical; a spec added to one would show this gap as a parity diff.
   */
  readonly deprecatedKeyFiles?: readonly DeprecatedKeyFilesFinding[];
  /** Skills/agents whose `---` block isn't valid YAML — informational (may still load via salvage). */
  readonly malformedFrontmatter: readonly FrontmatterParseIssue[];
  readonly warnings: readonly string[];
  /** Surfaces covered by NEITHER tier — the union count (unchanged). */
  readonly untested: number;
  /**
   * Surfaces with no DETERMINISTIC harness (`*.harness.*`) — free,
   * millisecond, every-push. Feeds the `Tested` ring. Optional so a hand-built
   * report (and any producer predating the split) falls back to `untested`.
   */
  readonly untestedHarness?: number;
  /**
   * Surfaces whose FIRING was never measured — no `*.eval.mjs` covers them. Paid,
   * scheduled, real-model. Feeds the `Evaluated` ring. A DIFFERENT gap from
   * `untestedHarness`, at a cost three orders of magnitude apart — which is
   * exactly why it is a different number and not a slash in one finding.
   */
  readonly unevaluated?: number;
  /**
   * Surfaces whose firing COULD be measured at all — the `Evaluated` ring's
   * denominator. 0 → the ring is n/a (nothing to evaluate), never a false 0.
   */
  readonly evaluable?: number;
  /**
   * HOW the covered surfaces were decided to be covered — declared / colocated /
   * name-mentioned. A coverage count with no provenance is what let a one-line
   * COMMENT confer coverage unnoticed; carrying the derivation makes "28 covered"
   * distinguishable from "28 names that happen to appear in some file".
   */
  readonly coverageEvidence?: EvidenceCounts;
  /**
   * The caveats that QUALIFY the coverage numbers above — "measured, but not
   * this version", "still carrying a marker that stopped counting". Already
   * formatted, because both renderers print the same sentence and a second
   * wording is a second thing to keep true.
   *
   * Absent when there are none, never `[]`: the disk and map reports are
   * compared field-for-field, and an empty array on one side against an absent
   * field on the other is a diff where two absent fields are not.
   *
   * ⚠️ A SNAPSHOT SCAN (the browser's) REPORTS NONE OF THESE (`ScanSource`):
   * "measured, but not this version" speaks about a run record a snapshot does
   * not read, and the browser report has never shown the other two. The
   * retired-SUFFIX note is derivable from the file map alone; showing it there
   * is a change to the browser report, not to this field.
   */
  readonly coverageCaveats?: readonly string[];
  /**
   * Whether the repo has its OWN test setup (a real `package.json` `test` script or
   * a conventional test dir). When true, the `untested` count — which only counts
   * vigiles-native `.eval.mjs`/`.harness.mjs` — is misleading: the team clearly
   * tests, they just don't use vigiles's skill-trigger tier. So the `Tested` ring is
   * contextualized as OPTIONAL rather than reading as a failure (it's advisory /
   * ungraded either way). Optional — the browser `scanFiles` path leaves it unset
   * (false); only the fs-based CLI scan detects it. See gate-first-adoption G3.
   */
  readonly ownTestSignal?: boolean;
  /**
   * Harness-level purity summary: how many scanned agents fall into each purity
   * rung. A high `pure` count means more of the harness is statically testable
   * (deterministic, no mocks); `unrestricted` is the blind-spot count.
   * Computed by `effectSurface()` (one detector, no drift).
   */
  readonly puritySummary: {
    pure: number;
    bounded: number;
    unrestricted: number;
  };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/** An MCP config file its harness reads as strict JSON that does not parse. */
export interface UnreadMcpFile {
  readonly file: string;
  readonly reason: string;
}

/** The declared MCP servers, and the config files whose servers were not read. */
export interface McpServerSources {
  readonly servers: McpServers;
  /** Non-empty: `servers` is missing whatever these files declare (#742). */
  readonly unread: readonly UnreadMcpFile[];
}

/** One MCP config source and what it says about servers. */
export interface JudgedMcpFile {
  readonly file: string;
  readonly config: McpServersFile;
}

/**
 * The harness's standalone MCP config file (`layout.mcpConfigFile`), judged in
 * the syntax the harness reads it in. One reader for scan and for the CLI's
 * `vigiles:mcp` mark check, so the two never disagree about the same file.
 */
export function standaloneMcpFile(
  view: FileView,
  layout: PluginLayout,
): JudgedMcpFile {
  const file = layout.mcpConfigFile;
  return {
    file,
    config: mcpServersFileOf(
      view.read(join(view.root, file)),
      layout.mcpFileSyntax ?? "jsonc",
    ),
  };
}

/**
 * The declared set the "server X is not declared" checks get. A config file that
 * does not parse hides its servers, so such a finding could be false: those
 * checks then get no set, which is their own gate for "unknowable", and the
 * `mcp-config` finding names the file instead (#742).
 */
function declaredForUndeclaredChecks(mcp: McpServerSources): readonly string[] {
  return mcp.unread.length > 0 ? [] : Object.keys(mcp.servers);
}

/** Does the repo declare MCP servers, read or not? */
function declaresMcp(mcp: McpServerSources): boolean {
  return Object.keys(mcp.servers).length > 0 || mcp.unread.length > 0;
}

/**
 * Collect declared MCP servers from the JSON sources (`.mcp.json` + the plugin
 * manifest's `mcpServers`). Codex's TOML `[mcp_servers]` isn't parsed here (a
 * documented gap); the JSON CC shape is the common case. Merged so a server
 * defined in both sources appears once. Shared by the `mcp-config` check (does
 * each server start?) and `mcp-tool-resolves` (is each referenced server here?).
 *
 * A standalone config file that does not parse is reported in `unread` rather
 * than read as "no servers", but only in the syntax its harness reads it in
 * (`mcpFileSyntax`): a JSONC file strict JSON cannot read is left unjudged.
 * The manifest is read leniently: a manifest that does not parse is the
 * loader's concern (#740), and Codex's is TOML, which never parses as JSON.
 */
export function collectMcpServers(
  view: FileView,
  layout: PluginLayout,
): McpServerSources {
  const read = (file: string): string | undefined =>
    textAt(view, join(view.root, file));
  // The harness's own locations (from the layout — never a hard-coded literal),
  // plus the Agent Plugins standard's root `mcp.json` when the repo ships that
  // manifest. A plugin in the vendor-neutral format declares its servers there,
  // which no harness layout names — without this the MCP checks would silently
  // pass over it. Later sources win a name declared twice.
  const judge =
    (syntax: McpFileSyntax) =>
    (file: string): JudgedMcpFile => ({
      file,
      config: mcpServersFileOf(view.read(join(view.root, file)), syntax),
    });
  const judged = [
    standaloneMcpFile(view, layout),
    judge("jsonc")(layout.manifestPath),
    ...agentPluginsMcpSources(read).map(judge("json")),
  ];
  return {
    servers: Object.fromEntries(
      judged.flatMap(({ config }) => Object.entries(serversIn(config))),
    ),
    unread: judged.flatMap(({ file, config }) =>
      config.kind === "malformed" ? [{ file, reason: config.reason }] : [],
    ),
  };
}

/** A file's text through the view, or `undefined` when it holds none there. */
function textAt(view: FileView, path: string): string | undefined {
  const got = view.read(path);
  return got.kind === "text" ? got.text : undefined;
}

/**
 * The shared {@link detectOwnTestSignal} in scan-core over the view — a real
 * `package.json` `test` script or a conventional test dir. A weak proxy on
 * purpose: it only downgrades an ADVISORY signal from "alarm" to "optional",
 * never changes a grade.
 */
function ownTestSignalIn(view: FileView, disk: HookReads): boolean {
  return detectOwnTestSignal(view.root, {
    readFile: disk.read,
    existsSync: disk.exists,
  });
}

/**
 * ONE harness a scan reads the repo under — the resolved form of a
 * `.vigilesrc.json#harnesses` entry (#240).
 *
 * All three parts travel together on purpose. The LAYOUT says where this harness
 * reads and what a surface is there; the DIALECT says what it understands (and
 * carries its own instruction budget, in its own unit); the ROOTS are the extra
 * places this repo's owner says that harness's surfaces also live. Splitting
 * them is how a root came to be read under a layout nobody chose for it.
 */
export interface ScanHarness {
  readonly layout: PluginLayout;
  readonly dialect: HarnessDialect;
  readonly roots: readonly string[];
}

/**
 * The always-loaded instruction weight of ONE directory under ONE harness —
 * the bounded read, the harness's chain, and the sum, in one place.
 *
 * `scanPlugin` reports it, `lint`'s context-creep ratchet gates on it and
 * `compile` prints it, so all three must arrive at the same number by the same
 * route; this function is that route. `null` when the harness publishes no
 * budget (there is no unit to count in).
 */
export function measureInstructionWeight(
  view: FileView,
  harness: Pick<ScanHarness, "layout" | "dialect">,
): InstructionWeight | null {
  // No `exclude` parameter, on purpose — see the note in `scanPlugin`.
  return weighBoundedInstructions(
    harness,
    boundedInstructionFiles(view, harness.layout),
    listingOf(view),
  );
}

/**
 * The always-loaded weight of one directory and the always-loaded context around it —
 * both or neither, as one union, so no reader can hold a weight without the
 * parts that go with it (and read a recorded part as 0).
 */
export type AlwaysLoaded =
  | { readonly instructionWeight: null; readonly alwaysLoaded?: undefined }
  | {
      readonly instructionWeight: InstructionWeight;
      readonly alwaysLoaded: AlwaysLoadedContext;
    };

/**
 * The always-loaded context of ONE directory under ONE harness — the same route as
 * {@link measureInstructionWeight}, plus the style and skill files. `lint`'s
 * ratchet gates on it, `compile` prints it and `scanPlugin` reports it.
 */
export function measureAlwaysLoaded(
  view: FileView,
  harness: Pick<ScanHarness, "layout" | "dialect">,
): AlwaysLoaded {
  return alwaysLoadedOf(
    view,
    harness,
    boundedInstructionFiles(view, harness.layout),
  );
}

/**
 * Each file this harness loads ON DEMAND in `view` (a folder's own
 * instruction file, a path-scoped rule) against the harness's per-file cut —
 * the one route `lint`'s context-creep rule and `audit` both take, so the two
 * cannot disagree about which file is over. The launch-time files ride along
 * so the adapter's chain sees the same settings and siblings it sees at launch
 * and decides which folder files load; only `on-demand` entries are weighed.
 * `limit` replaces the harness's floor (`.vigilesrc.json`).
 */
export function measureOnDemand(
  view: FileView,
  harness: Pick<ScanHarness, "layout" | "dialect">,
  input: OnDemandInput,
): OnDemandCheck {
  const { root } = view;
  // Read WITHOUT `exclude`: which files the harness loads follows its own
  // settings (`claudeMdExcludes` in `.claude/settings.json`), and a repository
  // that tells vigiles to skip `.claude` has not told the harness anything.
  const files = {
    ...boundedInstructionFiles(view, harness.layout),
    ...input.folderFiles,
  };
  const check = checkOnDemandFiles({
    chain: instructionViews(harness.layout, files).committed,
    files,
    rule: harness.dialect.onDemandFileLimit,
    limit: input.limit,
  });
  return reportable(check, excludedBy(input.excludes), root);
}

/** The check with every file `exclude` names left out of what is reported. */
function reportable(
  check: OnDemandCheck,
  excluded: (abs: string) => boolean,
  root: string,
): OnDemandCheck {
  if (check.kind === "not-modelled") return check;
  const kept = (f: { readonly path: string }): boolean =>
    !excluded(join(root, f.path));
  return {
    ...check,
    files: check.files.filter(kept),
    over: check.over.filter(kept),
  };
}

/** What {@link measureOnDemand} is handed: the folder files the root read, and options. */
export interface OnDemandInput {
  /** Every folder's instruction file, path → text (`host/folder-instructions.io.ts`). */
  readonly folderFiles: Readonly<Record<string, string>>;
  readonly excludes: ExcludeSet | undefined;
  /** Replaces the harness's per-file floor (`.vigilesrc.json`). */
  readonly limit: number | undefined;
}

function alwaysLoadedOf(
  view: FileView,
  harness: Pick<ScanHarness, "layout" | "dialect">,
  instructionFiles: Readonly<Record<string, string>>,
): AlwaysLoaded {
  const instructionWeight = weighBoundedInstructions(
    harness,
    instructionFiles,
    listingOf(view),
  );
  if (instructionWeight === null) return { instructionWeight };
  const files = {
    ...instructionFiles,
    ...alwaysLoadedFiles(view, harness.layout),
  };
  return {
    instructionWeight,
    alwaysLoaded: weighAlwaysLoaded({
      weight: instructionWeight,
      files,
      layout: harness.layout,
      dialect: harness.dialect,
    }),
  };
}

function weighBoundedInstructions(
  harness: Pick<ScanHarness, "layout" | "dialect">,
  instructionFiles: Readonly<Record<string, string>>,
  list: DirListing,
): InstructionWeight | null {
  const budget = harness.dialect.instructionBudget;
  return budget
    ? weighInstructions(
        instructionViews(harness.layout, instructionFiles),
        instructionFiles,
        budget,
        list,
      )
    : null;
}

/** The imports the harness's chain names that do not resolve on disk. */
function importsIn(
  view: FileView,
  layout: PluginLayout,
  instructionFiles: Readonly<Record<string, string>>,
  opts: { readonly excludes?: ExcludeSet },
): Pick<ScanReport, "instructionImportIssues"> {
  const excluded = excludedBy(opts.excludes);
  return {
    instructionImportIssues: unresolvedImports(
      instructionViews(layout, instructionFiles),
      listingOf(view),
      (from) => excluded(join(view.root, from)),
    ),
  };
}

/**
 * The paths the scanned files' prose names that resolve from no base, read
 * through the same listing the import check uses, with the literal entries of
 * every `.gitignore` and `.vigilesrc.json#exclude` applied.
 */
function referencesIn(
  view: FileView,
  excludes: ExcludeSet | undefined,
  input: ReferenceSourceInput,
): readonly DeadReference[] {
  const excluded = excludedBy(excludes);
  const real = atRealPath(view);
  return deadReferences(
    referenceSources(input).map((s) => ({
      ...s,
      path: real(s.path),
      ...(s.roots === undefined ? {} : { roots: s.roots.map(real) }),
    })),
    {
      list: listingOf(view),
      gitignore: (at) => textAt(view, join(view.root, at, ".gitignore")),
    },
    (from) => excluded(join(view.root, from)),
  );
}

/**
 * A repo-relative path as the file it resolves to, so a skill a layout links
 * in (`.claude/skills/x` → `skills/x`) is read once and reported where it is
 * edited. A path whose target leaves the repository, or that does not resolve,
 * stays as it was written.
 */
export function atRealPath(view: FileView): (path: string) => string {
  const root = view.root;
  return (path) => {
    const real = view.realpath(join(root, path));
    if (real === undefined) return path;
    const rel = relative(root, real);
    return rel === "" || rel.startsWith("..") ? path : rel;
  };
}

/** What the scan's root instruction file is, as the declared harnesses load
 * it (#765). Informational, like the weight: the scan applies no `exclude`, so
 * a target counts as linted when it exists — `lint` decides with its own walk. */
function scannedKind(
  view: FileView,
  harnesses: readonly ScanHarness[],
): (path: string, text: string) => InstructionKind {
  const read = (p: string): string | undefined =>
    textAt(view, join(view.root, p));
  const ctx: KindContext = {
    loaders: harnesses.map((h) => loaderOf(h.layout)),
    read,
    isLinted: (p) => read(p) !== undefined,
    names: [...new Set(harnesses.flatMap((h) => h.dialect.instructionTargets))],
  };
  return (path, text) => instructionKindOf(ctx, path, text);
}

/** The instruction file this scan found, or `null` when the repo has none. */
function scanInstructions(
  view: FileView,
  files: Readonly<Record<string, string>>,
  {
    file,
    harnesses,
  }: Readonly<{ file: string; harnesses: readonly ScanHarness[] }>,
): ScanInstructions | null {
  if (!Object.hasOwn(files, file)) return null;
  const text = files[file];
  return {
    file,
    // A compiled multi-target file has no sibling spec and is still spec-managed.
    state: instructionSpecState(
      text,
      hookDiskOf(view).exists(join(view.root, `${file}.spec.ts`)),
      scannedKind(view, harnesses)(file, text),
    ),
  };
}

/**
 * What a scan reads. A `"working-tree"` is the repository as it stands, run
 * records included; a `"snapshot"` is a set of files handed in (the browser's
 * upload or fetch), where a stray `.vigiles/coverage.json` describes runs
 * nobody here made. `name` is the repository's name, which a nameless root
 * `SKILL.md` is named after: a snapshot's root is a placeholder path.
 */
export type ScanSource =
  | { kind: "working-tree" }
  | { kind: "snapshot"; name?: string };

/**
 * How the scan reads its source: whether run records count, whether a
 * missing dependency file says anything, whether a compiled file's stamp is
 * judged, whether coverage caveats are reported, and
 * the name a nameless root skill gets.
 */
interface SourceReading {
  readonly runRecords: RunRecords;
  readonly dependencies: DependencyFiles;
  readonly stamps: "judge" | "skip";
  readonly caveats: "report" | "omit";
  readonly rootName?: string;
}

/**
 * A snapshot holds no `node_modules`, so a hook runner missing there is
 * `not-observable`, never `missing`. It neither judges stamps nor reports
 * coverage caveats: a stamp names a spec beside the compiled file, which a
 * fetched snapshot need not carry, and the caveats speak about run records
 * and test files the browser report does not show. All three are what the
 * browser report showed before it read through the scan.
 */
function readingOf(
  source: ScanSource = { kind: "working-tree" },
): SourceReading {
  switch (source.kind) {
    case "working-tree":
      return {
        runRecords: "read-artifact",
        dependencies: "present",
        stamps: "judge",
        caveats: "report",
      };
    case "snapshot":
      return {
        runRecords: "none",
        dependencies: "never-fetched",
        stamps: "skip",
        caveats: "omit",
        ...(source.name === undefined ? {} : { rootName: source.name }),
      };
  }
}

/** The stamp check to hand the surface scans, if this reading judges stamps. */
function stampFor(
  reading: SourceReading,
  stamp: StampCheck,
): StampCheck | undefined {
  switch (reading.stamps) {
    case "judge":
      return stamp;
    case "skip":
      return undefined;
  }
}

/** The report's `coverageCaveats` field: absent when there are none or the reading omits them. */
function caveatsField(
  reading: SourceReading,
  coverage: UntestedReport,
): { readonly coverageCaveats?: readonly string[] } {
  switch (reading.caveats) {
    case "report": {
      const caveats = coverageCaveats(coverage);
      return caveats.length > 0 ? { coverageCaveats: caveats } : {};
    }
    case "omit":
      return {};
  }
}

/** Scan a plugin/repo directory and report its surfaces + structural issues. */
// TODO(#999): discovery and parsing move to adapter ports; this walk assumes SKILL.md + YAML frontmatter.
export function scanPlugin(
  view: FileView,
  layout: PluginLayout,
  dialect: HarnessDialect,
  opts: {
    /**
     * The directory as the caller named it, which the report echoes as `dir`
     * (`audit` with no argument names `.`, and its report says `.`). Defaults
     * to `view.root`. Only the label: every read goes through `view`.
     */
    dirAsNamed?: string;
    /**
     * What the view holds: the working tree (the default), whose recorded runs
     * count, or a snapshot of files, which carries no record of a run.
     */
    source?: ScanSource;
    sharedDirs?: readonly string[];
    sharedDirsRoot?: string;
    /**
     * The directory compile ran in, which the spec path in a stamp is relative
     * to: the run's frame root. Defaults to `dir`, which differs from it for a
     * nested bundle; read from there, a valid opt-out names a missing spec.
     */
    stampRoot?: string;
    /**
     * How a SKILL.md that runs in an agent is read back — the harness's fence
     * port with the agent files on disk, wired by the composition root. Left
     * off, a forked skill is graded by its own frontmatter.
     */
    readFork?: (skill: SkillFileOnDisk) => ForkReading;
    /**
     * The repo's `.vigilesrc.json#exclude`, so surface DISCOVERY honours it.
     *
     * It rides in `opts` rather than as a fifth positional parameter because ~25
     * call sites pass the first three and nothing else; a required parameter here
     * would be twenty-odd mechanical edits for one behavioural change.
     *
     * ⚠️ Omitting it is NOT "the repo excludes nothing" — it is "this caller has
     * no ExcludeSet to give", and the walk then reads everything. `audit` and
     * every `lint` rule checker supply one (the checkers through the per-bundle
     * context `overBundles` builds, so a new checker cannot forget it).
     */
    excludes?: ExcludeSet;
    /**
     * The `deprecated-key-files` findings for this directory, from the rule's
     * own detector (`findDeprecatedKeyFiles`), computed by the composition root
     * — the one place allowed to walk the repository and read specs. `audit`
     * passes them; every other caller leaves the field off the report.
     */
    deprecatedKeyFiles?: readonly DeprecatedKeyFilesFinding[];
    /**
     * The repo's `.vigilesrc.json#harnesses`, resolved — every declared harness
     * with its own layout, dialect and roots, IN DECLARATION ORDER.
     *
     * 🔴 THE LIST IS READ WHOLE, AND THAT IS THE FIX (#240). The repo is loaded
     * once per entry, each under its OWN layout, and the file maps merge
     * (deduplicated by on-disk path, so one tree serving two harnesses is
     * counted once). Under the flat `harness` array only the first entry's
     * layout was ever used, so a repo declaring both got its skills OR its
     * instruction file depending on which name it happened to list first, and no
     * order gave it both.
     *
     * The first entry is the PRIMARY: it supplies the dialect every
     * dialect-shaped check runs under and the `harness` the report is labelled
     * with. The INSTRUCTION FILE is the deliberate exception — it comes from the
     * first declared harness whose instruction file is actually present, because
     * reporting "no instruction file" for a repo holding the other declared
     * harness's one is the half of the bug that has nothing to do with skills.
     *
     * Rides in `opts` for the same reason `excludes` does: ~25 call sites pass
     * the first three positionals and nothing else. Omitting it means "this
     * caller has no declaration to pass" and the scan runs single-harness on the
     * positional `layout`/`dialect`, exactly as before.
     */
    harnesses?: readonly ScanHarness[];
    /**
     * Weigh the files the harness loads on demand ({@link measureOnDemand}).
     * `audit` passes the folder files its composition root read; the
     * per-bundle lint checkers leave it off.
     */
    onDemand?: OnDemandInput;
    /**
     * Every folder's own instruction file, path → text, as the composition root
     * walks them (`host/folder-instructions.io.ts`): the dead-reference
     * detector reads them too. A thunk, called only when that detector runs.
     * Left off, only the launch-time files are read.
     */
    folderFiles?: () => Readonly<Record<string, string>>;
  } = {},
): ScanReport {
  const dir = opts.dirAsNamed ?? view.root;
  const lay = layout;
  // The declared harnesses, or the single positional one — so every path below
  // is the multi-harness path and a one-entry list is not a second code path.
  const declared: readonly ScanHarness[] =
    opts.harnesses && opts.harnesses.length > 0
      ? opts.harnesses
      : [{ layout: lay, dialect, roots: [] }];
  // A path is a surface if ANY declared harness reads it as one. Classifying a
  // merged file map with one layout would drop the other harness's surfaces
  // silently — the same shape of miss as grading a scan that opened nothing.
  const surfaces = makeUnionClassifier(declared.map((h) => h.layout));
  const reading = readingOf(opts.source);
  const loaded = loadPlugins(
    view,
    declared.map((h) => ({
      layout: h.layout,
      roots: h.roots,
      rootName: reading.rootName,
    })),
    opts.excludes,
  );
  // A file the harness reads as documentation is not an agent to any check
  // below: not counted, not charged, not graded (#1123). It is named instead.
  const unregistered = unregisteredAgentFiles(loaded, declared, view.root);
  const cls = withoutAgents(
    surfaces,
    unregistered.map((u) => u.path),
  );
  // WHICH harness's instruction file this repo actually has. The first declared
  // one that is present, not the first one declared: a repo listing
  // `claude-code` before `codex` and shipping only `AGENTS.md` has an
  // instruction file, and saying it does not was half of #240's wrong grade.
  // Its dialect carries the budget the weight below is measured against, so the
  // file named and the limit it is judged by come from the same harness.
  const instructionHarness =
    declared.find(
      (h) => loaded.files[h.layout.instructionFile] !== undefined,
    ) ?? declared[0];
  // Parse the raw `settings.hooks` ONCE at the boundary (parse-don't-validate):
  // tolerant of the Claude Code nested shape AND the Codex flat shape, so every
  // hook detector below consumes typed `HookRegistration[]` instead of re-walking
  // `unknown`. The single seam where the per-harness hook shape is absorbed.
  const hookRegs = normalizeHooks(loaded.settings.hooks);
  // As WRITTEN: a line is read by identity with what compile would write.
  const asWritten = normalizeHooks(loaded.hooksAsWritten);
  const hookDisk = hookDiskOf(view);
  const hookReading = { disk: hookDisk, dependencies: reading.dependencies };
  const hookScan = diskHookScan(dir, lay, hookReading);
  // Every declared harness's hooks — not the loader's first-wins choice, which
  // is what a run executes and only that.
  const inventory = diskHookInventory(
    dir,
    declared.map((h) => h.layout),
    hookReading,
  );
  const { hooks, handWritten, stale } = scanHookScripts(inventory, hookScan);
  // Hook-event keys are a CLOSED platform set — an unrecognized one is a dead
  // registration (the hook never fires), so flag every unknown (not just typos).
  // ONLY for the canonical object-keyed-by-event shape: a plugin shipping a
  // hooks ARRAY uses a non-CC/custom format whose events live INSIDE each entry
  // (e.g. ananddtyagi/sugar's `[{event:"tool-use",…}]`) — `hookEventNames` reads
  // object keys only and returns [] for an array. We don't interpret a format we
  // don't own.
  const eventNames = hookEventNames(loaded.settings.hooks);
  const allHookEventIssues = verifyHookEvents(eventNames, dialect);
  const hookEventIssues = scoredIssues(allHookEventIssues);
  // The BOUNDED candidate set, read once and handed to the harness that owns
  // the instruction file this repo has. It replaced `readAlwaysLoaded`, which
  // expanded an ADAPTER's globs by walking the whole tree; the bound and the
  // classification are now separate jobs held by separate modules, and only the
  // second is the adapter's. See `core/instruction-chain.ts`.
  //
  // 🔴 `exclude` DOES NOT REACH IT. `exclude` means "vigiles does not lint
  // this"; the harness still loads the file, so hiding it from the weight
  // under-reports — and since the weight is a committed baseline, one more
  // `exclude` line would silently lower the ratchet. The harness's own
  // `claudeMdExcludes` is the channel that removes a file, because it is also
  // what stops the harness loading it. The browser scan has no `exclude` to
  // apply, so this is also where the CLI and the browser agree.
  const instructionFiles = boundedInstructionFiles(
    view,
    instructionHarness.layout,
  );
  const instructions = scanInstructions(view, loaded.files, {
    file: instructionHarness.layout.instructionFile,
    harnesses: declared,
  });
  const mcp = collectMcpServers(view, lay);
  const declaredServers = declaredForUndeclaredChecks(mcp);
  // The stamp is judged here, where the hash and the disk are: the spec a stamp
  // names is checked for existence from the root compile ran in, never run.
  const stampRoot = opts.stampRoot ?? dir;
  const stamp = stampFor(reading, {
    hashOf: sha256short,
    specExists: (specFile) => hookDisk.exists(resolve(stampRoot, specFile)),
  });
  const agents = scanAgents(loaded.files, dialect, declaredServers, cls, {
    root: resolve(dir),
    sources: loaded.sources,
    stamp,
  });
  const skills = scanSkills(loaded.files, cls, {
    root: resolve(dir),
    installedFrom: (skillDir) =>
      installedPackageOf(view, resolve(dir), skillDir),
    materializeRoot: materializePrefix(lay),
    dialect,
    sources: loaded.sources,
    sharedDirs: opts.sharedDirs,
    sharedDirsRoot: opts.sharedDirsRoot,
    existsSync: hookDisk.exists,
    readFork: opts.readFork,
    stamp,
  });
  const puritySummary = summarizePurity(agents);
  // Remap frontmatter-family finding paths from the synthetic materialize key to
  // the real on-disk path (dogfood E1), so diagnostics + GitHub annotations point
  // at a file that exists (the same fix ScanAgent/ScanSkill.path already got).
  const remap = <
    T extends { readonly path: string; readonly message?: string },
  >(
    findings: readonly T[],
  ): T[] => remapFindingPaths(findings, loaded.sources, resolve(dir));
  // ONE discovery pass, read three ways: the union (unchanged `untested`), the
  // deterministic tier (`Tested`), and the real-model tier (`Evaluated`). The
  // tiers differ in cost, cadence AND in the question they answer, so collapsing
  // them here would make the difference unrecoverable downstream.
  const notLoadedAgents = remap(unregistered);
  const coverage = findUntestedSurfaces(view, {
    basePath: dir,
    notLoaded: notLoadedAgents.map((n) => n.path),
    layout: lay,
    harnessLayouts: declared.map((h) => h.layout),
    // The SAME `.vigilesrc.json#exclude`. Untested-surface discovery is a
    // second walk over the same trees, so leaving it out would have excluded a
    // skill from the GRADE while still naming it in "Untested surfaces: 1" — a
    // report contradicting itself about whether the file exists. Passed WHOLE,
    // not as a pattern list: `dir` is often not the repo root (`audit plugins/p`),
    // and a root-relative list globbed from here matched nothing it named —
    // `inventory.skills: 1` beside `untested: 2` (#281, D7).
    excludes: opts.excludes,
    // The hooks this scan already read: coverage reads the same inventory.
    hookInventory: inventory,
    runRecords: reading.runRecords,
    rootName: reading.rootName,
  });
  return {
    dir,
    instructions,
    skills,
    agents,
    hooks,
    hookInventory: inventory,
    handWrittenHooks: handWritten,
    staleHooks: stale,
    ...inventoryCounts(
      loaded.files,
      cls.isCommand,
      declared.map((h) => h.layout),
      coverage,
    ),
    // A declared server set counts even when the loader emitted no warning —
    // otherwise a plugin whose servers come from the Agent Plugins `mcp.json`
    // reports "MCP servers: no" while the report lists an MCP finding.
    mcp:
      loaded.warnings.some((w: string) => w.includes("MCP server")) ||
      declaresMcp(mcp),
    lsp: loaded.lspServers,
    // Skill→skill references BY NAME, read from prose. Contents come from the
    // already-loaded file map by its CANONICAL key — keying by `ScanSkill.path`
    // (the real on-disk path) missed every skill in a `skills/` plugin. See
    // `skillRefSources`.
    skillRefIssues: brokenSkillRefs(
      skillRefSources(loaded.files, cls, {
        root: resolve(dir),
        sources: loaded.sources,
      }),
    ).map(formatSkillRefIssue),
    hookEventIssues,
    vocabularyNotes: collectVocabularyNotes(allHookEventIssues, agents),
    ...(notLoadedAgents.length > 0 ? { notLoadedAgents } : {}),
    frontmatterIssues: remap(frontmatterIssuesFor(loaded.files, cls)),
    frontmatterValueIssues: remap(frontmatterValueIssuesFor(loaded.files, cls)),
    skillMetaIssues: remap(skillMetaIssuesFor(loaded.files, cls)),
    mcpIssues: [
      ...mcp.unread.map(({ file, reason }) => unreadConfigIssue(file, reason)),
      ...serverIssues(mcp.servers),
    ],
    mcpHookIssues: verifyMcpHookTargets(
      loaded.settings.hooks,
      declaredServers,
      dialect,
    ),
    descriptionOverlaps: descriptionOverlapsFor(loaded.files, cls, {
      root: resolve(dir),
      sources: loaded.sources,
    }),
    descriptionBudgetIssues: descriptionBudgetFor(loaded.files, cls),
    ...collectSurfaceFindings(agents, skills),
    unclaimedSurfaces: unclaimedSurfaceFindings(
      boundedSurfacePaths(view, opts.excludes),
      REGISTERED_LAYOUTS,
      declared.map((h) => ({
        harness: h.layout.name,
        layout: h.layout,
        roots: h.roots,
      })),
    ),
    pluginLayoutIssues: pluginDirLayoutIssues(
      resolve(dir, dirname(lay.manifestPath)),
      // 🔴 THE HOOK SCRIPTS DIR IS NAMED, NOT DERIVED FROM A FILE PATH. This
      // used to be `lay.hooksConventionPath.split("/")[0]`, copied here and into
      // the twin: it reads `hooks` from `hooks/hooks.json`, but `.codex` from
      // `.codex/hooks.json` — a REGISTRATION directory, not a scripts one, so
      // for Codex the detector was watching the wrong directory entirely. The
      // layout names it (`hookScriptsDir`) and `executableSourceDirs` joins it
      // to the surfaces.
      executableSourceDirs(lay),
      { existsSync: hookDisk.exists, isDirectory: isDirectoryIn(view) },
    ),
    delegationTrifecta: collectDelegationTrifecta(agents, dialect),
    hookBlockFindings:
      blockIneffectiveEventsOf(dialect).length > 0
        ? hookBlockIssues(collectHookBlockEntries(asWritten, hookScan), {
            noEffectEvents: new Set(blockIneffectiveEventsOf(dialect)),
            permissionDecisionEvents: new Set(
              permissionDecisionEventsOf(dialect),
            ),
            readFileSync: hookDisk.read,
          })
        : [],
    hookMatcherFindings: hookMatcherIssues(
      collectHookMatchers(hookRegs),
      declaredServers,
      dialect,
    ),
    malformedFrontmatter: remap(
      malformedFrontmatterFor(loaded.files, cls, dialect),
    ),
    warnings: [
      ...loaded.warnings,
      // A file the loader found and could not read: one line each, and the rest
      // of the repo is graded without it (#737) — not a crash that grades nothing.
      ...loaded.notLoaded.map((n) =>
        describeNotLoaded({ ...n, path: relative(view.root, n.path) || "." }),
      ),
      // A harness config left mid-merge is reported BEFORE the author starts
      // guessing why every command is refused — the whole cost of the 2026-08-10
      // wedge was that nothing in the output named `package.json`. A warning, not
      // a scored finding: it is transient repo state, not a fact about how the
      // harness was designed, and a grade that swings on an unresolved merge is
      // noise.
      ...conflictedHarnessConfigs((f) => textAt(view, join(view.root, f))).map(
        mergeConflictWarning,
      ),
    ],
    // Measured under the dialect whose instruction file this repo HAS — see
    // `instructionHarness`. A budget is a harness's own number in a harness's own
    // unit (Claude Code counts 40 000 chars, Codex 32 768 bytes), so there is no
    // meaningful sum across two; reporting the one that owns the file that
    // exists is the only reading that is true of something.
    ...alwaysLoadedOf(view, instructionHarness, instructionFiles),
    ...importsIn(view, instructionHarness.layout, instructionFiles, opts),
    deadReferences: once(() =>
      referencesIn(view, opts.excludes, {
        files: loaded.files,
        cls,
        root: resolve(dir),
        sources: loaded.sources,
        instructionFiles,
        views: instructionViews(instructionHarness.layout, instructionFiles),
        skills,
        ...(opts.folderFiles === undefined
          ? {}
          : { folderFiles: opts.folderFiles() }),
      }),
    ),
    untested: coverage.untested.length,
    untestedHarness: coverage.harness.untested.length,
    unevaluated: coverage.evals.untested.length,
    evaluable: coverage.total,
    coverageEvidence: coverageEvidenceCounts(coverage),
    ...caveatsField(reading, coverage),
    ...deprecatedKeyFilesField(opts.deprecatedKeyFiles),
    ...onDemandField(view, instructionHarness, opts.onDemand),
    ownTestSignal: ownTestSignalIn(view, hookDisk),
    puritySummary,
  };
}

// `count` defaults to the number of lines, but a section whose entries span
// multiple lines (Agents: a header + indented issue lines; Hooks: file hooks +
// an inline-summary line) passes the real entity count so the header isn't
// inflated by sub-lines.
function section(
  title: string,
  lines: readonly string[],
  count: number = lines.length,
): string[] {
  if (lines.length === 0) return [];
  return [`${title} (${String(count)}):`, ...lines, ""];
}

/** One skill's report line: ✓/⚠ + name + notes (no-trigger, user-invoked). */
function skillLine(s: ScanSkill): string {
  if (!s.hasDescription) {
    return `  ⚠ ${s.name} (no usable description — no frontmatter description and no body text — can't trigger)`;
  }
  const notes: string[] = [];
  if (s.userInvoked) notes.push("user-invoked");
  return `  ✓ ${s.name}${notes.length ? ` (${notes.join("; ")})` : ""}`;
}

/**
 * The lethal-trifecta section's lines: one per distinct finding, naming its
 * units (`groupFindings`), hard ones first. 🔴 Measured 2026-11-23: 406 of 409
 * skills on 77 real repos inherit the session's tools, so a line per unit was a
 * wall of one fact, and a section that always fires is muted within a day,
 * taking the hard findings above it along. The header still counts UNITS, so
 * grouping hides no exposure.
 */
function trifectaLines(r: ScanReport, paint: Paint): string[] {
  const blocks = (
    severity: "hard" | "advisory",
    mark: string,
    tone: "bad" | "warn",
  ): readonly string[] =>
    groupFindings(
      r.trifectaFindings
        .filter((t) => t.finding.severity === severity)
        .map((t) => ({
          name: t.name,
          problem: t.finding.problem,
          edit: t.finding.edit,
        })),
    ).flatMap((g) => [
      ...groupBlock(g, { indent: "  ", mark, tone, paint }),
      "",
    ]);
  const lines = [
    ...blocks("hard", "✗", "bad"),
    ...blocks("advisory", "⚠", "warn"),
  ];
  return lines.at(-1) === "" ? lines.slice(0, -1) : lines;
}

/** One agent's report block: ✗ (broken contract) / ⚠ (inherits all) / ✓ + issues + purity. */
function agentLines(a: ScanAgent): string[] {
  const tools =
    a.tools === null
      ? "tools: (inherits all — no contract)"
      : `tools: ${a.tools.join(", ") || "(none)"}`;
  const broken = a.toolIssues.length + a.disallowedToolIssues.length;
  let mark = "✓";
  if (broken > 0) mark = "✗";
  // An undeclared MCP server may come from the user's config (#1107): advisory.
  else if (a.tools === null || a.mcpToolIssues.length > 0) mark = "⚠";
  // Purity is an informational health signal (not a structural defect); mark it
  // clearly so a reader knows which rung this agent is on.
  const PURITY_TAGS: Record<string, string> = {
    pure: "pure",
    bounded: "bounded",
    unrestricted: "unrestricted",
  };
  const purityTag = PURITY_TAGS[a.purity] ?? "unrestricted";
  const lines = [`  ${mark} ${a.name} — ${tools} [${purityTag}]`];
  for (const issue of a.toolIssues) lines.push(`      ✗ ${issue.message}`);
  for (const issue of a.mcpToolIssues) lines.push(`      ⚠ ${issue.message}`);
  for (const issue of a.disallowedToolIssues)
    lines.push(`      ✗ ${issue.message}`);
  return lines;
}

/** Format a scan report as human-readable text. */
/**
 * The weight report. States the SUM first and the per-file breakdown second,
 * because the sum is the number a reader can act on and the breakdown is only
 * where to start.
 *
 * The verb changes with the harness on purpose: over budget on Claude Code is
 * "warns" (costs money, rules still arrive), on Codex it is "truncates" (rules
 * silently do not arrive). Same number, different emergency.
 */
function instructionWeightLines(w: InstructionWeight): string[] {
  const g = (n: number): string =>
    String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  /** One breakdown row, with its provenance when it did not get in by location. */
  const fileLine = (f: WeighedFile): string =>
    `  ${g(f.size).padStart(9)}  ${f.path}` +
    (f.via === undefined ? "" : `   via ${f.via.token} in ${f.via.from}`);
  const head = `Always-loaded instructions: ${g(w.committedTotal)} ${w.unit} (budget ${g(w.limit)})`;
  // 🔴 TWO NUMBERS, AND ONLY THE FIRST IS JUDGED. The committed total is what a
  // teammate or CI loads from this commit; the effective total is what THIS
  // working copy loads, per-machine files included. Scoring the second would
  // make a published grade depend on a gitignored file and put the CLI and the
  // browser engine — which reads a GitHub tree and can never see one —
  // permanently out of agreement. Printing only the first would hide bytes the
  // author is really paying for. See `core/instruction-chain.ts`.
  const local = w.effectiveTotal - w.committedTotal;
  // 🔴 A REDIRECT IS A FINDING, NOT A SIZE. A `CLAUDE.md` holding nothing but
  // `@AGENTS.md` is fourteen bytes, and the repository it describes loads tens
  // of kilobytes; printing the fourteen would be a confident wrong answer. The
  // line says what the file IS and what it points at, above the number.
  const redirectLines = w.redirects.map(
    (r) =>
      `  ↪ ${r.path} is a REDIRECT — its entire content is import(s): ${r.to.join(", ")}`,
  );
  // 🔴 AN IMPORTED FILE IS NAMED WHETHER OR NOT WE ARE OVER BUDGET. The
  // breakdown below only prints when over, and an import is exactly the entry a
  // reader cannot account for — `AGENTS.md` in a Claude Code weight reads as a
  // bug until the line says which file asked for it.
  const importedLines =
    w.overBy === null
      ? w.files.filter((f) => f.via !== undefined).map(fileLine)
      : [];
  // 🔴 THE DELTA HAS A SIGN NOW, AND SUPPRESSING THE NEGATIVE ONE WAS THE WORST
  // OF THE THREE OPTIONS. `local > 0` was written when a per-machine file could
  // only ADD bytes; the supersede rule makes it subtract, and the model already
  // reports that (`supersededLocallyBy`, `effectiveTotal` below `committedTotal`
  // — see `core/instruction-weight.ts`). The printer was the last reader still
  // assuming one direction, so the header announced the larger COMMITTED number
  // as what is always loaded and nothing said this working copy loads a
  // different, smaller chain. That is a confident over-report — the same
  // undecomposable total the breakdown exists to prevent, pointing the other
  // way. Both signs print; only exactly zero stays silent, because there is
  // nothing to decompose.
  const removedHere = w.files.filter((f) => f.notLoadedHere !== undefined);
  const deltaLine = (): string => {
    const here = `${g(w.effectiveTotal)} in this working copy, not scored`;
    if (local > 0) {
      return `  + ${g(local)} ${w.unit} from per-machine file(s) — ${here}`;
    }
    // NAMED, not just signed. A reader meeting "−93" has to be told which
    // committed file stopped being loaded and what silenced it, or the number
    // is an accusation with no defendant.
    // The VERB comes off the entry, because the two doors to this state read
    // very differently to someone deciding what to do about it: a superseding
    // file is one they wrote, an exclusion is a pattern they set.
    const by = removedHere
      .map(
        (f) =>
          `${f.path} (${f.notLoadedHere?.why === "excluded" ? "excluded" : "silenced"} by ${String(f.notLoadedHere?.by)})`,
      )
      .join(", ");
    return (
      `  − ${g(-local)} ${w.unit}: a per-machine file REMOVES committed instruction(s) — ${here}` +
      (by === "" ? "" : `\n      not loaded here: ${by}`)
    );
  };
  const tail = [
    ...(local === 0 ? [] : [deltaLine()]),
    // Named rather than silently dropped: a number that omits a file it knows
    // about is the under-report this whole report exists to prevent.
    ...(w.unreadImports.length > 0
      ? [
          `  + ${String(w.unreadImports.length)} import(s) of an imported file, not weighed: ${w.unreadImports.join(", ")}`,
        ]
      : []),
    ...(w.unweighedPatterns.length > 0
      ? [
          `  + ${String(w.unweighedPatterns.length)} pattern(s) not weighed: ${w.unweighedPatterns.join(", ")}`,
        ]
      : []),
    // 🔴 THE NUMBER IS A FLOOR, AND SAYING SO IS THE WHOLE FIX. Both vendors
    // load instruction files from OUTSIDE the repository ALONGSIDE the ones
    // counted here — a home-directory file and an organization's managed one.
    // The Claude Code page is explicit that those "don't count, and keep
    // loading alongside `AGENTS.md`": they are ADDED to this sum in a real
    // session, they are never subtracted from it.
    //
    // READING THEM WOULD BE THE WRONG FIX, not a better one. A grade that
    // reached into `~` would depend on whose machine ran it, and the browser
    // twin — which reads a GitHub tree — could never reproduce it; that is the
    // same argument `scope: "local"` rests on, one directory further out. So
    // the fix is this line: a total that silently omits files it KNOWS exist is
    // the undecomposable number this whole report exists to prevent, and one
    // line costs nothing and cannot be wrong. Unconditional, because the
    // omission does not depend on anything in the repository.
    `  ⌊ a FLOOR: a home-directory or organization-managed instruction file loads on top of this and is outside a repository audit`,
  ];
  if (w.overBy === null)
    return [head, ...redirectLines, ...importedLines, ...tail];
  const factor = (w.committedTotal / w.limit).toFixed(1);
  const consequence =
    w.onExceed === "truncates"
      ? "past the budget is SILENTLY TRUNCATED — those rules never reach the model"
      : "the harness warns; the rules still reach the model, you pay for them every request";
  return [
    `${head} — ${factor}x OVER by ${g(w.overBy)} ${w.unit}`,
    `  ${consequence}`,
    ...redirectLines,
    ...w.files.slice(0, 5).map(fileLine),
    ...(w.files.length > 5
      ? [`  …and ${String(w.files.length - 5)} more`]
      : []),
    ...tail,
  ];
}

/** The scan field, present only when some spec still uses `keyFiles`. */
function deprecatedKeyFilesField(
  found: readonly DeprecatedKeyFilesFinding[] | undefined,
): { readonly deprecatedKeyFiles?: readonly DeprecatedKeyFilesFinding[] } {
  return found && found.length > 0 ? { deprecatedKeyFiles: found } : {};
}

/**
 * The audit's `deprecated-key-files` section: one line per spec with what it
 * costs, then the fix once. Next to the instruction weight, because that is
 * the number the field inflates.
 */
function deprecatedKeyFilesLines(r: ScanReport): readonly string[] {
  const found = r.deprecatedKeyFiles ?? [];
  if (found.length === 0) return [];
  return section(
    "Deprecated `keyFiles`",
    [
      ...found.map((f) => `  ⚠ ${f.path}: ${keyFilesCost(f)}`),
      `    → ${keyFilesFix(found.map((f) => instructionFileOfSpec(f.path)))}.`,
      `      ${KEYFILES_DOCS_URL}  [deprecated-key-files]`,
    ],
    found.length,
  );
}

/** One always-loaded row's value: a size, or why there is none. */
function loadedPartValue(
  part: LoadedPart,
  unit: string,
  what: "output style" | "skill listing",
): string {
  const g = (n: number): string => n.toLocaleString("en-US");
  switch (part.kind) {
    case "counted": {
      const where =
        what === "output style"
          ? part.files.map((f) => f.path).join(", ")
          : `${String(part.files.length)} skill(s) listed`;
      return `${g(part.total)} ${unit}  ${where}`;
    }
    case "none":
      return what === "output style" ? "none selected" : "no skill listed";
    case "not-supported":
      return `n/a — this harness has no ${what}s`;
    case "not-modelled":
      return `not measured — the ${what} is not modelled for this harness`;
    case "unresolved":
      return `"${part.name}" is selected and no repository style declares that name (a built-in style, or a name that loads the default) — not counted`;
  }
}

/**
 * The two rows the always-loaded context adds under the instruction weight, and the
 * total of all three. Said as "at session start, before any decision" because
 * that is what the number is — not the size of a request: the harness's own
 * prompt, user and plugin skills and the conversation come on top.
 */
function alwaysLoadedLines(f: AlwaysLoadedContext): readonly string[] {
  const g = (n: number): string => n.toLocaleString("en-US");
  return [
    `  + output style:  ${loadedPartValue(f.outputStyle, f.unit, "output style")}`,
    `  + skill listing: ${loadedPartValue(f.skillListing, f.unit, "skill listing")}`,
    `  = always loaded: ${g(f.total)} ${f.unit} loaded at session start before any decision (instructions + output style + skill listing)`,
  ];
}

/**
 * Each limited part against the harness's own limit — the same detector
 * `lint`'s context-creep rule reports (`checkAlwaysLoadedLimits`), so the two
 * never disagree about what is over. A listing over its budget is said as what
 * it does to the session, not what it costs: descriptions past it are dropped,
 * so those skills cannot be picked by what they say they are for.
 */
function limitLines(
  w: InstructionWeight,
  loaded: AlwaysLoadedContext,
): readonly string[] {
  const check = checkAlwaysLoadedLimits(w, loaded);
  const g = (n: number): string => n.toLocaleString("en-US");
  const row = check.parts
    .map((p) => `${p.part} ${g(p.size)} of ${g(p.limit)}`)
    .join(" · ");
  return [
    `  limits (${check.unit}): ${row}`,
    ...check.over.map((p) =>
      p.part === "skill-listing"
        ? `  ⚠ the skill listing is over the harness's listing budget by ${g(p.size - p.limit)} ${check.unit}: at session start the harness drops skill descriptions past it, so some skills lose the text they are picked by and may never trigger`
        : `  ⚠ ${describeOver(p, check.unit)}`,
    ),
  ];
}

/** The report's `onDemand` field, when the caller asked for it. */
function onDemandField(
  view: FileView,
  harness: Pick<ScanHarness, "layout" | "dialect">,
  input: OnDemandInput | undefined,
): Pick<ScanReport, "onDemand"> {
  return input ? { onDemand: measureOnDemand(view, harness, input) } : {};
}

/** What the instruction file costs: its always-loaded weight, then any deprecated `keyFiles` inflating it. */
function instructionCostLines(r: ScanReport): readonly string[] {
  const weight = r.instructionWeight
    ? [
        ...instructionWeightLines(r.instructionWeight),
        ...(r.alwaysLoaded
          ? [
              ...alwaysLoadedLines(r.alwaysLoaded),
              ...limitLines(r.instructionWeight, r.alwaysLoaded),
            ]
          : []),
        "",
      ]
    : [];
  return [
    ...weight,
    ...onDemandLines(r.onDemand),
    ...deprecatedKeyFilesLines(r),
  ];
}

/**
 * The files loaded on demand: how many, the largest, and each one over the
 * per-file cut — the same detector `lint` reports. A harness without the cut
 * modelled says so, rather than reading as "nothing over".
 */
function onDemandLines(check: OnDemandCheck | undefined): readonly string[] {
  if (!check) return [];
  if (check.kind === "not-modelled") {
    return [
      "  on-demand files: not modelled for this harness (folder instruction files and path-scoped rules are not weighed)",
      "",
    ];
  }
  return [
    onDemandHead(check),
    ...check.over.map((f) => `  ⚠ ${formatOnDemandOver(f, check)}`),
    "",
  ];
}

/** How many files load on demand, and the largest against the cut. */
function onDemandHead(
  check: Extract<OnDemandCheck, { kind: "checked" }>,
): string {
  const g = (x: number): string => x.toLocaleString("en-US");
  const [largest] = check.files;
  return largest
    ? `  on-demand files: ${g(check.files.length)}, loaded on first touch and kept until compaction; largest ${largest.path} ${g(largest.size)} of the per-file cut ${g(check.limit)} ${check.unit}`
    : "  on-demand files: none (no folder instruction file or path-scoped rule)";
}

/** Every hand-written hook, by name: none of them can be checked statically. */
function handWrittenLines(
  hooks: readonly HandWrittenHook[],
): readonly string[] {
  return hooks.length === 0
    ? []
    : [...hooks.map((h) => `ℹ ${handWrittenHookMessage(h)}`), ""];
}

/**
 * The untested count, and the hook lines whose coverage is not measured — the
 * same count `lint` prints, from the same inventory.
 */
function untestedLines(r: ScanReport): readonly string[] {
  return [
    `Untested surfaces: ${String(r.untested)}`,
    ...unmeasuredHooksNote(unmeasuredHookLines(r.hookInventory)),
  ];
}

/** The mark and note for a file a compiled hook line needs, per status. */
const HOOK_FILE_LABEL: Readonly<
  Record<HookStatus, { readonly mark: string; readonly note: string }>
> = {
  ok: { mark: "✓", note: "" },
  missing: { mark: "✗", note: " (referenced but MISSING)" },
  "not-observable": {
    mark: "?",
    note: " (not visible to this scan — a file map holds no node_modules)",
  },
};

/**
 * How each kind of hook line is counted in the `Hooks` block. One row per
 * kind, so a new kind is a tsc error here rather than a line printed under
 * another kind's words. The hand-written wording is `docs/rules/hand-written-hook.md`'s.
 */
const HOOK_LINE_LABEL = {
  compiled: "compiled hook line(s)",
  stale: "stale compiled hook line(s) (recompile)",
  "hand-written": "hand-written hook line(s) (not compiled by vigiles)",
} as const satisfies Readonly<Record<HookLine["kind"], string>>;

/** The `Hooks` block: each file compiled lines need, then a count per line kind. */
function hookLines(r: ScanReport): string[] {
  const count = (kind: string): number =>
    r.hookInventory.filter((e) => e.line.kind === kind).length;
  return [
    ...r.hooks.map(
      (h) =>
        `  ${HOOK_FILE_LABEL[h.status].mark} ${h.script}${HOOK_FILE_LABEL[h.status].note}`,
    ),
    // In the label table's order; a kind with no row there is a tsc error.
    ...Object.entries(HOOK_LINE_LABEL).flatMap(([kind, label]) =>
      count(kind) === 0 ? [] : [`  · ${String(count(kind))} ${label}`],
    ),
  ];
}

/** The commands and output-style lines of a scan's facts; a harness without styles says so. */
function inventoryFacts(r: ScanReport): readonly string[] {
  const commands = r.commands > 0 ? [`Commands: ${String(r.commands)}`] : [];
  if (r.outputStyles === "not-supported")
    return [...commands, "Output styles: n/a (this harness has none)"];
  const styles = r.outputStyles ?? 0;
  return styles > 0
    ? [...commands, `Output styles: ${String(styles)}`]
    : commands;
}

export function formatScanReport(
  /**
   * Minted by `applyRules`: an off rule's findings are already gone, and an
   * ungraded group's are in `ungraded` — printed AFTER the verdict line and
   * never counted in it, from the same data the JSON and the HTML render.
   */
  r: FilteredScan<ScanReport>,
  /** Colour for a terminal (`terminalPaint`); none by default. */
  paint: Paint = plain,
): string {
  return [...gradedReportLines(r, paint), ...ungradedLines(r.ungraded)].join(
    "\n",
  );
}

/** How the report names each instruction-file state. */
const INSTRUCTIONS_TAG: Readonly<Record<InstructionSpecState, string>> = {
  "spec-managed": "spec-managed",
  "opted-out": "opted out of a spec",
  redirect: "redirect",
  "hand-written": "hand-written, no spec",
};

/**
 * Malformed-YAML frontmatter is INFORMATIONAL, not a structural defect, and its
 * two kinds read differently (#1108): a block the harness drops loses its
 * fields; one it reads anyway (a harness may re-read a block js-yaml rejects)
 * only trips other tools. Surfaced as notes; the frontmatter-valid lint rule
 * warns on them.
 */
function malformedFrontmatterNotes(
  issues: ScanReport["malformedFrontmatter"],
): readonly string[] {
  const dropped = issues.filter((i) => i.kind === "dropped").length;
  const lenient = issues.length - dropped;
  return [
    ...(dropped > 0
      ? [
          `ℹ ${String(dropped)} file(s) have frontmatter that isn't valid YAML — fields may not parse as intended (verify before enforcing \`frontmatter-valid\`)`,
          "",
        ]
      : []),
    ...(lenient > 0
      ? [
          `ℹ ${String(lenient)} file(s) have frontmatter that isn't valid YAML, though the harness reads it — strict YAML tools may not`,
          "",
        ]
      : []),
  ];
}

/** The report's lines up to and including the verdict — everything graded. */
function gradedReportLines(
  r: FilteredScan<ScanReport>,
  paint: Paint,
): readonly string[] {
  const out: string[] = [`Scan: ${r.dir}`, ""];

  if (r.instructions) {
    const tag = INSTRUCTIONS_TAG[r.instructions.state];
    out.push(`Instructions: ${r.instructions.file} (${tag})`, "");
  }

  // Right under the instruction file, because that is the line a reader is
  // already looking at when they wonder what it costs.
  out.push(...instructionCostLines(r));

  out.push(...section("Skills", r.skills.map(skillLine)));

  // Beside the agents, a file the harness reads as documentation (#1123).
  out.push(
    ...section("Agents", r.agents.flatMap(agentLines), r.agents.length),
    ...section(
      "Not loaded (not graded)",
      (r.notLoadedAgents ?? []).map((n) => `  · ${n.message}`),
    ),
  );

  out.push(...section("Hooks", hookLines(r), r.hookInventory.length));

  out.push(
    ...section(
      "Hook events",
      r.hookEventIssues.map((i) => `  ✗ ${i.message}`),
    ),
  );

  // Advisory, never scored — a name vigiles cannot confirm, or a real one the
  // platform withholds only under a condition it cannot see. Printed with `·`
  // rather than `✗` so it reads as a note about vigiles's knowledge, not a
  // defect in the repo being audited.
  out.push(
    ...section(
      "Vocabulary notes (advisory, not graded)",
      (r.vocabularyNotes ?? []).map((n) => `  · ${n.where}: ${n.message}`),
    ),
  );

  out.push(
    ...section("Frontmatter", [
      ...r.frontmatterIssues.map((i) => `  ✗ ${i.message}`),
      ...r.frontmatterValueIssues.map((i) => `  ✗ ${i.message}`),
    ]),
  );

  out.push(
    ...section(
      "MCP config",
      r.mcpIssues.map((i) => `  ✗ ${i.message}`),
    ),
  );

  out.push(
    ...section(
      "MCP hook targets",
      r.mcpHookIssues.map((i) => `  ✗ ${i.message}`),
    ),
  );

  out.push(
    ...section(
      "Description overlap (precision risk)",
      r.descriptionOverlaps.map((o) => `  ⚠ ${o.message}`),
    ),
  );

  out.push(
    ...section(
      "Description budget (trigger-signal risk)",
      r.descriptionBudgetIssues.map((o) => `  ⚠ ${o.message}`),
    ),
  );

  out.push(
    ...section(
      "Lethal trifecta (prompt-injection exfil risk)",
      trifectaLines(r, paint),
      // Count UNITS, not lines: the session line collapses many units into one,
      // and a header that counted lines would understate exposure.
      r.trifectaFindings.length,
    ),
  );

  out.push(
    ...section(
      "Invisible skills (missing frontmatter fence)",
      r.skillFenceIssues.map(
        (s) =>
          `  ✗ ${s.name} (${s.path}): opens with \`${s.finding.key}:\` but no \`---\` fence — loads as body, never fires`,
      ),
    ),
  );

  out.push(
    ...section(
      "Misplaced plugin directories",
      r.pluginLayoutIssues.map((p) => `  ✗ ${p.message}`),
    ),
  );

  // A harness sitting where no adapter reads (#240). Printed as a ✗ section like
  // any other structural defect, because that is what it is: the grade above it
  // was computed without this directory in it, and the old behaviour was to say
  // nothing at all while returning A (100/100).
  out.push(
    ...section(
      "Surfaces no harness reads",
      r.unclaimedSurfaces.map((u) => `  ✗ ${u.message}`),
    ),
  );

  out.push(
    ...section(
      "Lethal trifecta across delegation (blast radius)",
      r.delegationTrifecta.map(
        (d) => `  ⚠ ${d.finding.name} (${d.path}): ${d.finding.message}`,
      ),
    ),
  );

  out.push(
    ...section(
      "Ineffective hook guards (false confidence)",
      r.hookBlockFindings.map(
        (h) => `  ✗ [${h.event}] ${h.scriptPath ?? "(inline)"}: ${h.message}`,
      ),
    ),
  );

  out.push(
    ...section(
      "Hook matchers that don't fire as written",
      r.hookMatcherFindings.map((m) => `  ✗ ${m.message}`),
    ),
  );

  const facts: string[] = [];
  facts.push(...inventoryFacts(r));
  facts.push(`MCP servers: ${r.mcp ? "yes" : "no"}`);
  facts.push(...untestedLines(r));
  // The two tiers, named separately — a surface with a deterministic harness and
  // no eval is NOT the same position as one with neither. Shown only when the
  // producer supplied the split (a hand-built report may not have).
  if (r.untestedHarness !== undefined && r.unevaluated !== undefined) {
    facts.push(
      `  no harness: ${String(r.untestedHarness)} · never measured with a real model: ${String(r.unevaluated)}`,
    );
  }
  // …and HOW the rest passed. Without this the count is unfalsifiable from the
  // outside: "28 covered" and "28 names that appear in some file" print the same.
  const evidenceLine = r.coverageEvidence
    ? formatEvidence(r.coverageEvidence)
    : "";
  if (evidenceLine) facts.push(`  ${evidenceLine}`);
  // …and what DISQUALIFIES part of it. Same lines `lint` prints, from the same
  // builder — see `coverageCaveats`. They already carry their own indent.
  facts.push(...(r.coverageCaveats ?? []));
  // Effect surface: harness-level purity summary across all scanned agents.
  // Informational (higher pure% = more constrained, cheaper to test); shown
  // only when there are agents to summarize (no agents → no summary line).
  if (r.agents.length > 0) {
    const { pure, bounded, unrestricted } = r.puritySummary;
    facts.push(
      `Effect surface: ${String(pure)} pure · ${String(bounded)} bounded · ${String(unrestricted)} unrestricted`,
    );
  }
  out.push(...facts, "");

  if (r.warnings.length > 0) {
    out.push("Warnings:", ...r.warnings.map((w) => `  - ${w}`), "");
  }

  // Skill-metadata is a RECOMMENDATION, not a structural defect (the skill loads
  // via fallbacks) — reported as a soft note, never counted in the verdict.
  if (r.skillMetaIssues.length > 0) {
    out.push(
      `ℹ ${String(r.skillMetaIssues.length)} skill(s) lack an explicit frontmatter name/description (recommended for a reliable trigger surface) — they still load via fallback`,
      "",
    );
  }

  out.push(
    ...handWrittenLines(r.handWrittenHooks),
    ...ruleFindingLines(r.findings),
  );

  out.push(...malformedFrontmatterNotes(r.malformedFrontmatter));

  const broken = brokenCount(r);
  out.push(
    broken > 0
      ? `⚠ ${String(broken)} structural issue(s) — see ✗/⚠ above`
      : // 🔴 "NOTHING WAS FOUND" IS NOT "NOTHING IS WRONG" (#240). With zero
        // surfaces read, `broken` is zero for want of anything to count, and this
        // line was the sentence the reporter quoted under an A (100): a repo whose
        // 37 skills sat in a directory this tool does not know by name.
        isEmptyMachine(r)
        ? "⚠ nothing to check — 0 skills, 0 agents, 0 commands were read"
        : "✓ no structural issues found",
  );
  return out;
}

/**
 * How many structural issues the verdict line counts — see the note on hard
 * trifectas. A graded rule MODULE's issues are counted from the findings this
 * report PRINTS (`r.findings`), not from the scan field it is scored from: the
 * two differ by design (an import in `CLAUDE.local.md` is printed and never
 * scored), and the line says "see ✗/⚠ above".
 */
function brokenCount(r: FilteredScan<ScanReport>): number {
  return (
    r.hooks.filter((h) => h.status === "missing").length +
    r.skills.filter((s) => !s.hasDescription).length +
    r.agents.reduce(
      (n, a) => n + a.toolIssues.length + a.disallowedToolIssues.length,
      0,
    ) +
    r.hookEventIssues.length +
    r.frontmatterIssues.length +
    r.frontmatterValueIssues.length +
    r.mcpIssues.length +
    r.mcpHookIssues.length +
    r.skillFenceIssues.length +
    r.pluginLayoutIssues.length +
    r.unclaimedSurfaces.length +
    r.hookBlockFindings.length +
    r.hookMatcherFindings.length +
    r.findings.reduce(
      (n, res) => n + res.findings.filter((f) => f.kind === "finding").length,
      0,
    ) +
    // Only HARD trifectas (✗) count as STRUCTURAL defects here. Both severities are
    // now GRADED (see trifectaExposure — an inherits-all unit holds the three legs
    // implicitly and everything else besides), but this line tallies structural
    // defects, not the safety axis; promoting every idiomatic inherits-all unit to
    // "broken" in the CLI summary is a separate, louder call. The delegation-trifecta
    // ⚠ risk is ungraded and does NOT count either.
    r.trifectaFindings.filter((t) => t.finding.severity === "hard").length
  );
}

/** One rule finding as a report line: its mark, `path:line`, subject and message — `lint`'s shape. */
function locatedFinding(f: Finding): string {
  const at = f.line === undefined ? "" : `:${String(f.line)}`;
  return `${f.kind === "note" ? "ℹ" : "✗"} ${f.path}${at}: ${f.subject}: ${f.message}`;
}

/**
 * The graded rule modules' findings, each where it is written (`path:line`) —
 * a rule that found nothing prints nothing here; the verdict line says so.
 */
function ruleFindingLines(results: readonly RuleResult[]): readonly string[] {
  return results
    .filter((res) => res.findings.length > 0)
    .flatMap((res) => [
      `${res.rule} (${String(res.findings.length)}):`,
      ...res.findings.map((f) => `  ${locatedFinding(f)}`),
      "",
    ]);
}

/**
 * The ungraded groups' blocks: each group's label and blurb, then every rule of
 * it that is on and what it found — after the verdict line, so nothing in it
 * reads as part of the grade. The label is the group's own (`RuleGroupSpec`).
 */
function ungradedLines(groups: readonly UngradedGroup[]): readonly string[] {
  return groups.flatMap((g) => [
    "",
    `${g.label}:`,
    ...(g.blurb === undefined ? [] : [`  ${g.blurb}`]),
    ...g.rules.flatMap((res) =>
      res.findings.length === 0
        ? [`  ✓ ${res.rule}: nothing found`]
        : [
            `  ${res.rule} (${String(res.findings.length)}):`,
            ...res.findings.map((f) => `    ${locatedFinding(f)}`),
          ],
    ),
  ]);
}
