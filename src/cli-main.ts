/**
 * testbud CLI — verify your agent harness is real, and prove it works.
 *
 * This is the VERB barrel: what each verb does is defined here and nowhere
 * else. `src/cli.ts` loads it lazily for everything that is not a hook
 * decision (those go to `src/hook-runtime.ts`), so a top-level import added
 * here is paid by every verb but never by a gated tool call.
 *
 * The verbs and their one-liners live in ONE place, `COMMAND_HELP` + `HELP_GROUPS`
 * near the bottom of this file, and `--help` prints from that table. A second list
 * here would be a copy that rots — this docblock WAS that copy: it named four
 * commands and omitted `audit`, `test`, `eval` and `eject`, four of the eight, and
 * `self-command-refs.test.ts` did not catch it because it guards against refs to
 * REMOVED commands, not against a list that merely stops growing.
 */

import * as Result from "effect/Result";
import {
  writeFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  lstatSync,
  realpathSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  renameSync,
  type Dirent,
} from "node:fs";
import { injectableEventsOf } from "./core/event-capability.js";
import { eventRoot, runtimeRoot as rootOfHookRun } from "./runtime-root.js";
import {
  contextJson,
  isInstructionFile,
  NO_NUDGE,
  parseEditEvent,
  type EditNudge,
} from "./core/edit-hook.js";
import {
  EXIT,
  exitCodeFor,
  type ExitCode,
  type ExitReason,
  type RunEndReason,
} from "./core/exit-code.js";
import { terminalPaint } from "./term-colour.js";
import {
  fileBlocks,
  groupBlock,
  type FileFinding,
  type Paint,
} from "./term-render.js";
import {
  fixLine,
  sessionShare,
  type SessionShare,
} from "./core/trifecta-fix.js";
import { namesLine } from "./core/finding-groups.js";
import { withTestbudRunner } from "./core/eval-load-phase.js";
import {
  resolve,
  dirname,
  basename,
  relative,
  isAbsolute,
  sep as pathSep,
  join,
} from "node:path";
import { homedir } from "node:os";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { isCI } from "ci-info";
import { globSync } from "glob";
import { excludeSet, excludedBy, type ExcludeSet } from "./exclude.js";
import { withIgnored } from "./core/glob-ignore.js";
import {
  generateTypes,
  type GenerateTypesResult,
} from "./core/generate-types.js";
import {
  loadHarnessModel,
  generateHarness,
  computeHarnessCapabilities,
  labelFor,
  HARNESS_GEN_FILENAME,
} from "./core/generate-harness.js";
import {
  diffCapabilities,
  formatCapabilityDiff,
} from "./core/capability-diff.js";
import {
  validate,
  loadConfig as loadConfigFor,
  readRawConfig,
  configDefaults,
} from "./core/validate.js";
import {
  ruleResolver,
  type RuleResolver as AnyRuleResolver,
} from "./overrides.js";
import { configFor } from "./core/config-schema.js";
import { initPolicyOf, type Finding } from "./core/rule.js";
import {
  applyRules,
  gradedView,
  type FilteredScan,
} from "./core/apply-rules.js";
import {
  RULES,
  RULE_GROUPS,
  contextCreepOptions,
  onDemandLimitOptions,
  type RuleId,
  type RulesConfig,
  type TestbudConfig,
} from "./rules/index.js";
import {
  anyLocksCommitted,
  evalLockNudge,
  DEFAULT_LOCK_DIR,
  countLocks,
} from "./eval-lock.js";
import {
  UNANSWERED_STUB_EXIT_CODE,
  UNANSWERED_STUB_VERB_EXIT,
} from "./eval-entry.js";
import { z } from "zod";
import { applyConfigFlags } from "./cli-flags.js";
import { parsePresetFlags } from "./core/config-schema.js";
import { extendedPresets } from "./core/presets.js";
import { VERBS, type Verb } from "./cli-commands.js";
import {
  formatUnknownFlag,
  knownFlagsFor,
  rebasePathArgs,
  runsFromProjectRoot,
  unknownFlags,
} from "./cli-flag-check.js";
import {
  parseSetupArgs,
  shouldPrompt,
  resolvePlan,
  planPluginInstall,
  shouldRunGlobalInstall,
  SHIPPED_SKILLS,
  mergeProjectConfig,
  dryRunReport,
  type DryRunFacts,
  type SetupDryRunFacts,
  type PackageStepPreview,
  type WorkflowRewrite,
  collectSetupAnswers,
  collectHarnessAnswer,
  gateOnlyInvitation,
  adoptionState,
  rerunScope,
  missingTestbudDevDep,
  keptTestbudSpecNote,
  fullSetupFollowUps,
  starterHarnessName,
  STARTER_HARNESS_NAMES,
  type AdoptionState,
  type FullSetupGap,
  type SetupPlan,
  type SetupAnswers,
  type AskFn,
  type ParsedSetupArgs,
  sandboxInitStep,
} from "./setup-plan.js";
import { canRunTypeScript, detectNodeCaps } from "./ts-runner-caps.js";
import type {
  CoverageThresholds,
  TestCoverageConfig,
  CompileBudgetConfig,
  RuleSeverity,
} from "./core/types.js";
import { ruleSeverity, ruleOptions } from "./core/types.js";
import type { SurfaceKind, TestCoverageOptions } from "./test-coverage.js";
import {
  findUntestedSurfaces,
  formatUntestedReport,
  skillTestNudge,
} from "./test-coverage.js";
import {
  scanPlugin,
  formatScanReport,
  handWrittenHookMessage,
  hookScriptMissingMessage,
  staleHookMessage,
  measureAlwaysLoaded,
  measureOnDemand,
  standaloneMcpFile,
} from "./scan.js";
import { TRIFECTA_DETECTORS } from "./scan-core.js";
import { inspectMarketplace, type MarketplaceInfo } from "./marketplace.js";
import {
  formatMcpContractReport,
  formatMcpMarksReport,
  verifyLiveMcpMarks,
  verifyLiveMcpTools,
} from "./mcp-live.js";
import {
  checkContextCreep,
  compileWeightLine,
  recordIfMissing,
  type BaselineFiles,
  type ContextCreepLimits,
  type InitBaseline,
  type MeasuredBundle,
} from "./context-creep-lint.js";
import { checkAlwaysLoadedLimits } from "./core/always-loaded-limits.js";
import { checkOnDemandFiles } from "./core/on-demand-limits.js";
import { checkOnDemandLimit } from "./on-demand-lint.js";
import type { JudgedMcpFile, ScanReport, ScanHarness } from "./scan.js";
import {
  frameAt,
  frameFor,
  type Bundle,
  type Frame,
  type RepoPath,
  findProjectRoot,
  rebaseArg,
} from "./core/frame.js";
import { unresolvedDeclaredRoots } from "./core/surface-discovery.js";
import {
  decideExecute,
  formatExecuteSkip,
  staleMeasureWarning,
  type ExecuteDecision,
} from "./scan-trigger-suggest.js";
import type { ModelAccess } from "./core/live-driver.js";
import {
  buildInstallReader,
  declaresTestbudDependency,
} from "./core/install-reader.js";
import {
  TESTBUD_PACKAGE,
  isWithinProject,
  formatSkillLinks,
  linkFailureReason,
  linkPrecondition,
  locatePackage,
  planSkillLinks,
  portableTarget,
  skillLinksUsable,
  writeSkillLink,
  type LinkIo,
  type PackageSite,
  type SkillEntry,
  type SkillLinkDecision,
  type SkillLinkOutcome,
  type SkillLinkPlan,
  type SkillLinkResult,
} from "./skill-links.js";
import { removeTestbudDeclaration } from "./plugin-declaration.js";
import type { HookProtocol } from "./core/hook-protocol.js";
import { renderSettings, type SettingsCodec } from "./core/settings-codec.js";
import {
  HOOK_ENTRY_FILE,
  initHookCommands,
  mergeInitHooksWith,
  ownedInitCommands,
  type RowSite,
} from "./core/init-hooks.js";
import { ciInstall, ciInstallYaml, type CiInstall } from "./core/ci-install.js";
import {
  atWorkspaceRoot,
  gitignoreWithNodeModules,
  installStep,
  pnpRefusal,
  privatePackageJson,
  type ManagerFacts,
} from "./core/package-install.js";
import {
  detectManager,
  lockfileToCreate,
  lockfileSnapshot,
  changedLockfiles,
  managerFacts,
  runStep,
  stepCommand,
  type RunnableStep,
} from "./host/package-manager.io.js";
import { installDependenciesCommand, type PackageManager } from "nypm";
import { warnTrackedLocalFiles } from "./local-files-tracked.js";
import {
  AUDIT_REPORT_DIR,
  LAST_AUDIT_FILE,
  TESTBUD_DIR,
  ensureLocalFilesIgnored,
  writeCoverageArtifact,
} from "./local-files.js";
import {
  parseBaseAudit,
  renderAuditPrSummary,
  type BaseAudit,
} from "./audit-pr-summary.js";
import {
  lastAuditLine,
  lastAuditRecord,
  parseLastAudit,
} from "./core/last-audit.js";
import {
  probePluginTriggers,
  firingWasMeasured,
  formatBehavioralReport,
  measurePluginSelection,
  formatSelectionReport,
  measureGateAdversarial,
  formatGateReport,
  detectGateSkills,
  type TriggerPromptSet,
} from "./scan-behavioral.js";
import {
  ADAPTERS,
  defaultAdapter,
  detectAdapter,
  basisText,
  harnessLine,
  harnessRefusal,
  isNeedsChoice,
  harnessEvidenceAt,
  resolveHarnessSelection,
  resolveHarnessAdapters,
  selectedAdapter,
  selectionFromEvidence,
  normalizeHarnessName,
  normalizeHarnessList,
  declaredHarnessNames,
  resolveDeclaredHarnesses,
  getAdapter,
  adapterForInstructionFile,
} from "./adapter-registry.js";
import {
  legacyRepoNudge,
  legacyRootFrom,
  migrate as migrateRepo,
} from "./migrate.js";
import {
  removeLegacyPackageCommand,
  type MigrateLine,
} from "./core/migrate.js";
import { nodeMigrateDisk } from "./host/migrate-disk.io.js";
import {
  skillsHome,
  type PluginLayout,
  type SurfaceDirs,
} from "./core/layout.js";
import type { HarnessSelection, NeedsChoice } from "./adapter-registry.js";
import type { HarnessEvidence } from "./core/harness-evidence.js";
import {
  chooseHarness,
  withHarnessDeclared,
  type HarnessPromptContext,
} from "./harness-choice.js";
import type { HarnessDialect } from "./core/dialect.js";
import type { HarnessAdapter } from "./core/adapter.js";
import { skillFrontmatterDropWarnings } from "./skill-harness.js";
import {
  fenceAgentGlobs,
  fenceContext,
  type ForkReading,
  type SkillFenceContext,
  type SkillFileOnDisk,
} from "./core/skill-fence.js";
import {
  agentsStampedFrom,
  companionDrift,
  skillDrift,
  skillNamesFence,
} from "./core/skill-fence-lint.js";
import { readFenceAgents, readIfPresent } from "./host/skill-fence.io.js";
import {
  rankPlugins,
  formatLeaderboard,
  formatLeaderboardMarkdown,
} from "./leaderboard.js";
import { optimize, formatRecommendations } from "./optimize.js";
import { shareLinkForRemote } from "./share-link.js";
import { formatAuditScore } from "./audit-score.js";
import { installedSkillsLine } from "./score-core.js";
import {
  autoTriggerPrompts,
  AUTO_RECALL_COUNT,
  AUTO_MIN_DISTANCE,
  type PromptSkill,
} from "./audit-prompts.js";
import { renderAuditHtml } from "./audit-html.js";
import {
  serveAudit,
  decideServeGate,
  newToken,
  type AdoptOutcome,
} from "./audit-serve.js";
import {
  buildAuditReport,
  buildLeaderboardReport,
  buildMarketplaceReport,
  type AuditReport,
} from "./audit-report.js";
import {
  auditHostSandbox,
  formatHostSandboxLine,
  hasConfinedSurface,
  withAuditHost,
} from "./audit-host.js";
import {
  probeSandbox,
  readCiSandboxFacts,
  runInstallCommand,
  sandboxPreflight,
} from "./host/ci-sandbox-setup.io.js";
import {
  readHostFacts,
  readOsRelease,
} from "./host/sandbox-availability.io.js";
import { missingBeforeProbe } from "./core/sandbox-availability.js";
import type { OsRelease } from "./core/sandbox-cure.js";
import {
  buildRuleInventory,
  type RuleInventoryItem,
} from "./rule-inventory.js";
import {
  routeRules,
  mergeRoutings,
  LANE_META,
  type RuleRouting,
  type RuleCategory,
} from "./rule-routing.js";
import {
  isFixturePath,
  dedupeInstructionFiles,
  type RawInstructionFile,
} from "./instruction-sources.js";
import {
  enumerateEslintCatalog,
  enumeratePylintCatalog,
  mergeCatalogs,
} from "./core/rule-catalog.js";
import {
  runAdoptabilityTier,
  draftWith,
  formatAdoptability,
  DraftRunFailed,
  type AdoptabilityResult,
} from "./adoptability.js";

import {
  compileInstructionFile,
  compileSkill,
  compileAgent,
  compileRailway,
  validateFileRef,
  validateCommandRef,
  estimateTokens,
  unverifiedAdvice,
  type StampedMarkdown,
  type CompileSkillResult,
} from "./core/compile.js";
import type {
  CompileError,
  CompileInstructionFileOptions,
  EnforceVerdictEntry,
} from "./core/compile.js";
import { RULE_MARKER_SOURCE } from "./core/enforce-marker.js";
import type {
  AnySpec,
  InstructionFileSpec,
  SkillSpec,
  AgentSpec,
  Railway,
  SpecKind,
  SpecKinds,
} from "./core/spec.js";
import { findSimilarRules } from "./core/proofs.js";
import { parseInlineRules } from "./core/inline.js";
import { parseFrontmatterRules } from "./core/frontmatter.js";
import { generateSchema } from "./core/generate-schema.js";
import {
  detectInstructionMirror,
  composeCollisions,
  detectSyncTools,
} from "./core/compose.js";
import type { InstructionMirror } from "./core/compose.js";
import { compileGeneratorSkill } from "./core/compile-generator.js";
import { evaluateAction, loadActionGates } from "./action-gate.js";
import { runGuardHook } from "./core/guards.js";
import {
  compileHookProgram,
  checkHookImports,
  HookCompileError,
  dispatchKind,
  hookRouting,
  type DispatchKind,
} from "./core/hook-program.js";
import {
  discoveredHookArgs,
  discoverProviderFiles,
  readHookRuntime,
  normalizeHookRef,
  partitionHookArgs,
  invalidArgMessage,
  unclaimedReport,
} from "./hook-install.js";
import {
  hookGateRef,
  hookRuntimeRef,
  runProgramCommand,
  type HookRuntime,
} from "./core/hook-command.js";
import { hookSidecar } from "./hook-sidecar.js";
import { installHookCheck } from "./hook-check-install.js";
import { unsafeProvider } from "./core/hook-providers.js";
// The named-state STORE. Lifted out of this file so a TEST can seed a fact
// through the SAME writer the runtime uses (`experimental_hookState`) — the
// private path a stateful hook's test used to hard-code is what kept the hook
// vocabulary experimental. Same move as `experimental_loadHook`, for the same reason.
import {
  evaluatePreToolUse,
  readActiveAgent,
  pushActiveAgent,
  popActiveAgent,
  decideTaskDispatch,
} from "./adapters/claude-code/agent-runtime.js";
import {
  appendObservation,
  readObservations,
  formatLedgerSummary,
  summarizeObservations,
} from "./observe.js";
import {
  setEffectActive,
  clearEffectActive,
} from "./adapters/claude-code/effect-region.js";
import {
  interceptHookDecision,
  parseIntercepts,
  INTERCEPT_TOOLS_ENV,
} from "./tool-intercept.js";
import {
  verifySymbolRefs,
  collectRefIssues,
  refsHookAction,
} from "./core/refs.js";
import {
  verifyMcpRefs,
  mcpRefMessage,
  parseMcpRefs,
  triageMcpRefs,
  type McpRef,
  type McpRefTriage,
} from "./core/mcp.js";
import { serversIn } from "./core/mcp-servers-file.js";
import {
  parseSkillGates,
  runSkillGates,
  setActiveSkill,
  clearActiveSkill,
  evaluateStopHook,
  evaluateSkillPreToolUse,
  gateLabel,
} from "./adapters/claude-code/skill-runtime.js";
import { checkLinterRule, clearLinterCaches } from "./core/linters.js";
import { enforceGate } from "./core/enforce-gate.js";
import { claudeAvailable } from "./harness-test.js";
import {
  discoverScripts,
  runScripts,
  formatScriptSummary,
  scriptRunJson,
  anyFailed,
  scriptGlob,
  decideRunScripts,
  loadFailed,
  type ScriptRunResult,
} from "./adapters/claude-code/run-scripts.js";
import {
  DEFAULT_RUN_ALL_ON,
  formatSelection,
  parseChangedRef,
  selectTests,
} from "./core/test-selection.js";
import { posixRelative, reachFor, readProject } from "./core/test-reach.js";
import {
  changedSince,
  ensureBase,
  nodeSourceHost,
  readBaseFacts,
} from "./host/changed-files.io.js";
import { decideBase } from "./core/changed-base.js";
import { parseAuditFormat, parseCompareRequest } from "./core/audit-flags.js";
import { auditCopy, copyBaseTree, placeInRepo } from "./host/base-tree.io.js";
import { folderInstructionFiles } from "./host/folder-instructions.io.js";
import { diskView } from "./host/disk-view.io.js";
import { evalHost } from "./host/workspace-host.io.js";
import { outsideBundles } from "./reference-sources.js";
import { cleanupTmpDir } from "./core/tmp-root.js";

/**
 * THE RULE SET, WIRED IN — the composition root's one job for rules. Core
 * declares the port and takes the set as a parameter; this file (and the
 * browser demo's entry) is the only place `src/rules/` is imported. `CONFIG`
 * is `.testbudrc.json` built for this set, `loadConfig` the loader bound to it
 * (so every verb reads the same schema), and `INIT_POLICY` what `init` writes,
 * derived from the groups.
 */
const CONFIG = configFor(RULES, RULE_GROUPS);
const INIT_POLICY = initPolicyOf(RULES, RULE_GROUPS);
/** Every rule at its shipped default — what a missing `.testbudrc.json` loads as. */
const DEFAULT_CONFIG: Readonly<TestbudConfig> = configDefaults(CONFIG);

/**
 * The always-loaded rule, asked of the set by its detector rather than by
 * name: `lint`, `compile` and `init` read its severity and options, and the
 * baseline store keys its entries by its id.
 */
const ALWAYS_LOADED_RULE: RuleId = ((): RuleId => {
  const rule = RULES.find((r) => r.detector === checkAlwaysLoadedLimits.name);
  if (rule === undefined)
    throw new Error("no rule reports checkAlwaysLoadedLimits");
  return rule.id;
})();

/**
 * The rule that asks an instruction file for a spec, asked of the set by its
 * detector and surface rather than by name: the adoption list reads it apart
 * from its severity (`adoptionRules`).
 */
const INSTRUCTION_SPEC_RULE: RuleId = ((): RuleId => {
  const rule = RULES.find(
    (r) =>
      r.detector === "spec-presence (cli)" &&
      r.surface.some((surface: string) => surface === "instruction"),
  );
  if (rule === undefined)
    throw new Error("no rule asks an instruction file for a spec");
  return rule.id;
})();

/** The rule whose detector is `detector`, asked of the set rather than spelled. */
function ruleOfDetector(detector: string): RuleId {
  const rule = RULES.find((r) => r.detector === detector);
  if (rule === undefined) throw new Error(`no rule reports ${detector}`);
  return rule.id;
}

/** `testbud:enforce` / `testbud:file` / `testbud:cmd` marks in hand-written files. */
const MARK_RULE: RuleId = ruleOfDetector(verifyMarkdownModeRules.name);
/** `path.ext#symbol` references in instruction files. */
const SYMBOL_RULE: RuleId = ruleOfDetector(verifySymbolRefs.name);
/** `testbud:mcp server#tool` marks, checked against the live servers. */
const MCP_MARK_RULE: RuleId = ruleOfDetector(verifyMcpRefs.name);

/** Parse a rule id another module handed back as a string. */
function asRuleId(id: string): RuleId {
  const rule = RULES.find((r) => r.id === id);
  if (rule === undefined)
    throw new Error(`not a rule of the shipped set: ${id}`);
  return rule.id;
}

/** A recorded finding, its rule parsed into the shipped set's id type. */
function asLintFinding(f: PrintedFinding): LintFinding {
  return { ...f, rule: asRuleId(f.rule) };
}

/**
 * The repository's files under `root`, for the baseline store — the file
 * system I/O the context-creep module takes as a port.
 */
function repoFiles(root: string): BaselineFiles {
  return {
    read: (path) => {
      const abs = join(root, path);
      return existsSync(abs) ? readFileSync(abs, "utf-8") : undefined;
    },
    write: (path, text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    },
    remove: (path) => {
      rmSync(join(root, path), { force: true });
    },
    exists: (path) => existsSync(join(root, path)),
  };
}

/** The always-loaded rule's limit options, as `.testbudrc.json` sets them. */
function alwaysLoadedLimits(
  config: Readonly<TestbudConfig> | undefined,
): ContextCreepLimits {
  const value: unknown = config?.rules?.[ALWAYS_LOADED_RULE];
  const parsed = contextCreepOptions.safeParse(
    Array.isArray(value) ? value[1] : {},
  );
  const opts = parsed.success ? parsed.data : undefined;
  return {
    ...(opts?.limits === undefined ? {} : { limits: opts.limits }),
    ...(opts?.max === undefined ? {} : { max: opts.max }),
  };
}

/**
 * The rule that weighs files loaded after launch against the per-file cut,
 * found by its detector so this file never spells its id (`local/no-rule-ids`).
 */
const ON_DEMAND_RULE: RuleId = ((): RuleId => {
  const rule = RULES.find((r) => r.detector === checkOnDemandFiles.name);
  if (rule === undefined) throw new Error("no rule reports checkOnDemandFiles");
  return rule.id;
})();

/** The on-demand per-file cut override, as `.testbudrc.json` sets it. */
function onDemandLimit(
  config: Readonly<TestbudConfig> | undefined,
): number | undefined {
  const value: unknown = config?.rules?.[ON_DEMAND_RULE];
  const parsed = onDemandLimitOptions.safeParse(
    Array.isArray(value) ? value[1] : {},
  );
  return parsed.success ? parsed.data.limit : undefined;
}

/** The resolver over this set's ids. */
type RuleResolver = AnyRuleResolver<RuleId>;

/** `.testbudrc.json` for this rule set; see `core/validate.ts` `loadConfig`. */
function loadConfig(
  searchFrom?: string,
  opts?: Parameters<typeof loadConfigFor>[2],
): Readonly<TestbudConfig> {
  return loadConfigFor(CONFIG, searchFrom, opts);
}

import {
  COVERAGE_ARTIFACT_VERSION,
  executedScripts,
  mergeRuns,
  readCoverageArtifact,
  recordsFrom,
  runsFromResults,
  type CoverageRun,
  type CoverageTierName,
} from "./coverage-artifact.js";
import {
  checkIntegrity,
  tamperedMessage,
  ejectMarkdown,
  findIntegrityHeader,
  parseIntegrityHeader,
  REQUIRE_INSTRUCTIONS_SPEC_DISABLE,
  instructionSpecState,
} from "./core/integrity.js";
import { adoptInstructionFileRemedy } from "./core/instruction-remedies.js";
import {
  instructionKindOf,
  loaderOf,
  type InstructionKind,
  type KindContext,
} from "./core/instruction-kind.js";
import { adoptMarkdown, adoptSkill, adoptAgent } from "./core/adopt.js";
import {
  computeScriptCoverage,
  undocumentedRulesAdvice,
} from "./core/coverage.js";
import { findOrphanDocs, formatOrphanReport } from "./core/orphans.js";
import { findDocRefs, formatDocRefReport } from "./core/doc-refs.js";
import {
  checkDeprecatedKeyFiles,
  findDeprecatedKeyFiles,
  type DeprecatedKeyFilesFinding,
} from "./deprecated-key-files.js";
import {
  emitFatal,
  emitFinding,
  findingTotals,
  countsByKind,
  kindOfSeverity,
  markFor,
  recordFinding,
  summaryLine,
  withFindingLedger,
  type FatalResult,
  type FindingTotals,
  type PrintedFinding,
} from "./lint-findings.js";
import type { DocRefReport } from "./core/doc-refs.js";
import {
  loadHookProgram,
  loadProvider,
  hookStampPath,
  runHookProgramCommand,
} from "./hook-runtime.js";
import { createRequire } from "node:module";
// ES module: `require` does not exist; this one keeps the lazy, synchronous loads.
const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// The always-excluded floor (node_modules/dist/.git/.testbud) lives in
// src/exclude.ts, folded into every ExcludeSet — no walk carries a private copy.

// ---------------------------------------------------------------------------
// Spec loading
// ---------------------------------------------------------------------------

/**
 * Every `*.md.spec.ts` under cwd that `.testbudrc.json#exclude` does not drop.
 *
 * 🔴 `excludes` IS REQUIRED, NOT DEFAULTED (#192). This function hard-coded its
 * own ignore list for a year while the loaded config's `exclude` never reached
 * it — so a repo that excluded a directory of frozen, un-loadable fixtures got
 * "Compilation complete with errors" on every recompile hook. Eight call sites
 * each had the config in scope; none passed it. An optional parameter is how
 * that happens again; a required one makes the ninth call site a tsc error.
 */
function findSpecs(excludes: ExcludeSet, pattern?: string): string[] {
  const glob = pattern ?? "**/*.md.spec.ts";
  return globSync(glob, {
    // `dot: true` so specs that live in a sync tool's source slot (e.g.
    // `.ruler/AGENTS.md.spec.ts`, the redirect target) are discovered by
    // compile/lint/the recompile hook — not just root-level specs.
    dot: true,
    ignore: excludes.globIgnore,
    cwd: process.cwd(),
  });
}

/**
 * The `deprecated-key-files` detector's I/O: every instruction spec under
 * `root` (the glob `compile` uses), read from disk. Lint and audit both call
 * this, so the two cannot disagree. `node_modules` is never read — someone
 * else's spec is not this repository's to migrate.
 */
function specsUsingKeyFiles(
  root: string,
  ignore: ExcludeSet["globIgnore"],
): readonly DeprecatedKeyFilesFinding[] {
  return findDeprecatedKeyFiles({
    specPaths: globSync("**/*.md.spec.ts", {
      cwd: root,
      dot: true,
      nodir: true,
      posix: true,
      ignore: withIgnored(["**/node_modules/**"], ignore),
    }),
    read: (path) => readFileSync(join(root, path), "utf-8"),
  });
}

/** `audit --single` names ONE harness: more than one directory is a contradiction (exit 2). */
function refuseSingleOverMany(single: boolean, dirs: readonly string[]): void {
  if (!single || dirs.length <= 1) return;
  console.error(
    `--single audits ONE directory as one harness, but ${String(dirs.length)} were given. ` +
      `Drop --single for a leaderboard, or pass a single directory.`,
  );
  stopRun(EXIT.cannotRun);
}

/** `--compare` only modifies the md summary; on its own it would be silently ignored. */
function refuseCompareWithoutMd(args: readonly string[], md: boolean): void {
  if (md || parseCompareRequest(args).kind === "none") return;
  console.error(
    "--compare compares the --format=md summary with a base; pass --format=md with it.",
  );
  stopRun(EXIT.cannotRun);
}

/** `--format=` / `--json` / `--md` as two booleans, or exit 2 on a contradiction. */
function auditOutput(args: readonly string[]): {
  readonly json: boolean;
  readonly md: boolean;
} {
  const parsed = parseAuditFormat(args);
  const format = Result.match(parsed, {
    onSuccess: (f) => f,
    onFailure: (message) => {
      console.error(`✗ testbud audit: ${message}`);
      return stopRun(EXIT.cannotRun);
    },
  });
  return { json: format === "json", md: format === "md" };
}

/**
 * The tail of a person's `audit` (not `--json`, not `--md`): the share link,
 * then the last-audit stamp `lint --summary` reads.
 */
function finishHumanAudit(root: string, projectRoot: string): void {
  // A shareable deep-link for a public GitHub repo: the in-browser demo
  // re-runs the audit LIVE for whoever opens it, so a local result is
  // shareable with zero upload/backend (the "can't share from localhost"
  // gap). Offline + best-effort — read the audited repo's origin remote;
  // print nothing when it isn't a GitHub repo (self-hosted / no remote /
  // not a git tree). A suggestion only, never an auto-share, honest about
  // the public requirement (the non-evil sharing contract).
  const share = shareLinkForRemote(readOriginRemote(root) ?? "");
  if (share) {
    console.log(`\nShare this grade → ${share}`);
    console.log("  public repos — opens a live re-run for anyone, no upload");
  }
  // #475: a person auditing THIS project is what `lint --summary` asks about
  // at session start; an audit of another directory, or any audit in CI, does
  // not stamp — see `core/last-audit.ts`.
  if (root === projectRoot && !isCI) recordAuditRun(projectRoot);
}

/** A file's text, or `undefined` when it cannot be read (absent, a dir, …). */
function readTextOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
}

/** Stamp a finished audit for `lint --summary` (#475). Best-effort. */
function recordAuditRun(projectRoot: string): void {
  const dir = resolve(projectRoot, TESTBUD_DIR);
  try {
    mkdirSync(dir, { recursive: true });
    ensureLocalFilesIgnored(dir);
    writeFileSync(resolve(dir, LAST_AUDIT_FILE), lastAuditRecord(new Date()));
  } catch {
    /* advisory — an unwritable .testbud/ fails nothing */
  }
}

/** `audit --format=md` on one directory: the PR-comment section (#474). */
function printAuditSummary(
  report: AuditReport,
  args: readonly string[],
  root: string,
): void {
  console.log(renderAuditPrSummary(report, compareBase(args, root)).trimEnd());
}

/**
 * The `--compare` base: none asked, or the base's own audit, or why there is
 * none. The CLI decides and copies the base itself, so the GitHub Action
 * decides nothing: bare `--compare` picks it the way `test --changed` does.
 */
function compareBase(args: readonly string[], root: string): BaseAudit {
  const asked = parseCompareRequest(args);
  if (asked.kind === "none") return { kind: "none" };
  const decided =
    asked.kind === "ref"
      ? asked
      : ensureBase(root, decideBase(readBaseFacts(root, process.env)));
  if (decided.kind === "all")
    return { kind: "unavailable", why: decided.reason };
  const copy = copyBaseTree(root, decided.ref);
  if (copy.kind === "failed") return { kind: "unavailable", why: copy.why };
  try {
    return parseBaseAudit(auditCopy(copy.root, placeInRepo(root), ownBin()));
  } finally {
    cleanupTmpDir(copy.root);
  }
}

/**
 * The testbud bin beside this module. Not `process.argv[1]`: under `run(argv)` in
 * another program (a test runner) that is the host's entry, not testbud.
 */
function ownBin(): string {
  return resolve(import.meta.dirname, "cli.js");
}

/**
 * Why the last `loadSpec()` returned null.
 *
 * Kept as module state rather than a widened return type: `loadSpec` has six
 * call sites and only one of them reports to a human.
 */
let lastSpecLoadFailure: string | null = null;

/** Reason the most recent `loadSpec()` returned null, or null if it succeeded. */
export function specLoadFailureReason(): string | null {
  return lastSpecLoadFailure;
}

/**
 * How long one spec may take to evaluate before the host is killed.
 *
 * Overridable because 15s is a guess that fits the specs we have seen, not a
 * law; a repo with genuinely slow specs should be able to raise it rather than
 * discover the number by hitting it.
 */
const SPEC_DEADLINE_MS = Number(process.env.TESTBUD_SPEC_TIMEOUT_MS) || 15_000;

type HostReply =
  | { path: string; phase: "start" }
  | { path: string; ok: true; value: AnySpec }
  | { path: string; ok: false; error: string };

type Settle = (reply: HostReply | "timeout" | "died") => void;

type Host = {
  child: ChildProcessWithoutNullStreams;
  /**
   * Outstanding requests keyed BY PATH.
   *
   * 🔴 This was a single slot until a `--trace-warnings` run showed
   * `checkCoverageThresholds` calling `loadSpec` through `Array.map`, i.e.
   * concurrently. A single slot is overwritten by each new caller, so a reply
   * settles whichever request happened to be last — `loadSpec` could return
   * ANOTHER spec's value for the path it was asked about.
   *
   * ⚠️ **Honest scope of that claim.** The mispairing is wrong by construction,
   * but it is NOT observable today: the one concurrent caller aggregates and
   * never asks which spec it got. Measured — the same `testbud lint` run with a
   * last-wins dispatch produces byte-identical output. So this is a latent
   * defect closed before it had consequences, not a bug anyone hit; the visible
   * symptom was only the MaxListeners warning. I could not construct an
   * end-to-end test that fails without keying by path, and the test beside this
   * file says so rather than implying otherwise. The next concurrent caller
   * that DOES care about identity is the one this protects.
   */
  pending: Map<string, Settle>;
  /** Last spec the host said it had STARTED — the culprit when a deadline fires. */
  started: string | null;
  buffered: string;
};

let host: Host | null = null;

/** The compiled host entry, beside this file in `dist/`. */
function hostEntry(): string {
  return resolve(import.meta.dirname, "spec-host.mjs");
}

/**
 * This package's own root — `dist/`'s parent, since this file compiles to
 * `dist/cli.js`. Handed to the host so its resolve hook can serve the spec's
 * `testbud/spec` import from OUR install (see `src/self-resolve.mts`), which is
 * what lets a repo with no `node_modules/testbud` — a Python or Rust repo has
 * no `package.json` to install into at all — compile a spec.
 */
function selfRoot(): string {
  return resolve(import.meta.dirname, "..");
}

function startHost(): Host {
  const child = spawn(process.execPath, [hostEntry()], {
    cwd: process.cwd(),
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, TESTBUD_SELF_ROOT: selfRoot() },
  });
  const h: Host = { child, pending: new Map(), started: null, buffered: "" };

  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (chunk: string) => {
    h.buffered += chunk;
    let nl: number;
    while ((nl = h.buffered.indexOf("\n")) >= 0) {
      const line = h.buffered.slice(0, nl).trim();
      h.buffered = h.buffered.slice(nl + 1);
      if (!line) continue;
      let reply: HostReply;
      try {
        reply = JSON.parse(line) as HostReply;
      } catch {
        continue; // not ours; a spec writing to stdout cannot corrupt the stream
      }
      if ("phase" in reply) {
        h.started = reply.path;
        continue;
      }
      const done = h.pending.get(reply.path);
      h.pending.delete(reply.path);
      done?.(reply);
    }
  });

  // Anything the child says on stderr is the spec's own noise; keep it out of
  // our stdout so `--json` consumers are not corrupted, but do not lose it.
  child.stderr.setEncoding("utf-8");
  child.stderr.on("data", (chunk: string) => process.stderr.write(chunk));

  // 🔴 Unreferenced, or the CLI never exits. A piped child and its three
  // streams each hold the event loop open, so `compile` finished its work and
  // then hung forever waiting on a host that had nothing left to say. The
  // in-flight deadline timer keeps the loop alive while a request is pending,
  // which is exactly as long as we need it.
  // ONE exit listener per host, not one per request: with concurrent callers the
  // per-request version added a listener each time and Node warned at eleven.
  // It fails every outstanding request, because a dead host answers none of them.
  child.once("exit", () => {
    const waiting = [...h.pending.values()];
    h.pending.clear();
    for (const settle of waiting) settle("died");
  });

  // The stdio types are Readable/Writable, which do not declare `unref` — the
  // objects are pipes and do have it. Optional-called so this stays correct if
  // a platform ever hands back a stream that genuinely lacks it.
  const unref = (s: unknown) => (s as { unref?: () => void })?.unref?.();
  child.unref();
  unref(child.stdin);
  unref(child.stdout);
  unref(child.stderr);

  return h;
}

/**
 * Kill the host and forget it; the next request starts a fresh one.
 *
 * Outstanding requests are failed rather than dropped: a killed host will never
 * answer them, and a promise nobody settles is a hang wearing a different hat.
 */
function dropHost(): void {
  if (!host) return;
  const dying = host;
  host = null;
  const waiting = [...dying.pending.values()];
  dying.pending.clear();
  dying.child.kill("SIGKILL");
  for (const settle of waiting) settle("died");
}

process.on("exit", dropHost);

/**
 * Load one spec in the spec host.
 *
 * 🔴 **Why a child process rather than `import()` here.** A module evaluation
 * cannot be cancelled once started — `Promise.race` hands control back but the
 * evaluation keeps running and holds the event loop — so an in-process loader
 * gives a stalled spec an unbounded hang in `compile`, `test` and `audit`. It
 * also cannot tell whether a failed spec already ran (Node reports
 * `ERR_MODULE_NOT_FOUND` and `SyntaxError` both before and during evaluation),
 * which is what made the previous two-loader arrangement unfixable rather than
 * merely buggy: it had to guess whether re-running was safe.
 *
 * The host is spawned with `process.execPath` — never `npx` — so nothing is
 * fetched and nothing needs installing.
 */
async function loadSpec(specPath: string): Promise<AnySpec | null> {
  const fullPath = resolve(process.cwd(), specPath);
  lastSpecLoadFailure = null;

  if (!existsSync(fullPath)) {
    lastSpecLoadFailure = `no such file: ${specPath}`;
    return null;
  }

  host ??= startHost();
  const h = host;

  const reply = await new Promise<HostReply | "timeout" | "died">((done) => {
    let settled = false;
    const finish: Settle = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      h.pending.delete(fullPath);
      done(r);
    };
    // TODO(#744): the deadline starts at write, but the host serialises loads.
    const timer = setTimeout(() => {
      finish("timeout");
    }, SPEC_DEADLINE_MS);
    h.pending.set(fullPath, finish);
    h.child.stdin.write(JSON.stringify({ path: fullPath }) + "\n");
  });

  if (reply === "timeout") {
    // The host's last `start` names the spec that stalled. Without it a hang
    // produced N identical failures and no culprit.
    const culprit = h.started ?? fullPath;
    dropHost();
    lastSpecLoadFailure =
      `evaluating ${relative(process.cwd(), culprit)} exceeded ` +
      `${SPEC_DEADLINE_MS}ms and was killed. Set TESTBUD_SPEC_TIMEOUT_MS to ` +
      `raise the limit, or look for a top-level await that never settles.`;
    return null;
  }
  if (reply === "died") {
    dropHost();
    lastSpecLoadFailure = "the spec host exited unexpectedly.";
    return null;
  }
  if (!("ok" in reply) || !reply.ok) {
    lastSpecLoadFailure = `the spec did not load. ${
      "error" in reply ? reply.error : "no reason given"
    }`;
    return null;
  }
  return reply.value;
}

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

function printErrors(specFile: string, errors: CompileError[]): void {
  for (const err of errors) {
    const pathInfo = err.path ? ` (${err.path})` : "";
    console.log(`  [${err.type}] ${err.message}${pathInfo}`);
    console.log(`::error file=${specFile}::${err.message}`);
  }
}

/**
 * The rule count line, split by what compile VERIFIED (#351): "linter-verified"
 * counts only references rendered "**Enforced by:**"; every other `enforce()` was
 * rendered "**Claimed (unverified):**" and gets one line saying why and what
 * turns it into "Enforced by". Never changes the exit code.
 */
function printRuleSummary(
  specFile: string,
  ruleCount: number,
  verdicts: readonly EnforceVerdictEntry[],
): void {
  const unverified = verdicts.flatMap((v) =>
    v.verdict.kind === "unverified"
      ? [{ ref: v.ref, reason: v.verdict.reason }]
      : [],
  );
  const verified = verdicts.length - unverified.length;
  const claimed =
    unverified.length > 0
      ? `, ${String(unverified.length)} claimed unverified`
      : "";
  console.log(
    `  ${String(ruleCount)} rules (${String(verified)} linter-verified${claimed})`,
  );
  unverified.forEach((u) => {
    const advice = unverifiedAdvice(u.ref, u.reason);
    console.log(`  ⚠ Claimed (unverified) — ${advice}`);
    console.log(`::warning file=${specFile}::${advice}`);
  });
}

/** Non-blocking advisories — printed, but never fail the compile. */
function printWarnings(specFile: string, warnings: CompileError[]): void {
  for (const w of warnings) {
    const pathInfo = w.path ? ` (${w.path})` : "";
    console.log(`  ⚠ [${w.type}] ${w.message}${pathInfo}`);
    console.log(`::warning file=${specFile}::${w.message}`);
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Compile a generator-skill spec from source → SKILL.md. Returns validity. */
function compileGeneratorSkillToFile(
  root: string,
  specPath: string,
  source: string,
): boolean {
  const outputPath = specPath.replace(/\.spec\.ts$/, "");
  const { artifact, errors } = compileGeneratorSkill(source, {
    basePath: root,
    specFile: specPath,
  });
  // Written only when the compile is clean: `artifact` is null otherwise, and
  // `writeArtifact` takes nothing else.
  if (artifact) writeArtifact(outputPath, artifact);
  if (errors.length === 0) {
    console.log(
      `\n✓ ${specPath} → ${outputPath} (generator skill${artifact ? `, ${formatArtifactSize(artifact)}` : ""})`,
    );
    return true;
  }
  console.log(`\n✗ ${specPath} — ${String(errors.length)} error(s)`);
  for (const e of errors) console.log(`  ${e.type}: ${e.message}`);
  return false;
}

/** Compile a InstructionFileSpec → its primary + any additional targets. */
async function compileInstructionFileToFile(
  root: string,
  spec: InstructionFileSpec,
  specPath: string,
  config: TestbudConfig,
  dialect: HarnessDialect,
): Promise<boolean> {
  const basePath = root;
  const { markdown, errors, warnings, enforceVerdicts, outputs } =
    await compileInstructionFile(spec, {
      basePath,
      specFile: specPath,
      dialect,
      maxRules: config.maxRules,
      maxTokens: config.maxTokens,
      maxSectionLines: config.maxSectionLines,
      catalogOnly: config.catalogOnly,
      linters: config.linters,
      ...compileBudgetOptions(config, specPath.replace(/\.spec\.ts$/, "")),
    });
  const primaryOutput = specPath.replace(/\.spec\.ts$/, "");
  // Budget findings print BEFORE the pass/fail line and never change the exit
  // code. A number nobody prints cannot be acted on — the same reason the
  // compiled size is printed at all — and an instruction file grows one
  // unremarkable entry at a time, so the warning has to arrive at the moment
  // the entry is added rather than at some later audit.
  if (warnings.length > 0) {
    console.log(
      `\nℹ ${specPath} — ${String(warnings.length)} budget warning(s)`,
    );
    for (const w of warnings) console.log(`  ${w.message}`);
  }
  if (errors.length > 0) {
    console.log(`\n✗ ${specPath} — ${String(errors.length)} error(s)`);
    printErrors(specPath, errors);
    // 🔴 NOTHING IS WRITTEN ON A FAILED COMPILE (#173).
    //
    // It used to write the artifact anyway, and the result was the exact
    // false-confidence object this tool exists to prevent: a `CLAUDE.md`
    // carrying refs already KNOWN to be dead, stamped with a VALID integrity
    // hash. `lint` then verified the hash, found it intact, and exited 0 — so
    // the command the README calls "the CI gate … broken refs" went green over
    // breakage `compile` had printed minutes earlier. Compile locally, get
    // distracted, commit: CI never mentions it again.
    //
    // Not writing leaves the LAST GOOD artifact in place, which is strictly
    // better than replacing it with a broken one: the error is on screen, the
    // exit code is 1, and no green hash is minted over a known-bad file.
    console.log(
      `  → ${primaryOutput} was NOT written; the previous version is left in place.`,
    );
    return false;
  }
  // Each target as compile rendered it for its own path: a secondary in
  // another directory has its own links, so it is never a re-headed copy.
  for (const o of outputs) writeFileSync(resolve(basePath, o.path), o.markdown);
  console.log(
    `\n✓ ${specPath} → ${outputs.map((o) => o.path).join(", ")} (${formatArtifactSize(markdown)})`,
  );
  printRuleSummary(specPath, Object.keys(spec.rules).length, enforceVerdicts);
  return true;
}

/**
 * Branch 3 of the mirror story (research/multi-harness-compile.md): when a repo
 * declares ≥2 harnesses and nothing else fans out the instruction file, write a
 * byte-identical copy to each other harness's instruction file (e.g. CLAUDE.md →
 * AGENTS.md). A copy — not a symlink — because it works everywhere and carries
 * the source's embedded integrity hash by construction, so a hand-edit of the
 * mirror trips the existing `integrity` check. Never fights a sync tool or
 * clobbers a target that owns its own spec.
 */
function writeInstructionMirrors(
  primaryOutput: string,
  harnesses: readonly string[],
): void {
  if (harnesses.length < 2) return;
  const cwd = process.cwd();
  // A sync tool (Ruler/rulesync) owns fan-out — don't fight it.
  if (detectSyncTools(cwd).length > 0) return;
  const primaryName = basename(primaryOutput);
  const primaryAbs = resolve(cwd, primaryOutput);
  if (!existsSync(primaryAbs)) return;
  const content = readFileSync(primaryAbs, "utf-8");
  for (const name of harnesses) {
    const adapter = getAdapter(name);
    if (!adapter) continue;
    const target = adapter.layout.instructionFile;
    if (target === primaryName) continue; // the file we just compiled
    // Never clobber a target that has its own spec (a genuinely separate file).
    if (existsSync(resolve(cwd, `${target}.spec.ts`))) continue;
    const targetAbs = resolve(cwd, target);
    if (existsSync(targetAbs) && readFileSync(targetAbs, "utf-8") === content) {
      continue; // already byte-identical
    }
    writeFileSync(targetAbs, content);
    console.log(`  ↳ mirrored ${primaryName} → ${target} (byte-identical)`);
  }
}

/**
 * The size of a compiled artifact, printed beside every `✓` on STDOUT.
 *
 * WHY STDOUT: every human line `compile` emits already goes there (the `✓`
 * lines, `Compilation complete`), and stderr in this CLI is the ERROR channel.
 * An informational number in the error stream reads as a problem in CI logs and
 * is killed by `2>/dev/null`. This is part of the operation's RESULT, like the
 * output path beside it — not a diagnostic about a failure.
 *
 * WHY BYTES AND CHARS, AND WHY THE TOKEN COUNT IS ONLY AN ESTIMATE. These are
 * the units the HARNESSES themselves measure, and both are exact:
 *
 *   - Claude Code warns per FILE CHARS (`/doctor`: "Large file will impact
 *     performance"), and skips a file past a hard size;
 *   - Codex caps AGENTS.md by BYTES (`project_doc_max_bytes`) and TRUNCATES —
 *     instructions past that byte simply do not exist for the model.
 *
 * Neither gates on tokens, so a real tokenizer would buy precision in a unit
 * nothing decides on. It is also not available: Anthropic publishes no local
 * tokenizer for current Claude models (the supported count is a NETWORK call
 * with an API key, which a zero-config offline compile must not need), while
 * OpenAI's is local — so tokenizing would make us precise for one harness and
 * blind for the other, and the two numbers would stop being comparable.
 *
 * `estimateTokens` is `length / 4`, calibrated for ASCII English; it undercounts
 * Cyrillic and CJK substantially. It is labelled `est.` for that reason and must
 * never become the number a rule gates on — see the context-creep rule.
 */
function formatArtifactSize(markdown: string): string {
  const chars = markdown.length;
  const bytes = Buffer.byteLength(markdown, "utf8");
  const group = (n: number): string =>
    String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const kTokens = Math.round(estimateTokens(markdown) / 100) / 10;
  const size =
    bytes === chars
      ? `${group(chars)} chars`
      : `${group(chars)} chars / ${group(bytes)} bytes`;
  return `${size} · ~${String(kTokens)}k tokens est.`;
}

/**
 * `path` relative to the repo root with `/` separators — ONE spelling however
 * the CLI was called (`x`, `./x`, an absolute path), so the spec path a fence
 * stamps is the one the next compile and `lint` compare against.
 */
function repoPath(root: string, path: string): string {
  return relative(root, resolve(root, path)).split(pathSep).join("/");
}

/**
 * The fence context for the SKILL.md a spec compiles to: what is on disk, read
 * here at the root so `compile` and `lint` hand the compiler the same agents.
 * `specFile` is already {@link repoPath}-normalised.
 */
function skillFenceFor(
  root: string,
  skillFile: string,
  specFile: string,
): SkillFenceContext {
  return fenceContext({
    harnesses: ADAPTERS,
    skillPath: repoPath(root, skillFile),
    specFile,
    agentsOnDisk: readFenceAgents(fenceAgentGlobs(ADAPTERS), root),
  });
}

/**
 * A forked skill read back through the harness's fence port, against every
 * agent file the port's globs find under `root`. `undefined` for a harness with
 * no fence, so its skills are graded as before.
 */
function forkReader(
  adapter: Pick<HarnessAdapter, "skillFence">,
  root: string,
): ((skill: SkillFileOnDisk) => ForkReading) | undefined {
  const port = adapter.skillFence;
  const read = port?.readFork;
  if (port === undefined || read === undefined) return undefined;
  const agents = readFenceAgents(port.agentGlobs, root);
  return (skill) => read(skill, agents);
}

/**
 * Write a compiled skill and, when it has one, its fence agent — the agent
 * FIRST: a SKILL.md naming an agent not yet on disk runs with every tool, so
 * the skill is never the half that lands alone. Both artifacts are null unless
 * the whole compile is clean (`writeArtifact` takes nothing else).
 */
function writeSkillPair(
  root: string,
  outputPath: string,
  { artifact, companion }: Readonly<CompileSkillResult>,
): void {
  if (companion?.artifact) {
    const abs = resolve(root, companion.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, companion.artifact);
    console.log(`  fence agent → ${companion.path}`);
  }
  if (artifact) writeArtifact(outputPath, artifact);
}

/** Compile a declarative SkillSpec → SKILL.md. */
async function compileSkillToFile(
  spec: SkillSpec,
  specPath: string,
  dialect: HarnessDialect,
  excludes: ExcludeSet,
  requirePurity: boolean,
): Promise<boolean> {
  const outputPath = specPath.replace(/\.spec\.ts$/, "");
  const specFile = repoPath(excludes.root, specPath);
  const result = await compileSkill(spec, {
    basePath: excludes.root,
    specFile,
    // The SKILL.md frontmatter profile comes from the resolved harness — a Codex
    // repo gets a minimal (name + description) SKILL.md; CC gets the full set.
    dialect,
    fence: skillFenceFor(excludes.root, outputPath, specFile),
    requirePurity,
    trifecta: TRIFECTA_DETECTORS,
  });
  writeSkillPair(excludes.root, outputPath, result);
  return reportSkillCompile(specPath, outputPath, result);
}

/** Print one skill compile's outcome; true when it was clean. */
function reportSkillCompile(
  specPath: string,
  outputPath: string,
  { artifact, errors, warnings }: Readonly<CompileSkillResult>,
): boolean {
  if (errors.length === 0) {
    console.log(
      `\n✓ ${specPath} → ${outputPath}${artifact ? ` (${formatArtifactSize(artifact)})` : ""}`,
    );
    printWarnings(specPath, warnings);
    return true;
  }
  console.log(`\n✗ ${specPath} — ${String(errors.length)} error(s)`);
  printErrors(specPath, errors);
  printWarnings(specPath, warnings);
  return false;
}

/** Compile a subagent spec → agents/<name>.md (with its result-contract section). */
async function compileAgentToFile(
  root: string,
  spec: AgentSpec,
  specPath: string,
  config: Readonly<TestbudConfig>,
  dialect: HarnessDialect,
  requirePurity: boolean,
): Promise<boolean> {
  const outputPath = specPath.replace(/\.spec\.ts$/, "");
  // The same verify options an instruction file gets (`compileInstructionFileToFile`).
  const { artifact, errors, warnings } = await compileAgent(spec, {
    basePath: root,
    specFile: specPath,
    dialect,
    requirePurity,
    trifecta: TRIFECTA_DETECTORS,
    catalogOnly: config.catalogOnly,
    linters: config.linters,
  });
  // Written only when the compile is clean: `artifact` is null otherwise, and
  // `writeArtifact` takes nothing else.
  if (artifact) writeArtifact(outputPath, artifact);
  if (errors.length === 0) {
    console.log(
      `\n✓ ${specPath} → ${outputPath}${artifact ? ` (${formatArtifactSize(artifact)})` : ""}`,
    );
    printWarnings(specPath, warnings);
    return true;
  }
  console.log(`\n✗ ${specPath} — ${String(errors.length)} error(s)`);
  printErrors(specPath, errors);
  printWarnings(specPath, warnings);
  return false;
}

/**
 * Compile a railway spec → the orchestrator command markdown. `knownAgents` is
 * the set of compiled agent names in the project, so every `delegate()` target
 * is resolved at compile time (an unknown target is a stale-ref error).
 */
function compileRailwayToFile(
  spec: Railway,
  specPath: string,
  knownAgents: readonly string[],
): boolean {
  const outputPath = specPath.replace(/\.spec\.ts$/, "");
  const { artifact, errors } = compileRailway(spec, {
    specFile: specPath,
    knownAgents,
  });
  // Written only when the compile is clean: `artifact` is null otherwise, and
  // `writeArtifact` takes nothing else.
  if (artifact) writeArtifact(outputPath, artifact);
  if (errors.length === 0) {
    console.log(
      `\n✓ ${specPath} → ${outputPath}${artifact ? ` (${formatArtifactSize(artifact)})` : ""}`,
    );
    return true;
  }
  console.log(`\n✗ ${specPath} — ${String(errors.length)} error(s)`);
  printErrors(specPath, errors);
  return false;
}

/** Names of every compiled agent spec in the project — resolves delegate() targets. */
async function collectAgentNames(excludes: ExcludeSet): Promise<string[]> {
  const names: string[] = [];
  for (const p of findSpecs(excludes)) {
    const s = await loadSpec(p);
    // TODO(#744): a spec that failed to load is skipped silently.
    if (s && s._specType === "agent") names.push(s.name);
  }
  return names;
}

/** What compiling one spec needs besides the spec itself. */
interface CompileRun {
  readonly root: string;
  readonly specPath: string;
  readonly config: TestbudConfig;
  readonly dialect: HarnessDialect;
  readonly excludes: ExcludeSet;
  readonly harnessFlag: string | undefined;
  readonly declaredHarnesses: readonly string[];
  readonly adapterName: string;
  /**
   * The surfaces the resolved harness reads. A skill or agent spec compiled to
   * a surface it reads must declare `purity`; Codex reads no agent files.
   */
  readonly surfaces: SurfaceDirs;
  /** Every agent defined in the project, resolved once on first use. */
  readonly knownAgents: () => Promise<readonly string[]>;
}

/**
 * One compiler per spec kind. Mapped over `SpecKinds`, so a kind added there
 * without a row here is a tsc error: compile cannot skip a kind silently, which
 * the if/else chain this replaced did for `pipeline`.
 */
const COMPILE_TO_FILE: {
  readonly [K in SpecKind]: (
    spec: SpecKinds[K],
    run: CompileRun,
  ) => Promise<boolean>;
} = {
  claude: compileInstructionFileRun,
  skill: compileSkillRun,
  agent: (spec, run) =>
    compileAgentToFile(
      run.root,
      spec,
      run.specPath,
      run.config,
      run.dialect,
      run.surfaces.agent !== undefined,
    ),
  railway: async (spec, run) =>
    compileRailwayToFile(spec, run.specPath, await run.knownAgents()),
  // A typed pipeline compiles through the railway it carries
  // (docs/railway-subagents.md: "for that compile step").
  pipeline: async (spec, run) =>
    compileRailwayToFile(spec.railway, run.specPath, await run.knownAgents()),
};

/** True when `kind` names a spec compile writes (the host's value is not typed). */
function isSpecKind(kind: unknown): kind is SpecKind {
  return typeof kind === "string" && Object.hasOwn(COMPILE_TO_FILE, kind);
}

function compileSpecToFile<K extends SpecKind>(
  kind: K,
  spec: SpecKinds[K],
  run: CompileRun,
): Promise<boolean> {
  return COMPILE_TO_FILE[kind](spec, run);
}

async function compileInstructionFileRun(
  spec: InstructionFileSpec,
  run: CompileRun,
): Promise<boolean> {
  // Spec-target disambiguation: a CLAUDE.md.spec.ts is a claude-code file, an
  // AGENTS.md.spec.ts a codex one — the strongest dialect signal for THIS
  // spec. The flag still overrides; absent one, the spec's own target wins
  // over config/detect. (Skill/agent targets don't name a harness, so they
  // keep the run-level dialect.)
  const targetFile = basename(run.specPath).replace(/\.spec\.ts$/, "");
  const specDialect =
    run.harnessFlag === undefined
      ? (adapterForInstructionFile(targetFile)?.dialect ?? run.dialect)
      : run.dialect;
  const ok = await compileInstructionFileToFile(
    run.root,
    spec,
    run.specPath,
    run.config,
    specDialect,
  );
  if (ok)
    writeInstructionMirrors(
      run.specPath.replace(/\.spec\.ts$/, ""),
      run.declaredHarnesses,
    );
  return ok;
}

async function compileSkillRun(
  spec: SkillSpec,
  run: CompileRun,
): Promise<boolean> {
  // Cross-harness verify: flag CC-only frontmatter a declared minimal-profile
  // harness (Codex/OpenCode) would silently drop.
  const forHarnesses =
    run.declaredHarnesses.length > 0
      ? run.declaredHarnesses
      : [run.adapterName];
  for (const w of skillFrontmatterDropWarnings(spec, forHarnesses)) {
    console.log(`⚠ ${w}`);
  }
  return compileSkillToFile(
    spec,
    run.specPath,
    run.dialect,
    run.excludes,
    run.surfaces.skill !== undefined,
  );
}

/**
 * The run-level adapter `compile` uses, saying so when several apply.
 * `compile` never refuses for want of a harness: an instruction spec's own
 * filename names its harness, and for anything else the first candidate (the
 * reader of the shared file, else the registry's first) gives the run-level
 * dialect — the answer this run gave before #1025. What compile writes is a
 * markdown file, not a harness's config.
 */
function compileAdapter(selection: HarnessSelection): HarnessAdapter {
  if (selection.kind === "several") console.log(`⚠ ${selection.notice}`);
  return isNeedsChoice(selection) ? selection.candidates[0] : selection.adapter;
}

async function compile(
  specPaths: string[],
  config: TestbudConfig,
  excludes: ExcludeSet,
  opts: { harnessFlag?: string } = {},
): Promise<boolean> {
  const root = excludes.root;
  let allValid = true;
  // Parse the declared harness set ONCE (alias-normalized) and feed both the
  // dialect pick and the mirror from it — no re-parsing, no cwd-sniffing in the
  // helpers. A loud notice (never a silent guess) on a multi-harness or
  // ambiguous-detection pick.
  const declaredHarnesses = declaredHarnessNames(config.harnesses);
  const selection = resolveHarnessSelection({
    root,
    flag: opts.harnessFlag,
    configHarness: declaredHarnesses,
  });
  const runAdapter = compileAdapter(selection);
  const dialect = runAdapter.dialect;
  // Resolved lazily on the first railway spec — every delegate() target is
  // checked against the agents defined anywhere in the project.
  let knownAgents: string[] | null = null;
  for (const specPath of specPaths) {
    // Generator skills can't be executed to markdown — compile from source.
    const source = readFileSync(resolve(root, specPath), "utf-8");
    if (/\bgenSkill\s*\(/.test(source)) {
      if (!compileGeneratorSkillToFile(root, specPath, source))
        allValid = false;
      continue;
    }
    const spec = await loadSpec(specPath);
    if (!spec) {
      console.log(`\n✗ ${specPath} — failed to load`);
      console.log(`  ${specLoadFailureReason() ?? "reason unavailable"}`);
      allValid = false;
      continue;
    }
    if (!isSpecKind(spec._specType)) {
      console.log(
        `\n✗ ${specPath} — its default export is not a spec testbud compiles (_specType: ${String(spec._specType)})`,
      );
      allValid = false;
      continue;
    }
    const run: CompileRun = {
      root,
      specPath,
      config,
      dialect,
      excludes,
      harnessFlag: opts.harnessFlag,
      declaredHarnesses,
      adapterName: runAdapter.name,
      surfaces: runAdapter.layout.surfaces,
      knownAgents: async () =>
        (knownAgents ??= await collectAgentNames(excludes)),
    };
    if (!(await compileSpecToFile(spec._specType, spec, run))) allValid = false;
  }
  return allValid;
}

/** True when running inside a GitHub Actions workflow. */
function isGitHubActions(): boolean {
  return process.env.GITHUB_ACTIONS === "true";
}

/**
 * A GitHub Actions annotation level. `notice` is for a finding that is reported
 * but never gates (a `repo-root-only` skill resource, #382): GitHub shows it on
 * the PR without reading it as a warning.
 */
type AnnotationLevel = "error" | "warning" | "notice";

/**
 * One bundle's always-loaded weight and always-loaded context, measured by the one
 * route `scan` reports and `lint`'s ratchet gates — so `lint` and `compile`
 * cannot arrive at a different number from the audit.
 */
function measuredBundle(
  at: string,
  abs: string,
  harness: Parameters<typeof measureAlwaysLoaded>[1],
): MeasuredBundle {
  const m = measureAlwaysLoaded(diskView(abs), harness);
  return m.instructionWeight === null
    ? [at, null]
    : [at, m.instructionWeight, m.alwaysLoaded];
}

/**
 * Emit a GitHub Actions annotation for the inline PR experience.
 * No-op outside GitHub Actions.
 *
 * `file` is a {@link RepoPath}, not a `string`, and that is the #281 fix made
 * structural: GitHub resolves `file=` against the checked-out repository, so a
 * path relative to a nested bundle (`skills/x/SKILL.md` for
 * `plugins/p/skills/x/SKILL.md`) or an absolute machine path lands on a missing
 * file — or, worse, on the ROOT bundle's file of the same name. Such a path no
 * longer compiles here; it has to go through `core/frame.ts` first.
 */
function ghAnnotate(
  level: AnnotationLevel,
  message: string,
  file?: RepoPath,
  line?: number,
): void {
  if (!isGitHubActions()) return;
  const locParts: string[] = [];
  if (file) locParts.push(`file=${file}`);
  if (line !== undefined) locParts.push(`line=${String(line)}`);
  const loc = locParts.length > 0 ? " " + locParts.join(",") : "";
  console.log(`::${level}${loc}::${message}`);
}

/**
 * The explicit paths `lint` was handed, before any rule runs: a path that does
 * not exist is FATAL (a typo'd `testbud lint typo.md` must not exit clean, and
 * no rule level can make it), and the hand-written files are counted once.
 * Integrity itself is `checkIntegrityForFiles`.
 */
function checkPaths(
  root: string,
  frame: Frame,
  filePaths: readonly string[],
  silent = false,
): number {
  const missing = filePaths.filter((f) => !existsSync(resolve(root, f)));
  missing.forEach((filePath) => {
    emitFatal(`${filePath} — file not found`, { silent, prefix: "\n" });
    if (!silent)
      ghAnnotate(
        "error",
        `File not found: ${filePath}`,
        frame.repo(resolve(root, filePath)),
      );
  });
  // Nothing to verify in a hand-written file — counted, and said once
  // (#767: one line per file was 67 lines of nothing on a monorepo).
  const handWritten = filePaths.filter(
    (f) =>
      !missing.includes(f) &&
      checkIntegrity(readFileSync(resolve(root, f), "utf-8")).kind ===
        "unstamped",
  ).length;
  if (handWritten > 0 && !silent)
    console.log(
      `\nℹ ${String(handWritten)} hand-written instruction file(s): no testbud hash, nothing to verify ` +
        "(`testbud init --target=<file>` compiles one from a spec)",
    );
  return missing.length;
}

/** The ONE set a redirect's obligation can move to (#765): every file plain
 * `lint` walks under `root` with the spec rule on, whatever this invocation
 * named. `lint`, `init` and `audit` all ask it, so a pointer is a redirect to
 * all of them or to none; core narrows it to instruction file names. */
function obligationCarriers(
  root: string,
  excludes: ExcludeSet,
  ruleOn: (path: string) => boolean,
): ReadonlySet<string> {
  const toRoot = (p: string): string =>
    relative(root, resolve(process.cwd(), p));
  return new Set(
    findInstructionFiles([root], excludes).map(toRoot).filter(ruleOn),
  );
}

/** What each walked instruction file is, for `require-instructions-spec`.
 * Paths are keyed repo-relative to `root`. */
function lintKindResolver(
  root: string,
  config: Readonly<TestbudConfig>,
  ruleOn: (path: string) => boolean,
): (path: string, content: string) => InstructionKind {
  const rel = (p: string): string => relative(root, resolve(root, p));
  const carriers = obligationCarriers(
    root,
    excludeSet(root, config.exclude),
    ruleOn,
  );
  const kindOf = instructionKindResolver(
    root,
    declaredHarnessNames(config.harnesses),
    (p) => carriers.has(p),
  );
  return (path, content) => kindOf(rel(path), content);
}

/** Validate each file's spec presence; returns the number of error lines printed. */
function validateSpecs(
  root: string,
  filePaths: string[],
  { config, silent }: Readonly<{ config: TestbudConfig; silent: boolean }>,
): number {
  const rulesConfig = config.rules;
  const rules = ruleResolver(config.rules, config.overrides);
  const specRuleAt = (path: string) =>
    rules.severityAt("require-instructions-spec", path);
  const kindOf = lintKindResolver(root, config, (p) => specRuleAt(p) !== false);
  let errors = 0;
  for (const filePath of filePaths) {
    const fullPath = resolve(root, filePath);
    let content: string;
    try {
      content = readFileSync(fullPath, "utf-8");
    } catch {
      continue;
    }
    // Multi-target: if file has a "compiled from" hash, it has a spec
    // even if it's not named <file>.spec.ts (e.g., AGENTS.md from CLAUDE.md.spec.ts)
    const hashMatch = content.match(
      /<!-- testbud:sha256:[a-f0-9]+ compiled from (.+) -->/,
    );
    if (hashMatch) {
      // Verify the referenced spec still exists
      const specRef = resolve(root, hashMatch[1]);
      if (!existsSync(specRef)) {
        emitFinding(
          {
            rule: INSTRUCTION_SPEC_RULE,
            kind: "error",
            message: `[${INSTRUCTION_SPEC_RULE}] ${filePath} references "${hashMatch[1]}" but that spec no longer exists.`,
          },
          { silent },
        );
        errors++;
      }
      continue;
    }

    // The path as discovered (cwd-relative), not `fullPath`: the finding prints
    // it, and its `exclude` snippet must be a root-relative glob.
    const result = validate(content, {
      filePath,
      instructionKind: kindOf(filePath, content),
      // The two spec-presence rules resolved at THIS file (`overrides`), the
      // rest as configured — validate reads only these two per file.
      rules: {
        ...rulesConfig,
        "require-instructions-spec": specRuleAt(filePath),
        "require-skill-spec": rules.severityAt("require-skill-spec", filePath),
      },
    });
    for (const err of result.errors) {
      emitFinding(
        {
          rule: asRuleId(err.rule),
          kind: "error",
          message: `[${err.rule}] ${err.message}`,
        },
        { silent },
      );
      errors++;
    }
    for (const warn of result.warnings) {
      emitFinding(
        {
          rule: asRuleId(warn.rule),
          kind: "warning",
          message: `[${warn.rule}] ${warn.message}`,
        },
        { silent },
      );
    }
  }
  return errors;
}

interface CombinedCheckResult {
  valid: boolean;
  missingFiles: number;
  validationErrors: number;
}

function check(
  root: string,
  frame: Frame,
  filePaths: string[],
  silent = false,
  // The run's config when the caller has it — so a `--preset=` the run was
  // given reaches the spec checks too, rather than a second read of the file.
  config?: Readonly<TestbudConfig>,
): CombinedCheckResult {
  const missingFiles = checkPaths(root, frame, filePaths, silent);
  const vConfig = config ?? loadConfig(root);
  const specErrors = validateSpecs(root, filePaths, {
    config: vConfig,
    silent,
  });
  return {
    valid: missingFiles === 0 && specErrors === 0,
    missingFiles,
    // One per error line printed (#767: it was collapsed to 1, so twelve `✗`
    // lines summed as one error).
    validationErrors: specErrors,
  };
}

interface DuplicateResult {
  valid: boolean;
  pairCount: number;
  /** Pairs in specs where `duplicate-rules` resolves to "error". */
  errorPairs: number;
}

/**
 * Find near-duplicate rules within each spec using NCD similarity.
 * Catches spec bloat — rules that likely say the same thing in different words.
 * Uses information-theoretic distance (gzip-based) — no LLM, fully deterministic.
 */
async function findDuplicateRules(
  excludes: ExcludeSet,
  threshold: number = 0.3,
  silent = false,
  scopeFiles?: string[],
  severityAt: (specPath: string) => RuleSeverity = () => "warn",
  /** The rule's id, shown on each pair's finding line. */
  rule = "",
): Promise<DuplicateResult> {
  const root = excludes.root;
  const log = (msg: string): void => {
    if (!silent) console.log(msg);
  };
  const allSpecs = findSpecs(excludes);
  // If lint was invoked with explicit file arguments, only scan the specs
  // for those files — otherwise an unrelated duplicate elsewhere in the
  // repo would fail a targeted CI check (e.g. `testbud lint path/foo.md`).
  //
  // Resolve each requested file to its real source spec by reading the
  // compiled-from header. Multi-target projects compile one spec to
  // several targets (e.g. CLAUDE.md.spec.ts → CLAUDE.md + AGENTS.md), so
  // naive `${file}.spec.ts` concatenation would miss the real source for
  // the secondary targets. Fall back to the concatenation rule if the
  // file has no hash header (e.g. freshly hand-written).
  const specs =
    scopeFiles && scopeFiles.length > 0
      ? (() => {
          const wanted = new Set<string>();
          const compiledFromRe =
            /<!--\s*testbud:sha256:[a-f0-9]+\s+compiled from (.+?)\s*-->/;
          for (const f of scopeFiles) {
            let resolved: string | undefined;
            try {
              const content = readFileSync(resolve(root, f), "utf-8");
              const m = compiledFromRe.exec(content);
              if (m) {
                resolved = resolve(root, m[1].trim());
              }
            } catch {
              // File unreadable — fall through to the naming convention
            }
            if (!resolved) {
              resolved = resolve(root, `${f}.spec.ts`);
            }
            wanted.add(resolved);
          }
          return allSpecs.filter((specPath) =>
            wanted.has(resolve(root, specPath)),
          );
        })()
      : allSpecs;
  if (specs.length === 0) return { valid: true, pairCount: 0, errorPairs: 0 };

  let totalPairs = 0;
  let errorPairs = 0;
  let specsWithDuplicates = 0;

  for (const specPath of specs) {
    // Per spec: an `overrides` entry may turn `duplicate-rules` off for it.
    const sev = severityAt(specPath);
    if (sev === false) continue;
    const spec = await loadSpec(specPath);
    // TODO(#744): a spec that failed to load is skipped silently.
    if (!spec || spec._specType !== "claude") continue;

    const rules = spec.rules;
    const ruleCount = Object.keys(rules).length;
    if (ruleCount < 2) continue;

    const pairs = findSimilarRules(rules, threshold);
    if (pairs.length === 0) continue;

    if (specsWithDuplicates === 0) {
      log(`Found near-duplicate rules (NCD < ${String(threshold)}):\n`);
    }
    specsWithDuplicates++;
    totalPairs += pairs.length;
    if (sev === "error") errorPairs += pairs.length;

    log(`  ${specPath}`);
    // Each pair is a finding (it counts, and gates at "error"), so each shown
    // line carries the glyph, and the elided rest is one line with its count.
    const kind = kindOfSeverity(sev);
    for (const pair of pairs.slice(0, 5)) {
      emitFinding(
        {
          rule,
          kind,
          message: `[${rule}] ${pair.idA}  ↔  ${pair.idB}  (distance: ${pair.distance.toFixed(3)})`,
        },
        { silent, prefix: "    " },
      );
    }
    if (pairs.length > 5) {
      emitFinding(
        {
          rule,
          kind,
          message: `[${rule}] ... and ${String(pairs.length - 5)} more pair(s)`,
        },
        { silent, prefix: "    ", count: pairs.length - 5 },
      );
    }
  }

  if (totalPairs === 0) {
    log("No near-duplicate rules detected.");
    return { valid: true, pairCount: 0, errorPairs: 0 };
  }

  log(
    `\n  ${String(totalPairs)} duplicate pair(s) in ${String(specsWithDuplicates)} spec(s). Consider merging or rewording.`,
  );
  return { valid: false, pairCount: totalPairs, errorPairs };
}

/**
 * The per-check counters `lint` keeps for its exit code and `--summary` line.
 * Internal: `--json` carries the findings list instead ({@link lintJson}).
 */
interface LintCounts {
  validationErrors: number;
  inlineErrors: number;
  inlineRules: number;
  frontmatterErrors: number;
  frontmatterRules: number;
  specRefIssues: number;
  specRefErrors: number;
  /** `compile-budget` findings at "error" (reported by `lint` only then). */
  compileBudgetErrors: number;
  duplicatePairs: number;
  /** Severity of `duplicate-instructions` — carried so the exit code can tier it. */
  duplicateSeverity: RuleSeverity;
  coverageEnabled: number;
  coverageDocumented: number;
  strengthenSuggestions: number;
  coverageErrors: number;
  orphanCount: number;
  /** Severity of `orphan-docs` — carried so the exit code can tier it (#181). */
  orphanSeverity: RuleSeverity;
  untestedSurfaces: number;
  untestedErrors: number;
  toolContractIssues: number;
  toolContractErrors: number;
  hookEventIssues: number;
  hookEventErrors: number;
  frontmatterSchemaIssues: number;
  frontmatterSchemaErrors: number;
  mcpConfigIssues: number;
  mcpConfigErrors: number;
  skillFrontmatterIssues: number;
  skillFrontmatterErrors: number;
  mcpToolIssues: number;
  mcpToolErrors: number;
  hookScriptIssues: number;
  hookScriptErrors: number;
  handWrittenHookIssues: number;
  handWrittenHookErrors: number;
  disallowedToolIssues: number;
  disallowedToolErrors: number;
  descriptionOverlapIssues: number;
  descriptionOverlapErrors: number;
  descriptionBudgetIssues: number;
  descriptionBudgetErrors: number;
  frontmatterValidIssues: number;
  frontmatterValidErrors: number;
  mcpHookIssues: number;
  mcpHookErrors: number;
  lethalTrifectaIssues: number;
  lethalTrifectaErrors: number;
  skillResourceIssues: number;
  skillResourceErrors: number;
  skillFenceIssues: number;
  skillFenceErrors: number;
  pluginLayoutIssues: number;
  pluginLayoutErrors: number;
  delegationTrifectaIssues: number;
  delegationTrifectaErrors: number;
  hookBlockIssues: number;
  hookBlockErrors: number;
  hookMatcherIssues: number;
  hookMatcherErrors: number;
  contextCreepIssues: number;
  contextCreepErrors: number;
  /**
   * Notes the always-loaded check raises that never count: over a limit with
   * no baseline recorded, and an old baseline file to migrate — each with its
   * command. `--summary` prints them, because the session-start hook injects
   * that output.
   */
  contextCreepNotes: readonly string[];
  onDemandIssues: number;
  onDemandErrors: number;
  deprecatedKeyFilesIssues: number;
  deprecatedKeyFilesErrors: number;
  docRefErrors: number;
  symbolRefErrors: number;
  mcpRefErrors: number;
  files: string[];
}

/** A finding of the shipped rule set. */
type LintFinding = PrintedFinding<RuleId>;

/** A finished `lint` run: its counters and the ledger it printed from. */
interface LintReport extends LintCounts {
  /**
   * Every finding line the run printed (or, silent, would have printed), in
   * order: the rule that produced it, kind (`error` ✗ / `warning` ⚠ /
   * `unchecked` ?), text, and how many findings the line stands for (#767).
   */
  readonly findings: readonly LintFinding[];
  /** Fatal results: not findings, no rule, any one exits 2. */
  readonly fatal: readonly FatalResult[];
  /**
   * Findings / errors / warnings (+ unchecked, fatal) for the whole run, folded
   * from {@link findings} — the same numbers the human summary line prints
   * (#183, #767, and the generic-consumer half of #181).
   */
  readonly totals: FindingTotals;
}

/**
 * What `lint --json` and `--json-out` write: the findings, each naming its
 * rule, the fatal results, the totals folded from them, the files checked and
 * the notes `--summary` prints. The counters stay internal — a consumer filters
 * `findings` by `rule` instead of reading one field per check.
 */
function lintJson(report: LintReport): Readonly<{
  files: readonly string[];
  findings: readonly LintFinding[];
  fatal: readonly FatalResult[];
  totals: FindingTotals;
  notes: readonly string[];
}> {
  return {
    files: report.files,
    findings: report.findings,
    fatal: report.fatal,
    totals: report.totals,
    notes: report.contextCreepNotes,
  };
}

/**
 * Verify the file-qualified symbol references (`path.ext#symbol`) in instruction
 * files: the named file must exist and define the named symbol. The author
 * names the file, so this is a *declared* reference — a broken one is an error.
 * Each named file is parsed on demand; there is no project-wide index. Returns
 * the count of broken references.
 */
async function verifyMarkdownSymbols(
  frame: Frame,
  files: string[],
  opts: Readonly<{ silent: boolean; rules: RuleResolver }>,
): Promise<number> {
  const { silent } = opts;
  if (files.length === 0) return 0;
  const cwd = process.cwd();
  const header = headerOnce("\nSymbol reference check:\n", silent);
  let errors = 0;
  for (const f of files) {
    const sev = opts.rules.severityAt(SYMBOL_RULE, f);
    const markdown =
      sev === false ? undefined : readTextOrUndefined(resolve(cwd, f));
    if (sev === false || markdown === undefined) continue;
    const broken = await verifySymbolRefs(markdown, dirname(resolve(cwd, f)));
    if (broken.length > 0) header();
    errors += reportBrokenMarks(
      frame,
      {
        filePath: f,
        out: { silent, v: { rule: SYMBOL_RULE, sev } },
        at: (n) => `${f}:${String(n)}`,
      },
      broken.map((b) => ({ line: b.line, message: b.reason })),
    );
  }
  return errors;
}

/** A section header printed before the first finding of a pass, once. */
function headerOnce(title: string, silent: boolean): () => void {
  let printed = silent;
  return () => {
    if (!printed) console.log(title);
    printed = true;
  };
}

/**
 * Check `testbud:mcp server#tool` marks in instruction files against the MCP
 * config, WITHOUT starting a server (#949): `lint` is a read, and starting a
 * declared server is what connects to a real backend. A mark on an undeclared
 * server is an error; a mark on a declared one is reported as not checked (its
 * own bucket, never a pass), because only a run with consent (`audit`) may ask
 * the live server. No config ⇒ skipped. Returns the count of broken references.
 */
function verifyMarkdownMcpRefs(
  frame: Frame,
  allFiles: string[],
  opts: {
    readonly silent: boolean;
    readonly mcp: JudgedMcpFile;
    readonly rules: RuleResolver;
  },
): number {
  const { file, config } = opts.mcp;
  // A file the rule is off for is not read at all — no line, no count.
  const files = allFiles.filter(
    (f) => opts.rules.severityAt(MCP_MARK_RULE, f) !== false,
  );
  if (files.length === 0) return 0;
  const base = { silent: opts.silent, rules: opts.rules };
  return config.kind === "malformed"
    ? unparsedMcpFileError(frame, files, { ...base, file })
    : triageMcpMarks(frame, files, {
        ...base,
        declared: new Set(Object.keys(serversIn(config))),
      });
}

/** Triage each file's `testbud:mcp` marks against the declared server names. */
function triageMcpMarks(
  frame: Frame,
  files: readonly string[],
  opts: {
    readonly silent: boolean;
    readonly declared: ReadonlySet<string>;
    readonly rules: RuleResolver;
  },
): number {
  const { silent, declared } = opts;
  if (declared.size === 0) return 0;
  const header = headerOnce("\nMCP reference check:\n", silent);
  let errors = 0;
  for (const f of files) {
    const sev = opts.rules.severityAt(MCP_MARK_RULE, f);
    const markdown =
      sev === false
        ? undefined
        : readTextOrUndefined(resolve(process.cwd(), f));
    if (sev === false || markdown === undefined) continue;
    const triage = triageMcpRefs(markdown, declared);
    if (triage.length > 0) header();
    errors += reportMcpTriage(frame, f, {
      out: { silent, v: { rule: MCP_MARK_RULE, sev } },
      triage,
    });
  }
  return errors;
}

/**
 * Print one file's triage: each undeclared server is a finding; the marks left
 * for the live check are ONE `unchecked` line naming where they get checked.
 */
function reportMcpTriage(
  frame: Frame,
  filePath: string,
  t: { readonly out: MarkOut; readonly triage: readonly McpRefTriage[] },
): number {
  const live = t.triage.flatMap((x) =>
    x.kind === "needs-live-check" ? [x.ref] : [],
  );
  if (live.length > 0) {
    const message = mcpMarksUncheckedMessage(t.out.v.rule, filePath, live);
    emitFinding(
      { rule: t.out.v.rule, kind: "unchecked", message },
      { silent: t.out.silent },
    );
  }
  const broken = t.triage.flatMap((x) =>
    x.kind === "server-undeclared"
      ? [{ line: x.error.line, message: mcpRefMessage(x.error) }]
      : [],
  );
  const at = (n: number): string => `${filePath}:${String(n)}`;
  return reportBrokenMarks(frame, { filePath, out: t.out, at }, broken);
}

/** The one line for a file's marks that only a live server can answer. */
function mcpMarksUncheckedMessage(
  rule: RuleId,
  filePath: string,
  live: readonly McpRef[],
): string {
  const lines = live.map((r) => String(r.line)).join(", ");
  return (
    `[${rule}] ${filePath}:${lines} ${String(live.length)} testbud:mcp mark(s) not checked: ` +
    "lint never starts an MCP server; `testbud audit` checks them live once you allow it."
  );
}

/** Does this markdown file carry a `testbud:mcp` mark? An unreadable one does not. */
function hasMcpMarks(path: string): boolean {
  try {
    return parseMcpRefs(readFileSync(path, "utf-8")).length > 0;
  } catch {
    return false;
  }
}

/**
 * The marks could not be checked because the config file that declares their
 * servers does not parse (#742): one error, and only when a mark is there to
 * check — a broken config with no `testbud:mcp` mark is the `mcp-config` rule's.
 */
function unparsedMcpFileError(
  frame: Frame,
  files: readonly string[],
  unread: {
    readonly silent: boolean;
    readonly file: string;
    readonly rules: RuleResolver;
  },
): number {
  const marked = files.filter((f) => hasMcpMarks(resolve(process.cwd(), f)));
  if (marked.length === 0) return 0;
  // The parse error itself is the mcp-config finding's line; this one says
  // only what it cost, so the reason is not printed twice. One line for every
  // marked file, at the strictest level any of them has.
  const strictest = marked.some(
    (f) => unread.rules.severityAt(MCP_MARK_RULE, f) === "error",
  );
  headerOnce("\nMCP reference check:\n", unread.silent)();
  const out: MarkOut = {
    silent: unread.silent,
    v: { rule: MCP_MARK_RULE, sev: strictest ? "error" : "warn" },
  };
  return reportBrokenMarks(frame, { filePath: unread.file, out, at: atLine }, [
    {
      message: `The testbud:mcp marks in ${marked.join(", ")} were not checked: ${unread.file} does not parse.`,
    },
  ]);
}

/**
 * The audit's LIVE MCP checks, run only under consent on the user's own repo:
 * each STARTS the declared servers. The contract tools agents reference, then
 * the `testbud:mcp` marks `lint` leaves as "not checked" (#949).
 */
async function printLiveMcpChecks(
  report: ScanReport,
  ctx: {
    readonly adapter: HarnessAdapter;
    readonly excludes: ExcludeSet;
    readonly json: boolean;
    readonly rules: RuleResolver;
  },
): Promise<void> {
  const { adapter, json } = ctx;
  const view = diskView(report.dir);
  const mcpErrs = await verifyLiveMcpTools(view, report, adapter);
  printJsonOrText(json, { mcpContractTools: mcpErrs }, () =>
    formatMcpContractReport(mcpErrs),
  );
  const agentDir = adapter.layout.surfaces.agent ?? "";
  const files = findInstructionFiles([], ctx.excludes, agentDir);
  const ruleOn = (f: string): boolean =>
    ctx.rules.severityAt(MCP_MARK_RULE, f) !== false;
  const markErrs = await verifyLiveMcpMarks(view, { files, ruleOn }, adapter);
  printJsonOrText(json, { mcpMarks: markErrs }, () =>
    formatMcpMarksReport(markErrs),
  );
}

/** One audit section: the JSON object under `--json`, else its text block. */
function printJsonOrText(
  json: boolean,
  value: Readonly<Record<string, unknown>>,
  text: () => string,
): void {
  console.log(json ? JSON.stringify(value, null, 2) : "\n" + text());
}

/** Why `lint` ends: EXIT.lintError when any finding sits at `error` severity, else "ok". */
function lintEndReason(report: LintReport): RunEndReason {
  if (
    report.totals.fatal > 0 ||
    report.validationErrors > 0 ||
    report.inlineErrors > 0 ||
    report.frontmatterErrors > 0 ||
    report.coverageErrors > 0 ||
    report.untestedErrors > 0 ||
    report.toolContractErrors > 0 ||
    report.hookEventErrors > 0 ||
    report.frontmatterSchemaErrors > 0 ||
    report.mcpConfigErrors > 0 ||
    report.skillFrontmatterErrors > 0 ||
    report.mcpToolErrors > 0 ||
    report.hookScriptErrors > 0 ||
    report.handWrittenHookErrors > 0 ||
    report.disallowedToolErrors > 0 ||
    report.descriptionOverlapErrors > 0 ||
    report.descriptionBudgetErrors > 0 ||
    report.frontmatterValidErrors > 0 ||
    report.mcpHookErrors > 0 ||
    report.lethalTrifectaErrors > 0 ||
    report.skillResourceErrors > 0 ||
    report.skillFenceErrors > 0 ||
    report.pluginLayoutErrors > 0 ||
    report.delegationTrifectaErrors > 0 ||
    report.hookBlockErrors > 0 ||
    report.hookMatcherErrors > 0 ||
    report.contextCreepErrors > 0 ||
    report.onDemandErrors > 0 ||
    report.deprecatedKeyFilesErrors > 0 ||
    report.symbolRefErrors > 0 ||
    report.mcpRefErrors > 0 ||
    // `doc-refs` is opt-in and this counter is only non-zero when the user set
    // it to "error", so it belongs in the hard tier with every other explicit
    // error — it used to sit at exit 1 because it fired unasked and could not be
    // turned off.
    report.docRefErrors > 0 ||
    report.specRefErrors > 0 ||
    report.compileBudgetErrors > 0 ||
    // A `warn` orphan/duplicate finding is reported and does not change the
    // exit; at `error` it fails like every other error finding.
    (report.orphanCount > 0 && report.orphanSeverity === "error") ||
    (report.duplicatePairs > 0 && report.duplicateSeverity === "error")
  )
    return EXIT.lintError;
  // Guidance counts are informational, not failures
  return EXIT.ok;
}

/**
 * Verify inline `<!-- testbud:enforce ... -->` comments in an instruction
 * file. Each comment's linter rule goes through the same verification as
 * spec-declared enforce rules (existence, enabled status, closest-match
 * suggestions on typo).
 */
type LinterOptions = {
  catalogOnly?: boolean;
  linters?: Record<string, { rulesDir?: string | string[] }>;
};

/** Where a mark check prints, and the rule + level its findings carry. */
type MarkOut = Readonly<{ silent: boolean; v: Verdict }>;

/** One broken mark: the line it sits on (if one) and what is wrong with it. */
type BrokenMark = Readonly<{ line?: number; message: string }>;

/**
 * Print and annotate one file's broken marks under `out.v`, each line led by
 * `at(line)`. Returns how many count toward the exit code: all of them at
 * "error", none at "warn".
 */
function reportBrokenMarks(
  frame: Frame,
  where: Readonly<{
    filePath: string;
    out: MarkOut;
    at: (n: number) => string;
  }>,
  broken: readonly BrokenMark[],
): number {
  const { silent, v } = where.out;
  const mark = markOf(v);
  const repoPath = frame.repo(resolve(process.cwd(), where.filePath));
  broken.forEach((b) => {
    const loc = b.line === undefined ? "" : `${where.at(b.line)} `;
    mark.emit(`${loc}${b.message}`, { silent });
    if (!silent) ghAnnotate(mark.level, mark.note(b.message), repoPath, b.line);
  });
  return v.sev === "error" ? broken.length : 0;
}

/** "line N:" — how a mark in a hand-written file is located. */
const atLine = (n: number): string => `line ${String(n)}:`;

interface RuleVerifyResult {
  ok: boolean;
  errorCount: number;
  ruleCount: number;
  /** Linter rule references that were verified (for cross-source dedup). */
  ruleNames: string[];
}

/**
 * Verify one parsed enforce rule against the linter catalog/config, logging
 * and annotating on failure. Returns false only when `enforceGate` fails it;
 * a rule it could not check prints "?" and does not fail the run.
 */
function verifyOneRule(
  frame: Frame,
  rule: { linterRule: string; line: number },
  filePath: string,
  out: MarkOut,
  linterOptions?: LinterOptions,
): boolean {
  const { silent, v } = out;
  const log = (msg: string): void => {
    if (!silent) console.log(msg);
  };
  const basePath = process.cwd();
  const gate = enforceGate(
    rule.linterRule,
    checkLinterRule(rule.linterRule, basePath, linterOptions),
    basePath,
  );
  switch (gate.kind) {
    case "pass":
      log(`  ✓ line ${String(rule.line)}: ${rule.linterRule}`);
      return true;
    case "unchecked":
      // No evidence is not a pass: no check mark, and no failure either — its
      // own bucket in the run's totals, never a finding.
      emitFinding(
        {
          rule: v.rule,
          kind: "unchecked",
          message: `[${v.rule}] line ${String(rule.line)}: ${gate.message}`,
        },
        { silent },
      );
      return true;
    case "fail":
      markOf(v).emit(`line ${String(rule.line)}: ${gate.message}`, {
        silent,
      });
      if (!silent)
        ghAnnotate(
          markOf(v).level,
          markOf(v).note(gate.message),
          frame.repo(resolve(basePath, filePath)),
          rule.line,
        );
      return v.sev !== "error";
  }
}

/**
 * Verify the `testbud:file` / `testbud:cmd` references a markdown file declares
 * (inline comments or frontmatter lists), using the same engine spec mode uses:
 * file paths via existsSync, npm scripts and script-runner commands via
 * package.json / the filesystem. References resolve relative to the markdown
 * file's own directory. Returns the number of stale references found.
 */
function verifyMarkdownRefs(
  frame: Frame,
  files: readonly { path: string; line: number }[],
  commands: readonly { command: string; line: number }[],
  filePath: string,
  out: MarkOut,
): number {
  const basePath = dirname(resolve(process.cwd(), filePath));
  const broken = (
    err: CompileError | null | undefined,
    line: number,
  ): readonly BrokenMark[] => (err ? [{ line, message: err.message }] : []);
  return reportBrokenMarks(frame, { filePath, out, at: atLine }, [
    ...files.flatMap((f) => broken(validateFileRef(f.path, basePath), f.line)),
    ...commands.flatMap((c) =>
      broken(validateCommandRef(c.command, basePath), c.line),
    ),
  ]);
}

/**
 * Where a file's marks are fixed. In a spec-managed file the markdown is
 * compiled, and a hand edit fails `integrity`, so the label names the spec the
 * mark came from (#974); a hand-written file keeps `(inline mode)`.
 */
function markSourceLabel(filePath: string, content: string): string {
  const sibling = `${filePath}.spec.ts`;
  const spec = existsSync(resolve(process.cwd(), sibling))
    ? sibling
    : findIntegrityHeader(content)?.specFile;
  return spec === undefined
    ? "(inline mode)"
    : `(marks compiled from ${spec}: fix them there)`;
}

function verifyInlineRules(
  frame: Frame,
  filePath: string,
  out: MarkOut,
  linterOptions?: LinterOptions,
): RuleVerifyResult {
  const { silent } = out;
  const log = (msg: string): void => {
    if (!silent) console.log(msg);
  };

  let content: string;
  try {
    content = readFileSync(resolve(process.cwd(), filePath), "utf-8");
  } catch {
    return { ok: true, errorCount: 0, ruleCount: 0, ruleNames: [] };
  }

  const {
    rules,
    files,
    commands,
    errors: parseErrors,
  } = parseInlineRules(content);
  if (
    rules.length === 0 &&
    files.length === 0 &&
    commands.length === 0 &&
    parseErrors.length === 0
  ) {
    return { ok: true, errorCount: 0, ruleCount: 0, ruleNames: [] };
  }

  let errorCount = 0;
  log(`\n${filePath} ${markSourceLabel(filePath, content)}:`);

  errorCount += reportBrokenMarks(
    frame,
    { filePath, out, at: atLine },
    parseErrors,
  );

  for (const rule of rules) {
    if (!verifyOneRule(frame, rule, filePath, out, linterOptions)) errorCount++;
  }
  errorCount += verifyMarkdownRefs(frame, files, commands, filePath, out);

  return {
    ok: errorCount === 0,
    errorCount,
    ruleCount: rules.length + files.length + commands.length,
    ruleNames: rules.map((r) => r.linterRule),
  };
}

/**
 * Verify `testbud.enforce` rules declared in a file's YAML frontmatter.
 * Same engine as inline/spec rules. Rules whose reference already appeared
 * in `exclude` (e.g. declared inline in the same file) are skipped so a
 * rule present in both sources is reported once, not twice.
 */
function verifyFrontmatterRules(
  frame: Frame,
  filePath: string,
  out: MarkOut,
  exclude: ReadonlySet<string>,
  linterOptions?: LinterOptions,
): RuleVerifyResult {
  const { silent } = out;
  const log = (msg: string): void => {
    if (!silent) console.log(msg);
  };

  let content: string;
  try {
    content = readFileSync(resolve(process.cwd(), filePath), "utf-8");
  } catch {
    return { ok: true, errorCount: 0, ruleCount: 0, ruleNames: [] };
  }

  const {
    rules: allRules,
    files,
    commands,
    errors: parseErrors,
  } = parseFrontmatterRules(content);
  const rules = allRules.filter((r) => !exclude.has(r.linterRule));
  if (
    rules.length === 0 &&
    files.length === 0 &&
    commands.length === 0 &&
    parseErrors.length === 0
  ) {
    return { ok: true, errorCount: 0, ruleCount: 0, ruleNames: [] };
  }

  let errorCount = 0;
  log(`\n${filePath} (frontmatter mode):`);

  errorCount += reportBrokenMarks(
    frame,
    { filePath, out, at: atLine },
    parseErrors,
  );

  for (const rule of rules) {
    if (!verifyOneRule(frame, rule, filePath, out, linterOptions)) errorCount++;
  }
  errorCount += verifyMarkdownRefs(frame, files, commands, filePath, out);

  return {
    ok: errorCount === 0,
    errorCount,
    ruleCount: rules.length + files.length + commands.length,
    ruleNames: rules.map((r) => r.linterRule),
  };
}

interface MarkdownModeTotals {
  inlineErrors: number;
  inlineRules: number;
  frontmatterErrors: number;
  frontmatterRules: number;
}

/**
 * Frontmatter mode (Level 1 — a `testbud:` YAML block) is DISABLED in lint:
 * KEPT IN CODE (`src/core/frontmatter.ts`, `verifyFrontmatterRules`,
 * `testbud generate schema`), but INERT — lint no longer reads or verifies a
 * `testbud:` block, so it never fires and never fails a build.
 *
 * WHY disabled-not-removed: the three-rung adoption ladder (inline / frontmatter
 * / typed spec) collapsed to TWO on-ramps — inline comments (the zero-TS floor)
 * and the typed `.spec.ts` (the source of truth). Frontmatter mode was the
 * weakest middle rung and an undocumented-but-live surface that muddied the
 * spec-first story (it literally confused a review). With ~no users to break,
 * gating it off makes lint coherent (verify compiled output + inline marks +
 * specs, nothing else) while preserving the code so the decision is reversible:
 * flip this to `true` to re-enable. See `research/pre-release-focus.md` and the
 * parked comment at the end of `docs/verifying-instruction-files.md`.
 */
const FRONTMATTER_MODE_ENABLED: boolean = false;

/**
 * Verify inline `<!-- testbud:enforce -->` comments (and, when
 * {@link FRONTMATTER_MODE_ENABLED}, `testbud:` YAML frontmatter) in every
 * instruction file, spec-managed or not.
 *
 * #974: a mark that reaches the markdown is what the agent reads, so it is
 * checked wherever it stands. Skipping spec-managed files let `init` turn a
 * failing gate green: adoption keeps a mark verbatim in a raw section, and
 * the skip then hid it. A mark inside code (fence, indented block, code span)
 * is an example and `parseInlineRules` does not read it (#1055). A rule
 * declared both inline and in frontmatter is verified once (inline wins as
 * the first source). See docs/verifying-instruction-files.md.
 */
function verifyMarkdownModeRules(
  frame: Frame,
  files: string[],
  opts: Readonly<{
    silent: boolean;
    config?: TestbudConfig;
    rules: RuleResolver;
  }>,
): MarkdownModeTotals {
  const { silent, config } = opts;
  const totals: MarkdownModeTotals = {
    inlineErrors: 0,
    inlineRules: 0,
    frontmatterErrors: 0,
    frontmatterRules: 0,
  };
  if (!silent && files.length > 0) {
    console.log("\nInline + frontmatter rule verification:");
  }
  const linterOptions: LinterOptions = {
    catalogOnly: config?.catalogOnly,
    linters: config?.linters,
  };
  for (const filePath of files) {
    // Off for this file: its marks are not read — no line, no count.
    const sev = opts.rules.severityAt(MARK_RULE, filePath);
    if (sev === false) continue;
    const out: MarkOut = { silent, v: { rule: MARK_RULE, sev } };
    const inline = verifyInlineRules(frame, filePath, out, linterOptions);
    totals.inlineErrors += inline.errorCount;
    totals.inlineRules += inline.ruleCount;
    // Frontmatter mode is DISABLED (kept in code, inert in lint) — a `testbud:`
    // block is ignored, never verified. See FRONTMATTER_MODE_ENABLED.
    if (FRONTMATTER_MODE_ENABLED) {
      const fm = verifyFrontmatterRules(
        frame,
        filePath,
        out,
        new Set(inline.ruleNames),
        linterOptions,
      );
      totals.frontmatterErrors += fm.errorCount;
      totals.frontmatterRules += fm.ruleCount;
    }
  }
  if (
    !silent &&
    files.length > 0 &&
    totals.inlineRules === 0 &&
    totals.frontmatterRules === 0
  ) {
    console.log(
      "  (no inline testbud:enforce comments or testbud: frontmatter found)",
    );
  }
  return totals;
}

/**
 * Unified lint command: verify hashes, report coverage gaps, detect duplicates,
 * suggest improvements.
 *
 * Flags:
 *   --summary   Print a single-line summary (for SessionStart hooks), plus one note line while the old baseline file exists
 *   --json      Print structured JSON report (for CI integration)
 */
/**
 * Nested plugin bundles under a lint root — a directory that is itself a harness
 * (its own `.claude-plugin/plugin.json`, or its own skills dir) and is NOT the
 * root being linted.
 *
 * 🔴 WHY THIS EXISTS. Every per-surface check reads ONE root, so in a monorepo
 * holding `skills/` plus `plugins/  * /skills/` the nested skills were never scored
 * and nothing said so. Measured on a fixture: 4 skills over the description
 * budget, `lint .` reported 2, exit 0 — a repo reads that as green-with-2 while
 * the other 2 carry the same defect (#185). The failure is silent, which is the
 * shape this repo treats as worse than a loud one.
 *
 * Deliberately shallow (one level under a container dir): deep recursion would
 * sweep vendored corpora — this repo's own `test/dogfood/` holds real pinned
 * third-party plugins — and scoring someone else's vendored plugin as if it were
 * yours is the false-positive that gets a gate switched off.
 */
export function discoverNestedBundles(
  root: string,
  excludes: ExcludeSet,
): string[] {
  const out: string[] = [];
  const skip = new Set([
    "node_modules",
    ".git",
    "dist",
    "coverage",
    ".testbud",
  ]);
  const isBundle = (dir: string): boolean =>
    existsSync(join(dir, ".claude-plugin", "plugin.json")) ||
    existsSync(join(dir, "skills"));
  // Root-relative to the REPO (excludes.root), not to `root`: `lint some/dir`
  // still honours a repo-root `exclude`. One predicate for every walk (#192).
  const excluded = (dir: string): boolean =>
    excludes.matches(relative(excludes.root, dir));

  let entries: string[];
  try {
    // eslint-disable-next-line no-restricted-syntax -- the nested-bundle walk: every entry is filtered by excludes.matches() below
    entries = readdirSync(root, { withFileTypes: true })
      .filter(
        (e) => e.isDirectory() && !skip.has(e.name) && !e.name.startsWith("."),
      )
      .map((e) => e.name);
  } catch {
    return out;
  }
  for (const name of entries) {
    const dir = join(root, name);
    if (excluded(dir)) continue;
    // A container (`plugins/`) holds bundles; a bundle may also sit directly.
    if (isBundle(dir)) {
      out.push(dir);
      continue;
    }
    let inner: string[];
    try {
      // eslint-disable-next-line no-restricted-syntax -- the nested-bundle walk: every entry is filtered by excludes.matches() below
      inner = readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name);
    } catch {
      continue;
    }
    for (const child of inner) {
      const sub = join(dir, child);
      if (excluded(sub)) continue;
      if (isBundle(sub)) out.push(sub);
    }
  }
  return out.sort();
}

/**
 * What ONE per-bundle check is handed (#281): the bundle it scores, the frame
 * every path it prints is expressed in, and the three things that used to be
 * done by hand in each of twenty checks and so were done differently in each.
 *
 * 🔴 THERE IS NO BARE ROOT HERE ON PURPOSE. The previous signature was
 * `(config, silent, adapter, root: string)`, and that one string had to be the
 * discovery base, the base of the config's globs AND the frame of every printed
 * path. For a nested bundle it could only be one of them, so it was wrong for
 * the other two. Now the bundle's directory is `bundle.abs`, config globs
 * resolve from `frame.root`, and a printed path is a `RepoPath` — three facts,
 * three fields, and `annotate` refuses a path in any other frame.
 */
interface BundleCheck {
  readonly config: TestbudConfig | undefined;
  /**
   * Every rule's severity for a finding's own path — `rules` with
   * `.testbudrc.json#overrides` applied (`src/overrides.ts`). A check reads
   * its severity here per finding, never once from `config.rules`, or a folder
   * turned off by an override would still be reported.
   */
  readonly rules: RuleResolver;
  readonly silent: boolean;
  readonly adapter: HarnessAdapter;
  readonly excludes: ExcludeSet;
  readonly frame: Frame;
  readonly bundle: Bundle;
  /**
   * The other bundles this run scores, absolute. A file inside one is that
   * bundle's to report, so a walk from this bundle's root leaves it out.
   */
  readonly others: readonly string[];
  /**
   * `text`, prefixed with this bundle's location when several bundles are
   * scored and it is not the lint target itself — so two identical findings
   * from two bundles can be told apart. For a finding that names no file.
   */
  label(text: string): string;
  /** `ghAnnotate`, applying {@link label} when no file is named. */
  annotate(
    level: AnnotationLevel,
    message: string,
    file?: RepoPath,
    line?: number,
  ): void;
  /**
   * `scanPlugin` over THIS bundle, with the repo's `exclude`. One door, so a
   * check cannot scan a different directory or forget the exclude — every
   * checker used to call `scanPlugin` without it (the gap `scan.ts` documented).
   */
  scan(extra?: {
    readonly sharedDirs?: readonly string[];
    readonly sharedDirsRoot?: string;
    readonly folderFiles?: () => Readonly<Record<string, string>>;
  }): ScanReport;
}

/** The part of {@link BundleCheck} that is the same for every bundle of a run. */
type BundleRun = Pick<
  BundleCheck,
  "config" | "rules" | "silent" | "adapter" | "excludes" | "frame"
>;

/**
 * A severity together with the rule that set it. Every finding line prints
 * both (`✗ [rule] message`), so a reader can find the rule to fix or configure.
 */
interface Verdict {
  readonly rule: RuleId;
  readonly sev: "warn" | "error";
}

/** A finding at the severity its own path gets; `off` findings are dropped. */
type Graded<F> = F & Verdict;

/**
 * Each finding with the severity `rule` has at its path (`overrides`
 * applied), the ones an override turns off removed. `pathOf` returns
 * `undefined` for a finding about the repository as a whole, which keeps the
 * severity `rules` gives it.
 */
function graded<F extends object>(
  rules: RuleResolver,
  rule: RuleId,
  found: readonly F[],
  pathOf: (f: F) => string | undefined,
): readonly Graded<F>[] {
  return found.flatMap((f) => {
    const sev = rules.severityAt(rule, pathOf(f));
    return sev === false ? [] : [{ ...f, rule, sev }];
  });
}

/**
 * The verdict `rule` has across the whole repository, or `false` when it is
 * off. Rule-wide: `overrides` are not applied (#568).
 */
function ruleVerdict(
  config: Readonly<TestbudConfig> | undefined,
  rule: RuleId,
): Verdict | false {
  const sev = ruleSeverity<unknown>(config?.rules?.[rule]);
  return sev === false ? false : { rule, sev };
}

/** Prints a heading, then each finding under it with the rule's mark, and annotates it. */
function reportLabelled(
  ctx: BundleCheck,
  { verdict, heading }: { readonly verdict: Verdict; readonly heading: string },
  found: readonly { readonly message: string }[],
): void {
  if (!ctx.silent) console.log(heading);
  const shown = markOf(verdict);
  for (const issue of found) {
    shown.emit(ctx.label(issue.message), { silent: ctx.silent });
    if (!ctx.silent) ctx.annotate(shown.level, shown.note(issue.message));
  }
}

/** How many of `count` findings fail the run: all of them at `error`, none at `warn`. */
function failing(v: Verdict, count: number): number {
  return v.sev === "error" ? count : 0;
}

/** The `{ issues, errors }` a per-surface check returns, from its graded findings. */
function tally(found: readonly { readonly sev: "warn" | "error" }[]): {
  readonly issues: number;
  readonly errors: number;
} {
  return {
    issues: found.length,
    errors: found.filter((f) => f.sev === "error").length,
  };
}

/**
 * How a finding is shown: `emit` prints its terminal line — severity glyph, rule
 * id, text — and records it in the run's findings (#767), `note` puts the rule
 * id on its annotation text, and `level` is the annotation level. Taking a
 * {@link Verdict} rather than a bare severity is what keeps a finding from
 * printing without its rule. There is no bare glyph to print by hand: a finding
 * line that does not go through `emit` is not counted, so it cannot be written.
 */
function markOf(v: Verdict): {
  readonly emit: (
    text: string,
    opts: { readonly silent: boolean; readonly count?: number },
  ) => void;
  /**
   * For a finding a block renderer prints: records it and returns the glyph +
   * rule id its first line opens with.
   */
  readonly record: (text: string) => string;
  readonly level: "error" | "warning";
  readonly note: (message: string) => string;
} {
  const tag = `[${v.rule}]`;
  const kind = kindOfSeverity(v.sev);
  return {
    emit: (text, opts) => {
      emitFinding({ rule: v.rule, kind, message: `${tag} ${text}` }, opts);
    },
    record: (text) => {
      recordFinding({ rule: v.rule, kind, message: `${tag} ${text}` });
      return `${markFor(kind)} ${tag}`;
    },
    level: v.sev === "error" ? "error" : "warning",
    note: (message) => `${tag} ${message}`,
  };
}

/** One bundle's scan; a stamp's spec path is read from the run's root. */
function bundleScan(
  run: Readonly<BundleRun>,
  abs: string,
): BundleCheck["scan"] {
  return (extra = {}) =>
    scanPlugin(diskView(abs), run.adapter.layout, run.adapter.dialect, {
      ...extra,
      dirAsNamed: abs,
      excludes: run.excludes,
      readFork: forkReader(run.adapter, abs),
      stampRoot: run.frame.root,
    });
}

/**
 * Run one per-surface check over EVERY bundle and sum its counters.
 *
 * The checks all take a {@link BundleCheck} and return a small record of
 * numbers, so one wrapper covers all of them rather than twenty edits — and a
 * check added later is swept in by using it, not by remembering to. The first
 * bundle is the lint target; the rest are nested bundles.
 */
function overBundles<T extends Record<string, number>>(
  fn: (ctx: BundleCheck) => T,
  run: BundleRun,
  bundles: readonly string[],
): T {
  const many = bundles.length > 1;
  const ctxFor = (abs: string, i: number): BundleCheck => {
    const bundle = run.frame.bundle(abs);
    const label = (text: string): string =>
      many && i > 0 ? `[${bundle.at}] ${text}` : text;
    return {
      ...run,
      bundle,
      others: bundles.filter((b) => b !== abs),
      label,
      annotate: (level, message, file, line) => {
        ghAnnotate(
          level,
          file === undefined ? label(message) : message,
          file,
          line,
        );
      },
      scan: bundleScan(run, bundle.abs),
    };
  };
  const [first, ...rest] = bundles;
  const total = { ...fn(ctxFor(first, 0)) };
  rest.forEach((abs, i) => {
    const next = fn(ctxFor(abs, i + 1));
    for (const key of Object.keys(next) as (keyof T)[])
      (total as Record<keyof T, number>)[key] =
        (total[key] ?? 0) + (next[key] ?? 0);
  });
  return total;
}

/**
 * Re-derive a compiled artifact's references from its SPEC, and report the dead
 * ones — the half of #173 that deleting the write-on-error did not close.
 *
 * 🔴 THE HOLE. `lint` verifies the integrity HASH, which answers "is this file
 * still what the spec compiled to" and says nothing about whether the things it
 * NAMES still exist. So a `CLAUDE.md` committed while its refs were live stays
 * green forever after the referenced file is deleted: `compile` errors, `lint`
 * prints "hash valid — All compiled files intact" and exits 0. Reproduced:
 *
 *     $ testbud compile CLAUDE.md.spec.ts
 *     ✗ [stale-file] File not found: "docs/guide.md"
 *     $ testbud lint .
 *     ✓ CLAUDE.md — hash valid       # exit 0
 *
 * The reporter named this residue himself when filing #173 and I deferred it;
 * it is the gap between what `README.md` promises of `lint` ("the CI gate …
 * broken refs") and what it checked. A hash is an integrity claim, not a
 * reference claim, and the two were being read as one.
 *
 * Cost is bounded: only specs whose compiled target actually EXISTS are loaded,
 * so a repo with no specs does no extra work at all.
 */
/**
 * A spec that cannot be compiled is `compile`'s finding — except a skill spec
 * that wrote a fence: the skill still starts its agent and nothing verifies
 * either half any more, so `lint` names both rather than stay silent. Read from
 * the SKILL.md as well as the agents, so deleting the agent does not silence it.
 * Null when there is nothing to say.
 */
function unloadedFenceFindings(
  at: { readonly root: string; readonly target: string; readonly spec: string },
  why: string,
): SpecCompileFindings | null {
  if (basename(at.target) !== "SKILL.md") return null;
  const unchecked = uncheckedFence(at);
  return unchecked.length === 0
    ? null
    : {
        errors: unchecked.map((what) => ({
          type: "skill-fence" as const,
          message: `the spec cannot be compiled, so ${what} is not checked (${why}).`,
        })),
        budget: [],
      };
}

/** The fenced files a spec stamped: the skill that starts an agent, and each agent. */
function uncheckedFence(at: {
  readonly root: string;
  readonly target: string;
  readonly spec: string;
}): readonly string[] {
  const specFile = repoPath(at.root, at.spec);
  const named = skillNamesFence(
    readIfPresent(at.root, at.target) ?? "",
    specFile,
  );
  const agents = readFenceAgents(fenceAgentGlobs(ADAPTERS), at.root);
  return [
    ...(named === null ? [] : [`${at.target}, which starts agent "${named}"`]),
    ...agentsStampedFrom(agents, specFile).map((p) => `its fence agent ${p}`),
  ];
}

async function checkSpecRefs(
  excludes: ExcludeSet,
  config: TestbudConfig | undefined,
  rules: RuleResolver,
  silent: boolean,
  dialect: HarnessDialect,
): Promise<{ issues: number; errors: number; budgetErrors: number }> {
  // Both rules are resolved per compiled target below (`overrides`). The scan
  // is skipped only when neither can fire anywhere. `compile-budget` is
  // reported here only at "error": at its default it is a compile-time
  // warning, and `lint` printed nothing about size before the rule had a name
  // — the default output does not change.
  if (!rules.mayFire("spec-refs") && !rules.mayFire("compile-budget"))
    return { issues: 0, errors: 0, budgetErrors: 0 };
  const derived: {
    readonly target: string;
    readonly specPath: string;
    readonly findings: SpecCompileFindings;
  }[] = [];
  // The sibling agent names, collected on first use: a repo whose specs never
  // ask for them never pays for the walk.
  let agentNames: readonly string[] | undefined;
  const knownAgents = async () =>
    (agentNames ??= await collectAgentNames(excludes));
  const derivedFindings = async (
    spec: AnySpec,
    specPath: string,
  ): Promise<SpecCompileFindings | null> => {
    try {
      return await specCompileErrors(spec, specPath, {
        root: excludes.root,
        dialect,
        config,
        knownAgents,
      });
    } catch {
      // A spec that will not load is `compile`'s finding, not this one's —
      // reporting it here would double-report and blame the wrong command.
      return null;
    }
  };
  for (const specPath of findSpecs(excludes)) {
    const target = specPath.replace(/\.spec\.ts$/, "");
    if (!existsSync(target)) continue; // never compiled — `compile` reports it
    const spec = await loadSpec(specPath);
    const unloaded = (why: string) =>
      unloadedFenceFindings(
        { root: excludes.root, target, spec: specPath },
        why,
      );
    const findings = spec
      ? ((await derivedFindings(spec, specPath)) ??
        unloaded("compiling it threw"))
      : unloaded(specLoadFailureReason() ?? "reason unavailable");
    if (findings !== null) derived.push({ target, specPath, findings });
  }
  const messages = (
    pick: (f: SpecCompileFindings) => readonly CompileError[],
  ) =>
    derived.flatMap((d) =>
      pick(d.findings).map((e) => ({
        target: d.target,
        msg: `${d.target}: ${e.message} (from ${d.specPath})`,
      })),
    );
  const found = graded(
    rules,
    "spec-refs",
    messages((f) => f.errors),
    (m) => m.target,
  );
  const overBudget = graded(
    rules,
    "compile-budget",
    messages((f) => f.budget),
    (m) => m.target,
  ).filter((m) => m.sev === "error");
  if (found.length > 0 && !silent) console.log("\nSpec reference check:\n");
  for (const f of found) {
    const shown = markOf(f);
    shown.emit(f.msg, { silent });
    if (!silent) ghAnnotate(shown.level, shown.note(f.msg));
  }
  if (overBudget.length > 0 && !silent)
    console.log("\nCompile budget check (compile-budget):\n");
  overBudget.forEach((f) => {
    const shown = markOf(f);
    shown.emit(f.msg, { silent });
    if (!silent) ghAnnotate(shown.level, shown.note(f.msg));
  });
  return { ...tally(found), budgetErrors: overBudget.length };
}

/**
 * The ONE spec-type dispatcher, in the only shape both directions can share:
 * errors, no writing. `compile` reaches its compilers through the
 * `compile*ToFile` wrappers (which write and print); `checkSpecRefs` reaches the
 * SAME compilers through this, because a read must never write.
 *
 * Why it exists (#190): `checkSpecRefs` used to call `compileInstructionFile` directly and
 * skip every other spec type, so a SKILL.md / subagent / railway artifact
 * committed with a since-deleted reference hashed cleanly against its own header
 * forever — `lint` green, `compile` red. Measured on this repo:
 * `examples/SKILL.md.spec.ts` names `skills/enforce-rules-format/SKILL.md`, which
 * does not exist (the skill lives under `.claude/skills/`), and `lint` reported
 * `hash valid`.
 *
 * A switch rather than a per-type "ref accessor": every compiler already
 * returns the same `errors: CompileError[]`, so there is nothing to normalize —
 * only the options differ. Exhaustive over `SpecKind`, so a new spec kind is a
 * tsc error here instead of a silent skip, which is the failure this closes.
 */
/** What re-deriving a spec's compile findings needs besides the spec itself. */
interface SpecCompileContext {
  /** The project root the spec's references resolve against. */
  readonly root: string;
  readonly dialect: HarnessDialect;
  readonly config: TestbudConfig | undefined;
  /**
   * Every agent defined in the project, asked for only by the kinds that
   * delegate. A thunk, so no kind can be handed an empty list by forgetting to
   * collect it first.
   */
  readonly knownAgents: () => Promise<readonly string[]>;
}

async function specCompileErrors(
  spec: AnySpec,
  specPath: string,
  { root, dialect, config, knownAgents }: SpecCompileContext,
): Promise<SpecCompileFindings> {
  const basePath = root;
  // The compiled file this spec writes — `overrides` resolve at its path.
  const target = specPath.replace(/\.spec\.ts$/, "");
  switch (spec._specType) {
    case "claude": {
      const r = await compileInstructionFile(spec, {
        basePath,
        specFile: specPath,
        dialect,
        maxRules: config?.maxRules,
        maxTokens: config?.maxTokens,
        maxSectionLines: config?.maxSectionLines,
        catalogOnly: config?.catalogOnly,
        linters: config?.linters,
        ...compileBudgetOptions(config, target),
      });
      // A size finding is `compile-budget`'s, not a dead reference: split by
      // IDENTITY against the compiler's own list, never by the type's name.
      return {
        errors: r.errors.filter((e) => !r.budgetFindings.includes(e)),
        budget: r.errors.filter((e) => r.budgetFindings.includes(e)),
      };
    }
    case "skill": {
      const specFile = repoPath(root, specPath);
      const r = await compileSkill(spec, {
        basePath,
        specFile,
        dialect,
        fence: skillFenceFor(root, target, specFile),
      });
      // The integrity walk does not reach every skill home, so a fenced pair is
      // compared here, both halves: either one edited is a skill that runs
      // with tools it does not promise.
      const drift =
        r.companion === null
          ? []
          : [
              ...skillDrift(
                { path: target, markdown: r.markdown },
                readIfPresent(root, target),
              ),
              ...companionDrift(
                r.companion,
                readIfPresent(root, r.companion.path),
              ),
            ];
      return {
        errors: [
          ...r.errors,
          ...drift.map((message) => ({
            type: "skill-fence" as const,
            message,
          })),
        ],
        budget: [],
      };
    }
    case "agent":
      return {
        errors: (
          await compileAgent(spec, {
            basePath,
            specFile: specPath,
            dialect,
            catalogOnly: config?.catalogOnly,
            linters: config?.linters,
          })
        ).errors,
        budget: [],
      };
    case "railway":
      return {
        errors: compileRailway(spec, {
          specFile: specPath,
          knownAgents: await knownAgents(),
        }).errors,
        budget: [],
      };
    case "pipeline":
      // A typed pipeline compiles through the railway it carries, so its
      // references are that railway's.
      return {
        errors: compileRailway(spec.railway, {
          specFile: specPath,
          knownAgents: await knownAgents(),
        }).errors,
        budget: [],
      };
  }
}

/**
 * What re-deriving one spec found, split by the rule that owns it: dead
 * references (`spec-refs`) and, for an instruction spec under
 * `compile-budget: "error"`, size budgets (`compile-budget`).
 */
interface SpecCompileFindings {
  readonly errors: readonly CompileError[];
  readonly budget: readonly CompileError[];
}

/**
 * The `compile-budget` rule, as `compileInstructionFile` options: its severity at the
 * compiled `target` (`overrides` applied) and any thresholds `rules` set. The
 * ONE translation, so `compile` (which writes) and `lint` (which re-derives)
 * can never measure against different numbers.
 */
function compileBudgetOptions(
  config: Readonly<TestbudConfig> | undefined,
  target: string,
): Pick<
  CompileInstructionFileOptions,
  "budgetSeverity" | "maxEntryChars" | "maxSectionChars" | "maxRulesChars"
> {
  const rule = config?.rules?.["compile-budget"];
  // No config at all (a programmatic caller, a missing file) is the default.
  if (rule === undefined) return { budgetSeverity: "warn" };
  return {
    budgetSeverity: ruleResolver(
      config?.rules ?? DEFAULT_CONFIG.rules,
      config?.overrides,
    ).severityAt("compile-budget", target),
    ...ruleOptions<CompileBudgetConfig>(rule),
  };
}

/**
 * Write a compiled artifact. Accepts ONLY a {@link StampedMarkdown}, so a body
 * that failed to compile cannot reach the disk — there is no stamp to pass.
 *
 * This replaces four copies of `writeFileSync(path, markdown)` that ran BEFORE
 * their error check (#173, reproduced in the skill/subagent/railway/generator
 * compilers after the CLAUDE.md one was fixed). Guarding four call sites would
 * have left the fifth writable; the type leaves nothing to remember.
 */
function writeArtifact(outputPath: string, artifact: StampedMarkdown): void {
  writeFileSync(resolve(process.cwd(), outputPath), artifact);
}

async function lintChecks(
  args: Readonly<{
    restArgs: string[];
    flags: string[];
    excludes: ExcludeSet;
    config: TestbudConfig | undefined;
  }>,
): Promise<LintCounts> {
  const { restArgs, flags, excludes, config } = args;
  // The project root the CLI resolved once; the excludes are rooted at it.
  const root = excludes.root;
  const summary = flags.includes("--summary");
  const json = flags.includes("--json");
  const silent = summary || json;

  // P0-2: scope the surface checks (subagent contracts, skill resources, MCP, …)
  // to an explicit DIRECTORY target when one is given, instead of always scanning
  // the whole working dir and reporting surfaces the user didn't point at. Only a
  // SINGLE existing directory narrows; a file / several paths / none → cwd, so
  // bare `testbud lint` (the CI-common case) stays byte-identical. scanPlugin
  // reads only under this root, so a surface outside it can never enter the report.
  // Computed BEFORE the harness resolves so auto-detection keys on the TARGET, not
  // cwd — `lint path/to/codex-repo` picks that repo's harness, not the caller's.
  const positional = restArgs.filter((a) => !a.startsWith("--"));
  const scanRoot =
    positional.length === 1 &&
    existsSync(positional[0]) &&
    lstatSync(positional[0]).isDirectory()
      ? resolve(positional[0])
      : root;

  // Resolve the active harness ONCE so the harness-specific checks below run
  // against the right adapter's dialect (tool/event catalogs) and surfaces —
  // not a hard-coded Claude Code default. A subagent-surface rule reports n/a
  // on a harness without subagents (Codex) rather than scanning nothing. Detect
  // against `scanRoot` (the target), so a scoped scan of another-harness repo
  // uses that repo's layout/dialect. Resolved BEFORE discovering instruction
  // files so the integrity sweep can include the harness's subagent dir (E2).
  const harnessFlag = harnessFlagFrom(flags);
  const lintSelection = resolveHarnessSelection({
    root: scanRoot,
    flag: harnessFlag,
    configHarness: declaredHarnessNames(config?.harnesses),
  });
  // `lint` never prompts and never guesses (#1025): no harness chosen is the
  // fix line and exit 2 — except `--summary`, the session-start line, which
  // must not vanish behind `2>/dev/null || true`: it prints the fix and exits 0.
  if (isNeedsChoice(lintSelection)) {
    const fix = harnessRefusal(lintSelection, { target: scanRoot, cwd: root });
    if (summary) {
      console.log(fix);
      stopRun(EXIT.ok);
    }
    console.error(fix);
    stopRun(EXIT.cannotRun);
  }
  const adapter = lintSelection.adapter;
  if (!silent) {
    console.log(harnessLine(adapter.name, lintSelection.basis));
    if (lintSelection.kind === "several")
      console.log(`⚠ ${lintSelection.notice}`);
  }

  // 🔴 WHICH ROOTS GET SCORED, and saying so either way (#185).
  //
  // Every per-surface check reads ONE root, so a monorepo with `skills/` plus
  // `plugins/*/skills/` scored only the first and said nothing — measured at 2
  // findings reported against 4 real ones, exit 0. A skipped surface that is not
  // announced reads as a clean surface.
  //
  // Default stays ROOT-ONLY on purpose: descending by default would start
  // scoring vendored third-party corpora (this repo's own `test/dogfood/` holds
  // pinned real plugins), and scoring someone else's plugin as if it were yours
  // is the false positive that gets a gate turned off. So the DEFAULT fixes the
  // SILENCE, and `bundles: "all"` fixes the COVERAGE — one exit code over the
  // whole repo, which is what a CI gate needs.
  const nestedBundles = discoverNestedBundles(scanRoot, excludes);
  const scoreAll = flags.includes("--bundles=all") || config?.bundles === "all";
  const lintRoots = scoreAll ? [scanRoot, ...nestedBundles] : [scanRoot];
  // ONE frame for the whole run (#281): every path a check prints or annotates is
  // relative to it, and config globs resolve from it — whichever bundle is being
  // scored. Built here, once, instead of each option re-deriving its own root.
  const frame = frameFor(root, scanRoot);
  const rules = ruleResolver(
    config?.rules ?? DEFAULT_CONFIG.rules,
    config?.overrides,
  );
  const run: BundleRun = { config, rules, silent, adapter, excludes, frame };
  if (!silent && nestedBundles.length > 0) {
    const rel = nestedBundles.map((b) => relative(scanRoot, b) || b);
    console.log(
      scoreAll
        ? `\nScoring ${String(lintRoots.length)} bundles: the root + ${rel.join(", ")}`
        : // A notice about the run's scope, not a finding: no `⚠` (#767).
          `\nℹ ${String(nestedBundles.length)} nested bundle(s) discovered but NOT scored: ${rel.join(", ")}\n` +
            `  Their skills/agents/hooks are not in the counters below. Add \`"bundles": "all"\` to ` +
            `.testbudrc.json (or pass --bundles=all) to score them in this run.`,
    );
  }

  // Discover the compiled files whose integrity is verified. Include the active
  // harness's subagent dir (dogfood E2): a compiled `agents/<name>.md` carries a
  // testbud hash, but the default glob only matched CLAUDE/AGENTS/SKILL, so a
  // hand-edit of a compiled subagent slipped past `lint`. A hand-written agent
  // (no hash header) stays a no-op, and require-instructions-spec is filename-
  // scoped to CLAUDE/AGENTS so agents are never falsely flagged as spec-less.
  const files = findInstructionFiles(
    restArgs,
    excludes,
    adapter.layout.surfaces.agent ?? "",
  );

  // 1. Verify hashes and structure
  if (!silent) {
    if (files.length > 0) {
      console.log("Verifying compiled files...\n");
    } else {
      console.log("No compiled instruction files found.\n");
    }
  }
  const pathResult =
    files.length > 0
      ? check(root, frame, files, silent, config)
      : { valid: true, missingFiles: 0, validationErrors: 0 };

  // 1b. Verify inline + frontmatter rules in every instruction file (#974).
  // See verifyMarkdownModeRules / docs/verifying-instruction-files.md.
  const md = verifyMarkdownModeRules(frame, files, { silent, config, rules });
  const { inlineErrors, inlineRules, frontmatterErrors, frontmatterRules } = md;

  // 2. Coverage gaps (discover)
  if (!silent) console.log("\nLinter rule coverage:\n");
  const coverage = discover(excludes, silent);

  // 3. Duplicate rule detection (NCD). Scope to the requested files when
  // lint was invoked with explicit paths, so targeted CI checks don't
  // fail on unrelated duplicates elsewhere in the repo.
  if (!silent) console.log("\nDuplicate rule detection:\n");
  const dupRule = "duplicate-rules";
  const dups = await findDuplicateRules(
    excludes,
    0.3,
    silent,
    restArgs.length > 0 ? files : undefined,
    (specPath) => rules.severityAt(dupRule, specPath),
    dupRule,
  );

  // 4. Guidance rule count (strengthen suggestions moved to /strengthen skill)
  const guidanceCount = await countGuidanceRules(excludes, silent);

  // 5. Integrity (hand-edit detection via SHA-256 hash). Not a rule and not
  // configurable: a compiled file edited after compile is FATAL, like a parse
  // error — the run cannot trust what the file says it was compiled from.
  if (!silent) console.log("\nIntegrity check:\n");
  checkIntegrityForFiles(root, files, { silent, frame });
  // Compiled skills and agents, read off the one scan — the file walk above
  // skips dot folders, so a `.claude/skills` or `.claude/agents` file was
  // never checked. A file the walk already checked is not reported twice.
  const walked: ReadonlySet<string> = new Set(
    files.map((f) => resolve(root, f)),
  );
  overBundles((ctx) => checkCompiledUnitIntegrity(ctx, walked), run, lintRoots);

  // 6. Coverage thresholds (gates CI when severity is "error")
  const coverageErrors = await checkCoverageThresholds(
    excludes,
    coverage,
    config,
    silent,
  );

  // 7. Orphan docs check — OPT-IN (the `orphans` block in .testbudrc.json is
  // the on-switch). "Unreferenced" only means "rot" for a hand-cross-linked
  // corpus; on a nav-managed doc site (Docusaurus/MkDocs) the page graph lives
  // in config, not inline links, so an unconditional scan is ~all false
  // positives there (an OSS sweep confirmed it). So we scan only when the repo
  // declares the block; its `include` defaults to docs/ (research/ etc. are
  // opted into explicitly). `enforce("testbud/orphan-docs")` in a spec only
  // validates the rule NAME — the block is what drives the scan.
  // 🔴 SEVERITY IS READ, not just the block's presence (#181). `orphan-docs` had
  // a declared meta and a documented severity, and nothing ever read it: both
  // `"warn"` and `"off"` still exited 1, so a repo could only choose between an
  // always-blocking check and deleting the `orphans` block. `warn` now reports
  // without touching the exit code and `false`/`"off"` skips the scan, exactly
  // like every other rule.
  const orphanRule = "orphan-docs";
  const orphansCfg = rules.mayFire(orphanRule) ? config?.orphans : undefined;
  if (!silent) console.log("\nOrphan docs check:\n");
  let orphanReport: ReturnType<typeof findOrphanDocs> = {
    include: [],
    totalDocs: 0,
    referencedDocs: [],
    orphans: [],
  };
  if (orphansCfg) {
    const found = findOrphanDocs({
      basePath: root,
      include: orphansCfg.include,
      // The repo-wide `exclude`: an excluded corpus is neither an orphan
      // candidate nor a source of references that keep a doc alive (#192).
      repoExclude: excludes.globIgnore,
      // Exempt every registered harness's surface files (instruction file,
      // SKILL.md, subagents, commands) as orphan candidates — layout-driven so
      // core carries no harness literal (see src/core/orphans.ts).
      layouts: ADAPTERS.map((a) => a.layout),
    });
    // Per doc: an `overrides` entry with `orphan-docs` off drops it from the
    // report (it still counts as a doc that references others).
    const orphanGraded = graded(
      rules,
      orphanRule,
      found.orphans.map((doc) => ({ doc })),
      (o) => o.doc,
    );
    orphanReport = { ...found, orphans: orphanGraded.map((o) => o.doc) };
    // One line carries every orphan, printed with the worst level's glyph; it
    // is recorded once per level present, so each doc keeps its own grade.
    const orphanKind = orphanGraded.some((o) => o.sev === "error")
      ? "error"
      : "warning";
    countsByKind(orphanGraded).forEach(({ kind, count }) => {
      recordFinding(
        {
          rule: orphanRule,
          kind,
          message: `[${orphanRule}] ${String(count)} orphan doc(s)`,
        },
        count,
      );
    });
    if (!silent) {
      for (const line of formatOrphanReport(
        orphanReport,
        orphanRule,
        markFor(orphanKind),
      ).split("\n")) {
        console.log(`  ${line}`);
      }
    }
  } else if (!silent) {
    console.log(
      "  ⊘ not enabled — add an `orphans` block to .testbudrc.json to opt in (scans docs/ by default)",
    );
  }

  // 7b. Untested-surface check — skills/agents/hooks shipping without a test or
  // eval. Warning by default (a nudge, exit 0); set rules.untested-{skill,agent,
  // hook} to "error" to gate CI. See src/test-coverage.ts and docs/rules/.
  // A compiled artifact's refs, re-derived from its spec — the hash says the file
  // is unchanged, not that what it names still exists (#173).
  const specRefs = await checkSpecRefs(
    excludes,
    config,
    rules,
    silent,
    adapter.dialect,
  );

  const untested = overBundles(checkUntestedSurfaces, run, lintRoots);

  // 7c. Subagent tool-contract check — cross-reference each subagent's `tools:`
  // rail against the harness catalog (the moat). n/a on a harness with no
  // subagents. Off by default unless a severity is configured; warning surfaces
  // a typo/never-available tool, error gates CI.
  const toolContract = overBundles(checkSubagentToolContracts, run, lintRoots);

  // 7d. Hook-event check — a hook registered under an event the harness doesn't
  // define never fires. High-precision (close typos only). Off unless configured.
  const hookEvents = overBundles(checkHookEvents, run, lintRoots);

  // 7e. Subagent-frontmatter check — a subagent missing required frontmatter
  // (name + description) won't register. n/a on a harness with no subagents.
  const frontmatter = overBundles(checkFrontmatterSchema, run, lintRoots);

  // 7f. MCP-config check — a declared MCP server with no command/url can't start.
  const mcpConfig = overBundles(checkMcpConfig, run, lintRoots);

  // 7g. Skill-frontmatter — RECOMMEND explicit name/description on skills (a
  // reliable trigger surface). Best-practice nudge; skills load without it.
  const skillFm = overBundles(checkSkillFrontmatter, run, lintRoots);

  // 7h. MCP tool-resolution — an `mcp__server__tool` in a contract whose server
  // the plugin doesn't declare can't resolve (the MCP half of the tool moat).
  const mcpToolResolves = overBundles(checkMcpToolResolves, run, lintRoots);

  // 7i. Hook-script existence — a hook command referencing a missing script file
  // never runs. This comment used to add "matches Anthropic's own `claude plugin
  // validate`"; measured false on 2026-09-08 (Claude Code 2.1.263) — see
  // docs/rules/hook-script-exists.md and tools/measure-validate-overlap.mjs.
  const hookScripts = overBundles(checkHookScriptExists, run, lintRoots);

  // 7i². Hand-written hooks — every hook line testbud did not write, by name.
  const handWrittenHooks = overBundles(checkHandWrittenHooks, run, lintRoots);

  // 7j. Disallowed-tools — a `disallowedTools:` block-list typo blocks nothing
  // (the deny-side mirror of subagent-tool-contract; close-typo only).
  const disallowedTools = overBundles(checkDisallowedTools, run, lintRoots);

  // 7k. Description-overlap — two model-invocable skills with near-identical
  // descriptions collide in the selector (deterministic NCD precision proxy).
  const descriptionOverlap = overBundles(
    checkDescriptionOverlap,
    run,
    lintRoots,
  );

  // 7k². Skill-description-budget — a model-invocable skill whose description is
  // so long the trigger signal is buried (heuristic proxy; degrades recall +
  // precision). Generous 500-char budget; warn-tier, never gates.
  const descriptionBudget = overBundles(checkDescriptionBudget, run, lintRoots);

  // 7l. Frontmatter-valid — a `---` block that isn't valid YAML (warn; js-yaml is
  // stricter than some loaders, so verify before enforcing).
  const frontmatterValid = overBundles(checkFrontmatterValid, run, lintRoots);

  // 7m. MCP hook-target — a `type: mcp_tool` hook action that's incomplete or
  // targets an undeclared server (the moat applied to the hook surface).
  const mcpHookTargets = overBundles(checkMcpHookTargets, run, lintRoots);

  // 7o. Lethal-trifecta — a unit (subagent / model-invocable skill) whose tools
  // hold all three legs (read-private + ingest-untrusted + exfiltrate) is a
  // prompt-injection exfil path (Rule of Two). Capability SET-intersection.
  const lethalTrifecta = overBundles(checkLethalTrifecta, run, lintRoots);

  // 7p. The rules that are modules (src/rules/<id>.ts), each through the one
  // generic check. The LintReport keeps its per-rule wire keys until #390:
  // today the one module rule (the bundled-resource check) fills the
  // `skillResource*` pair below.
  const ruleModules = RULE_MODULES.map((rule) =>
    overBundles((ctx) => checkRuleModule(ctx, rule), run, lintRoots),
  ).reduce(
    (acc, t) => ({
      issues: acc.issues + t.issues,
      errors: acc.errors + t.errors,
    }),
    { issues: 0, errors: 0 },
  );

  // 7q. Skill-missing-fence — a SKILL.md opening with `name:`/`description:` but no
  // `---` fence loads as plain body (invisible — no name/description/trigger).
  const skillFence = overBundles(checkSkillMissingFence, run, lintRoots);

  // 7r. Plugin-dir-layout — functional surface dirs (skills/agents/commands) nested
  // inside the `.claude-plugin/` manifest dir where the harness can't see them.
  const pluginLayout = overBundles(checkPluginDirLayout, run, lintRoots);

  // 7s. Delegation-trifecta — a lethal trifecta that emerges across a delegation
  // edge (a subagent's own ∪ delegated-to capability) though no single unit trips it.
  const delegationTrifecta = overBundles(
    checkDelegationTrifecta,
    run,
    lintRoots,
  );

  // 7t. Hook-block-ineffective — a hook that looks like it blocks but silently
  // doesn't (block decision on a non-blocking event, or the legacy `decision`
  // field on a permission-gated event). The #1 verified hook pain (#19009).
  const hookBlock = overBundles(checkHookBlockIneffective, run, lintRoots);

  // 7u. Hook-matcher — a hook `matcher` that doesn't fire as written (tool-name
  // typo, an uncompilable or unreachable MCP pattern, one too narrow for real
  // server naming, or an undeclared MCP server).
  const hookMatcher = overBundles(checkHookMatcher, run, lintRoots);

  // 7v. Context creep — the always-loaded context against the harness's own
  // limits, then the baseline store over those findings. One store for the
  // whole run (bundles are keys inside it), so it runs ONCE over `lintRoots`.
  const contextCreep = checkContextCreep({
    ruleId: ALWAYS_LOADED_RULE,
    files: repoFiles(frame.root),
    scope: frame.bundle(scanRoot).at,
    severity: ruleSeverity<unknown>(config?.rules?.[ALWAYS_LOADED_RULE]),
    ...alwaysLoadedLimits(config),
    update: flags.includes("--update-baseline"),
    silent,
    measure: () =>
      lintRoots.map((abs) =>
        measuredBundle(frame.bundle(abs).at, abs, adapter),
      ),
    annotate: (level, message) => {
      ghAnnotate(level, message);
    },
  });

  // 7v'. Context truncation — each file loaded after launch (a folder's own
  // instruction file, a path-scoped or folder rule) against the harness's
  // per-file cut. Once over the repository, like context-creep; no baseline.
  const onDemand = checkOnDemandLimit({
    ruleId: ON_DEMAND_RULE,
    severityAt: (path) => rules.severityAt(ON_DEMAND_RULE, path),
    mayFire: rules.mayFire(ON_DEMAND_RULE),
    scope: frame.bundle(scanRoot).at,
    silent,
    harness: adapter.name,
    measure: () =>
      measureOnDemand(diskView(frame.root), adapter, {
        folderFiles: folderInstructionFiles(frame.root, adapter.layout),
        excludes,
        limit: onDemandLimit(config),
      }),
    annotate: (level, message) => {
      ghAnnotate(level, message);
    },
  });

  // 7w. Deprecated-key-files — an instruction spec still using `keyFiles`. Once
  // over the repository, like the ratchet: a nested bundle's spec would
  // otherwise be reported again by every bundle that encloses it.
  const keyFilesRule = "deprecated-key-files";
  const deprecatedKeyFiles = checkDeprecatedKeyFiles({
    severity: rules.mayFire(keyFilesRule) ? "warn" : false,
    severityAt: (path) => rules.severityAt(keyFilesRule, path),
    find: () => specsUsingKeyFiles(root, excludes.globIgnore),
    silent,
    rule: keyFilesRule,
    annotate: (level, message, path) => {
      ghAnnotate(level, message, frame.repo(resolve(root, path)));
    },
  });

  // 8. Validate testbud builder calls inside markdown code blocks — the
  // `doc-refs` rule, DEFAULT OFF. Illustrative blocks opt out via
  // `<!-- testbud:ignore -->` (single block) or `<!-- testbud:ignore-file -->`
  // (whole file). Same engine as spec.ts.
  //
  // 🔴 WHY OFF BY DEFAULT — the measurement, not a preference. Run across two
  // real repositories on 2026-08-19: 2 582 markdown files, 52 builder refs,
  // **0 true positives**, and every error it had ever raised was false — a
  // design note writing `cmd("npm test")` for a package that doesn't have that
  // script yet, a third-party `CLAUDE.md` captured verbatim as benchmark data.
  // The cause is structural: a fenced block in prose is a DRAWING of config, and
  // this pass read it as config. The consumer repo reached a clean `lint` only by
  // excluding a third of itself, after which the pass walked 604 files and found
  // 0 refs — fully inert, still paying for the walk. So it is now opt-in, and
  // when off the walk does not happen at all (that is the whole subtraction).
  //
  // ⚠️ Known gap for whoever improves it before flipping this back: the walker
  // globs without `dot`, so `.claude/**` — where real skills and agents live —
  // has never been scanned. The rule has never once looked at a deployed
  // instruction file; every ref it has ever judged was in prose.
  const docRefRule = "doc-refs";
  const docRefSeverity = rules.mayFire(docRefRule);
  if (!silent && docRefSeverity) console.log("\nMarkdown code block refs:\n");
  // 🔴 `config.exclude` REACHES THIS PASS. It did not, and that single omission is
  // why `lint` could not exit 0 on a repository that vendors other people's
  // markdown: this walker globs `**/*.md` from the repo root, so a third-party
  // `CLAUDE.md` captured verbatim as benchmark data was held to the same ref
  // validation as the repo's own docs — and the one config field documented to
  // stop exactly that ("vendored or benchmark fixtures the repo's own lint
  // shouldn't police") was never handed over.
  //
  // Measured on a consumer repo 2026-08-19: 9 broken refs, 8 of them inside a
  // directory the user had explicitly listed in `exclude`, all 9 still reported.
  // With no way to reach 0 the step was made `continue-on-error: true`, and a lint
  // whose exit code is discarded gates nothing — after which hand-written CI steps
  // grew to do the gating instead. One unpassed argument, that whole chain.
  const docRefFound: DocRefReport = docRefSeverity
    ? findDocRefs({ basePath: root, ignore: excludes.globIgnore })
    : {
        filesScanned: 0,
        filesIgnored: 0,
        blocksIgnored: 0,
        refs: [],
        errors: [],
        unverified: 0,
        placeholders: 0,
      };
  // Per file: an `overrides` entry may turn `doc-refs` off, or set its
  // severity, for a folder. Printed once per severity present, so a `✗` never
  // stands next to a finding that does not gate.
  const docRefErrors = graded(
    rules,
    docRefRule,
    docRefFound.errors,
    (e) => e.file,
  );
  const docRefReport = { ...docRefFound, errors: docRefErrors };
  // The "error" tier prints one `✗` line carrying the count; "warn" prints `ℹ`
  // and never counted (the exit code ignores it), so only the first is recorded.
  const docRefHard = docRefErrors.filter((e) => e.sev === "error").length;
  if (docRefHard > 0)
    recordFinding(
      {
        rule: docRefRule,
        kind: "error",
        message: `[${docRefRule}] ${String(docRefHard)} broken ref(s)`,
      },
      docRefHard,
    );
  if (!silent && docRefSeverity) {
    const groups = (["error", "warn"] as const)
      .map((sev) => ({
        sev,
        errors: docRefErrors.filter((e) => e.sev === sev),
      }))
      .filter(
        (g, i, all) =>
          g.errors.length > 0 ||
          (i === 0 && all.every((x) => x.errors.length === 0)),
      );
    for (const g of groups) {
      const rendered = formatDocRefReport(
        { ...docRefFound, errors: g.errors },
        g.sev,
        docRefRule,
      );
      for (const line of rendered.split("\n")) {
        console.log(`  ${line}`);
      }
    }
  }
  // Per-line GitHub annotations for each broken doc ref — each carries file+line,
  // so GitHub renders it INLINE on the PR diff (not just in the summary blob).
  // Previously this check reported to stdout only; the inline/spec checks already
  // annotate per-line, so this closes the gap that left doc-ref findings invisible
  // on the PR. CI-only (isGitHubActions); skipped under --json/--summary.
  if (isGitHubActions() && !silent && docRefSeverity) {
    for (const e of docRefReport.errors) {
      const shown = markOf(e);
      ghAnnotate(
        shown.level,
        shown.note(`${e.kind}("${e.value}") — ${e.message}`),
        frame.repo(resolve(root, e.file)),
        e.line,
      );
    }
  }

  // 9. Verify code-shaped symbol references live (see src/refs.ts).
  const symbolRefErrors = await verifyMarkdownSymbols(frame, files, {
    silent,
    rules,
  });

  // 10. Check `testbud:mcp server#tool` marks against the MCP config — a read:
  // lint never starts a server (#949). See verifyMarkdownMcpRefs.
  const mcpRefErrors = verifyMarkdownMcpRefs(frame, files, {
    silent,
    mcp: standaloneMcpFile(diskView(process.cwd()), adapter.layout),
    rules,
  });

  const report: LintCounts = {
    validationErrors: pathResult.validationErrors,
    inlineErrors,
    inlineRules,
    frontmatterErrors,
    frontmatterRules,
    specRefIssues: specRefs.issues,
    specRefErrors: specRefs.errors,
    compileBudgetErrors: specRefs.budgetErrors,
    duplicatePairs: dups.pairCount,
    duplicateSeverity: dups.errorPairs > 0 ? "error" : "warn",
    coverageEnabled: coverage.enabled,
    coverageDocumented: coverage.documented,
    strengthenSuggestions: guidanceCount,
    coverageErrors,
    orphanCount: orphanReport.orphans.length,
    orphanSeverity: orphanReport.orphans.some(
      (doc) => rules.severityAt("orphan-docs", doc) === "error",
    )
      ? "error"
      : "warn",
    untestedSurfaces: untested.untested,
    untestedErrors: untested.errors,
    toolContractIssues: toolContract.issues,
    toolContractErrors: toolContract.errors,
    hookEventIssues: hookEvents.issues,
    hookEventErrors: hookEvents.errors,
    frontmatterSchemaIssues: frontmatter.issues,
    frontmatterSchemaErrors: frontmatter.errors,
    mcpConfigIssues: mcpConfig.issues,
    mcpConfigErrors: mcpConfig.errors,
    skillFrontmatterIssues: skillFm.issues,
    skillFrontmatterErrors: skillFm.errors,
    mcpToolIssues: mcpToolResolves.issues,
    mcpToolErrors: mcpToolResolves.errors,
    hookScriptIssues: hookScripts.issues,
    hookScriptErrors: hookScripts.errors,
    handWrittenHookIssues: handWrittenHooks.issues,
    handWrittenHookErrors: handWrittenHooks.errors,
    disallowedToolIssues: disallowedTools.issues,
    disallowedToolErrors: disallowedTools.errors,
    descriptionOverlapIssues: descriptionOverlap.issues,
    descriptionOverlapErrors: descriptionOverlap.errors,
    descriptionBudgetIssues: descriptionBudget.issues,
    descriptionBudgetErrors: descriptionBudget.errors,
    frontmatterValidIssues: frontmatterValid.issues,
    frontmatterValidErrors: frontmatterValid.errors,
    mcpHookIssues: mcpHookTargets.issues,
    mcpHookErrors: mcpHookTargets.errors,
    lethalTrifectaIssues: lethalTrifecta.issues,
    lethalTrifectaErrors: lethalTrifecta.errors,
    skillResourceIssues: ruleModules.issues,
    skillResourceErrors: ruleModules.errors,
    skillFenceIssues: skillFence.issues,
    skillFenceErrors: skillFence.errors,
    pluginLayoutIssues: pluginLayout.issues,
    pluginLayoutErrors: pluginLayout.errors,
    delegationTrifectaIssues: delegationTrifecta.issues,
    delegationTrifectaErrors: delegationTrifecta.errors,
    hookBlockIssues: hookBlock.issues,
    hookBlockErrors: hookBlock.errors,
    hookMatcherIssues: hookMatcher.issues,
    hookMatcherErrors: hookMatcher.errors,
    contextCreepIssues: contextCreep.issues,
    contextCreepErrors: contextCreep.errors,
    contextCreepNotes: contextCreep.notes,
    onDemandIssues: onDemand.issues,
    onDemandErrors: onDemand.errors,
    deprecatedKeyFilesIssues: deprecatedKeyFiles.issues,
    deprecatedKeyFilesErrors: deprecatedKeyFiles.errors,
    // Only the "error" tier gates. At "warn" the findings are printed and
    // annotated, and the exit code is untouched — same contract as every other
    // opt-in rule here.
    docRefErrors: docRefErrors.filter((e) => e.sev === "error").length,
    symbolRefErrors,
    mcpRefErrors,
    files,
  };
  return report;
}

/**
 * `lint`: run every check with the run's finding ledger open, then report.
 *
 * 🔴 The totals are a fold over the finding lines the checks printed (#767,
 * after #183), and `--json` carries that same list beside them — so the log's
 * summary, the log's `✗`/`⚠` lines and the JSON cannot disagree: they are one
 * record, not counters kept in step with a printer.
 */
async function runLint(
  restArgs: string[],
  flags: string[],
  excludes: ExcludeSet,
  config?: TestbudConfig,
): Promise<LintReport> {
  const summary = flags.includes("--summary");
  const json = flags.includes("--json");
  const {
    value: report,
    findings,
    fatal,
  } = await withFindingLedger(() =>
    lintChecks({ restArgs, flags, excludes, config }),
  );
  const reported: LintReport = {
    ...report,
    findings: findings.map(asLintFinding),
    fatal,
    totals: findingTotals(findings, fatal),
  };

  writeJsonOut(reported, flags, summary || json);
  printLintResult(reported, { summary, json, root: excludes.root });
  return reported;
}

// `--json-out=<file>` writes the JSON to disk while stdout keeps the
// human-readable run — one scan, both artefacts (#182). A CI job needed both
// (the log is what a human opens; the JSON is what the PR comment is built
// from) and had to scan the repo TWICE to get them, which is the same work
// done twice and grows with the corpus.
function writeJsonOut(
  reported: LintReport,
  flags: readonly string[],
  silent: boolean,
): void {
  const jsonOutFlag = flags.find((f) => f.startsWith("--json-out="));
  if (jsonOutFlag) {
    const dest = resolve(jsonOutFlag.slice("--json-out=".length));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, `${JSON.stringify(lintJson(reported), null, 2)}\n`);
    if (!silent) console.log(`\n✓ JSON report written to ${dest}`);
  }
}

/** The run's report on stdout: the session line, the JSON, or the summary. */
function printLintResult(
  reported: LintReport,
  o: Readonly<{ summary: boolean; json: boolean; root: string }>,
): void {
  const { summary, json, root } = o;
  if (summary) {
    printLintSummary(reported);
    // #475: the session-start path also says when the local audit is overdue.
    // Only here — plain `lint` and CI never print it.
    const auditLine = lastAuditLine(
      parseLastAudit(
        readTextOrUndefined(resolve(root, TESTBUD_DIR, LAST_AUDIT_FILE)),
      ),
      new Date(),
    );
    if (auditLine) console.log(auditLine);
  } else if (json) {
    console.log(JSON.stringify(lintJson(reported), null, 2));
  } else {
    // The one number a reader can quote. Counting `⚠` lines gives a DIFFERENT
    // number, because some checks print one line per finding and others one line
    // carrying a count — so the log now states the finding total outright rather
    // than leaving the reader to infer it from line shapes.
    console.log(
      `\n${summaryLine(reported.totals, exitCodeFor(lintEndReason(reported)))}`,
    );
  }
}

/** Single-line lint summary for SessionStart hooks — minimal token cost. */
/**
 * The summary line's text. Never "clean" while `lint` counted a finding: a check
 * this list does not name still shows as a count, because the session-start
 * hook reads this line and ignores the exit code.
 */
export function summaryText(
  parts: readonly string[],
  findings: number,
): string {
  if (parts.length > 0) return parts.join(" / ");
  return findings > 0
    ? `${String(findings)} finding(s), run \`testbud lint\` for details`
    : "clean";
}

function printLintSummary(report: LintReport): void {
  const parts: string[] = [];
  if (report.totals.fatal > 0)
    parts.push(
      `${String(report.totals.fatal)} fatal (a missing path, or a compiled file edited by hand)`,
    );
  if (report.validationErrors > 0)
    parts.push(`${String(report.validationErrors)} validation errors`);
  if (report.inlineErrors > 0)
    parts.push(`${String(report.inlineErrors)} inline errors`);
  if (report.frontmatterErrors > 0)
    parts.push(`${String(report.frontmatterErrors)} frontmatter errors`);
  if (report.duplicatePairs > 0)
    parts.push(`${String(report.duplicatePairs)} duplicates`);
  if (report.orphanCount > 0)
    parts.push(`${String(report.orphanCount)} orphan docs`);
  if (report.untestedSurfaces > 0)
    parts.push(`${String(report.untestedSurfaces)} untested surfaces`);
  if (report.docRefErrors > 0)
    parts.push(`${String(report.docRefErrors)} broken doc refs`);
  if (report.symbolRefErrors > 0)
    parts.push(`${String(report.symbolRefErrors)} broken symbol refs`);
  if (report.mcpRefErrors > 0)
    parts.push(`${String(report.mcpRefErrors)} broken MCP refs`);
  const undocumented = report.coverageEnabled - report.coverageDocumented;
  if (undocumented > 0)
    parts.push(`${String(undocumented)} undocumented rules`);
  if (report.strengthenSuggestions > 0)
    parts.push(
      `${String(report.strengthenSuggestions)} guidance (run /strengthen to upgrade)`,
    );
  const truncated =
    report.onDemandIssues > 0
      ? [
          `${String(report.onDemandIssues)} truncated instruction file(s) (split them)`,
        ]
      : [];
  console.log(
    `testbud: ${summaryText([...parts, ...truncated], report.totals.findings)}`,
  );
  // One extra line per note, only when there is one: the command to record or
  // migrate the baseline reaches the agent through the session-start hook.
  report.contextCreepNotes.forEach((note) => {
    console.log(`testbud: note — ${note}`);
  });
}

function collectDocumentedRules(excludes: ExcludeSet): Set<string> {
  const documented = new Set<string>();
  const mdFiles = globSync("**/CLAUDE.md", {
    ignore: excludes.globIgnore,
    cwd: process.cwd(),
  });
  for (const mdFile of mdFiles) {
    const content = readFileSync(resolve(process.cwd(), mdFile), "utf-8");
    // Both compiled spellings (#351): an unverified claim is still documented.
    for (const m of content.matchAll(new RegExp(RULE_MARKER_SOURCE, "g"))) {
      documented.add(m[2]);
    }
  }
  return documented;
}

interface CoverageTotals {
  enabled: number;
  documented: number;
}

function printLinterCoverage(
  linter: { linter: string; rules: string[] },
  documentedRules: Set<string>,
  silent = false,
): CoverageTotals {
  const log = (msg: string): void => {
    if (!silent) console.log(msg);
  };
  const documented = linter.rules.filter((r) =>
    documentedRules.has(`${linter.linter}/${r}`),
  );
  const undocumented = linter.rules.filter(
    (r) => !documentedRules.has(`${linter.linter}/${r}`),
  );
  const pct =
    linter.rules.length > 0
      ? Math.round((documented.length / linter.rules.length) * 100)
      : 0;

  log(
    `  ${linter.linter}: ${String(documented.length)}/${String(linter.rules.length)} rules documented (${String(pct)}%)`,
  );

  if (documented.length > 0 && documented.length <= 10) {
    for (const r of documented) {
      log(`    ✓ ${linter.linter}/${r}`);
    }
  }

  if (undocumented.length > 0) {
    const show = undocumented.slice(0, 5);
    log(`    Top undocumented:`);
    // Not findings — a corpus statistic — so a neutral marker, never `✗`
    // (#767: five `✗` lines here sat above "0 error").
    for (const r of show) {
      log(`    · ${linter.linter}/${r}`);
    }
    if (undocumented.length > 5) {
      log(`    ... and ${String(undocumented.length - 5)} more`);
    }
  }
  log("");

  return { enabled: linter.rules.length, documented: documented.length };
}

function discover(excludes: ExcludeSet, silent = false): CoverageTotals {
  const log = (msg: string): void => {
    if (!silent) console.log(msg);
  };
  log("Scanning project for linter rules...\n");

  const result = generateTypes({ basePath: process.cwd() });
  const documentedRules = collectDocumentedRules(excludes);

  log("Detected linters:\n");

  let totalEnabled = 0;
  let totalDocumented = 0;

  for (const linter of result.linters) {
    const totals = printLinterCoverage(linter, documentedRules, silent);
    totalEnabled += totals.enabled;
    totalDocumented += totals.documented;
  }

  if (result.linters.length === 0) {
    log("  No linters detected.\n");
  }

  const totalPct =
    totalEnabled > 0 ? Math.round((totalDocumented / totalEnabled) * 100) : 0;
  log(
    `Coverage: ${String(totalDocumented)}/${String(totalEnabled)} rules documented (${String(totalPct)}%)`,
  );

  const advice = undocumentedRulesAdvice({
    enabled: totalEnabled,
    documented: totalDocumented,
  });
  if (advice.length > 0) log(["", ...advice].join("\n"));

  return { enabled: totalEnabled, documented: totalDocumented };
}

/** This package's own version (from the installed package.json). */
function getVersion(): string {
  try {
    // dist/cli.js → ../package.json (the package root).
    const pkg = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "..", "package.json"), "utf-8"),
    ) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** The dependency range to pin `testbud` to (the running CLI's major, e.g.
 * `^3`). Falls back to `latest` for the unreleased dev placeholder version. */
function testbudDepSpec(): string {
  const major = parseInt(getVersion(), 10);
  return Number.isFinite(major) && major > 0 ? `^${String(major)}` : "latest";
}

/** True when the file carries a testbud integrity hash (i.e. it is a compiled artifact we own,
 * safe to overwrite — not hand-written prose).
 *
 * 🔴 This used to read the FIRST LINE only. A compiled SKILL.md carries the header after its
 * frontmatter, so the first line is `---` and this returned false — testbud would have treated
 * its own compiled skill as hand-written prose and refused to overwrite it. The whole-file read
 * is the cost of not encoding the header's position in a fourth place. */
function targetHasHash(absPath: string): boolean {
  try {
    return findIntegrityHeader(readFileSync(absPath, "utf-8")) !== null;
  } catch {
    return false;
  }
}

/**
 * Single-target spec scaffolder — the small building block behind the `init`
 * verb, NOT the wizard. Creates exactly one sibling `<target>.spec.ts`: it
 * faithfully ADOPTS an existing hand-written instruction file (non-destructive —
 * never overwrites the markdown) or writes a blank starter for a greenfield
 * target. Called directly for `testbud init --target=<file>`, and once per
 * target by `setupPillar1`. The full onboarding (both layers, deps, CI, plugin)
 * is `setup()`.
 */
/** Classify an adoption target by its path: a `SKILL.md` is a skill, a file under
 * an `agents/` dir is a subagent, everything else is an instruction file. Used to
 * pick the right adopt function so `init --target=skills/x/SKILL.md` (the
 * per-surface path the audit report points at) makes a `skill()`/`experimental_agent()` spec. */
function surfaceKind(target: string): "skill" | "agent" | "instruction" {
  if (/^SKILL\.md$/i.test(basename(target))) return "skill";
  if (/(^|[/\\])agents[/\\]/.test(target)) return "agent";
  return "instruction";
}

function logAdoptedSurface(
  target: string,
  specPath: string,
  label: string,
  unmappedKeys: string[],
): void {
  const note =
    unmappedKeys.length > 0
      ? ` (review the // NOTE — unmapped frontmatter: ${unmappedKeys.join(", ")})`
      : "";
  console.log(
    `Adopted ${label} ${target} → ${specPath}${note}. ` +
      `Run \`testbud compile\` and review the diff.`,
  );
}

/** Discover existing skill (`skills/<x>/SKILL.md`) and subagent (`agents/<x>.md`)
 * surfaces — under the bare or `.claude/` roots — that don't yet have a spec, so
 * bare `testbud init` creates a spec for EVERY surface it can, not just the
 * instruction file. Shallow (top-level only) so it never walks node_modules or a
 * vendored plugin. CC paths are intentional here — `init` is the one composition
 * point allowed to know them (see adapter-aware-lint-rules). */
/** The files a scan read as documentation, relative to the scanned dir. */
function notLoadedPaths(report: ScanReport): readonly string[] {
  return (report.notLoadedAgents ?? []).map((n) => n.path);
}

/**
 * The files every declared harness reads as documentation under `cwd`, so
 * `init` does not adopt a README in an agents directory (#1149).
 */
function notLoadedAt(
  cwd: string,
  harnesses: readonly string[],
): readonly string[] {
  return harnesses.flatMap((name) => {
    const adapter = getAdapter(name);
    return adapter === undefined
      ? []
      : notLoadedPaths(
          scanPlugin(diskView(cwd), adapter.layout, adapter.dialect),
        );
  });
}

/**
 * Every skill and subagent under `cwd` with no spec yet. `notLoaded` are the
 * files the harness reads as documentation (the scan's `notLoadedAgents`):
 * not surfaces, so never adopted (#1149).
 */
function adoptableSurfaces(
  cwd: string,
  notLoaded: readonly string[],
): readonly string[] {
  return discoverAdoptableSurfaces(cwd).filter((p) => !notLoaded.includes(p));
}

function discoverAdoptableSurfaces(cwd: string): string[] {
  const out: string[] = [];
  const unspecced = (rel: string): boolean =>
    existsSync(resolve(cwd, rel)) &&
    !existsSync(resolve(cwd, `${rel}.spec.ts`));
  for (const root of ["skills", ".claude/skills"]) {
    const abs = resolve(cwd, root);
    if (!existsSync(abs)) continue;
    // eslint-disable-next-line no-restricted-syntax -- init's shallow adoptable-surface sweep, top level only (exclude.ts exceptions)
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const rel = `${root}/${e.name}/SKILL.md`;
      if (e.isDirectory() && unspecced(rel)) out.push(rel);
    }
  }
  for (const root of ["agents", ".claude/agents"]) {
    const abs = resolve(cwd, root);
    if (!existsSync(abs)) continue;
    // eslint-disable-next-line no-restricted-syntax -- init's shallow adoptable-surface sweep, top level only (exclude.ts exceptions)
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const rel = `${root}/${e.name}`;
      if (e.isFile() && e.name.endsWith(".md") && unspecced(rel)) out.push(rel);
    }
  }
  return out;
}

/** A repo file's text, or `undefined` when it is missing or not a file. */
const repoReader =
  (root: string) =>
  (path: string): string | undefined => {
    try {
      return readFileSync(resolve(root, path), "utf-8");
    } catch {
      return undefined;
    }
  };

/** What each instruction file under `root` is — instructions or a redirect —
 * as the harnesses `harnessNames` load it (#765). With none declared, EVERY
 * registered harness is asked: one that loads a file and does not follow
 * imports keeps it instructions, so the fallback can only keep a spec demand.
 * `isLinted` is the set the spec obligation can move to. */
function instructionKindResolver(
  root: string,
  harnessNames: readonly string[],
  isLinted: (path: string) => boolean,
): (path: string, text: string) => InstructionKind {
  const named = harnessNames.flatMap((h) => getAdapter(h) ?? []);
  const adapters = named.length > 0 ? named : ADAPTERS;
  const ctx: KindContext = {
    loaders: adapters.map((a) => loaderOf(a.layout)),
    read: repoReader(root),
    isLinted,
    names: [...new Set(adapters.flatMap((a) => a.dialect.instructionTargets))],
  };
  return (path, text) => instructionKindOf(ctx, path, text);
}

/**
 * `require-instructions-spec` as the ADOPTION side reads it (#766): the
 * hand-written files `audit` lists and bare `init` adopts, and the redirects
 * `init` must not scaffold over. The rule is off by default, so zero-config
 * `lint` asks no file for a spec; read through its severity, this list would be
 * empty on every repo that opted into nothing. So only a DECLINE removes a
 * file: the user's own `rules` entry turning it off, or an `overrides` entry
 * for its folder. The default does not.
 */
function adoptionRules(
  searchFrom: string,
  config: Readonly<TestbudConfig>,
): RuleResolver {
  const raw = readRawConfig(searchFrom);
  const own: unknown =
    typeof raw === "object" && raw !== null && "rules" in raw
      ? raw.rules
      : undefined;
  const ownEntry =
    typeof own === "object" &&
    own !== null &&
    Object.hasOwn(own, INSTRUCTION_SPEC_RULE);
  return ruleResolver(
    ownEntry
      ? config.rules
      : { ...config.rules, [INSTRUCTION_SPEC_RULE]: "warn" },
    config.overrides,
  );
}

/** The instruction files `require-instructions-spec` applies to under `root`
 * — the gathered set minus folders an `overrides` entry turned the rule off
 * for — and the kind of each, as the harnesses `harnessNames` load it. */
function instructionFilesWithKinds(
  root: string,
  instructionFile: string,
  {
    excludes,
    rules,
    harnessNames,
  }: Readonly<{
    excludes: ExcludeSet;
    rules: RuleResolver;
    harnessNames: readonly string[];
  }>,
): readonly { path: string; text: string; kind: InstructionKind }[] {
  const ruleOn = (p: string): boolean =>
    rules.severityAt("require-instructions-spec", p) !== false;
  const files = gatherInstructionFiles(root, instructionFile, excludes).filter(
    (f) => ruleOn(f.path),
  );
  const carriers = obligationCarriers(root, excludes, ruleOn);
  const kindOf = instructionKindResolver(root, harnessNames, (p) =>
    carriers.has(p),
  );
  return files.map((f) => ({ ...f, kind: kindOf(f.path, f.text) }));
}

/** Every hand-written instruction file under `root` — root AND nested
 * `CLAUDE.md` / `AGENTS.md`, the same files `gatherInstructionFiles` reads —
 * by the one predicate `lint`'s `require-instructions-spec` asks
 * (`instructionSpecState`). Measured on a repo with six hand-written files
 * (root + five nested): `audit` counted 1 (root only) while `lint` warned about
 * all six. A spec-managed, opted-out or redirect file is not listed; a folder
 * an `overrides` entry turned the rule off for keeps its files hand-written on
 * purpose, and that decline is remembered, not re-offered. */
function handWrittenInstructionFiles(
  root: string,
  instructionFile: string,
  scope: Parameters<typeof instructionFilesWithKinds>[2],
): readonly string[] {
  return instructionFilesWithKinds(root, instructionFile, scope)
    .filter(
      (f) =>
        instructionSpecState(
          f.text,
          existsSync(resolve(root, `${f.path}.spec.ts`)),
          f.kind,
        ) === "hand-written",
    )
    .map((f) => f.path);
}

/** The hand-written instruction files BELOW the root — the ones `init`'s
 * root-level `determineTargets` does not see. Bare `init` adopts them too, so a
 * repo it sets up passes `require-instructions-spec` (in `testbud:recommended`)
 * on its first `lint`. Read with the repo's own `exclude`, as the harnesses
 * `init` is setting up load them. */
function nestedHandWrittenInstructionFiles(
  cwd: string,
  harnessNames: readonly string[],
): readonly string[] {
  const config = loadConfig(cwd);
  return handWrittenInstructionFiles(
    cwd,
    defaultAdapter.layout.instructionFile,
    {
      excludes: excludeSet(cwd, config.exclude),
      rules: adoptionRules(cwd, config),
      harnessNames,
    },
  ).filter((p) => p.includes("/"));
}

/** The full adoptable-surface list `audit` reports: every hand-written
 * instruction file (nested included) PLUS every skill/subagent surface without
 * a spec. Same notion `init` adopts; surfaced in the AuditReport + the terminal
 * nudge so the report's "Create spec" / "Create all specs" affordances have
 * their paths. Composition-root only — CC paths are intentional here (like
 * discoverAdoptableSurfaces). */
function discoverAdoptableForAudit(
  root: string,
  {
    instructionFile,
    excludes,
    config,
    notLoaded,
  }: Readonly<{
    instructionFile: string;
    excludes: ExcludeSet;
    config: TestbudConfig;
    notLoaded: readonly string[];
  }>,
): string[] {
  // `config` was loaded from the project root, which every verb runs in.
  const rules = adoptionRules(process.cwd(), config);
  return [
    ...handWrittenInstructionFiles(root, instructionFile, {
      excludes,
      rules,
      harnessNames: declaredHarnessNames(config.harnesses),
    }),
    ...adoptableSurfaces(root, notLoaded),
  ].filter((p) => !excludedBy(excludes)(resolve(root, p)));
}

/** Lint-config file BASENAMES whose CONTENTS (textual, NEVER executed) reveal
 * which rules a repo has configured — read best-effort for the rule-inventory
 * teaser. Deliberately not resolved/executed (that would be the RCE path); we
 * grep the raw text. Includes oxlint + biome (same rule names as ESLint) since
 * modern TS repos lint with them. */
const RULE_INVENTORY_CONFIG_FILES = new Set([
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  ".eslintrc",
  ".eslintrc.json",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.yml",
  ".eslintrc.yaml",
  ".oxlintrc.json",
  ".oxlintrc.jsonc",
  "oxlint.json",
  "biome.json",
  "biome.jsonc",
  "ruff.toml",
  ".ruff.toml",
  "pyproject.toml",
  ".pylintrc",
  "clippy.toml",
  ".clippy.toml",
  ".rubocop.yml",
  ".stylelintrc",
  ".stylelintrc.json",
]);

/** Dirs never worth walking for a config file. */
const RULE_INVENTORY_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
  ".yarn",
]);

/** readdir that returns [] instead of throwing (perms, races). */
function safeReaddir(dir: string) {
  try {
    // eslint-disable-next-line no-restricted-syntax -- lint-config collection for the linter catalog, not repo policing (exclude.ts exceptions)
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Collect lint-config CONTENTS from the repo root AND nested subdirs (depth ≤ 2)
 * — textual only, never executed. Nested because monorepos/webapps keep their
 * eslint/oxlint config under `web/`, `frontend/`, `packages/*`, etc. Bounded
 * (skips heavy dirs; caps files) so it stays cheap on huge repos. */
function collectLintConfigText(root: string): string {
  let text = "";
  let filesRead = 0;
  const visit = (dir: string, depth: number): void => {
    if (filesRead >= 60) return;
    for (const e of safeReaddir(dir)) {
      if (e.isFile() && RULE_INVENTORY_CONFIG_FILES.has(e.name)) {
        try {
          text += readFileSync(resolve(dir, e.name), "utf-8") + "\n";
          filesRead++;
        } catch {
          /* best-effort */
        }
      } else if (
        e.isDirectory() &&
        depth < 2 &&
        !e.name.startsWith(".") &&
        !RULE_INVENTORY_SKIP_DIRS.has(e.name)
      ) {
        visit(resolve(dir, e.name), depth + 1);
      }
    }
  };
  visit(root, 0);
  return text;
}

/** The deterministic rule-inventory teaser for `audit`: read the instruction
 * file(s) + lint-config TEXT (never executed) and map documented intents to
 * off-the-shelf rules + whether they're already configured. Best-effort, fs-only;
 * NO model, NO config execution — safe on any repo. Composition-root. */
function computeRuleInventory(
  root: string,
  instructionFile: string,
  excludes: ExcludeSet,
): RuleInventoryItem[] {
  try {
    // The inventory maps intents → rules; it has no per-file line provenance, so
    // the concatenated text is fine here (unlike the routing preview below).
    const instructionText = gatherInstructionFiles(
      root,
      instructionFile,
      excludes,
    )
      .map((f) => f.text)
      .join("\n");
    if (!instructionText.trim()) return [];
    return buildRuleInventory(instructionText, collectLintConfigText(root));
  } catch {
    return [];
  }
}

/** Gather EVERY agent instruction file present (not just the harness-native one) —
 * rules are often documented in AGENTS.md even under a claude-code harness — as a
 * list of {path, text} so each is routed SEPARATELY and keeps its OWN provenance
 * (concatenating first would corrupt per-file line numbers). Reads the ROOT
 * instruction files PLUS nested subdirectory-memory (`src/CLAUDE.md`,
 * `research/CLAUDE.md`, …), skipping fixture/demo/build/test dirs (`isFixturePath`)
 * so a repo's real memory is read without the test-fixture noise. `.claude/` rule
 * sources remain a future source. research/rule-enforcer-multilang-design.md §0. */
function gatherInstructionFiles(
  root: string,
  instructionFile: string,
  excludes: ExcludeSet,
): { path: string; text: string }[] {
  const raw: RawInstructionFile[] = [];
  const collect = (rel: string): void => {
    const p = resolve(root, rel);
    if (!existsSync(p)) return;
    raw.push({
      path: rel,
      canonical: realpathSync(p),
      text: readFileSync(p, "utf-8"),
    });
  };
  // Root instruction files first (stable, deterministic order).
  for (const name of new Set([instructionFile, "CLAUDE.md", "AGENTS.md"]))
    collect(name);
  // Nested subdirectory memory, minus fixture/demo/build/test noise. Two
  // filters, deliberately: `isFixturePath` is the zero-config floor (audit
  // reads any repo with no .testbudrc.json), and the configured `exclude` is
  // unioned ON TOP for the dirs the heuristic cannot guess (#192).
  try {
    const nested = globSync(["**/CLAUDE.md", "**/AGENTS.md"], {
      cwd: root,
      ignore: excludes.globIgnore,
    })
      .filter((rel) => !isFixturePath(rel))
      .sort();
    for (const rel of nested) collect(rel);
  } catch {
    // best-effort — a glob failure just means root-only, never breaks the audit
  }
  // Dedup a CLAUDE.md⇄AGENTS.md mirror (symlink or byte-identical sync) to ONE
  // artifact so its rules aren't double-counted (compose-with-sync-tools).
  return dedupeInstructionFiles(raw);
}

/** The deterministic State-B routing preview for `audit`: segment the instruction
 * file(s) into atomic rules and route each (reuse / hook / meta / semantic / unrouted) —
 * NO model, fs-only. `undefined` when there's nothing to segment (kept off the
 * report). Best-effort; a routing failure never breaks the audit.
 *
 * The DYNAMIC catalog (every rule the repo's ESLint actually has + its enabled
 * state) sharpens matching — but enumerating it EXECUTES the linter, so it is an
 * OWN-REPO / CONSENTED capability (audit-side-effect-free): gated on the same
 * sticky `audit.measure` consent as the other executing checks AND on own-repo
 * (never a stranger's toolchain). The textual routing is the foreign-safe default;
 * the catalog only ADDS enabled-state nudges and matches named-but-`/`-broken rules. */
/** Does the repo actually USE Pylint — i.e. is there a real Pylint config to run
 * against? A DEDICATED pylintrc file (`.pylintrc`, `pylintrc`, `.pylintrc.toml`,
 * `pylintrc.toml`) is unambiguous. A SHARED file (`pyproject.toml`, `setup.cfg`,
 * `tox.ini`) counts ONLY when it carries a Pylint section — otherwise a Ruff-only
 * / packaging-only `pyproject.toml` would falsely make us spawn pylint and route
 * docs as `reuse`/`enabled` against a linter the repo doesn't use. Mirrors
 * Pylint's own config search order. */
function hasPythonSurface(root: string): boolean {
  const dedicated = [
    ".pylintrc",
    "pylintrc",
    ".pylintrc.toml",
    "pylintrc.toml",
  ];
  if (dedicated.some((f) => existsSync(resolve(root, f)))) return true;
  // A pylint section: `[tool.pylint...]` (pyproject) or `[pylint...]` / `[MASTER]`
  // / `[MESSAGES CONTROL]` (setup.cfg / tox.ini, incl. case variants).
  const pylintSection =
    /(\[tool\.pylint)|(\[pylint)|(\[MASTER\])|(\[MESSAGES CONTROL\])/i;
  for (const f of ["pyproject.toml", "setup.cfg", "tox.ini"]) {
    const p = resolve(root, f);
    if (existsSync(p)) {
      try {
        if (pylintSection.test(readFileSync(p, "utf-8"))) return true;
      } catch {
        /* unreadable — treat as no pylint config */
      }
    }
  }
  return false;
}

function computeRuleRouting(
  root: string,
  opts: {
    readonly instructionFile: string;
    readonly excludes: ExcludeSet;
    /** THIS run's resolved read-vs-run decision (never the remembered setting). */
    readonly execute: boolean;
  },
): RuleRouting | undefined {
  const { instructionFile, excludes, execute } = opts;
  try {
    const files = gatherInstructionFiles(root, instructionFile, excludes);
    if (files.every((f) => !f.text.trim())) return undefined;
    // Own-repo + consented → enumerate the live rule catalog of whichever
    // linter(s) the repo has: ESLint (JS/TS) and/or Pylint (Python), merged so a
    // polyglot repo matches against both. NOT gated on the agent harness — a
    // catalog is a property of the repo's LINTER (its config on disk), not of
    // Claude-Code-vs-Codex (adapter-aware-lint-rules: never gate a harness-
    // agnostic capability on CC). Each enumerate returns null when its linter
    // doesn't apply, so a repo with neither falls back to the foreign-safe textual
    // routing. Enumerating EXECUTES the linter (plugin code loads), hence own-repo
    // + consent — same posture for both. Consent is THIS run's resolved decision,
    // not the remembered `audit.measure`: a headless run (`--json`, `--md`, CI)
    // resolves to skip, and must load nothing.
    const ownRepo = resolve(root) === resolve(process.cwd());
    const availableRules =
      ownRepo && execute
        ? mergeCatalogs(
            enumerateEslintCatalog(root),
            // Only spawn pylint when the repo actually has a Python surface —
            // avoids a needless (and possibly noisy) pylint run on a pure-JS repo.
            hasPythonSurface(root) ? enumeratePylintCatalog(root) : null,
          )
        : undefined;
    // Route each source SEPARATELY (each rule keeps its own file + line numbers),
    // then merge — so a CLAUDE.md rule and an AGENTS.md rule carry correct
    // provenance instead of line numbers offset by a concatenation.
    const routing = mergeRoutings(
      files.map((f) => routeRules(f.text, f.path, { availableRules })),
    );
    // Keep the routing if it found ANY confident rule, possible rule, or skipped
    // bullet — so the two-tier + skipped report surfaces even a doc with 0
    // confident rules (all its bullets landed in possible/skipped).
    return routing.segmented > 0 ||
      routing.possible.length > 0 ||
      routing.skipped.length > 0
      ? routing
      : undefined;
  } catch {
    return undefined;
  }
}

/** The terminal "adoptable surfaces" nudge. Instruction files are listed in
 * full (up to {@link NUDGE_LIST_CAP}) with the shared adoption remedy — they
 * have two adopters, `init --target` and the `adopt-spec` skill; skills and
 * subagents keep the per-surface `init --target` command. "" when nothing to
 * adopt (a fully spec-managed repo says nothing). */
function formatAdoptableNudge(surfaces: readonly string[]): string {
  if (surfaces.length === 0) return "";
  const instructions = surfaces.filter((s) => surfaceKind(s) === "instruction");
  const others = surfaces.filter((s) => surfaceKind(s) !== "instruction");
  const n = surfaces.length;
  const capped = (items: readonly string[], line: (s: string) => string) => {
    const shown = items.slice(0, NUDGE_LIST_CAP).map(line);
    const more = items.length - shown.length;
    return more > 0
      ? [...shown, `    • +${String(more)} more (all in --json)`]
      : shown;
  };
  // Lead with the VALUE, not the chore: a spec is the pull up from the gate to
  // the richer layer, so say what it BUYS (drift-proof references + testable),
  // not just "create one". The invitation is where richer-feature adoption is
  // won — keep it compelling, never a bare to-do (research/adoption-design.md §1).
  const lines = [
    `ℹ ${String(n)} surface${n === 1 ? "" : "s"} could be spec-managed — a spec re-verifies its references on every change (a hand-edit can't silently break them) and makes it testable.`,
  ];
  if (instructions.length > 0) {
    const k = instructions.length;
    lines.push(
      `  ${String(k)} hand-written instruction file${k === 1 ? "" : "s"}:`,
      ...capped(instructions, (s) => `    • ${s}`),
      ...adoptInstructionFileRemedy("<path>")
        .split("\n")
        .map((l) => `  ${l}`),
    );
  }
  if (others.length > 0) {
    lines.push(
      `  Skills and subagents, one at a time with \`npx testbud init --target=<path>\`:`,
      ...capped(others, (s) => `    • npx testbud init --target=${s}`),
    );
  }
  // The remembered-decline affordance (non-evil contract): one keystroke to
  // silence, stated where it's shown so it's never a surprise nag.
  lines.push(`  (set "nudge": "dismissed" in .testbudrc.json to hide this)`);
  return lines.join("\n");
}

/** How many paths one group of the adoption nudge prints before "+N more". */
const NUDGE_LIST_CAP = 10;

/** A small, terse behavioral nudge — the deterministic read can't tell whether a
 * skill actually FIRES. "" when there are no model-invocable skills. */
function formatTriggerNudge(triggerableSkills: number): string {
  if (triggerableSkills <= 0) return "";
  const n = triggerableSkills;
  return (
    `ℹ Do your ${String(n)} skill${n === 1 ? "" : "s"} actually fire? The deterministic read can't tell — ` +
    `run \`audit\` interactively to measure, or add a \`*.eval.mjs\` declaring \`measureTriggerRate\` (testbud).`
  );
}

/** A terminal summary of the rule map: the CONFIDENT lane counts + the POSSIBLE
 * (review) and SKIPPED tiers, with the honest caveat that detection is a
 * heuristic filter. The full per-rule map + skipped list live in the HTML/JSON
 * report; this is the "be clear about what was detected" headline. "" when there
 * is nothing to show. */
function formatRuleMapSummary(routing: RuleRouting | undefined): string {
  if (!routing) return "";
  const { counts, possible, skipped } = routing;
  const confident =
    counts.reuse +
    counts.hook +
    counts.unrouted +
    counts.semantic +
    counts.meta;
  if (confident === 0 && possible.length === 0 && skipped.length === 0)
    return "";
  // Lane counts, rendered from the single-source LANE_META (glyph + label).
  const lane = (c: RuleCategory): string =>
    `${LANE_META[c].glyph} ${String(counts[c])} ${LANE_META[c].label}`;
  const lines = [
    "Rule map [experimental] — how your prose rules could be enforced (heuristic, precision-first; misses some rules):",
    `  ${lane("reuse")} · ${lane("hook")} · ${lane("unrouted")} · ${lane("semantic")}` +
      (counts.meta > 0 ? ` · ${lane("meta")}` : ""),
  ];
  if (possible.length > 0)
    lines.push(
      `  ? ${String(possible.length)} possible — rule-ish, but below the confidence bar (review these)`,
    );
  if (skipped.length > 0)
    lines.push(
      `  ⊘ ${String(skipped.length)} skipped — not treated as rules (setup steps, descriptions, index entries, no norm signal)`,
    );
  lines.push(
    "  Detection is a best-effort filter — it won't catch every rule. Full map + skipped list in the report (or --json).",
  );
  return lines.join("\n");
}

function scaffoldSpec(args: string[]): void {
  const targetFlag = args.find((a) => a.startsWith("--target="));
  const target = targetFlag ? targetFlag.split("=")[1] : "CLAUDE.md";
  const specPath = `${target}.spec.ts`;
  const specAbs = resolve(process.cwd(), specPath);

  if (existsSync(specAbs)) {
    console.log(`${specPath} already exists.`);
    return;
  }

  // Auto-adopt: when the target file already exists with hand-written content
  // (no integrity header), faithfully convert it into a spec instead of
  // scaffolding a blank one — so `init` leaves you with a spec, not homework, and
  // `require-instructions-spec` is satisfied by construction. The compile that
  // follows reproduces the file (+ the header); review the diff. `testbud eject`
  // reverses it. See research/install-enforcement-dx.md.
  const targetAbs = resolve(process.cwd(), target);
  if (existsSync(targetAbs) && !targetHasHash(targetAbs)) {
    const md = readFileSync(targetAbs, "utf-8");
    mkdirSync(dirname(specAbs), { recursive: true });
    const kind = surfaceKind(target);
    if (kind === "skill") {
      const { source, unmappedKeys } = adoptSkill(
        md,
        basename(dirname(target)),
      );
      writeFileSync(specAbs, source);
      logAdoptedSurface(target, specPath, "skill", unmappedKeys);
    } else if (kind === "agent") {
      const { source, unmappedKeys } = adoptAgent(md, basename(target, ".md"));
      writeFileSync(specAbs, source);
      logAdoptedSurface(target, specPath, "subagent", unmappedKeys);
    } else {
      const { source, tier, sectionCount, adoptedRefs } = adoptMarkdown(
        md,
        basename(target),
        // RESOLVE-NOW, not a heuristic. The undecidable question is "is this OUR
        // path or one inside the repo this document DESCRIBES" — the wall that
        // disabled `doc-refs`. Asking "does it resolve here, right now?" sidesteps
        // it: a described repo's path does not exist locally, so only already-green
        // refs are emitted and adoption can never turn a passing file red.
        { exists: (ref) => existsSync(resolve(process.cwd(), ref)) },
      );
      writeFileSync(specAbs, source);
      console.log(
        `Adopted ${target} → ${specPath} (${tier}, ${String(sectionCount)} section${sectionCount === 1 ? "" : "s"}). ` +
          (adoptedRefs && adoptedRefs.length > 0
            ? `${String(adoptedRefs.length)} reference${adoptedRefs.length === 1 ? "" : "s"} resolved and became verified \`file()\` calls — they now fail the build if the file moves. `
            : "") +
          `Run \`testbud compile\` and review the diff; the \`/strengthen\` skill upgrades prose to verified rules.`,
      );
      // Adoption infers NO RULES (that stays `strengthen`'s job) but it DOES now
      // extract refs that resolve — measured 2026-08-28 on a 51-skill monorepo,
      // where extracting nothing meant the cost landed at once (build artifact,
      // edits into TS) while the payoff waited on a manual pass nobody ran.
      if (tier === "raw")
        console.log(
          `  ℹ 0 refs extracted — this spec verifies nothing yet. Wrap paths in \`file()\` ` +
            `and commands in \`cmd()\` to make \`compile\` check them.`,
        );
    }
    return;
  }

  // The compiled output is derived from the spec FILE path; the spec's `target`
  // field is the h1 + the name the compiler validates against, so it must be the
  // bare filename even when the spec lives in a subdir (e.g. a sync tool's
  // `.ruler/AGENTS.md.spec.ts` source slot → target "AGENTS.md").
  const targetName = basename(target);
  const targetLine =
    targetName !== "CLAUDE.md" ? `\n  target: "${targetName}",` : "";
  // Import ONLY what the scaffold uses (`claude`) — a strict ESLint with
  // \`no-unused-vars\` + \`--max-warnings=0\` (common in CI) would otherwise fail
  // the moment this is committed, because the enforce()/guidance() examples
  // below are commented out. The commented import shows what to add when you
  // write a real rule.
  const template = `import { instructionFile } from "testbud/spec";
// When you add rules below, import the builders you use, e.g.:
// import { instructionFile, enforce, guidance } from "testbud/spec";

export default instructionFile({${targetLine}
  sections: {
    // Prose sections become ## headings in the compiled output.
    // Do not add # or ## headers inside sections.
    // positioning: "What this project does and why.",
    // A file a decision depends on: name it where the decision is, with
    // file() inside a prose section — verified to exist at compile time. No
    // file map: the agent finds files itself, and a map loads on every request.

    // This section is included in the compiled output to help agents
    // understand how to work with specs. Remove it once your team is familiar.
    "how-to-edit": "This file is compiled from a .spec.ts file. Do not edit it directly — edit the spec and run 'npx testbud compile'. To add a rule: add to the rules object in the spec.",
  },

  commands: {
    // Commands are verified against package.json at compile time.
    // "npm run build": "Compile the project",
    // "npm test": "Run all tests",
  },

  rules: {
    // enforce() — backed by a linter rule, verified to exist AND be enabled:
    // "no-console": enforce("eslint/no-console", "Use structured logger."),
    //
    // guidance() — prose only, no enforcement:
    // "research-first": guidance("Google unfamiliar APIs before implementing."),
  },
});
`;
  mkdirSync(dirname(specAbs), { recursive: true });
  writeFileSync(specAbs, template);
  console.log(`Created ${specPath} — edit it and run \`testbud compile\`.`);
}

/**
 * `testbud eject [file]` — the inverse of `compile`: hand a compiled instruction
 * file back to the user as plain, hand-owned markdown. Strips the `testbud:sha256`
 * integrity header, adds a `require-instructions-spec` disable marker so `lint` stays quiet,
 * and removes the spec that managed it (`--keep-spec` to leave it). The
 * "managed-but-ejectable" escape hatch: adopting a typed spec is never a one-way
 * door.
 */
function eject(args: string[]): void {
  const keepSpec = args.includes("--keep-spec");
  const file = args.find((a) => !a.startsWith("-")) ?? "CLAUDE.md";
  const abs = resolve(process.cwd(), file);
  if (!existsSync(abs)) {
    console.error(`✗ ${file}: no such file.`);
    failRun(EXIT.problemFound);
    return;
  }
  const ejected = ejectMarkdown(readFileSync(abs, "utf-8"));
  if (!ejected) {
    console.log(
      `${file} is not testbud-managed (no integrity header) — nothing to eject.`,
    );
    return;
  }
  writeFileSync(abs, ejected.markdown);
  console.log(`✓ Ejected ${file} — it's now plain, hand-owned markdown.`);
  const specAbs = resolve(process.cwd(), ejected.specFile);
  // SAFETY: the `compiled from <path>` header is untrusted text — a hand-edited /
  // forged header could name `package.json` or `../../secret`, and a blind rmSync
  // would delete it. Only ever remove a `.spec.ts` that resolves INSIDE the
  // project (no `..` escape).
  const relSpec = relative(resolve(process.cwd()), specAbs);
  const isSafeSpecTarget =
    ejected.specFile.endsWith(".spec.ts") &&
    relSpec !== "" &&
    !relSpec.startsWith("..");
  if (existsSync(specAbs)) {
    if (!isSafeSpecTarget) {
      console.log(
        `  ⚠ Kept ${ejected.specFile} — the integrity header names a path that isn't a .spec.ts inside this project (it may have been hand-edited); refusing to delete it. Remove it yourself if that's intended.`,
      );
    } else if (keepSpec) {
      console.log(
        `  Kept ${ejected.specFile} (--keep-spec) — but \`testbud compile\` would re-manage ${file}.`,
      );
    } else if (specReferencedElsewhere(ejected.specFile, file)) {
      // A multi-target spec (e.g. `target: ["CLAUDE.md", "docs/AGENTS.md"]`, or a
      // mirror) compiles to several files — possibly in other directories — that
      // all name the SAME source in their header. Deleting it while ANY of them is
      // still managed would orphan that file. So keep the spec until its last
      // consumer is ejected.
      console.log(
        `  Kept ${ejected.specFile} — another compiled file in this project is still managed by it (a multi-target / mirrored spec); deleting it would orphan that file. Eject the others too, or remove the spec by hand once it's unused.`,
      );
    } else {
      rmSync(specAbs);
      console.log(`  Removed ${ejected.specFile} (the spec that managed it).`);
    }
  }
  // The disable marker is only added to instruction files (not skills/agents),
  // so only mention it when it was actually written.
  if (ejected.markdown.startsWith(REQUIRE_INSTRUCTIONS_SPEC_DISABLE)) {
    console.log(
      `  Left a \`${REQUIRE_INSTRUCTIONS_SPEC_DISABLE}\` marker so \`testbud lint\` won't ask for a spec; delete it if you remove testbud entirely.`,
    );
  }
}

/**
 * Whether another compiled markdown file ANYWHERE under the project still carries
 * an integrity header naming `specFile` — i.e. the spec has OTHER compiled outputs
 * (a multi-target `target: [...]` spec or a CLAUDE.md⇄AGENTS.md mirror, possibly
 * in a different directory like `docs/AGENTS.md`), so removing it would orphan
 * them. Walks the project tree from cwd, skipping heavy/irrelevant dirs; the
 * ejected file itself is skipped (its header was already stripped). Matches on the
 * RESOLVED spec path (not basename), so two unrelated specs that happen to share a
 * filename — `src/CLAUDE.md.spec.ts` vs `CLAUDE.md.spec.ts`, common in a monorepo —
 * don't collide; genuine sibling outputs of one compile carry the identical
 * recorded spec path. Best-effort: an unreadable file is ignored.
 */
function specReferencedElsewhere(
  specFile: string,
  ejectedFile: string,
): boolean {
  const root = resolve(process.cwd());
  const ejectedAbs = resolve(root, ejectedFile);
  const specAbs = resolve(root, specFile);
  const SKIP = new Set([
    "node_modules",
    ".git",
    "dist",
    "build",
    "coverage",
    ".next",
    "out",
  ]);
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: Dirent[];
    try {
      // eslint-disable-next-line no-restricted-syntax -- eject's is-this-spec-compiled-elsewhere safety check; wider is safer (exclude.ts exceptions)
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = resolve(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) stack.push(p);
        continue;
      }
      if (!e.name.endsWith(".md") || p === ejectedAbs) continue;
      try {
        const header = parseIntegrityHeader(readFileSync(p, "utf-8"));
        if (header && resolve(root, header.specFile) === specAbs) return true;
      } catch {
        /* unreadable file — skip */
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Setup wizard
// ---------------------------------------------------------------------------

/** Full GitHub Actions workflow that wires the production `zernie/vigiles@v1`
 * Action (lint pillar) and, when the test pillar is set up, a deterministic
 * harness job. */
/** The npm package(s) that provide each harness's CLI binary — the deterministic
 * harness tier spawns the real agent CLI against a mock model (no API key). A repo
 * targeting both harnesses installs both. */
function harnessTestBinaries(harnesses: string[]): string {
  const pkgs: string[] = [];
  if (harnesses.includes("claude")) pkgs.push("@anthropic-ai/claude-code");
  if (harnesses.includes("codex")) pkgs.push("@openai/codex");
  // Fall back to Claude Code if the set is somehow empty (back-compatible default).
  return (pkgs.length > 0 ? pkgs : ["@anthropic-ai/claude-code"]).join(" ");
}

function testbudWorkflow(
  plan: SetupPlan,
  harnesses: string[],
  { hasPackageJson, ci }: Readonly<{ hasPackageJson: boolean; ci: CiInstall }>,
): string {
  const install = ciInstallYaml(ci, "      ");
  // The lint job — ONLY when the lint pillar is selected (dogfood I4: a
  // `--test`-only setup must not wire a lint job).
  const lint = plan.lint
    ? `
  lint:
    # Lint pillar — verify the references in your instruction files (composite
    # Action over the published CLI). Posts a sticky PR comment + a \`valid\` output.
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "lts/*"
      # No \`version:\` on purpose: the Action runs the testbud your
      # package.json declares, so CI and a local \`npx testbud\` cannot
      # drift onto two different pins.
      - uses: zernie/vigiles@v1
`
    : "";
  // The test pillar's harness job runs `*.harness.*` files that
  // `import "testbud"`, so it needs testbud RESOLVABLE — a package.json +
  // install. A repo with no package.json can't run the JS test tier in CI at all
  // (the import won't resolve even though the CLI itself came from npx), so the
  // harness job is emitted ONLY when a package.json exists (Codex review / #111 /
  // dogfood I1) — otherwise the whole job fails, not just the install step. A
  // non-JS repo uses `audit`/`lint` (which need no toolchain — see
  // docs/install.md); it opts into the JS test tier by adding a
  // package.json and re-running `init`.
  const harness =
    plan.test && hasPackageJson
      ? `
  harness:
    # Test pillar — run your *.harness.{ts,mjs} tests against the real agent CLI and
    # (an LTS Node runs a .ts harness with no tsx: it strips the types natively)
    # a scripted mock model (deterministic, no API key). Drop this job if you only
    # author runHook unit tests, or keep it for the deterministic tier.
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "lts/*"
${install}
      - run: npm i -g ${harnessTestBinaries(harnesses)} # mock tier needs the binary, no API key
      - run: npx testbud test

  eval-check:
    # Eval staleness gate — real-model evals run LOCALLY on your subscription
    # (\`npx testbud eval --update\`, which commits a lock); this job VERIFIES those
    # committed results against the current inputs with NO model call.
    # \`--min=0\` is deliberate: a repo with no eval file yet matches nothing, and
    # \`testbud eval --check\` fails on an empty match by default (a gate that
    # verified nothing must not read as a pass). With \`--min=0\` this job is green
    # until the first \`*.eval.*\` file exists; from then on it is red until that
    # eval's lock is committed. Raise the floor (\`--min=N\`) once you want
    # a vanished eval file to fail it. See docs/harness-testing.md.
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "lts/*"
${install}
      - run: npx testbud eval --check --min=0
`
      : "";
  // No selectable jobs (e.g. `--no-lint --no-test`, or `--test` on a repo with no
  // package.json) → emit NOTHING, so `wireGha` writes no workflow. A `jobs:` with
  // no children is rejected by GitHub Actions and would leave the repo with broken
  // CI (Codex review). The generator never produces an invalid workflow.
  if (lint === "" && harness === "") return "";
  return `name: testbud
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read
  pull-requests: write # for the sticky PR comment

jobs:${lint}${harness}`;
}

/**
 * Detect a workflow that drives testbud through an OLD API — a bare `npx testbud`
 * (a no-op help screen in v2+) rather than the `zernie/vigiles@` Action or a real
 * subcommand (`lint`/`test`/…). Upgrading users whose workflow predates the
 * subcommand split silently lose CI validation, so we flag it loudly.
 */
function workflowUsesStaleApi(content: string): boolean {
  if (content.includes("zernie/vigiles@")) return false; // uses the Action — fine
  if (!/\btestbud\b/.test(content)) return false; // not a testbud workflow
  const hasModernCmd =
    /testbud\s+(lint|test|eval|compile|audit|generate-types|generate-schema|init)\b/.test(
      content,
    );
  return !hasModernCmd;
}

/**
 * Subcommands removed/renamed across majors → the replacement to suggest. A
 * workflow that still calls one is a silently-broken CI step (the removed
 * subcommand exits non-zero / no-ops), and this stays true even when the file
 * ALSO uses the Action or a modern command — so it is checked independently of
 * the bare-API heuristic above, which an Action reference short-circuits.
 */
const REMOVED_SUBCOMMANDS: Record<string, string> = {
  scan: "audit", // renamed: the Lighthouse report verb is `audit`
};

/** The first removed/renamed `testbud <sub>` a workflow still calls, if any. */
function workflowRemovedSubcommand(
  content: string,
): { sub: string; replacement: string } | null {
  for (const [sub, replacement] of Object.entries(REMOVED_SUBCOMMANDS)) {
    if (new RegExp(`testbud\\s+${sub}\\b`).test(content))
      return { sub, replacement };
  }
  return null;
}

/** Rewrite removed/renamed `testbud <sub>` invocations in place (scan → audit).
 * Surgical — preserves the rest of the user's workflow. */
function rewriteRemovedSubcommands(content: string): string {
  let out = content;
  for (const [sub, replacement] of Object.entries(REMOVED_SUBCOMMANDS)) {
    out = out.replace(
      new RegExp(`(testbud\\s+)${sub}\\b`, "g"),
      `$1${replacement}`,
    );
  }
  return out;
}

/**
 * The rewrite `--force` makes to an existing workflow's text: swap a removed
 * subcommand in place, or regenerate a bare-`npx testbud` workflow when the
 * plan has jobs to put in it. `wireGha` and the dry run both ask this (#797).
 */
function forcedWorkflowRewrite(
  content: string,
  canRegenerate: boolean,
): WorkflowRewrite {
  const removed = workflowRemovedSubcommand(content);
  if (removed) return { kind: "subcommand", ...removed };
  return workflowUsesStaleApi(content) && canRegenerate
    ? { kind: "regenerate" }
    : { kind: "none" };
}

/** What `init` says about an existing workflow it leaves alone: stale (and how to fix it), up to date, or nothing. */
function keptWorkflowNote(content: string, force: boolean): string | null {
  const removed = workflowRemovedSubcommand(content);
  if (removed)
    return (
      `⚠ ${WORKFLOW_REL} is STALE — it runs \`testbud ${removed.sub}\`,\n` +
      `  which was removed/renamed (now \`testbud ${removed.replacement}\`). That CI\n` +
      "  step is silently broken. Fix it:\n" +
      `    - re-run \`testbud init --force\` to rewrite it in place (testbud ${removed.sub} → ${removed.replacement}), or\n` +
      "    - switch the run step to `uses: zernie/vigiles@v1` (the composite Action)."
    );
  if (!workflowUsesStaleApi(content))
    return `✓ ${WORKFLOW_REL} already exists (up to date)`;
  // With --force the plan had no jobs to regenerate it with: leave it quietly.
  return force
    ? null
    : `⚠ ${WORKFLOW_REL} is STALE — it runs a bare \`npx testbud\`,\n` +
        "  which is a no-op help screen now. CI is silently not validating anything. Fix it:\n" +
        "    - re-run `testbud init --force` to regenerate the workflow, or\n" +
        "    - replace its run step with `uses: zernie/vigiles@v1` + `run: npx testbud test`.";
}

/** Apply `--force`'s rewrite to an existing workflow, or report it kept. Returns the files written. */
function wireExistingWorkflow(
  content: string,
  force: boolean,
  workflow: string,
): readonly string[] {
  const path = resolve(process.cwd(), WORKFLOW_REL);
  const rewrite = force
    ? forcedWorkflowRewrite(content, workflow !== "")
    : ({ kind: "none" } as const);
  switch (rewrite.kind) {
    case "subcommand":
      writeFileSync(path, rewriteRemovedSubcommands(content));
      console.log(
        `✓ Rewrote ${WORKFLOW_REL} (testbud ${rewrite.sub} → ${rewrite.replacement})`,
      );
      return [WORKFLOW_REL];
    case "regenerate":
      writeFileSync(path, workflow);
      console.log(
        `✓ Regenerated ${WORKFLOW_REL} (was a stale bare \`npx testbud\`)`,
      );
      return [WORKFLOW_REL];
    case "none": {
      const note = keptWorkflowNote(content, force);
      if (note !== null) console.log(note);
      return [];
    }
  }
}

/** The existing workflow's text, or null when there is none. */
function existingWorkflowText(): string | null {
  const path = resolve(process.cwd(), WORKFLOW_REL);
  return existsSync(path) ? readFileSync(path, "utf-8") : null;
}

const WORKFLOW_REL = ".github/workflows/testbud.yml";

/** Create `.github/workflows/testbud.yml`. Returns the files it wrote (for the
 * commit hint). An existing workflow is never clobbered unless `--force`, but a
 * STALE one (old bare-`npx testbud` API, or a removed subcommand) is reported
 * loudly instead of silently skipped — and rewritten in place with `--force`. */
async function wireGha(
  plan: SetupPlan,
  harnesses: string[],
): Promise<readonly string[]> {
  const workflow = testbudWorkflow(plan, harnesses, {
    hasPackageJson: existsSync(resolve(process.cwd(), "package.json")),
    ci: ciInstall((await managerHere(process.cwd())).facts, (name) =>
      installDependenciesCommand(name, { frozenLockFile: true }),
    ),
  });
  const content = existingWorkflowText();
  if (content !== null)
    return wireExistingWorkflow(content, plan.force, workflow);
  if (workflow === "") {
    // No selectable jobs (no-pillar setup, or a test-only run on a repo with no
    // package.json) → don't write an invalid empty-`jobs:` workflow.
    return [];
  }
  const path = resolve(process.cwd(), WORKFLOW_REL);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, workflow);
  console.log(
    "✓ Created .github/workflows/testbud.yml (uses zernie/vigiles@v1)",
  );
  return [WORKFLOW_REL];
}

/** @internal The starter harness test `init` writes; exported for its test. */
export const STARTER_HARNESS = `/**
 * Starter harness test (Pillar 2) — scaffolded by \`testbud init\`.
 * Proves a hook actually FIRES, deterministically and with no API key.
 *
 *   npm i -D testbud          # the testing API this imports
 *   npx testbud test          # runs every *.harness.* file
 *
 * Guide: https://github.com/zernie/vigiles/blob/main/docs/harness-testing.md
 */
import { runHook } from "testbud";
import assert from "node:assert/strict";

// EXAMPLE — replace with one of YOUR hooks. This PreToolUse Bash guard blocks a
// destructive command; runHook pipes it a fake event and checks the decision.
const guard =
  \`CMD=$(cat | jq -r '.tool_input.command // empty'); \` +
  \`case "$CMD" in *"rm -rf /"*) echo blocked >&2; exit 2 ;; esac; exit 0\`;

const blocked = runHook(guard, {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "rm -rf / --no-preserve-root" },
});
assert.equal(blocked.verdict, "blocked", "guard should block \\\`rm -rf /\\\`");

const allowed = runHook(guard, {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "ls -la" },
});
assert.equal(allowed.verdict, "allowed", "guard should allow a safe command");

console.log("\\u2713 hook blocks rm -rf / and allows safe commands");
`;

/** The raw package.json text at `cwd`, or undefined — for the starter's extension. */
function readPackageJsonText(cwd: string): string | undefined {
  const p = resolve(cwd, PACKAGE_JSON);
  return existsSync(p) ? readFileSync(p, "utf8") : undefined;
}

/** Pillar 2 — scaffold a starter harness test the user adapts to their hooks.
 * TypeScript when this machine can run it, else JavaScript (`starterHarnessName`).
 * Returns the files it wrote (for the commit hint). */
function scaffoldPillar2(): string[] {
  const cwd = process.cwd();
  const existing = STARTER_HARNESS_NAMES.find((n) =>
    existsSync(resolve(cwd, n)),
  );
  if (existing !== undefined) {
    console.log(`✓ ${existing} already exists`);
    return [];
  }
  const name = starterHarnessName(
    canRunTypeScript(detectNodeCaps(cwd)),
    readPackageJsonText(cwd),
  );
  writeFileSync(resolve(cwd, name), STARTER_HARNESS);
  const why =
    name === "testbud.harness.mjs"
      ? " (JavaScript: this Node can't run TypeScript — install tsx or use Node >= 22.6 for a .ts starter)"
      : "";
  console.log(
    `✓ Scaffolded ${name} — Pillar 2 starter (npx testbud test)${why}`,
  );
  return [name];
}

/** Interactive prompts (TTY only): the readline IO shell over the pure
 *  `collectSetupAnswers` (the Q&A logic is unit-tested in setup-plan.test.ts). */
async function promptSetup(): Promise<SetupAnswers> {
  const readline = await import("node:readline");
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const ask: AskFn = (q, def) =>
    new Promise((res) => {
      rl.question(q, (a) => {
        res(a.trim() || def);
      });
    });
  try {
    return await collectSetupAnswers(ask);
  } finally {
    rl.close();
  }
}

// ---------------------------------------------------------------------------
// Project detection for setup wizard
// ---------------------------------------------------------------------------

interface DetectedProject {
  /** Instruction files found (with or without specs). */
  instructionFiles: { path: string; hasSpec: boolean; isSymlink: boolean }[];
  /** Agent tools detected. */
  agents: string[];
  /** Sync tools detected in package.json. */
  syncTools: string[];
  /** Non-markdown agent config files. */
  otherConfigs: string[];
  /** Whether Claude Code project config exists. */
  hasClaude: boolean;
}

/**
 * The instruction filenames `init` probes for on disk — DERIVED from the
 * registered adapters, never listed.
 *
 * 🔴 THIS IS THE SAME DEFECT CLASS THE PORT REDESIGN REMOVES: a fact restated
 * by hand beside the registry that owns it. The literal read `["CLAUDE.md",
 * "AGENTS.md"]` and was correct only because the adapters happen to say that
 * today — it could not have noticed a third adapter, and it did not notice when
 * Claude Code's `instructionTargets` GAINED `AGENTS.md` (it was already there
 * by coincidence).
 *
 * `instructionTargets` rather than `layout.instructionFile`, because the
 * question here is "which files might exist and want a spec", which is every
 * name a registered harness READS — a repository with only an `AGENTS.md` is
 * one `init` must still see. Verified identical before and after over the
 * registry as it stands: union = `["CLAUDE.md", "AGENTS.md"]`.
 */
const KNOWN_INSTRUCTION_FILES = [
  ...new Set(ADAPTERS.flatMap((a) => a.dialect.instructionTargets)),
];
const KNOWN_OTHER_CONFIGS: Record<string, string> = {
  ".cursorrules": "Cursor",
  ".github/copilot-instructions.md": "GitHub Copilot",
  ".windsurfrules": "Windsurf",
};
const KNOWN_SYNC_TOOLS = [
  "rule-porter",
  "rulesync",
  "vibe-cli",
  "@nichochar/rule-porter",
];

function detectProject(): DetectedProject {
  const cwd = process.cwd();
  const instructionFiles: DetectedProject["instructionFiles"] = [];
  const agents: string[] = [];
  const otherConfigs: string[] = [];

  // Check known instruction files
  for (const f of KNOWN_INSTRUCTION_FILES) {
    const full = resolve(cwd, f);
    if (existsSync(full)) {
      let isSymlink = false;
      try {
        isSymlink = lstatSync(full).isSymbolicLink();
      } catch {
        // ignore
      }
      const hasSpec = existsSync(resolve(cwd, `${f}.spec.ts`));
      instructionFiles.push({ path: f, hasSpec, isSymlink });
    }
  }

  // Detect agents from files
  if (
    instructionFiles.some((f) => f.path === "CLAUDE.md") ||
    existsSync(resolve(cwd, ".claude"))
  ) {
    agents.push("Claude Code");
  }
  if (instructionFiles.some((f) => f.path === "AGENTS.md")) {
    agents.push("Codex / GitHub Copilot");
  }

  // Check non-markdown configs
  for (const [path, agent] of Object.entries(KNOWN_OTHER_CONFIGS)) {
    if (existsSync(resolve(cwd, path))) {
      otherConfigs.push(`${path} (${agent})`);
      if (!agents.includes(agent)) agents.push(agent);
    }
  }

  // Check for sync tools in package.json
  const syncTools: string[] = [];
  const pkgPath = resolve(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
      };
      for (const tool of KNOWN_SYNC_TOOLS) {
        if (tool in allDeps) syncTools.push(tool);
      }
    } catch {
      // ignore
    }
  }

  return {
    instructionFiles,
    agents,
    syncTools,
    otherConfigs,
    hasClaude: existsSync(resolve(cwd, ".claude")),
  };
}

/** What Pillar-1 setup produced. */
interface Pillar1Result {
  /** Spec targets to mention in the summary (e.g. CLAUDE.md). */
  specTargets: string[];
  /** Files actually written (for the commit hint). */
  written: string[];
  /** Existing hand-written targets `init` faithfully adopted into a spec (the
   *  compiled output replaced them — the user reviews the diff). */
  adopted: string[];
}

/** The instruction-file targets Pillar 1 will create specs for — the harness's
 * native instruction file (CLAUDE.md for Claude Code, AGENTS.md for Codex),
 * plus any existing instruction file that lacks a spec. */
function determineTargets(
  detected: DetectedProject,
  targetValue: string | undefined,
  harnesses: readonly string[],
): string[] {
  if (targetValue) return [targetValue];
  // 🔴 WHICH FILE A HARNESS COMPILES INTO IS THE LAYOUT'S ANSWER, not a pair of
  // name literals here. This read `harnesses.includes("claude") -> "CLAUDE.md"`
  // and `includes("codex") -> "AGENTS.md"` — the registry restated, in the one
  // place a third adapter would be forgotten. `getAdapter` is alias-aware, so
  // the short `"claude"` that `init` uses resolves exactly as it did.
  //
  // ITERATING THE REGISTRY, NOT `harnesses`, KEEPS THE ORDER FIXED: the old
  // code always produced CLAUDE.md before AGENTS.md whatever order the config
  // listed, and that order reaches the printed spec targets. Verified over all
  // five inputs (each harness alone, both orders, and none): identical.
  const selected = new Set(
    harnesses.map((h) => getAdapter(h)?.name).filter((n) => n !== undefined),
  );
  const layoutTargets = ADAPTERS.filter((a) => selected.has(a.name)).map(
    (a) => a.layout.instructionFile,
  );
  const targets =
    layoutTargets.length > 0
      ? layoutTargets
      : [defaultAdapter.layout.instructionFile];
  // Any existing instruction file without a spec also gets one.
  for (const f of detected.instructionFiles) {
    if (!f.hasSpec && !targets.includes(f.path)) targets.push(f.path);
  }
  // An EXISTING redirect owes no spec (#765) — and no spec is scaffolded over
  // it either, on either path above: compiling one would replace the pointer.
  // A missing file is not a redirect, so a greenfield target stays.
  const redirects = redirectInstructionFiles(process.cwd(), harnesses);
  return targets.filter((t) => !redirects.has(t));
}

/** The instruction files under `cwd` that are redirects, as the harnesses
 * `harnessNames` load them (#765). */
function redirectInstructionFiles(
  cwd: string,
  harnessNames: readonly string[],
): ReadonlySet<string> {
  const config = loadConfig(cwd);
  const files = instructionFilesWithKinds(
    cwd,
    defaultAdapter.layout.instructionFile,
    {
      excludes: excludeSet(cwd, config.exclude),
      rules: adoptionRules(cwd, config),
      harnessNames,
    },
  );
  return new Set(
    files.filter((f) => f.kind.kind === "redirect").map((f) => f.path),
  );
}

/**
 * When CLAUDE.md and AGENTS.md are ONE artifact — a symlink, or kept
 * byte-identical by rulesync/Ruler — collapse them to a single canonical spec
 * target. Two specs would fight over one file and collide on the integrity hash
 * (see the "Compose With Sync Tools" rule). The mirror is distributed from the
 * canonical, not compiled separately.
 */
function collapseMirroredTargets(
  targets: string[],
  mirror: InstructionMirror | null,
): string[] {
  if (!mirror) return targets;
  // The compile source slot: the real file for a symlink, else CLAUDE.md (the
  // one Claude Code reads natively; the sync tool fans out to AGENTS.md).
  const canonical =
    mirror.kind === "symlink"
      ? (mirror.realTarget ?? "CLAUDE.md")
      : "CLAUDE.md";
  const mirrored = mirror.files.find((f) => f !== canonical);
  if (!mirrored) return targets;
  if (!targets.includes(canonical) && !targets.includes(mirrored)) {
    return targets; // neither file is a target — nothing to collapse
  }
  const collapsed = targets.filter((t) => t !== mirrored);
  if (!collapsed.includes(canonical)) collapsed.push(canonical);
  console.log(
    `Note: CLAUDE.md and AGENTS.md are one artifact (${mirror.kind}). ` +
      `Scaffolding a single spec for ${canonical}; ${mirrored} is its mirror ` +
      `(don't add a second spec — it would collide on the integrity hash).`,
  );
  return collapsed;
}

/**
 * When a detected rule-sync tool (rulesync / Ruler) regenerates a file testbud
 * would compile to, REDIRECT the compile target to the tool's source slot
 * (`.ruler/AGENTS.md`, `.rulesync/rules/testbud.md`). testbud compiles upstream;
 * the tool distributes to CLAUDE.md/AGENTS.md/Cursor/… — so the integrity hash
 * never collides with the tool's output (the "Compose With Sync Tools" rule).
 */
function redirectSyncToolTargets(cwd: string, targets: string[]): string[] {
  const collisions = composeCollisions(cwd, targets);
  if (collisions.length === 0) return targets;
  const slotFor = new Map(collisions.map((c) => [c.target, c.redirectTo]));
  const out: string[] = [];
  for (const t of targets) {
    const redirected = slotFor.get(t) ?? t;
    if (!out.includes(redirected)) out.push(redirected);
  }
  const tool = collisions[0].tool;
  const slots = [...new Set(collisions.map((c) => c.redirectTo))].join(", ");
  const from = [...slotFor.keys()].join(", ");
  console.log(
    `Note: ${tool} detected — scaffolding the spec to compile into its source ` +
      `slot (${slots}) instead of ${from}, so ${tool} distributes it without ` +
      `staling the integrity hash.`,
  );
  return out;
}

/** The two files `init`'s lint layer generates under `.testbud/`. */
const GENERATED_TYPES = ".testbud/generated.d.ts";
const GENERATED_SCHEMA = ".testbud/schema.json";

/**
 * The specs `init` compiles: those whose output is missing or already carries
 * testbud's hash. An adopted hand-written file is never compiled over. The real
 * run and `init --dry-run` both ask this.
 */
function initCompileSpecs(
  cwd: string,
  excludes: ExcludeSet,
): readonly string[] {
  return findSpecs(excludes).filter((s) => {
    const tf = resolve(cwd, specTarget(s));
    return !existsSync(tf) || targetHasHash(tf);
  });
}

/** The file a spec compiles to: its path without `.spec.ts`. */
function specTarget(spec: string): string {
  return spec.replace(/\.spec\.ts$/, "");
}

/** Pillar 1 — specs + types + schema + compile. Scaffolds a spec for every
 * instruction file (so `--lint` always delivers a spec), but never compiles
 * OVER a hand-written file — that is left to the adopt-spec skill. */
async function setupPillar1(
  detected: DetectedProject,
  targetValue: string | undefined,
  harnesses: string[],
): Promise<Pillar1Result> {
  const cwd = process.cwd();
  const written: string[] = [];
  const adopted: string[] = [];
  // An explicit --target is honoured as-is; otherwise collapse a CLAUDE.md⇄
  // AGENTS.md mirror (symlink or synced) to one canonical spec, then redirect
  // into a sync tool's source slot when one would own the output.
  const instructionTargets = targetValue
    ? determineTargets(detected, targetValue, harnesses)
    : redirectSyncToolTargets(
        cwd,
        collapseMirroredTargets(
          determineTargets(detected, targetValue, harnesses),
          detectInstructionMirror(cwd),
        ),
      );
  // Bare `init` (no explicit --target) also adopts every existing skill +
  // subagent surface — "create all the specs it can", not just the instruction
  // file. An explicit --target stays scoped to that one surface.
  const targets = targetValue
    ? instructionTargets
    : [
        ...instructionTargets,
        ...nestedHandWrittenInstructionFiles(cwd, harnesses).filter(
          (p) => !instructionTargets.includes(p),
        ),
        ...adoptableSurfaces(cwd, notLoadedAt(cwd, harnesses)),
      ];

  // Create specs. An existing hand-written target is faithfully ADOPTED into a
  // spec (scaffoldSpec() does the convert), not clobbered with a blank one — so the
  // compile below reproduces it (the user reviews the diff). A greenfield target
  // gets a blank starter spec.
  for (const target of targets) {
    const specPath = `${target}.spec.ts`;
    const targetAbs = resolve(cwd, target);
    const willAdopt =
      existsSync(targetAbs) &&
      !targetHasHash(targetAbs) &&
      !existsSync(resolve(cwd, specPath));
    if (existsSync(resolve(cwd, specPath))) {
      console.log(`✓ ${specPath} already exists`);
    } else {
      scaffoldSpec(["--target=" + target]); // adopts existing content, else blank scaffold
      written.push(specPath);
      if (willAdopt) adopted.push(target);
    }
  }

  // Generate types + schema.
  console.log("\nScanning linters and package scripts...");
  const typesResult = generateTypes({ basePath: cwd });
  const outDir = resolve(cwd, ".testbud");
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(cwd, GENERATED_TYPES), typesResult.dts);
  for (const l of typesResult.linters) {
    console.log(`  ${l.linter}: ${String(l.rules.length)} rules`);
  }
  printUnreadableLinters(typesResult.unreadable);
  printUnreadablePackageJson(typesResult.scriptsUnreadable);
  if (typesResult.scripts.length > 0) {
    console.log(`  npm scripts: ${String(typesResult.scripts.length)}`);
  }
  console.log("✓ Generated .testbud/generated.d.ts");
  written.push(GENERATED_TYPES);

  const schemaResult = generateSchema({
    basePath: cwd,
    linters: loadConfig().linters,
  });
  writeFileSync(resolve(cwd, GENERATED_SCHEMA), schemaResult.json);
  console.log("✓ Generated .testbud/schema.json (YAML-LSP frontmatter schema)");
  written.push(GENERATED_SCHEMA);

  // Compile — but NEVER overwrite an existing hand-written file during `init`:
  // we compile only GREENFIELD targets (the file doesn't exist yet) and targets
  // we already manage (carry our hash). An ADOPTED file is left untouched — the
  // user reviews the generated spec and runs `testbud compile` themselves to
  // switch it to spec-managed (non-destructive by default; the compile is
  // byte-faithful, but it's the user's call to make, with a diff to review).
  //
  // There is no longer an "only if testbud resolves" gate here. The spec host
  // serves a spec's `testbud/spec` import from the CLI's OWN install (the
  // resolve hook in src/self-resolve.mts), so compiling needs no
  // `node_modules/testbud` in the user's repo — and a repo with no
  // `package.json` at all (Python, Rust, Go) has no install to run.
  const initConfig = loadConfig();
  const excludes = excludeSet(cwd, initConfig.exclude);
  const specs = initCompileSpecs(cwd, excludes);
  if (specs.length > 0) {
    console.log("\nCompiling specs...");
    await compile([...specs], initConfig, excludes);
  }

  return { specTargets: targets, written, adopted };
}

type InstallOutcome = "ok" | "failed" | "no-cli";

/** Run a plan's auto-install commands; classify the result. */
function runInstall(
  plan: ReturnType<typeof planPluginInstall>[number],
  exec: typeof import("node:child_process").execSync,
): InstallOutcome {
  if (plan.commands.length === 0) return "no-cli";
  try {
    for (const cmd of plan.commands) {
      exec(cmd, { stdio: ["ignore", "pipe", "pipe"], timeout: 120000 });
    }
    return "ok";
  } catch {
    return "failed";
  }
}

/**
 * Report a plan's outcome. On anything but success, be LOUD — when an AGENT runs
 * `init` (no human at the TTY), a quiet "Install testbud:" hint followed by
 * `/plugin` slash commands is a trap: the agent can't run a TUI slash command,
 * so the plugin silently never installs. Surface the failure as a warning AND
 * lead with the shell-runnable CLI form (which an agent CAN run), keeping the
 * slash commands clearly labelled as the in-TUI alternative for a human.
 */
function reportInstall(
  plan: ReturnType<typeof planPluginInstall>[number],
  outcome: InstallOutcome,
): void {
  if (outcome === "ok") {
    console.log(plan.successMessage);
    for (const note of plan.notes) console.log(`  ${note}`);
    return;
  }
  console.log(
    outcome === "failed"
      ? `⚠ testbud plugin auto-install for ${plan.harness} FAILED — the plugin (hooks + skills) is NOT installed.`
      : `⚠ testbud plugin for ${plan.harness} was NOT installed (the ${plan.harness} CLI isn't on PATH here).`,
  );
  if (plan.commands.length > 0) {
    console.log("  Finish from a shell (an agent can run these):");
    for (const cmd of plan.commands) console.log(`    ${cmd}`);
  }
  if (plan.manualSteps.length > 0) {
    console.log("  Or inside the Claude Code TUI (a human, not an agent):");
    for (const step of plan.manualSteps) console.log(`    ${step}`);
  }
  for (const note of plan.notes) console.log(`  ${note}`);
}

/**
 * Link testbud's shipped skills for the chosen harness(es), and run a global
 * skills install only where the links could not be made
 * (`shouldRunGlobalInstall`). The hooks are not here: `wireInitHooks` writes
 * them into each harness's settings. The decisions are pure and unit-tested;
 * this is the thin IO.
 *
 * Returns the links it created or relinked, for the commit hint.
 */
function installPlugins(harnesses: readonly string[]): readonly string[] {
  return planPluginInstall(harnesses).flatMap((plan) => {
    console.log("");
    const home = plan.linkSkills ? harnessSkillsHome(plan.harness) : null;
    const outcome =
      home === null ? null : linkTestbudSkills(home, process.cwd());
    if (outcome !== null)
      formatSkillLinks(outcome).forEach((l) => {
        console.log(l);
      });
    globalInstallStep(plan, outcome !== null && skillLinksUsable(outcome));
    return outcome === null ? [] : changedLinks(outcome);
  });
}

/** Run a harness's global skills install, or say the links replaced it. */
function globalInstallStep(
  plan: Readonly<ReturnType<typeof planPluginInstall>[number]>,
  linked: boolean,
): void {
  const { execSync: exec } =
    require("node:child_process") as typeof import("node:child_process");
  if (shouldRunGlobalInstall(plan, linked))
    reportInstall(plan, runInstall(plan, exec));
  else if (plan.commands.length > 0)
    console.log(
      `  No global ${plan.harness} skills install — the linked skills replace it, in every clone.`,
    );
}

/** The repo-relative skills home of the harness `init` calls `name`, or null. */
function harnessSkillsHome(name: string): string | null {
  const adapter = getAdapter(name);
  return adapter === undefined ? null : skillsHome(adapter.layout);
}

/** The repo-relative paths of the links this run created or rewrote — the ones git sees change. */
function changedLinks(outcome: SkillLinkOutcome): readonly string[] {
  return outcome.kind === "linked"
    ? outcome.results
        .filter((r) => r.status === "created" || r.status === "relinked")
        .map((r) => `${outcome.physicalHome}/${r.name}`)
    : [];
}

/** The manifest file name the skill-linking code reads. */
const PACKAGE_JSON = "package.json";

/** One top-level field of `<dir>/package.json`, or undefined. Never throws. */
function packageField(dir: string, field: string): unknown {
  try {
    const pkg: unknown = JSON.parse(
      readFileSync(join(dir, PACKAGE_JSON), "utf-8"),
    );
    return typeof pkg === "object" && pkg !== null
      ? Object.entries(pkg).find(([k]) => k === field)?.[1]
      : undefined;
  } catch {
    return undefined;
  }
}

/** `package.json`'s `name`, or null. Never throws. */
function packageNameAt(dir: string): string | null {
  const name = packageField(dir, "name");
  return typeof name === "string" ? name : null;
}

/** A thrown value's message. */
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A path's real location, or null when it does not resolve. Never throws. */
function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** What occupies `path`, for `planSkillLinks`. */
function observeSkillEntry(path: string): SkillEntry {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st === undefined) return { kind: "missing" };
  if (st.isSymbolicLink())
    return {
      kind: "link",
      target: readlinkSync(path),
      resolvesTo: realOrNull(path),
    };
  return st.isDirectory() ? { kind: "directory" } : { kind: "file" };
}

const LINK_IO: LinkIo = {
  // "dir" matters only on Windows, where a directory link must say so.
  symlink: (target, path) => {
    symlinkSync(target, path, "dir");
  },
  rename: renameSync,
  unlink: unlinkSync,
};

/** Carry out one decision. A failed `symlink` is reported, never thrown. */
function applySkillLink(
  decision: SkillLinkDecision,
  absHome: string,
): SkillLinkResult {
  switch (decision.action) {
    case "keep":
      return { name: decision.name, status: "present" };
    case "refuse":
      return {
        name: decision.name,
        status: "skipped",
        reason: decision.reason,
      };
    case "create":
    case "replace":
      try {
        // Only a link `decideSkillLink` proved ours is ever replaced.
        writeSkillLink(
          LINK_IO,
          join(absHome, decision.name),
          decision.target,
          decision.action,
        );
        return {
          name: decision.name,
          status: decision.action === "replace" ? "relinked" : "created",
        };
      } catch (e) {
        const code =
          e instanceof Error && "code" in e && typeof e.code === "string"
            ? e.code
            : "";
        return {
          name: decision.name,
          status: "skipped",
          reason: linkFailureReason(code, errorText(e)),
        };
      }
  }
}

/**
 * Why `init` must not write under `absHome`, or null when it may. `.claude` or
 * its `skills` can be a link to a dotfiles directory outside the repo; creating
 * the home would follow it and put links where no commit of this repo reaches.
 * What `mkdir -p` would write through is the nearest part of the path that
 * already exists, so that is the part judged.
 */
function homeEscape(
  project: string,
  home: string,
  absHome: string,
): string | null {
  const nearest = (p: string): string =>
    lstatSync(p, { throwIfNoEntry: false }) === undefined
      ? nearest(dirname(p))
      : p;
  const anchor = nearest(absHome);
  const real = realOrNull(anchor);
  if (real === null)
    return `${relative(project, anchor)} is a link that does not resolve, so ${home} cannot be created`;
  return isWithinProject(project, real)
    ? null
    : `${home} leads to ${real}, outside the repository, and a link written there would not travel with a clone`;
}

/** The outcome when `init` makes no links, with the reason it prints. */
function notLinked(reason: string): SkillLinkOutcome {
  return { kind: "not-linked", reason };
}

/** Where the links would go and what they point at, before anything is created. */
type SkillLinkSite =
  | { readonly kind: "blocked"; readonly outcome: SkillLinkOutcome }
  | {
      readonly kind: "ready";
      readonly project: string;
      readonly site: Exclude<PackageSite, { kind: "unsure" }>;
      readonly names: readonly string[];
      readonly absHome: string;
    };

/**
 * Everything `linkTestbudSkills` decides before its first write: whether this
 * repo gets links at all, which skills, and where. Reads only, so
 * `init --dry-run` asks the same question.
 */
function skillLinkSite(
  home: string,
  cwd: string,
  willDeclare = false,
): SkillLinkSite {
  const blocked = (reason: string): SkillLinkSite => ({
    kind: "blocked",
    outcome: notLinked(reason),
  });
  // Physical, so the relative target computed against the (physical) skills
  // home is right even when the checkout sits under a symlink (macOS /tmp).
  const project = realpathSync(cwd);
  const site = testbudPackageSite(project);
  const precondition = linkPreconditionAt(project, site, willDeclare);
  if (precondition !== null) return blocked(precondition);
  if (site.kind === "unsure") return blocked(site.reason);
  // Names from the installed package when there is one, else from this CLI's
  // own — the version `init` just declared as the devDependency.
  const source = site.kind === "installed" ? site.dir : selfRoot();
  const names = SHIPPED_SKILLS.filter((n) =>
    existsSync(join(source, "skills", n, "SKILL.md")),
  );
  if (names.length === 0)
    return blocked(`no shipped skills found under ${join(source, "skills")}`);
  const absHome = resolve(project, home);
  const escape = homeEscape(project, home, absHome);
  if (escape !== null) return blocked(escape);
  return { kind: "ready", project, site, names, absHome };
}

/** Where the testbud package is, seen from `project`. */
function testbudPackageSite(project: string): PackageSite {
  return locatePackage(project, {
    isPackage: (dir) => packageNameAt(dir) === TESTBUD_PACKAGE,
    isRepoRoot: (dir) => existsSync(join(dir, ".git")),
    isWorkspaceRoot: (dir) =>
      existsSync(join(dir, "pnpm-workspace.yaml")) ||
      packageField(dir, "workspaces") !== undefined,
  });
}

/**
 * Why `project` gets no skill links at all, or null when it may.
 * `willDeclare`: the run declares the testbud devDependency before linking.
 */
function linkPreconditionAt(
  project: string,
  site: PackageSite,
  willDeclare = false,
): string | null {
  const pkgText = existsSync(join(project, PACKAGE_JSON))
    ? readFileSync(join(project, PACKAGE_JSON), "utf-8")
    : null;
  return linkPrecondition({
    isTestbudItself: packageNameAt(project) === TESTBUD_PACKAGE,
    dependsOnTestbud:
      willDeclare || (pkgText !== null && declaresTestbudDependency(pkgText)),
    installed: site.kind === "installed",
  });
}

/** The link decisions for a home that exists; observing entries only reads. */
function skillLinkPlan(
  ready: Extract<SkillLinkSite, { kind: "ready" }>,
): SkillLinkPlan {
  const { site, names, absHome } = ready;
  return planSkillLinks({
    names,
    site,
    physicalHome: realpathSync(absHome),
    entries: (n) => observeSkillEntry(join(absHome, n)),
    realOf: (n) => realOrNull(join(site.dir, "skills", n)),
  });
}

/**
 * Whether linking `home` would create or rewrite any link — the dry-run
 * question, answered from the same decisions and without creating the home.
 */
function skillLinksWouldChange(
  home: string,
  cwd: string,
  willDeclare: boolean,
): boolean {
  const ready = skillLinkSite(home, cwd, willDeclare);
  if (ready.kind === "blocked") return false;
  if (!existsSync(ready.absHome)) return true;
  return skillLinkPlan(ready).decisions.some(
    (d) => d.action === "create" || d.action === "replace",
  );
}

/**
 * Link testbud's shipped skills into `home` (repo-relative) — the IO half of
 * `src/skill-links.ts`, which decides everything: where the package is, what
 * each entry becomes, and what the report says.
 */
function linkTestbudSkills(home: string, cwd: string): SkillLinkOutcome {
  const ready = skillLinkSite(home, cwd);
  if (ready.kind === "blocked") return ready.outcome;
  const { project, absHome } = ready;
  try {
    mkdirSync(absHome, { recursive: true });
  } catch (e) {
    return notLinked(`cannot create ${home}: ${errorText(e)}`);
  }
  const plan = skillLinkPlan(ready);
  return {
    kind: "linked",
    home,
    physicalHome: portableTarget(relative(project, realpathSync(absHome))),
    pending: plan.pending,
    results: plan.decisions.map((d) => applySkillLink(d, absHome)),
  };
}

/** Where the rows point, for every harness: the package and its manager. */
type PackageSiteFacts = Omit<RowSite, "harness">;

/** The installed package's directory, relative to the project, or null. */
function installedEntryDir(project: string): string | null {
  const site = testbudPackageSite(project);
  return site.kind === "installed" &&
    existsSync(join(site.dir, HOOK_ENTRY_FILE))
    ? portableTarget(relative(project, site.dir))
    : null;
}

/**
 * Write testbud's hook rows into each harness's own settings (#751). Only when
 * the install put `dist/hook-entry.js` on disk: a row written before it would
 * fail open on every event, and the legacy plugin declaration it replaces is
 * kept until then. Returns the settings files written.
 */
function wireInitHooks(
  harnesses: readonly string[],
  packageManager: string,
): readonly string[] {
  const packageDir = installedEntryDir(process.cwd());
  if (packageDir === null) {
    console.log(
      `\n  testbud's hook rows are not written yet: node_modules/testbud/${HOOK_ENTRY_FILE} is not installed here. Install testbud, then re-run \`npx testbud init\`.`,
    );
    return [];
  }
  return harnesses.flatMap((h) =>
    wireHarnessRows(h, { packageDir, packageManager }),
  );
}

/** One harness's settings file with testbud's rows merged in, read from disk. */
type RowsPlan =
  | { readonly kind: "none"; readonly why: string }
  | {
      readonly kind: "merge";
      readonly rel: string;
      readonly path: string;
      readonly text: string;
      /** False when the file already holds exactly the rows. */
      readonly changes: boolean;
      readonly protocol: HookProtocol;
    };

/** A settings file parsed by its codec: `{}` when absent, null when malformed. */
function readSettings(
  path: string,
  codec: Readonly<SettingsCodec>,
): Readonly<Record<string, unknown>> | null {
  try {
    return existsSync(path) ? codec.parse(readFileSync(path, "utf-8")) : {};
  } catch {
    return null;
  }
}

/**
 * The repository's top level, or null outside one: the nearest directory up
 * from `dir` holding `.git` (a directory, or a worktree's file) — where
 * `git rev-parse --show-toplevel` lands for the same working directory.
 */
function gitTopLevel(dir: string): string | null {
  if (existsSync(join(dir, ".git"))) return dir;
  const up = dirname(dir);
  return up === dir ? null : gitTopLevel(up);
}

/**
 * The package path relative to the directory the row's anchor resolves to
 * (`HookProtocol.projectDirBase`), or null when that directory does not exist.
 */
function anchoredPackageDir(
  protocol: HookProtocol,
  packageDir: string,
): string | null {
  if (protocol.projectDirBase !== "git-root") return packageDir;
  const cwd = process.cwd();
  const top = gitTopLevel(cwd);
  return top === null
    ? null
    : portableTarget(relative(top, resolve(cwd, packageDir)));
}

/** What writing one harness's rows would do, without writing. */
function plannedRows(name: string, at: Readonly<PackageSiteFacts>): RowsPlan {
  const adapter = getAdapter(name);
  const protocol = adapter?.hookProtocol;
  if (adapter === undefined || protocol?.initHooks === undefined)
    return { kind: "none", why: "its adapter declares no hook rows" };
  const packageDir = anchoredPackageDir(protocol, at.packageDir);
  if (packageDir === null)
    return {
      kind: "none",
      why: "its rows find testbud from the git root, and this is not a git repository",
    };
  const { settingsPath: rel, settings: codec } = adapter.layout;
  const path = resolve(process.cwd(), rel);
  const settings = readSettings(path, codec);
  if (settings === null)
    return { kind: "none", why: `${rel} is not valid ${codec.label}` };
  const merged = withRows(protocol, settings, {
    ...at,
    packageDir,
    harness: adapter.name,
  });
  const changes = merged !== settings || !existsSync(path);
  // Over the file as it is, so the user's comments survive (#1039).
  const text = renderSettings(codec, { ...merged }, readTextOrUndefined(path));
  return { kind: "merge", rel, path, text, changes, protocol };
}

/** The settings with the rows merged in and the legacy declaration removed. */
function withRows(
  protocol: HookProtocol,
  settings: Readonly<Record<string, unknown>>,
  site: Readonly<RowSite>,
): Readonly<Record<string, unknown>> {
  return withoutPluginDeclaration(
    mergeInitHooksWith(protocol, settings, {
      rows: initHookCommands(protocol, site),
      owned: ownedInitCommands(site.harness, protocol),
    }),
  );
}

/** One harness's rows, merged by identity into its settings file. */
function wireHarnessRows(
  name: string,
  at: Readonly<PackageSiteFacts>,
): readonly string[] {
  const rows = plannedRows(name, at);
  if (rows.kind === "none") {
    console.log(`  No testbud hook rows for ${name}: ${rows.why}.`);
    return [];
  }
  return writeRows(rows);
}

/** Write one harness's merged settings, unless they already hold the rows. */
function writeRows(
  rows: Readonly<Extract<RowsPlan, { kind: "merge" }>>,
): readonly string[] {
  if (!rows.changes) {
    console.log(`  ${rows.rel} already holds testbud's hook rows.`);
    return [];
  }
  mkdirSync(dirname(rows.path), { recursive: true });
  writeFileSync(rows.path, rows.text);
  console.log(`✓ Wrote testbud's hook rows into ${rows.rel} (commit it)`);
  printLegacyPluginUninstall(rows.protocol);
  return [rows.rel];
}

/**
 * The settings without the plugin declaration earlier `init` versions wrote:
 * with the rows in place, the plugin's hooks would run beside them, twice per
 * event. Exact-value, so a settings file that never held it is returned as is.
 */
function withoutPluginDeclaration(
  settings: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const edit = removeTestbudDeclaration({ ...settings });
  return edit.changed ? edit.settings : settings;
}

/** A plugin registry: the installed plugins, keyed by id. */
const pluginRegistrySchema = z.object({
  plugins: z.record(z.string(), z.unknown()),
});

/**
 * Once the rows are written, a global plugin an earlier `init` installed for
 * this harness would run the same hooks a second time: say how to remove it.
 */
function printLegacyPluginUninstall(protocol: HookProtocol): void {
  const plugin = protocol.legacyHookPlugin;
  if (plugin === undefined) return;
  try {
    const registry = pluginRegistrySchema.safeParse(
      JSON.parse(readFileSync(join(homedir(), ...plugin.registry), "utf-8")),
    );
    if (registry.success && Object.hasOwn(registry.data.plugins, plugin.id))
      console.log(
        `  The vigiles plugin an earlier install put on this machine would run the same hooks twice: \`${plugin.uninstall}\``,
      );
  } catch {
    // No registry on this machine: nothing to uninstall.
  }
}

/** What the package step did, for the rows and the summary. */
interface PackageStepOutcome {
  readonly written: readonly string[];
  /** The package manager the rows' fallback text names. */
  readonly manager: string;
  /** The install failed: `init` exits non-zero once the rest is written. */
  readonly failed: boolean;
}

/** The package manager here, with the facts core decides from. */
interface ManagerHere {
  readonly pm: PackageManager;
  readonly facts: ManagerFacts;
  readonly pkg: Readonly<z.infer<typeof packageDepsSchema>> | null;
}

/** Detect the package manager and read what the decisions need. */
async function managerHere(cwd: string): Promise<ManagerHere> {
  const pm = await detectManager(cwd);
  const pkgPath = resolve(cwd, PACKAGE_JSON);
  const pkg = existsSync(pkgPath) ? readPackageJson(pkgPath) : null;
  const facts = managerFacts(pm, cwd, pkg?.workspaces !== undefined);
  return { pm, facts, pkg };
}

/** The step to run for testbud here, or null when there is nothing to run. */
function runnableStep(here: ManagerHere, cwd: string): RunnableStep | null {
  if (here.pkg === null || here.pkg.name === TESTBUD_PACKAGE) return null;
  const step = installStep({
    declared:
      here.pkg.devDependencies?.testbud !== undefined ||
      here.pkg.dependencies?.testbud !== undefined,
    installed: testbudPackageSite(cwd).kind === "installed",
    spec: testbudDepSpec(),
    workspaceRoot: atWorkspaceRoot(here.facts),
  });
  return step.kind === "none" ? null : step;
}

/**
 * The package step of `init` (#751): create a private package.json where there
 * is none, then add, install or keep testbud through the repo's own package
 * manager. `install: false` (`--no-install`) only declares it and prints the
 * command.
 */
async function testbudPackageStep(
  install: boolean,
): Promise<PackageStepOutcome> {
  const cwd = process.cwd();
  const created = createPackageJsonIfMissing(cwd);
  const here = await managerHere(cwd);
  const step = runnableStep(here, cwd);
  if (step === null && created.length === 0) printKeptTestbudSpec();
  const ran =
    step === null
      ? { failed: false, written: [] }
      : await doPackageStep({ step, here, install });
  const written = [...new Set([...created, ...ran.written])];
  return { written, manager: here.pm.name, failed: ran.failed };
}

/** Run the step, or with `--no-install` declare testbud and print the command. */
async function doPackageStep({
  step,
  here,
  install,
}: Readonly<{
  step: RunnableStep;
  here: ManagerHere;
  install: boolean;
}>): Promise<Pick<PackageStepOutcome, "failed" | "written">> {
  const command = await stepCommand(step, here.facts);
  if (install) return runPackageStep(step, here, command);
  console.log(`  Not installing (--no-install): run \`${command}\``);
  const declared =
    step.kind === "add"
      ? addMissingTestbudDevDep(
          await stepCommand({ kind: "install" }, here.facts),
        )
      : [];
  return { failed: false, written: declared };
}

/** Run the step, printing it first; the files it changed, or the failure. */
async function runPackageStep(
  step: RunnableStep,
  here: ManagerHere,
  command: string,
): Promise<Pick<PackageStepOutcome, "failed" | "written">> {
  const cwd = process.cwd();
  const lockfiles = lockfileSnapshot(here.pm, cwd);
  console.log(`\nInstalling testbud: ${command}`);
  const outcome = await runStep(step, here.pm, cwd);
  if (outcome.kind === "failed") {
    console.log(
      `✗ Installing testbud failed (${outcome.why}). Everything else is written; retry with: ${command}`,
    );
    return { failed: true, written: [] };
  }
  const written = [
    ...(existsSync(resolve(cwd, PACKAGE_JSON)) ? [PACKAGE_JSON] : []),
    ...changedLockfiles(here.pm, cwd, lockfiles),
  ];
  return { failed: false, written };
}

/** Create a private package.json, and ignore node_modules, where there is none. */
function createPackageJsonIfMissing(cwd: string): readonly string[] {
  const pkgPath = resolve(cwd, PACKAGE_JSON);
  if (existsSync(pkgPath)) return [];
  writeFileSync(pkgPath, privatePackageJson(testbudDepSpec()));
  console.log("\n✓ Created package.json (private) declaring testbud");
  const ignore = plannedGitignore(cwd);
  if (ignore === null) return [PACKAGE_JSON];
  writeFileSync(resolve(cwd, ".gitignore"), ignore);
  console.log("✓ Added node_modules/ to .gitignore");
  return [PACKAGE_JSON, ".gitignore"];
}

/** `.gitignore` with node_modules/ added, or null when it already ignores it. */
function plannedGitignore(cwd: string): string | null {
  const path = resolve(cwd, ".gitignore");
  return gitignoreWithNodeModules(
    existsSync(path) ? readFileSync(path, "utf-8") : null,
  );
}

/**
 * Refuse a repo whose package manager cannot hold the hooks (Yarn
 * Plug'n'Play), before anything is written. True when `init` may go on.
 */
async function packageManagerAccepted(plugin: boolean): Promise<boolean> {
  if (!plugin) return true;
  const refusal = pnpRefusal((await managerHere(process.cwd())).facts);
  if (refusal === null) return true;
  console.error(refusal);
  setExitCode(1);
  return false;
}

/** Map a canonical harness name (as stored in `.testbudrc.json`, e.g.
 * `claude-code`) back to the SHORT working form the install/plan path keys on
 * (`claude`). Everything else passes through trimmed + lowercased. */
function shortHarness(name: string): string {
  const n = name.trim().toLowerCase();
  // eslint-disable-next-line no-restricted-syntax -- COMPOSITION ROOT'S OWN UI, not a harness decision: `init` keys its install/plan path on a short form, and this is the one place the two spellings are related. Nothing about the harness is read from the answer.
  return n === "claude-code" ? "claude" : n;
}

/** A `harnesses` declaration as the config holds it: one name or several. */
type HarnessDeclaration = string | readonly string[];

/** The harnesses `init` sets up and why, or the fix line when it may not choose. */
type InitHarnesses =
  | {
      readonly kind: "chosen";
      readonly harnesses: string[];
      /** Where they came from, for the `Harness: … (from …)` line. */
      readonly basis: string;
    }
  | { readonly kind: "refused"; readonly message: string };

/**
 * Which harnesses to set up, in precedence order: an explicit `--harness=`
 * list, else an EXISTING `.testbudrc.json#harnesses`, else the repository's
 * OWN files (#1025) — at a terminal as the pre-selected answer to one
 * question, headless as the answer. With no own files, headless refuses: a
 * shared `AGENTS.md` (or nothing) never chooses, and `--yes` never picks.
 * `ask` is present only when this run prompts.
 */
async function resolveHarnesses(
  parsed: ParsedSetupArgs,
  configHarness: HarnessDeclaration | undefined,
  ask?: AskFn,
): Promise<InitHarnesses> {
  return (
    pinnedHarnesses(parsed, configHarness) ??
    (await harnessesFromRepo(process.cwd(), ask))
  );
}

/** The harnesses a flag or an existing declaration pins, if either does. */
function pinnedHarnesses(
  parsed: ParsedSetupArgs,
  configHarness: HarnessDeclaration | undefined,
): InitHarnesses | undefined {
  if (parsed.harness) {
    return {
      kind: "chosen",
      harnesses: parsed.harness.split(",").map(shortHarness).filter(Boolean),
      basis: "--harness=",
    };
  }
  // Honor an EXISTING config `harness` before re-detecting (dogfood I3):
  // re-running `init` on a repo that already declares its harness must target
  // that, not silently re-detect a different set. Config stores the CANONICAL
  // name (`claude-code`); the install/plan path keys on the SHORT form
  // (`claude`), so map it back.
  const fromConfig = [
    ...new Set(normalizeHarnessList(configHarness).map(shortHarness)),
  ];
  return fromConfig.length > 0
    ? { kind: "chosen", harnesses: fromConfig, basis: TESTBUDRC }
    : undefined;
}

/** No pin: ask (pre-selected from the repo's own files), else read them. */
async function harnessesFromRepo(
  cwd: string,
  ask: AskFn | undefined,
): Promise<InitHarnesses> {
  const evidence = harnessEvidenceAt(cwd);
  const own = evidence.kind === "own" ? evidence.found : [];
  const answer =
    ask === undefined
      ? undefined
      : await collectHarnessAnswer(ask, {
          known: ADAPTERS.map((a) => a.name),
          defaults: own.map((e) => e.adapter.name),
          normalize: normalizeHarnessName,
        });
  return answer === undefined
    ? harnessesFromEvidence(evidence, cwd, ask !== undefined)
    : {
        kind: "chosen",
        harnesses: answer.map(shortHarness),
        basis: "your answer",
      };
}

/**
 * The repo's own files as `init`'s answer: every harness with own files, or
 * the fix line. After an answer that named nothing (`asked`), a refusal too:
 * the person meant to choose, so their own files do not choose for them.
 */
function harnessesFromEvidence(
  evidence: HarnessEvidence,
  cwd: string,
  asked: boolean,
): InitHarnesses {
  const sel = selectionFromEvidence(evidence);
  if (isNeedsChoice(sel))
    return {
      kind: "refused",
      message: harnessRefusal(sel, { target: cwd, cwd }),
    };
  const own = evidence.kind === "own" ? evidence.found : [];
  return asked
    ? {
        kind: "refused",
        message: `✗ that answer names no harness testbud knows (${ADAPTERS.map((a) => a.name).join(", ")}) — nothing was written`,
      }
    : {
        kind: "chosen",
        harnesses: own.map((e) => shortHarness(e.adapter.name)),
        basis: basisText(sel.basis),
      };
}

/**
 * `init`'s harness answer, or the refusal printed and the run stopped with
 * exit 2 before anything is written (#1025).
 */
async function initHarnesses(
  parsed: ParsedSetupArgs,
  prompted: boolean,
): Promise<{ readonly harnesses: string[]; readonly basis: string }> {
  const resolved = await resolveHarnesses(
    parsed,
    declaredHarnessNames(loadConfig().harnesses),
    prompted ? async (q, def) => (await askOnce(q)) || def : undefined,
  );
  if (resolved.kind === "chosen") return resolved;
  console.error(resolved.message);
  return stopRun(EXIT.cannotRun);
}

/** Print the project-detection summary line(s). */
function printDetection(
  detected: DetectedProject,
  harnesses: string[],
  basis: string,
): void {
  if (detected.agents.length > 0) {
    console.log(`Detected: ${detected.agents.join(", ")}`);
  }
  if (detected.otherConfigs.length > 0) {
    console.log(`Other agent configs: ${detected.otherConfigs.join(", ")}`);
  }
  if (detected.syncTools.length > 0) {
    console.log(`Sync tools: ${detected.syncTools.join(", ")}`);
  }
  for (const f of detected.instructionFiles) {
    if (f.isSymlink) console.log(`Note: ${f.path} is a symlink`);
  }
  console.log(`Harness: ${harnesses.join(", ")} (from ${basis})`);
}

/** Print the closing next-steps list + an honest commit hint (only files
 * actually written this run). */
function printSetupSummary(opts: {
  plan: SetupPlan;
  strict: boolean;
  targets: string[];
  adopted: string[];
  written: string[];
}): void {
  const { plan, strict, targets, adopted, written } = opts;
  const specPathsList = targets.map((t) => `${t}.spec.ts`);
  console.log("\n---\nSetup complete.\n");

  // Next steps in the order a reader should do them. The package install is
  // not one: the package step ran it, or printed its command (#751).
  const nextSteps: string[] = [];
  if (adopted.length > 0) {
    // Adoption is NON-DESTRUCTIVE: the file is untouched until you compile, so
    // the diff to review is what compile WOULD produce (byte-faithful).
    nextSteps.push(
      `Run \`npx testbud compile\` to put ${adopted.join(", ")} under spec management — it reproduces the file + adds an integrity header, so review the diff (\`testbud eject\` reverses it)`,
    );
    nextSteps.push(
      "Run the `/strengthen` skill to upgrade prose rules to verified enforce()/guard()",
    );
  } else if (specPathsList.length > 0) {
    nextSteps.push(
      `Edit ${specPathsList.join(", ")} — add your conventions, then \`npx testbud compile\` (and \`/strengthen\`)`,
    );
  }
  if (plan.test) {
    nextSteps.push(
      "Edit the starter testbud.harness.* to test a real hook, then `npx testbud test`",
    );
  }
  if (!strict) {
    nextSteps.push(
      "When ready, enforce specs + tests in CI: `npx testbud init --strict`",
    );
  }
  nextSteps.forEach((s, i) => {
    console.log(`  ${String(i + 1)}. ${s}`);
  });

  // Only list files actually written this run (deduped, in a stable order).
  const files = [...new Set(written)];
  if (files.length > 0) {
    console.log(
      `\n  Commit:\n    git add ${files.join(" ")} && git commit -m "Add testbud"`,
    );
  }
}

/** The project config file `init` reads and writes. */
const TESTBUDRC = ".testbudrc.json";

async function setup(args: string[]): Promise<void> {
  const parsed = parseSetupArgs(args);

  // An already-adopted repo gets the MINIMAL re-run unless a flag asks for more
  // (#338): re-running `init` to pick up one new piece must not also wire CI,
  // widen the rules, scaffold files or rewrite a pin. Decided from disk, before
  // any prompt — the minimal run asks nothing.
  const state = currentAdoptionState();
  if (rerunScope(parsed, state) === "minimal" && state.kind === "adopted") {
    await minimalRerun(parsed, state);
    return;
  }

  // Plan: defaults → flags → interactive prompts (only a human at a TTY).
  let plan = resolvePlan(parsed);
  const prompted = shouldPrompt(parsed, process.stdin.isTTY ?? false);
  if (prompted) {
    plan = resolvePlan(parsed, await promptSetup());
  }
  // Read strict from the RESOLVED plan, not the raw flag — an interactive "yes"
  // to the workflow tier (no `--strict` flag) sets plan.strict, and the config
  // write + summary must honor it.
  const strict = plan.strict;
  // Yarn Plug'n'Play is refused before anything is written (#934).
  if (!(await packageManagerAccepted(plan.plugin))) return;

  const pillars = [plan.lint && "lint", plan.test && "test"]
    .filter(Boolean)
    .join(" + ");
  console.log(
    `testbud setup${strict ? " (strict)" : ""} — pillars: ${pillars}\n`,
  );

  // Detect project. An existing `.testbudrc.json` `harness` (from a prior init /
  // a hand-authored config) wins over auto-detection (dogfood I3).
  const detected = detectProject();
  // Refuses (exit 2) before anything is written when it may not choose (#1025).
  const chosen = await initHarnesses(parsed, prompted);
  const { harnesses } = chosen;
  printDetection(detected, harnesses, chosen.basis);

  // Files actually written, accumulated for an honest commit hint.
  const written: string[] = [];

  // Lint pillar. The integrity GATE (structural rules on your raw files + CI +
  // devDep, written below) is what `lint` needs — it reads skills/agents/hooks
  // as-is, no spec required. Scaffolding typed specs (setupPillar1) is the INVITED
  // layer (`scaffoldSpecs`, on under `--strict` / the wizard's "full"), so a
  // gate-first `init` (or `init --no-plugin --no-test`) never forces a spec + a
  // compiled artifact on an existing harness. See `gate-first-adoption`.
  let targets: string[] = [];
  let adopted: string[] = [];
  if (plan.lint && plan.scaffoldSpecs) {
    console.log("");
    const p1 = await setupPillar1(detected, parsed.target, harnesses);
    targets = p1.specTargets;
    adopted = p1.adopted;
    written.push(...p1.written);
  }

  // Test pillar — test the harness, and the sandbox its hook tests run in.
  if (plan.test) {
    console.log("");
    written.push(...scaffoldPillar2());
    await setupSandbox(prompted);
  }

  // The package step (#751): the hooks run from the installed package, so the
  // plugin layer adds or installs it through the repo's package manager.
  // Without that layer, testbud is only declared when nothing declares it
  // (both pillars import from it). An existing declaration is never edited (#750).
  const pkgStep = plan.plugin ? await testbudPackageStep(parsed.install) : null;
  written.push(...(pkgStep?.written ?? (await setupDevDep(plan))));

  // CI — the production Action (+ a harness job when Pillar 2 is on).
  if (plan.gha) {
    console.log("");
    written.push(...(await wireGha(plan, harnesses)));
  }

  // Skills linked into the repo (a global install only where they cannot be),
  // then the hook rows in each harness's settings, once the entry is on disk.
  const linkedSkills = plan.plugin ? installPlugins(harnesses) : [];
  const hookFiles =
    pkgStep === null ? [] : wireInitHooks(harnesses, pkgStep.manager);

  // Agent-specific guidance.
  if (targets.includes("AGENTS.md")) {
    console.log(
      "\n  Codex / Copilot reads AGENTS.md directly — no hooks needed.",
    );
    console.log(
      "  Run `npx testbud compile` after spec edits. CI enforces freshness.",
    );
  }
  if (detected.otherConfigs.length > 0 && detected.syncTools.length === 0) {
    console.log(
      "\n  Non-markdown agent configs detected. Use a sync tool to convert:",
    );
    console.log("    npm install -D rule-porter");
  }

  // Project config — record the harness(es) so compile/lint select the dialect
  // deterministically (no cwd sniffing), plus strict rule severities on --strict
  // (or all-warn under --warn-only).
  writeProjectConfig({
    harnesses,
    strict,
    warnOnly: parsed.warnOnly,
    lint: plan.lint,
    specs: plan.scaffoldSpecs,
    written,
  });

  // The always-loaded baseline, on a repository already over a limit: the
  // gate starts from today's size instead of waiting for someone to find the
  // flag. Read after the config is written, so the harness it records is used.
  const baseline = plan.lint ? initBaseline() : [];

  printSetupSummary({
    plan,
    strict,
    targets,
    adopted,
    // The skill links the plugin step created, so the commit hint names them.
    written: [...written, ...linkedSkills, ...hookFiles, ...baseline],
  });

  // Surface the OTHER mode so both directions are discoverable — the two branches
  // are mutually exclusive (a run is either gate-only or full):
  //   • a gate-only setup → a ONE-LINE nudge to graduate to the full layer;
  //   • a NON-INTERACTIVE full setup → name `--ci-only`, because an agent/CI took the
  //     full default WITHOUT seeing the wizard's "gate vs full" fork, so it would
  //     otherwise never learn the flag exists (the discovery gap for the agent path).
  // Both are informational, never a prompt (a headless run must not hang), and the
  // interactive human who already chose "full" isn't re-nudged. See `gate-first-adoption`.
  const invite = gateOnlyInvitation(plan);
  if (invite) {
    console.log(`\n${invite}`);
  } else if (!prompted) {
    console.log(
      "\nℹ Ran the standard setup. Already have a harness, or not a JS/Python repo, and want only the CI integrity gate (nothing installed)? Re-run `npx testbud init --ci-only`.",
    );
  }
  if (pkgStep?.failed === true) setExitCode(1);
}

/**
 * `init`'s sandbox step: one ready line, one question at a terminal that
 * installs the missing packages and re-probes, or the cure printed (headless,
 * or nothing `init` may run). It never changes `init`'s exit code.
 */
async function setupSandbox(prompted: boolean): Promise<void> {
  const release = readOsRelease();
  const step = sandboxInitStep({ release, prompted, probe: probeSandbox });
  const lines =
    step.kind === "ask"
      ? await askSandboxInstall(step, release)
      : sandboxStepLines(step);
  printIndented(lines);
}

type SandboxStep = ReturnType<typeof sandboxInitStep>;

/** The lines a sandbox step prints without asking. */
function sandboxStepLines(step: SandboxStep): readonly string[] {
  switch (step.kind) {
    case "ready":
      return [step.line];
    case "print":
      return step.lines;
    case "ask":
      return step.printed;
  }
}

function printIndented(lines: readonly string[]): void {
  lines.forEach((line) => {
    console.log(`  ${line}`);
  });
}

/** Ask once; on a yes run the package commands, then re-probe and report. */
async function askSandboxInstall(
  step: Extract<SandboxStep, { kind: "ask" }>,
  release: OsRelease,
): Promise<readonly string[]> {
  printIndented(step.printed);
  if (!(await promptYesNo(step.question))) return [];
  const failed = step.commands.find(
    (command) => runInstallCommand(command, "inherit") !== 0,
  );
  const after = sandboxInitStep({
    release,
    prompted: false,
    probe: probeSandbox,
  });
  return [
    ...(failed === undefined ? [] : [`✗ \`${failed}\` failed.`]),
    ...sandboxStepLines(after),
  ];
}

/** The devDependency a run without the plugin layer adds, when nothing declares testbud. */
async function setupDevDep(
  plan: Readonly<SetupPlan>,
): Promise<readonly string[]> {
  if (!plan.lint && !plan.test) return [];
  const { facts } = await managerHere(process.cwd());
  return addMissingTestbudDevDep(await stepCommand({ kind: "install" }, facts));
}

/** Whether this repo already uses testbud, read from disk (#338). */
function currentAdoptionState(): AdoptionState {
  return adoptionState({
    hasConfig: existsSync(resolve(process.cwd(), TESTBUDRC)),
    specs: detectProject()
      .instructionFiles.filter((f) => f.hasSpec)
      .map((f) => `${f.path}.spec.ts`),
  });
}

/**
 * The minimal re-run on an adopted repo (#338): add what is missing AND local —
 * the testbud package (through the repo's package manager, #751), the skill
 * links, the hook rows in each harness's settings and a missing devDependency —
 * then say what a full setup would add and the flag that does it. Since #751
 * the contract includes the package install and the hook rows: the hooks live
 * in the repo now, so a re-run that skipped them would leave a repo upgraded
 * from the plugin with no hooks at all. It writes NOTHING else: no CI workflow,
 * no `.testbudrc.json` edit, no harness/schema scaffold, no spec for a
 * hand-written file, no edit to an existing version pin, no global install.
 * The decisions are pure (`setup-plan.ts`, `testbud-install.ts`); this is the IO.
 */
async function minimalRerun(
  parsed: Readonly<ParsedSetupArgs>,
  state: Extract<AdoptionState, { kind: "adopted" }>,
): Promise<void> {
  const plan = resolvePlan(parsed);
  if (!(await packageManagerAccepted(plan.plugin))) return;
  const detected = detectProject();
  const chosen = await initHarnesses(parsed, false);
  const { harnesses } = chosen;
  console.log(
    `testbud is already set up here (found ${state.evidence}) — adding only what is missing.\n`,
  );
  printDetection(detected, harnesses, chosen.basis);
  const { written, failed } = await minimalWrites(plan, parsed, harnesses);
  if (written.length === 0) console.log("\nNothing was missing.");
  const followUps = fullSetupFollowUps(
    fullSetupGap(plan, detected, { harnesses }),
    INIT_POLICY.preset,
  );
  if (followUps.length > 0) console.log(`\n${followUps.join("\n")}`);
  if (written.length > 0)
    console.log(
      `\n  Commit:\n    git add ${written.join(" ")} && git commit -m "Update testbud"`,
    );
  if (failed) setExitCode(1);
}

/**
 * The minimal re-run's writes, in order: the package step, then the skill links
 * and hook rows it makes possible, a missing devDependency when the plugin layer
 * is off, and a missing always-loaded baseline (recorded only on a repository
 * over a limit, never over an existing one).
 */
async function minimalWrites(
  plan: Readonly<SetupPlan>,
  parsed: Readonly<ParsedSetupArgs>,
  harnesses: readonly string[],
): Promise<{ readonly written: readonly string[]; readonly failed: boolean }> {
  const pkgStep = plan.plugin ? await testbudPackageStep(parsed.install) : null;
  const links = plan.plugin ? linkSkillsOnly(harnesses) : [];
  const rows =
    pkgStep === null ? [] : wireInitHooks(harnesses, pkgStep.manager);
  const devDep = pkgStep === null ? await setupDevDep(plan) : [];
  const baseline = plan.lint ? initBaseline() : [];
  const all = [...(pkgStep?.written ?? []), ...links, ...rows, ...devDep];
  return {
    written: [...new Set([...all, ...baseline])],
    failed: pkgStep?.failed === true,
  };
}

/**
 * `init --dry-run` (#583): print what the same flags would write, and write
 * nothing. Every fact comes from a read-only planner the real run also uses
 * (`fullSetupGap`, `plannedProjectConfig`, `plannedMissingDevDep`,
 * `skillLinksWouldChange`), and the baseline step runs over a port that
 * records its write instead of making it. No prompt: a preview must not hang.
 *
 * TODO(#796): the preview is assembled beside `setup()`'s own write order, so
 * a new write step there can go unlisted; one step list would rule that out.
 */
async function printDryRun(parsed: Readonly<ParsedSetupArgs>): Promise<void> {
  // The real run would refuse before any write, so the preview refuses too.
  const scaffoldOnly = parsed.target !== undefined;
  if (
    !scaffoldOnly &&
    !(await packageManagerAccepted(resolvePlan(parsed).plugin))
  )
    return;
  // `--target=` alone scaffolds one spec (see `main`), so that is its preview.
  // The real run would refuse to choose a harness, so the preview does too.
  const facts: DryRunFacts =
    parsed.target === undefined
      ? await setupDryRunFacts(parsed)
      : { kind: "spec", spec: missingSpec(parsed.target) };
  console.log(dryRunReport(facts, INIT_POLICY.preset).join("\n"));
}

/** `<target>.spec.ts` when `init --target=<target>` would create it, else null. */
function missingSpec(target: string): string | null {
  const spec = `${target}.spec.ts`;
  return existsSync(resolve(process.cwd(), spec)) ? null : spec;
}

/** What the setup the same flags select would write, observed without writing. */
async function setupDryRunFacts(
  parsed: Readonly<ParsedSetupArgs>,
): Promise<SetupDryRunFacts> {
  const state = currentAdoptionState();
  const full = rerunScope(parsed, state) === "full";
  const plan = resolvePlan(parsed);
  const detected = detectProject();
  // No prompt: a preview must not hang.
  const { harnesses } = await initHarnesses(parsed, false);
  const gap = fullSetupGap(plan, detected, { harnesses });
  const config: PlannedProjectConfig = full
    ? plannedProjectConfig({
        harnesses,
        strict: plan.strict,
        warnOnly: parsed.warnOnly,
        lint: plan.lint,
        specs: plan.scaffoldSpecs,
      })
    : { kind: "unchanged" };
  return {
    kind: "setup",
    scope: full ? "full" : "minimal",
    evidence: state.kind === "adopted" ? state.evidence : null,
    gap,
    config: configChange(config),
    ...compileFacts(full && plan.lint && plan.scaffoldSpecs, gap),
    workflowRewrite: plannedWorkflowRewrite(plan, harnesses),
    ...(await localFacts({
      plan,
      harnesses,
      config,
      install: parsed.install,
    })),
  };
}

/** The rewrite the run's CI step would make to an existing workflow, read from disk. */
function plannedWorkflowRewrite(
  plan: Readonly<SetupPlan>,
  harnesses: readonly string[],
): WorkflowRewrite {
  const content = plan.gha && plan.force ? existingWorkflowText() : null;
  return content === null
    ? { kind: "none" }
    : forcedWorkflowRewrite(
        content,
        testbudWorkflow(plan, [...harnesses], {
          hasPackageJson: existsSync(resolve(process.cwd(), "package.json")),
          // Only whether a workflow is written matters here, not its install.
          ci: { kind: "npm" },
        }) !== "",
      );
}

/** The writes a minimal re-run makes too: the package step, rows, links, the baseline. */
async function localFacts({
  plan,
  harnesses,
  config,
  install,
}: Readonly<{
  plan: Readonly<SetupPlan>;
  harnesses: readonly string[];
  config: PlannedProjectConfig;
  install: boolean;
}>): Promise<
  Readonly<
    Pick<
      SetupDryRunFacts,
      "addDevDep" | "skillHomes" | "baseline" | "packageStep" | "hookFiles"
    >
  >
> {
  // With the plugin layer the package manager adds testbud, unless told not to.
  const writesDevDep = plan.plugin ? !install : plan.lint || plan.test;
  const addDevDep = writesDevDep
    ? (plannedMissingDevDep()?.spec ?? null)
    : null;
  const plugin = plan.plugin
    ? await pluginFacts(harnesses, {
        install,
        declaresDevDep: addDevDep !== null,
      })
    : { packageStep: NO_PACKAGE_STEP, hookFiles: [], skillHomes: [] };
  return {
    addDevDep,
    ...plugin,
    baseline: plan.lint ? plannedBaseline(config) : null,
  };
}

/** The plugin layer's preview: the package step, the rows, the skill links. */
async function pluginFacts(
  harnesses: readonly string[],
  opts: Readonly<{ install: boolean; declaresDevDep: boolean }>,
): Promise<
  Readonly<Pick<SetupDryRunFacts, "packageStep" | "hookFiles" | "skillHomes">>
> {
  const packageStep = await plannedPackageStep(opts.install);
  const manager = (await managerHere(process.cwd())).pm.name;
  // Both runs declare and install testbud BEFORE they link skills, so the
  // preview asks the link question in that order.
  const willDeclare =
    opts.declaresDevDep ||
    packageStep.install !== null ||
    packageStep.createPackageJson;
  return {
    packageStep,
    hookFiles: plannedHookFiles(harnesses, manager),
    skillHomes: skillHomesToLink(harnesses, willDeclare),
  };
}

/** A run without the package step. */
const NO_PACKAGE_STEP: PackageStepPreview = {
  createPackageJson: false,
  gitignore: false,
  install: null,
  addsDependency: false,
  lockfile: null,
};

/** What `testbudPackageStep` would do here, without doing it. */
async function plannedPackageStep(
  install: boolean,
): Promise<PackageStepPreview> {
  const cwd = process.cwd();
  const createPackageJson = !existsSync(resolve(cwd, PACKAGE_JSON));
  const gitignore = createPackageJson && plannedGitignore(cwd) !== null;
  const found = await managerHere(cwd);
  // A package.json the run creates declares testbud, so the step installs it.
  const here = createPackageJson
    ? { ...found, pkg: { devDependencies: { testbud: testbudDepSpec() } } }
    : found;
  const preview = { ...NO_PACKAGE_STEP, createPackageJson, gitignore };
  const step = install ? runnableStep(here, cwd) : null;
  if (step === null) return preview;
  return {
    ...preview,
    install: await stepCommand(step, here.facts),
    addsDependency: step.kind === "add",
    lockfile: lockfileToCreate(here.pm, cwd),
  };
}

/**
 * The settings files the rows would change. Before the install the package
 * path is not known yet, so every harness with rows is listed.
 */
function plannedHookFiles(
  harnesses: readonly string[],
  packageManager: string,
): readonly string[] {
  const packageDir = installedEntryDir(process.cwd());
  const at = {
    packageDir: packageDir ?? "node_modules/testbud",
    packageManager,
  };
  return harnesses.flatMap((h) => {
    const rows = plannedRows(h, at);
    return rows.kind === "merge" && (packageDir === null || rows.changes)
      ? [rows.rel]
      : [];
  });
}

/**
 * What the full run's spec step writes besides new specs: each file its
 * compile creates or rewrites, and whether it overwrites the two generated
 * files (their absence is already in the gap).
 */
function compileFacts(
  specsStep: boolean,
  gap: Readonly<FullSetupGap>,
): Readonly<Pick<SetupDryRunFacts, "compiled" | "regenerated">> {
  if (!specsStep)
    return { compiled: { creates: [], rewrites: [] }, regenerated: false };
  const cwd = process.cwd();
  const targets = initCompileSpecs(
    cwd,
    excludeSet(cwd, loadConfig().exclude),
  ).map(specTarget);
  return {
    compiled: {
      // A target with no spec yet gets one, then compiles when it is new.
      creates: [...notYetOnDisk(targets), ...notYetOnDisk(gap.unspecced)],
      rewrites: targets.filter((t) => existsSync(resolve(cwd, t))),
    },
    regenerated: !gap.generated,
  };
}

/** The paths among `targets` that do not exist yet. */
function notYetOnDisk(targets: readonly string[]): readonly string[] {
  return targets.filter((t) => !existsSync(resolve(process.cwd(), t)));
}

/**
 * The skills homes where linking would create or rewrite a link.
 * `willDeclare`: the run adds the testbud devDependency before it links.
 */
function skillHomesToLink(
  harnesses: readonly string[],
  willDeclare: boolean,
): readonly string[] {
  return planPluginInstall(harnesses).flatMap((p) => {
    const home = p.linkSkills ? harnessSkillsHome(p.harness) : null;
    return home !== null &&
      skillLinksWouldChange(home, process.cwd(), willDeclare)
      ? [home]
      : [];
  });
}

/** The dry-run word for a planned `.testbudrc.json` write. */
function configChange(
  config: PlannedProjectConfig,
): "create" | "update" | "unchanged" {
  if (config.kind !== "write") return "unchanged";
  return config.existed ? "update" : "create";
}

/**
 * The baseline file `init` would record, found by running the step over a
 * port whose writes are recorded and dropped. When `init` would also write
 * the config, the rules come from the preset that config extends, because the
 * real run reads the config after writing it.
 */
function plannedBaseline(config: PlannedProjectConfig): string | null {
  // The writes are dropped: the outcome names the file it would record.
  const files: BaselineFiles = {
    ...repoFiles(process.cwd()),
    write: () => undefined,
    remove: () => undefined,
  };
  const rules =
    config.kind === "write"
      ? loadConfig(undefined, { presets: [INIT_POLICY.preset] })
      : loadConfig();
  const outcome = baselineOutcome(files, rules);
  return outcome.kind === "recorded" ? outcome.file : null;
}

/**
 * `compile`'s always-loaded line: the size now against each limit, and against
 * the baseline when over one. Report-only — `lint` is the gate.
 */
function printCompileWeight(
  projectRoot: string,
  harnessFlag: string | undefined,
  config: Readonly<TestbudConfig>,
): void {
  // No harness chosen → no harness limits to measure against: skip the line.
  const adapter = selectedAdapter(
    resolveHarnessSelection({
      root: projectRoot,
      flag: harnessFlag,
      configHarness: declaredHarnessNames(config.harnesses),
    }),
  );
  if (adapter === undefined) return;
  const line = compileWeightLine(
    repoFiles(projectRoot),
    ALWAYS_LOADED_RULE,
    measuredBundle(".", projectRoot, adapter),
    alwaysLoadedLimits(config),
  );
  if (line !== null) console.log(`\n${line}`);
}

/** What `init` prints about the always-loaded baseline. */
function initBaselineLine(outcome: InitBaseline): string | undefined {
  switch (outcome.kind) {
    case "under-limits":
      return undefined;
    case "kept":
      return `✓ ${outcome.file} already holds the always-loaded baseline — left as it is`;
    case "legacy":
      return `ℹ ${outcome.file} is the old always-loaded baseline — migrate it with \`${outcome.command}\` (it keeps the recorded numbers)`;
    case "recorded":
      return (
        `✓ always-loaded context: ${outcome.over.join("; ")}. Recorded ${outcome.file} — commit it. ` +
        "CI now fails only if it grows past that size."
      );
  }
}

/**
 * `init`'s baseline step over the repository root: record the always-loaded
 * baseline when the repository is over a harness limit and has none. Off when
 * the rule is off. Returns the file written, for the commit hint.
 */
function initBaseline(): readonly string[] {
  const outcome = baselineOutcome(repoFiles(process.cwd()), loadConfig());
  const line = initBaselineLine(outcome);
  if (line !== undefined) console.log(`\n${line}`);
  return outcome.kind === "recorded" ? [outcome.file] : [];
}

/**
 * The baseline step's outcome over `files`: the real repository for `init`, a
 * port that records instead of writing for `init --dry-run`.
 */
function baselineOutcome(
  files: BaselineFiles,
  config: Readonly<TestbudConfig>,
): InitBaseline {
  const root = process.cwd();
  if (!ruleSeverity<unknown>(config.rules?.[ALWAYS_LOADED_RULE]))
    return { kind: "under-limits" };
  // No harness chosen → no harness limit to record a baseline against.
  const adapter = selectedAdapter(
    resolveHarnessSelection({
      root,
      configHarness: declaredHarnessNames(config.harnesses),
    }),
  );
  if (adapter === undefined) return { kind: "under-limits" };
  // The bundles `lint` scores, so the next `lint` finds an entry for each.
  const frame = frameFor(root, root);
  const bundles =
    config.bundles === "all"
      ? [root, ...discoverNestedBundles(root, excludeSet(root, config.exclude))]
      : [root];
  return recordIfMissing(
    files,
    ALWAYS_LOADED_RULE,
    bundles.map((abs) => measuredBundle(frame.bundle(abs).at, abs, adapter)),
    alwaysLoadedLimits(config),
  );
}

/**
 * Link the shipped skills for each harness that links them — the safe, local
 * half of `installPlugins`, without the global install.
 * Returns the links created or rewritten.
 */
function linkSkillsOnly(harnesses: readonly string[]): readonly string[] {
  return planPluginInstall(harnesses).flatMap((plan) => {
    const home = plan.linkSkills ? harnessSkillsHome(plan.harness) : null;
    if (home === null) return [];
    const outcome = linkTestbudSkills(home, process.cwd());
    console.log("");
    formatSkillLinks(outcome).forEach((l) => {
      console.log(l);
    });
    return changedLinks(outcome);
  });
}

/** Add testbud to `devDependencies` only when nothing declares it. */
function addMissingTestbudDevDep(fetchCommand: string): readonly string[] {
  const missing = plannedMissingDevDep();
  if (missing === null) {
    printKeptTestbudSpec();
    return [];
  }
  const { pkgPath, pkg, spec, devDependencies } = missing;
  writeFileSync(
    pkgPath,
    JSON.stringify({ ...pkg, devDependencies }, null, 2) + "\n",
  );
  console.log(
    `\n✓ Added testbud@${spec} to devDependencies — run \`${fetchCommand}\` to fetch it`,
  );
  return [PACKAGE_JSON];
}

/**
 * The declared testbud is kept as written: only the package manager may change
 * a version, because only it updates the lockfile in the same step (#750).
 * When the declaration is not this CLI's range, say how to upgrade.
 */
function printKeptTestbudSpec(): void {
  const pkgPath = resolve(process.cwd(), PACKAGE_JSON);
  const pkg = existsSync(pkgPath) ? readPackageJson(pkgPath) : null;
  const note = pkg === null ? null : keptTestbudSpecNote(pkg, testbudDepSpec());
  if (note !== null) console.log(`\n${note}`);
}

/** The devDependency a run would add because nothing declares testbud, or null. */
function plannedMissingDevDep(): {
  readonly pkgPath: string;
  readonly pkg: Readonly<z.infer<typeof packageDepsSchema>>;
  readonly spec: string;
  readonly devDependencies: Readonly<Record<string, string>>;
} | null {
  const pkgPath = resolve(process.cwd(), PACKAGE_JSON);
  if (!existsSync(pkgPath)) return null;
  const pkg = readPackageJson(pkgPath);
  if (pkg === null || pkg.name === "testbud") return null;
  const spec = testbudDepSpec();
  const devDependencies = missingTestbudDevDep(pkg, spec);
  return devDependencies === null
    ? null
    : { pkgPath, pkg, spec, devDependencies };
}

/**
 * The fields of package.json the dependency decisions read. LOOSE on purpose:
 * every other key is carried through untouched, because the result is written
 * back and a re-run must not drop a field it never looked at.
 */
const packageDepsSchema = z.looseObject({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

/** package.json parsed for its dependency fields; null when unreadable. */
function readPackageJson(
  path: string,
): Readonly<z.infer<typeof packageDepsSchema>> | null {
  try {
    const parsed = packageDepsSchema.safeParse(
      JSON.parse(readFileSync(path, "utf-8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * What a full setup would add here, read from disk — the input to the
 * follow-up lines. It mirrors the full path's own conditions (the plan's
 * layers, the existence checks those steps make), so the list names what
 * `--full` would actually do rather than everything it could.
 */
function fullSetupGap(
  plan: Readonly<SetupPlan>,
  detected: Readonly<DetectedProject>,
  { harnesses }: Readonly<{ harnesses: readonly string[] }>,
): FullSetupGap {
  const cwd = process.cwd();
  const has = (rel: string): boolean => existsSync(resolve(cwd, rel));
  const config = readProjectConfig(resolve(cwd, TESTBUDRC));
  const pillar1 = plan.lint && plan.scaffoldSpecs;
  // TODO(#798): setupPillar1 collapses mirrors and redirects into a sync
  // tool's source slot; this list does not, so the preview can name a root spec.
  const unspecced = pillar1
    ? [
        ...determineTargets(detected, undefined, [...harnesses]),
        ...nestedHandWrittenInstructionFiles(cwd, harnesses),
        ...adoptableSurfaces(cwd, notLoadedAt(cwd, harnesses)),
      ].filter((t, i, all) => all.indexOf(t) === i && !has(`${t}.spec.ts`))
    : [];
  const pkg = has(PACKAGE_JSON)
    ? readPackageJson(resolve(cwd, PACKAGE_JSON))
    : null;
  const declared =
    pkg?.devDependencies?.testbud ?? pkg?.dependencies?.testbud ?? null;
  const spec = testbudDepSpec();
  return {
    workflow: plan.gha && !has(".github/workflows/testbud.yml"),
    config: configGap(config, plan.lint),
    harnessTest:
      plan.test && !STARTER_HARNESS_NAMES.some(has)
        ? starterHarnessName(
            canRunTypeScript(detectNodeCaps(cwd)),
            readPackageJsonText(cwd),
          )
        : null,
    unspecced,
    generated: pillar1 && !(has(GENERATED_TYPES) && has(GENERATED_SCHEMA)),
    installs: plan.plugin ? fullInstallLines(harnesses) : [],
    devDep:
      declared !== null && declared !== spec && pkg?.name !== "testbud"
        ? { from: declared, to: spec }
        : null,
  };
}

/** Where `.testbudrc.json` stands against the preset a full setup writes. */
function configGap(
  config: Readonly<Record<string, unknown>> | null,
  lint: boolean,
): FullSetupGap["config"] {
  if (config === null) return "missing";
  // "Has the preset" means extends RECOMMENDED: `testbud:experimental` alone
  // gates nothing. A value that is not a preset list is not ours to judge here.
  const listed = extendedPresets(CONFIG.presetNames, config.extends);
  return listed !== null && !listed.includes(INIT_POLICY.preset) && lint
    ? "no-preset"
    : "has-preset";
}

/** `.testbudrc.json` as a plain object, or null when absent or unreadable. */
function readProjectConfig(
  path: string,
): Readonly<Record<string, unknown>> | null {
  if (!existsSync(path)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf-8"));
    return typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? { ...raw }
      : null;
  } catch {
    return null;
  }
}

/**
 * The global skills installs the full plugin step would run: only for a
 * harness whose skills are not linked into the repo.
 */
function fullInstallLines(harnesses: readonly string[]): readonly string[] {
  return planPluginInstall(harnesses)
    .filter((plan) => shouldRunGlobalInstall(plan, plan.linkSkills))
    .map(
      (plan) =>
        `install the ${plan.harness} skills for this machine (${plan.commands.join(" && ")})`,
    );
}

/** Canonical, de-duplicated harness names — the keys `harnesses` gets. */
function harnessConfigKeys(harnesses: string[]): string[] {
  return [...new Set(harnesses.map(normalizeHarnessName))];
}

/**
 * Merge the resolved harness(es) (and strict rule severities) into
 * `.testbudrc.json` without clobbering existing keys — an existing
 * `harnesses` block stays, a missing one is added, a malformed file is left
 * untouched.
 */
function writeProjectConfig(
  opts: ProjectConfigInput & { written: string[] },
): void {
  const planned = plannedProjectConfig(opts);
  if (planned.kind !== "write") return;
  writeFileSync(planned.path, JSON.stringify(planned.merged, null, 2) + "\n");
  console.log(`✓ ${planned.existed ? "Updated" : "Created"} .testbudrc.json`);
  if (!opts.written.includes(".testbudrc.json")) {
    opts.written.push(".testbudrc.json");
  }
}

/** What `init` records in `.testbudrc.json`. */
interface ProjectConfigInput {
  harnesses: string[];
  strict: boolean;
  warnOnly: boolean;
  /** Lint pillar on — gates writing the lint rule severities (test-only setups
   * record only the harness). */
  lint: boolean;
  /** Whether this setup scaffolds specs — `false` records the decline. */
  specs: boolean;
}

/** `.testbudrc.json`'s JSON as an object, or null when it does not parse. */
function readConfigObject(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The `.testbudrc.json` write `init` would make, decided without writing. */
type PlannedProjectConfig =
  | { readonly kind: "malformed" }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "write";
      readonly path: string;
      readonly existed: boolean;
      readonly merged: Record<string, unknown>;
    };

/**
 * Merge the resolved harness(es) (and strict rule severities) into
 * `.testbudrc.json` without clobbering existing keys — an existing
 * `harnesses` block stays, a missing one is added, a malformed file is left
 * untouched. Reads only: the write is `writeProjectConfig`'s, the preview
 * `init --dry-run`'s.
 */
function plannedProjectConfig(
  opts: Readonly<ProjectConfigInput>,
): PlannedProjectConfig {
  const path = resolve(process.cwd(), TESTBUDRC);
  const existed = existsSync(path);
  const existing = existed ? readConfigObject(path) : {};
  // A user-owned malformed config is never clobbered.
  if (existing === null) return { kind: "malformed" };
  const merged = mergeProjectConfig(existing, {
    policy: INIT_POLICY,
    harnesses: harnessConfigKeys(opts.harnesses),
    strict: opts.strict,
    warnOnly: opts.warnOnly,
    lint: opts.lint,
    specs: opts.specs,
  });
  return merged === null
    ? { kind: "unchanged" }
    : { kind: "write", path, existed, merged };
}

// ---------------------------------------------------------------------------
// Strengthen: guidance() → enforce() suggestions
// ---------------------------------------------------------------------------

function checkIntegrityForFiles(
  root: string,
  files: string[],
  out: Readonly<{ silent: boolean; frame: Frame }>,
): void {
  const { silent, frame } = out;
  const log = (msg: string): void => {
    if (!silent) console.log(msg);
  };
  // The verdict is the union itself: only a file carrying a testbud hash has
  // integrity to check, so a hand-written one is neither listed nor called
  // "intact" (#767), and a ✓ always names a file that was checked.
  const checked = files.flatMap((filePath) => {
    const abs = resolve(root, filePath);
    if (!existsSync(abs)) return [];
    const verdict = checkIntegrity(readFileSync(abs, "utf-8"));
    switch (verdict.kind) {
      case "unstamped":
        return [];
      case "intact":
      case "tampered":
        return [{ filePath, verdict }];
    }
  });

  for (const { filePath, verdict } of checked) {
    if (verdict.kind === "tampered") {
      const message = tamperedMessage(filePath, verdict.specFile);
      emitFatal(message, { silent });
      if (!silent)
        ghAnnotate("error", message, frame.repo(resolve(root, filePath)));
    } else {
      log(`  ✓ ${filePath} (from ${verdict.specFile})`);
    }
  }

  const broken = checked.filter((c) => c.verdict.kind === "tampered");
  if (checked.length === 0) {
    log("  – no compiled files (none carries a testbud hash)");
  } else if (broken.length === 0) {
    log("  All compiled files intact.");
  }
}

/**
 * The layout of the harness this repo actually targets — `--harness=`/config/
 * auto-detect, the SAME precedence `lint`, `compile` and `audit` use.
 *
 * 🔴 ONE RESOLVER, BECAUSE THE OTHER CALLERS DEFAULTED. `lint` threads
 * `adapter.layout` into `findUntestedSurfaces`; two entry points that call the very
 * same detector passed only a path, so `test-coverage.ts` fell back to
 * `claudeCodeLayout`. Reproduced 2026-08-12 on a `.codex/config.toml` fixture whose
 * only surface is `.codex/skills/foo/SKILL.md`: with the layout, one surface is
 * discovered; without it, ZERO — and a zero-surface scan is not an error, it is a
 * silence. The edit-time nudge said nothing, and `testbud test`'s coverage
 * recorder threw away every probe an execution had legitimately produced, because
 * `recordsFrom` cannot resolve a probe against a surface list that is empty.
 *
 * Non-throwing on purpose: an unknown `--harness=` is a hard error where the user
 * typed it, but these callers are a hook and a post-run recorder, and neither may
 * turn a bad config key into a failed edit or a red test run.
 */
function harnessLayoutFor(
  root: string,
  config: TestbudConfig | undefined,
  flag?: string,
): PluginLayout {
  try {
    // EXEMPT from #1025's refusal: a hook and a post-run recorder may not
    // start failing on an `AGENTS.md`-only repository, so where no harness can
    // be chosen they keep the legacy detection (see `detectAdapter`).
    const sel = resolveHarnessSelection({
      root,
      flag,
      configHarness: declaredHarnessNames(config?.harnesses),
    });
    return (selectedAdapter(sel) ?? detectAdapter(root)).layout;
  } catch {
    return defaultAdapter.layout;
  }
}

/**
 * The rule that gates each surface kind, one row per kind. `satisfies` makes a
 * missing row a compile error: the nested ternary this replaced ended in the
 * hook rule, so a kind it did not name was gated by `untested-hook` and still
 * compiled.
 */
const UNTESTED_RULE = {
  skill: "untested-skill",
  agent: "untested-subagent",
  hook: "untested-hook",
  "output-style": "untested-output-style",
} as const satisfies Record<SurfaceKind, keyof RulesConfig>;

/**
 * The `untested-*` rules AS THE DETECTOR TAKES THEM: which kinds this repo
 * enabled, and the discovery options merged from whichever of the three rules
 * carries them (`include` / `testExtension` are shared).
 *
 * 🔴 ONE READER, BECAUSE THE SECOND ONE DRIFTED. `testbud lint` read the config
 * here; the PostToolUse nudge (`evalLockNudgeHookCommand`) called the same
 * detector with nothing but `basePath`. Reproduced 2026-08-12 on a two-file
 * fixture: with `"untested-skill": false` lint printed nothing and the nudge
 * still told the agent the skill was untested; with a configured
 * `include: ["**\/*.check.mjs"]` lint printed "all 1 surface(s) have a test"
 * while the nudge said "no test or eval covers it". A nudge contradicting the
 * linter of the same repo, in the same second, teaches people to ignore both.
 */
function untestedRules(
  config: TestbudConfig | undefined,
  rules: RuleResolver,
): {
  /**
   * The severity a kind's rule has for one surface — `overrides` applied, so a
   * folder turned off is not reported. `false` means not reported there.
   */
  readonly severity: (kind: SurfaceKind, path: string) => RuleSeverity;
  /** True when at least one `untested-*` rule can fire somewhere. */
  readonly anyEnabled: boolean;
  /**
   * The detector options the config asks for. `basePath` and `layout` are the
   * CALLER's and are excluded from the type, not merely omitted by convention —
   * `layout` became required on `TestCoverageOptions` when the detector stopped
   * defaulting it to Claude Code's.
   */
  readonly options: Omit<TestCoverageOptions, "basePath" | "layout">;
} {
  const names = Object.values(UNTESTED_RULE);
  const opts = names.reduce<TestCoverageConfig>(
    (acc, rule) => ({
      ...acc,
      ...ruleOptions<TestCoverageConfig>(config?.rules?.[rule]),
    }),
    {},
  );
  // A kind is SCANNED when its rule can fire anywhere — an override may turn
  // it on for one folder while `rules` has it off.
  const on = (kind: SurfaceKind): boolean => rules.mayFire(UNTESTED_RULE[kind]);
  return {
    severity: (kind, path) => rules.severityAt(UNTESTED_RULE[kind], path),
    anyEnabled: names.some((rule) => rules.mayFire(rule)),
    options: {
      skills: on("skill"),
      agents: on("agent"),
      hooks: on("hook"),
      outputStyles: on("output-style"),
      include: opts.include,
      // Without this the `testExtension` documented on TestCoverageOptions was a
      // config key nothing read: a TypeScript-shaped repo got `.ts` suggestions
      // however the author configured it. A documented key must be a read key, in our own CLI too.
      testExtension: opts.testExtension,
    },
  };
}

/**
 * Apply the per-kind `untested-skill` / `untested-subagent` / `untested-hook` rules:
 * find skills/agents/hooks with no test or eval (see src/test-coverage.ts). Each
 * kind is gated by its OWN rule severity — a kind set to `false` is not scanned;
 * "warn" prints but never fails CI; "error" fails (exit 2). Returns the raw
 * untested count plus the severity-gated error count.
 */
function checkUntestedSurfaces(ctx: BundleCheck): {
  untested: number;
  errors: number;
} {
  const { config, silent, adapter, frame, bundle } = ctx;
  const {
    severity: sevFor,
    anyEnabled,
    options,
  } = untestedRules(config, ctx.rules);
  if (!anyEnabled) return { untested: 0, errors: 0 };
  const scanned = findUntestedSurfaces(diskView(frame.root), {
    ...options,
    basePath: bundle.abs,
    // #281: `include` and every reported path are relative to the
    // frame root (where `.testbudrc.json` lives), not to the bundle being scored.
    root: frame.root,
    layout: adapter.layout,
    // The repo-wide `exclude` — passed WHOLE so it carries its own root (#192).
    excludes: ctx.excludes,
    canRunTypeScript: canRunTypeScript(detectNodeCaps(bundle.abs)),
    // The scan's documentation files are not surfaces (#1149).
    notLoaded: notLoadedPaths(ctx.scan()),
  });
  // Per surface: an `overrides` entry may turn its kind's rule off for a folder.
  const untested = scanned.untested.flatMap((s) => {
    const sev = sevFor(s.kind, s.path);
    return sev === false ? [] : [{ ...s, rule: UNTESTED_RULE[s.kind], sev }];
  });
  const report = { ...scanned, untested };
  // One line carries every untested surface, printed with the worst kind's
  // glyph; it is recorded once per rule (each kind of surface is its own rule)
  // and level, so each surface keeps its own grade and the counts add up.
  const untestedKind = untested.some((s) => s.sev === "error")
    ? "error"
    : "warning";
  [...new Set(untested.map((s) => s.rule))].forEach((rule) => {
    const mine = untested.filter((s) => s.rule === rule);
    countsByKind(mine).forEach(({ kind, count }) => {
      recordFinding(
        {
          rule,
          kind,
          message: `[${rule}] ${String(count)} surface(s) with no test or eval`,
        },
        count,
      );
    });
  });

  if (!silent) {
    console.log("\nUntested surfaces:\n");
    const ruleIds = [...new Set(untested.map((s) => s.rule))];
    for (const line of formatUntestedReport(
      report,
      ruleIds,
      markFor(untestedKind),
    ).split("\n")) {
      console.log(`  ${line}`);
    }
    for (const s of report.untested) {
      ctx.annotate(
        markOf(s).level,
        markOf(s).note(`${s.kind} ${s.path} ships without a test or eval`),
        frame.repo(join(frame.root, s.path)),
      );
    }
  }

  return {
    untested: report.untested.length,
    errors: untested.filter((s) => s.sev === "error").length,
  };
}

/**
 * A surface-scoped rule (subagent / shell-hook) is configured, but the active
 * harness doesn't have that surface. Report it as **n/a** — loud, not silent (the
 * no-silent-skips ethos): the rule isn't failing and isn't passing, it simply
 * doesn't apply to this harness. Never counts toward issues/errors.
 */
function reportNotApplicable(
  check: string,
  surface: string,
  adapter: HarnessAdapter,
  silent: boolean,
): void {
  if (silent) return;
  console.log(`\n${check}:\n`);
  console.log(`  – n/a — ${adapter.name} has no ${surface}`);
}

/**
 * Apply the `subagent-tool-contract` rule: cross-reference every subagent's `tools:`
 * rail against the harness tool catalog (the moat — "valid is not true"). Flags
 * only the HIGH-CONFIDENCE issues (a never-available tool, or a close typo) via
 * the shared `confidentToolIssues` detector — the same code `scan` and
 * `compileAgent` use (one-detector-no-drift), so a bare unrecognized tool
 * (plugin/MCP-provided) is never a false alarm. Warning by default; set
 * `subagent-tool-contract: "error"` to gate CI. Returns the issue + error counts.
 */
function checkSubagentToolContracts(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent, adapter } = ctx;
  if (!ctx.rules.mayFire("subagent-tool-contract"))
    return { issues: 0, errors: 0 };
  if (!adapter.subagents) {
    reportNotApplicable(
      "Subagent tool-contract check",
      "subagents",
      adapter,
      silent,
    );
    return { issues: 0, errors: 0 };
  }
  // Reuse the loader's already-resolved, layout+dialect-driven agents (the same
  // `scan` detector — one-detector-no-drift) instead of re-globbing a hard-coded
  // `agents/` path, so a harness with a different subagent dir Just Works.
  let agents: readonly {
    path: string;
    toolIssues: readonly { message: string }[];
  }[];
  try {
    agents = ctx.scan().agents;
  } catch {
    return { issues: 0, errors: 0 };
  }
  const found = graded(
    ctx.rules,
    "subagent-tool-contract",
    agents.flatMap((a) =>
      a.toolIssues.map((i) => ({ path: a.path, message: i.message })),
    ),
    (f) => ctx.bundle.scanned(f.path),
  );
  if (found.length > 0 && !silent)
    console.log("\nSubagent tool-contract check:\n");
  for (const issue of found) {
    const at = ctx.bundle.scanned(issue.path);
    markOf(issue).emit(`${at}: ${issue.message}`, { silent });
    if (!silent)
      ctx.annotate(markOf(issue).level, markOf(issue).note(issue.message), at);
  }
  return tally(found);
}

/**
 * Apply the `hook-events` rule: flag a hook registered under an event name the
 * harness doesn't define (a typo → the hook never fires). Reuses `scanPlugin`'s
 * `hookEventIssues` (the shared detector, high-precision: close typos only, never
 * a framework/custom event). Warning by default; "error" gates CI.
 */
function checkHookEvents(ctx: BundleCheck): { issues: number; errors: number } {
  const { config, silent, adapter } = ctx;
  const verdict = ruleVerdict(config, "hook-events");
  if (!verdict) return { issues: 0, errors: 0 };
  if (!adapter.shellHooks) {
    reportNotApplicable("Hook-event check", "shell hooks", adapter, silent);
    return { issues: 0, errors: 0 };
  }
  let found: readonly { message: string }[];
  try {
    found = ctx.scan().hookEventIssues;
  } catch {
    return { issues: 0, errors: 0 };
  }
  if (found.length > 0) {
    reportLabelled(ctx, { verdict, heading: "\nHook-event check:\n" }, found);
  }
  return {
    issues: found.length,
    errors: failing(verdict, found.length),
  };
}

/**
 * Apply the `subagent-frontmatter` rule. Two kinds of subagent-frontmatter defect, one
 * rule: (1) a subagent MISSING a required field (`name`/`description`) — it won't
 * register; (2) a subagent with an INVALID `model:`/`color:` value (a close typo
 * of a real one) — it silently falls back / is ignored. Reuses `scanPlugin`'s
 * `frontmatterIssues` + `frontmatterValueIssues`. Warning by default; "error" gates CI.
 */
function checkFrontmatterSchema(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent, adapter } = ctx;
  if (!ctx.rules.mayFire("subagent-frontmatter"))
    return { issues: 0, errors: 0 };
  if (!adapter.subagents) {
    reportNotApplicable(
      "Subagent-frontmatter check",
      "subagents",
      adapter,
      silent,
    );
    return { issues: 0, errors: 0 };
  }
  let raw: readonly { message: string; path: string }[];
  try {
    const r = ctx.scan();
    raw = [...r.frontmatterIssues, ...r.frontmatterValueIssues];
  } catch {
    return { issues: 0, errors: 0 };
  }
  const found = graded(ctx.rules, "subagent-frontmatter", raw, (f) =>
    ctx.bundle.scanned(f.path),
  );
  if (found.length > 0 && !silent) console.log("\nFrontmatter-schema check:\n");
  for (const issue of found) {
    markOf(issue).emit(ctx.label(issue.message), { silent });
    if (!silent)
      ctx.annotate(
        markOf(issue).level,
        markOf(issue).note(issue.message),
        ctx.bundle.scanned(issue.path),
      );
  }
  return tally(found);
}

/**
 * Apply the `skill-frontmatter` rule: RECOMMEND (not require) that a SKILL.md
 * declares an explicit `name` + `description` rather than relying on the
 * dir-name / first-paragraph fallbacks — a more reliable trigger surface. The
 * skill still LOADS without them, so this is a best-practice nudge: warn by
 * default; set "error" to enforce it on your own skills. Reuses `scanPlugin`'s
 * `skillMetaIssues`.
 */
function checkSkillFrontmatter(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent } = ctx;
  if (!ctx.rules.mayFire("skill-frontmatter")) return { issues: 0, errors: 0 };
  let raw: readonly { message: string; path: string }[];
  try {
    raw = ctx.scan().skillMetaIssues;
  } catch {
    return { issues: 0, errors: 0 };
  }
  const found = graded(ctx.rules, "skill-frontmatter", raw, (f) =>
    ctx.bundle.scanned(f.path),
  );
  if (found.length > 0 && !silent) console.log("\nSkill-frontmatter check:\n");
  for (const issue of found) {
    markOf(issue).emit(ctx.label(issue.message), { silent });
    if (!silent)
      ctx.annotate(
        markOf(issue).level,
        markOf(issue).note(issue.message),
        ctx.bundle.scanned(issue.path),
      );
  }
  return tally(found);
}

/**
 * Apply the `mcp-config` rule: a declared MCP server with neither a `command`
 * (stdio) nor a `url` (http/sse) can't start. Reuses `scanPlugin`'s `mcpIssues`.
 * Warning by default; "error" gates CI.
 */
function checkMcpConfig(ctx: BundleCheck): { issues: number; errors: number } {
  const { config } = ctx;
  const verdict = ruleVerdict(config, "mcp-config");
  if (!verdict) return { issues: 0, errors: 0 };
  let found: readonly { message: string }[];
  try {
    found = ctx.scan().mcpIssues;
  } catch {
    return { issues: 0, errors: 0 };
  }
  if (found.length > 0) {
    reportLabelled(ctx, { verdict, heading: "\nMCP-config check:\n" }, found);
  }
  return {
    issues: found.length,
    errors: failing(verdict, found.length),
  };
}

/**
 * Apply the `disallowed-tools-contract` rule: a subagent's `disallowedTools:`
 * block-list entry that's a close typo of a real tool blocks NOTHING — the tool
 * it was meant to deny stays available, silently. Reuses `scanPlugin`'s per-agent
 * `disallowedToolIssues` (close-typo only — high-precision). Warning by default;
 * "error" gates CI.
 */
/** The scanned compiled units whose stamp reads tampered, minus those walked. */
function tamperedUnits(
  ctx: BundleCheck,
  walked: ReadonlySet<string>,
): readonly { readonly path: string; readonly specFile: string }[] {
  const report = ctx.scan();
  return [...report.agents, ...report.skills].flatMap((u) =>
    u.stamp?.integrity.kind === "tampered" &&
    !walked.has(resolve(ctx.bundle.abs, u.path))
      ? [{ path: u.path, specFile: u.stamp.integrity.specFile }]
      : [],
  );
}

/** A compiled skill or subagent edited after compile: fatal, like the walked files. */
function checkCompiledUnitIntegrity(
  ctx: BundleCheck,
  walked: ReadonlySet<string>,
): { readonly fatal: number } {
  const found = tamperedUnits(ctx, walked);
  found.forEach((unit) => {
    const at = ctx.bundle.scanned(unit.path);
    const message = tamperedMessage(at, unit.specFile);
    emitFatal(message, { silent: ctx.silent });
    if (!ctx.silent) ctx.annotate("error", message, at);
  });
  return { fatal: found.length };
}

function checkDisallowedTools(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent, adapter } = ctx;
  if (!ctx.rules.mayFire("disallowed-tools-contract"))
    return { issues: 0, errors: 0 };
  if (!adapter.subagents) {
    reportNotApplicable("Disallowed-tools check", "subagents", adapter, silent);
    return { issues: 0, errors: 0 };
  }
  let raw: { message: string; path: string }[];
  try {
    raw = ctx.scan().agents.flatMap((a) =>
      a.disallowedToolIssues.map((i) => ({
        message: i.message,
        path: a.path,
      })),
    );
  } catch {
    return { issues: 0, errors: 0 };
  }
  const found = graded(ctx.rules, "disallowed-tools-contract", raw, (f) =>
    ctx.bundle.scanned(f.path),
  );
  if (found.length > 0 && !silent) console.log("\nDisallowed-tools check:\n");
  for (const issue of found) {
    markOf(issue).emit(`${ctx.bundle.scanned(issue.path)}: ${issue.message}`, {
      silent,
    });
    if (!silent)
      ctx.annotate(
        markOf(issue).level,
        markOf(issue).note(issue.message),
        ctx.bundle.scanned(issue.path),
      );
  }
  return tally(found);
}

/**
 * Apply the `frontmatter-valid` rule: a skill/agent `---` block that EXISTS but
 * isn't valid YAML — fields may not parse as intended. Reuses `scanPlugin`'s
 * `malformedFrontmatter`, which says per file whether the harness drops the
 * block or reads it anyway (#1108, see docs/rules/frontmatter-valid.md): WARN
 * by default, and a block the harness reads stays a warning at any setting.
 */
function checkFrontmatterValid(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent } = ctx;
  if (!ctx.rules.mayFire("frontmatter-valid")) return { issues: 0, errors: 0 };
  let raw: ScanReport["malformedFrontmatter"];
  try {
    raw = ctx.scan().malformedFrontmatter;
  } catch {
    return { issues: 0, errors: 0 };
  }
  // A block the harness reads anyway (#1108) trips only other tools: it stays a
  // warning even where the rule is set to error.
  const found = graded(ctx.rules, "frontmatter-valid", raw, (f) =>
    ctx.bundle.scanned(f.path),
  ).map((f) =>
    f.kind === "loaded-lenient" ? { ...f, sev: "warn" as const } : f,
  );
  if (found.length > 0 && !silent)
    console.log("\nFrontmatter-validity check:\n");
  for (const issue of found) {
    markOf(issue).emit(ctx.label(issue.message), { silent });
    if (!silent)
      ctx.annotate(
        markOf(issue).level,
        markOf(issue).note(issue.message),
        ctx.bundle.scanned(issue.path),
      );
  }
  return tally(found);
}

/**
 * Apply the `description-overlap` rule: two model-invocable skills with
 * near-identical descriptions collide in the selector — the wrong one fires. A
 * deterministic NCD proxy for a `--trigger`-class precision bug. Reuses
 * `scanPlugin`'s `descriptionOverlaps` (calibrated FP-safe: only basically
 * identical text). Warning by default; "error" gates CI.
 */
function checkDescriptionOverlap(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { config } = ctx;
  const verdict = ruleVerdict(config, "description-overlap");
  if (!verdict) return { issues: 0, errors: 0 };
  let found: readonly { message: string }[];
  try {
    found = ctx.scan().descriptionOverlaps;
  } catch {
    return { issues: 0, errors: 0 };
  }
  if (found.length > 0) {
    reportLabelled(
      ctx,
      { verdict, heading: "\nDescription-overlap check:\n" },
      found,
    );
  }
  return {
    issues: found.length,
    errors: failing(verdict, found.length),
  };
}

/**
 * Apply the `skill-description-budget` rule: a model-invocable skill whose
 * description is so long the trigger signal is buried — the selector weighs the
 * opening most, so a bloated description hurts recall + precision. A
 * deterministic heuristic proxy (generous 500-char budget). Reuses `scanPlugin`'s
 * `descriptionBudgetIssues`. Warning by default; "error" gates CI.
 */
function checkDescriptionBudget(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { config } = ctx;
  const verdict = ruleVerdict(config, "skill-description-budget");
  if (!verdict) return { issues: 0, errors: 0 };
  let found: readonly { message: string }[];
  try {
    found = ctx.scan().descriptionBudgetIssues;
  } catch {
    return { issues: 0, errors: 0 };
  }
  if (found.length > 0) {
    reportLabelled(
      ctx,
      { verdict, heading: "\nSkill-description-budget check:\n" },
      found,
    );
  }
  return {
    issues: found.length,
    errors: failing(verdict, found.length),
  };
}

/**
 * Apply the `lethal-trifecta` rule: a unit (subagent / model-invocable skill)
 * holding all three legs (read-private + ingest-untrusted + exfiltrate) is a
 * prompt-injection exfil path (Meta's Rule of Two). Reuses `scanPlugin`'s
 * `trifectaFindings` (one detector, no drift). Warning by default; "error" gates
 * CI. Surfaces across BOTH subagents and skills, so it is NOT gated on the
 * `subagents` capability — a skill-only harness still has the surface.
 *
 * Every finding a unit causes itself is reported at its file, one annotation
 * each, like any linter: `lint` never merges findings across files. The one
 * exception is not a merge but a different fact: units that only inherit the
 * session are ONE finding for the repository (#539), because the risk is the
 * session's — reported once, not once per unit.
 */
function checkLethalTrifecta(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent } = ctx;
  if (!ctx.rules.mayFire("lethal-trifecta")) return { issues: 0, errors: 0 };
  const report = scanned(() => ctx.scan());
  if (report === undefined) return { issues: 0, errors: 0 };
  const found = graded(
    ctx.rules,
    "lethal-trifecta",
    report.trifectaFindings,
    (f) => ctx.bundle.scanned(f.path),
  );
  // Called silent too: it records the findings the summary counts (#767).
  printTrifecta(ctx, found, silent ? [] : installedSkillsLine(report));
  return tally(lintUnits(found));
}

/** The check's section: its findings, then the skills left to their packages. */
function printTrifecta(
  ctx: Parameters<typeof reportTrifecta>[0],
  found: Parameters<typeof reportTrifecta>[1],
  installed: readonly string[],
): void {
  if (found.length === 0 && installed.length === 0) return;
  if (!ctx.silent) console.log("\nLethal-trifecta check:\n");
  if (found.length > 0) reportTrifecta(ctx, found);
  if (installed.length > 0)
    console.log(installed.map((line) => `  ℹ ${line}`).join("\n"));
}

/** The scan, or undefined when it threw (the check then reports nothing). */
function scanned<T>(scan: () => T): T | undefined {
  try {
    return scan();
  } catch {
    return undefined;
  }
}

/** What the trifecta finding reads in `lint`: a unit's own data, graded. */
interface LintTrifecta extends Verdict {
  readonly path: string;
  readonly name: string;
  readonly finding: {
    readonly message: string;
    readonly problem: string;
    readonly edit: string;
    readonly cause: "session" | "fence" | "unit";
  };
}

/** The units that only inherit the session, as one share, with its severity. */
function inheritedShare(found: readonly LintTrifecta[]): {
  readonly share: SessionShare | undefined;
  readonly sev: "warn" | "error";
} {
  const inherited = found.filter((t) => t.finding.cause === "session");
  return {
    share: sessionShare(
      inherited.map((t) => ({
        name: t.name,
        cause: t.finding.cause,
        edit: t.finding.edit,
      })),
    ),
    sev: inherited.some((t) => t.sev === "error") ? "error" : "warn",
  };
}

/**
 * What `lint` counts: every finding a unit causes itself, plus ONE for all the
 * units that only inherit the session (#539) — the risk is the session's.
 */
function lintUnits(
  found: readonly LintTrifecta[],
): readonly { readonly sev: "warn" | "error" }[] {
  const { share, sev } = inheritedShare(found);
  return [
    ...found.filter((t) => t.finding.cause !== "session"),
    ...(share === undefined ? [] : [{ sev }]),
  ];
}

/** One row per finding a unit causes itself, marked with its rule. */
function ownRows(ctx: BundleCheck, found: readonly LintTrifecta[]) {
  return found
    .filter((t) => t.finding.cause !== "session")
    .map((t) => ({
      path: ctx.bundle.scanned(t.path),
      mark: markOf(t).record(
        `${ctx.bundle.scanned(t.path)}: ${t.finding.problem}`,
      ),
      tone: toneOf(t.sev),
      level: markOf(t).level,
      problem: t.finding.problem,
      edit: t.finding.edit,
      message: markOf(t).note(t.finding.message),
    }));
}

/** Prints and annotates the trifecta findings: the shared one first. */
function reportTrifecta(
  ctx: BundleCheck,
  found: readonly LintTrifecta[],
): void {
  const paint = terminalPaint(process.stdout.isTTY, process.env);
  const { share, sev } = inheritedShare(found);
  if (share !== undefined)
    reportSessionShare(ctx, {
      share,
      verdict: { rule: "lethal-trifecta", sev },
      paint,
    });
  reportOwnFindings(ctx, ownRows(ctx, found), paint);
}

/** The terminal tone of a severity. */
const toneOf = (sev: "warn" | "error"): "bad" | "warn" =>
  sev === "error" ? "bad" : "warn";

/** The units that only inherit the session: one block, one annotation (#539). */
function reportSessionShare(
  ctx: BundleCheck,
  o: {
    readonly share: SessionShare;
    readonly verdict: Verdict;
    readonly paint: Paint;
  },
): void {
  const shown = markOf(o.verdict);
  const block = groupBlock(o.share, {
    indent: "  ",
    mark: shown.record(o.share.problem),
    tone: toneOf(o.verdict.sev),
    paint: o.paint,
  });
  if (ctx.silent) return;
  console.log(block.join("\n"));
  ctx.annotate(
    shown.level,
    shown.note(`${fixLine(o.share)} (${namesLine(o.share.names)})`),
  );
}

/** Every finding a unit causes itself: at its file, one annotation each. */
function reportOwnFindings(
  ctx: BundleCheck,
  rows: readonly (FileFinding & {
    readonly path: RepoPath;
    readonly level: "error" | "warning";
    readonly message: string;
  })[],
  paint: Paint,
): void {
  if (rows.length === 0 || ctx.silent) return;
  console.log(fileBlocks(rows, "  ", paint).join("\n"));
  rows.forEach((r) => {
    ctx.annotate(r.level, r.message, r.path);
  });
}

/** A rule of the set that is a module: it reports its own findings. */
type RuleModule = Extract<
  (typeof RULES)[number],
  { readonly findings: unknown }
>;

/** This bundle's folder instruction files, minus those inside a nested bundle the run also scores. */
function ownFolderFiles(ctx: BundleCheck): Readonly<Record<string, string>> {
  const nested = ctx.others
    .map((abs) => relative(ctx.bundle.abs, abs).split(pathSep).join("/"))
    .filter((rel) => rel !== "" && !rel.startsWith(".."));
  return outsideBundles(
    folderInstructionFiles(ctx.bundle.abs, ctx.adapter.layout),
    nested,
  );
}

/** The rules of the set that are modules — each runs through {@link checkRuleModule}. */
const RULE_MODULES: readonly RuleModule[] = RULES.filter(
  (r): r is RuleModule => "findings" in r,
);

/**
 * Apply one rule MODULE: what its `findings` reports, each at the severity its
 * own path gets (`overrides` applied). A `finding` counts and prints at that
 * severity; a `note` (informational — e.g. a resource that resolves only from
 * the repository root, #382) prints with `ℹ` and a `::notice` annotation and
 * never counts, so it can never fail CI. The scan is the same one every other
 * check reads (`ctx.scan`), with the repo's `sharedDirs` at the frame root.
 *
 * The first piece of the one loop the per-rule `check*` functions become
 * (vigiles#390): nothing here names a rule.
 */
function checkRuleModule(
  ctx: BundleCheck,
  rule: RuleModule,
): { issues: number; errors: number } {
  if (!ctx.rules.mayFire(rule.id)) return { issues: 0, errors: 0 };
  let found: readonly Finding[];
  try {
    found = rule.findings(
      ctx.scan({
        sharedDirs: ctx.config?.sharedDirs,
        sharedDirsRoot: ctx.frame.root,
        folderFiles: () => ownFolderFiles(ctx),
      }),
    );
  } catch {
    return { issues: 0, errors: 0 };
  }
  const pathOf = (f: Finding): RepoPath => ctx.bundle.scanned(f.path);
  const shown = graded(ctx.rules, rule.id, found, pathOf);
  const { silent } = ctx;
  if (shown.length > 0 && !silent) console.log(`\n${rule.id}:\n`);
  for (const f of shown) {
    const msg = `${f.subject}: ${f.message}`;
    const at = f.line === undefined ? "" : `:${String(f.line)}`;
    const line = `${pathOf(f)}${at}: ${msg}`;
    // A note is not a finding: it keeps its plain text and `notice` level, and
    // is neither recorded nor counted.
    if (f.kind === "note") {
      if (silent) continue;
      console.log(`  ℹ ${line}`);
      ctx.annotate("notice", msg, pathOf(f), f.line);
      continue;
    }
    const shownAs = markOf(f);
    shownAs.emit(line, { silent });
    if (!silent)
      ctx.annotate(shownAs.level, shownAs.note(msg), pathOf(f), f.line);
  }
  return tally(shown.filter((f) => f.kind === "finding"));
}

/**
 * Apply the `skill-missing-fence` rule: a SKILL.md that opens with
 * frontmatter-looking keys (`name:`/`description:`) but no `---` fence loads as
 * pure body — no name, no description, no trigger (the skill is invisible).
 * Reuses `scanPlugin`'s `skillFenceIssues` (one detector, no drift). Warning by
 * default; "error" gates CI.
 */
function checkSkillMissingFence(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent } = ctx;
  if (!ctx.rules.mayFire("skill-missing-fence"))
    return { issues: 0, errors: 0 };
  let raw: readonly {
    path: string;
    name: string;
    finding: { key: string; message: string };
  }[];
  try {
    raw = ctx.scan().skillFenceIssues;
  } catch {
    return { issues: 0, errors: 0 };
  }
  const found = graded(ctx.rules, "skill-missing-fence", raw, (f) =>
    ctx.bundle.scanned(f.path),
  );
  if (found.length > 0 && !silent)
    console.log("\nSkill-missing-fence check:\n");
  for (const s of found) {
    const msg = `${s.name}: ${s.finding.message}`;
    markOf(s).emit(`${ctx.bundle.scanned(s.path)}: ${msg}`, { silent });
    if (!silent)
      ctx.annotate(
        markOf(s).level,
        markOf(s).note(msg),
        ctx.bundle.scanned(s.path),
      );
  }
  return tally(found);
}

/**
 * Apply the `plugin-dir-layout` rule: functional surface dirs (skills/agents/
 * commands) nested inside the `.claude-plugin/` manifest dir where the harness
 * can't see them (the #1 plugin-author mistake). Reuses `scanPlugin`'s
 * `pluginLayoutIssues` (one detector, no drift). Warning by default; "error"
 * gates CI.
 */
function checkPluginDirLayout(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent } = ctx;
  if (!ctx.rules.mayFire("plugin-dir-layout")) return { issues: 0, errors: 0 };
  let raw: readonly { dir: string; message: string }[];
  try {
    raw = ctx.scan().pluginLayoutIssues;
  } catch {
    return { issues: 0, errors: 0 };
  }
  const found = graded(ctx.rules, "plugin-dir-layout", raw, (f) =>
    ctx.bundle.scanned(f.dir),
  );
  if (found.length > 0 && !silent) console.log("\nPlugin-dir-layout check:\n");
  for (const p of found) {
    markOf(p).emit(ctx.label(p.message), { silent });
    if (!silent) ctx.annotate(markOf(p).level, markOf(p).note(p.message));
  }
  return tally(found);
}

/**
 * Apply the `delegation-trifecta` rule: a lethal trifecta that EMERGES across a
 * delegation edge — a subagent whose effective (own ∪ delegated-to) capability
 * holds all three legs though no single unit does. Reuses `scanPlugin`'s
 * `delegationTrifecta` (one detector, no drift). Warning by default; "error"
 * gates CI. Surfaces across the subagent graph, so it is NOT gated on a
 * capability the way a surface-specific rule is.
 */
function checkDelegationTrifecta(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent } = ctx;
  if (!ctx.rules.mayFire("delegation-trifecta"))
    return { issues: 0, errors: 0 };
  let raw: readonly {
    path: string;
    finding: { name: string; message: string };
  }[];
  try {
    raw = ctx.scan().delegationTrifecta;
  } catch {
    return { issues: 0, errors: 0 };
  }
  const found = graded(ctx.rules, "delegation-trifecta", raw, (f) =>
    ctx.bundle.scanned(f.path),
  );
  if (found.length > 0 && !silent)
    console.log("\nDelegation-trifecta check:\n");
  for (const d of found) {
    const msg = `${d.finding.name}: ${d.finding.message}`;
    markOf(d).emit(`${ctx.bundle.scanned(d.path)}: ${msg}`, { silent });
    if (!silent)
      ctx.annotate(
        markOf(d).level,
        markOf(d).note(msg),
        ctx.bundle.scanned(d.path),
      );
  }
  return tally(found);
}

/**
 * Apply the `hook-block-ineffective` rule: a hook that LOOKS like it blocks but
 * silently doesn't — a block decision (`exit 2` / `decision` / `permissionDecision`)
 * on a non-blocking event, or the legacy top-level `decision` field on a
 * permission-gated event (#19009, the #1 verified hook pain). Reuses `scanPlugin`'s
 * `hookBlockFindings` (one detector, no drift). Warning by default; "error" gates CI.
 */
function checkHookBlockIneffective(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { config, silent, adapter } = ctx;
  const verdict = ruleVerdict(config, "hook-block-ineffective");
  if (!verdict) return { issues: 0, errors: 0 };
  if (!adapter.shellHooks) {
    reportNotApplicable("Hook-block check", "shell hooks", adapter, silent);
    return { issues: 0, errors: 0 };
  }
  let found: readonly {
    event: string;
    scriptPath: string | null;
    message: string;
  }[];
  try {
    found = ctx.scan().hookBlockFindings;
  } catch {
    return { issues: 0, errors: 0 };
  }
  if (found.length > 0 && !silent) console.log("\nHook-block check:\n");
  const shown = markOf(verdict);
  for (const h of found) {
    const { msg, file, shown: line } = hookBlockLine(ctx, h);
    shown.emit(line, { silent });
    if (!silent) ctx.annotate(shown.level, shown.note(msg), file);
  }
  return {
    issues: found.length,
    errors: failing(verdict, found.length),
  };
}

/**
 * One hook-block finding in the repo frame. scan-core reports the script
 * ABSOLUTE (it resolves the command against the bundle), which used to print a
 * machine path and annotate `file=/home/…` (#281); an inline hook names no file
 * and so carries the bundle label instead.
 */
function hookBlockLine(
  ctx: BundleCheck,
  h: { event: string; scriptPath: string | null; message: string },
): { msg: string; file?: RepoPath; shown: string } {
  if (h.scriptPath === null) {
    const msg = `[${h.event}] (inline): ${h.message}`;
    return { msg, shown: ctx.label(msg) };
  }
  const file = ctx.bundle.scanned(h.scriptPath);
  const msg = `[${h.event}] ${file}: ${h.message}`;
  return { msg, file, shown: msg };
}

/**
 * Apply the `hook-matcher` rule: a hook `matcher` string that doesn't fire as
 * written — a tool-name typo (`bash`→`Bash`), a matcher that doesn't compile, an
 * MCP pattern that reaches no tool name or is too narrow for real server naming,
 * or an undeclared MCP server.
 * Reuses `scanPlugin`'s `hookMatcherFindings` (one detector, no drift). Warning
 * by default; "error" gates CI.
 */
function checkHookMatcher(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { config, silent, adapter } = ctx;
  const verdict = ruleVerdict(config, "hook-matcher");
  if (!verdict) return { issues: 0, errors: 0 };
  if (!adapter.shellHooks) {
    reportNotApplicable("Hook-matcher check", "shell hooks", adapter, silent);
    return { issues: 0, errors: 0 };
  }
  let found: readonly { message: string }[];
  try {
    found = ctx.scan().hookMatcherFindings;
  } catch {
    return { issues: 0, errors: 0 };
  }
  if (found.length > 0 && !silent) console.log("\nHook-matcher check:\n");
  const shown = markOf(verdict);
  for (const m of found) {
    shown.emit(ctx.label(m.message), { silent });
    if (!silent) ctx.annotate(shown.level, shown.note(m.message));
  }
  return {
    issues: found.length,
    errors: failing(verdict, found.length),
  };
}

/**
 * Apply the `mcp-hook-target-resolves` rule: a `type: "mcp_tool"` hook action
 * that's incomplete (no `server`/`tool`) or targets a server the plugin doesn't
 * declare — the hook silently never dispatches. Reuses `scanPlugin`'s
 * `mcpHookIssues` (high-precision: declared-set gated, built-ins allowlisted).
 * Warning by default; "error" gates CI.
 */
function checkMcpHookTargets(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { config, silent, adapter } = ctx;
  const verdict = ruleVerdict(config, "mcp-hook-target-resolves");
  if (!verdict) return { issues: 0, errors: 0 };
  if (!adapter.shellHooks) {
    reportNotApplicable(
      "MCP hook-target check",
      "shell hooks",
      adapter,
      silent,
    );
    return { issues: 0, errors: 0 };
  }
  let found: readonly { message: string }[];
  try {
    found = ctx.scan().mcpHookIssues;
  } catch {
    return { issues: 0, errors: 0 };
  }
  if (found.length > 0) {
    reportLabelled(
      ctx,
      { verdict, heading: "\nMCP hook-target check:\n" },
      found,
    );
  }
  return {
    issues: found.length,
    errors: failing(verdict, found.length),
  };
}

/**
 * Apply the `hook-script-exists` rule: a file a COMPILED hook line needs is
 * missing — the runtime, the program or its stamp — so the hook cannot run.
 * The files come from the hook-line plan (`hookLinePlan`), never from reading a
 * line: a line is compiled only by identity with what `compile` writes.
 */
function checkHookScriptExists(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  return reportHookLines(
    ctx,
    "hook-script-exists",
    "Hook-script existence check",
    (scan) => [
      ...scan.hooks
        .filter((h) => h.status === "missing")
        // `script` is absolute (the root variable resolved) — printed as-is it
        // was a machine path (#281); `scanned` makes it the bundle's own.
        .map((h) => hookScriptMissingMessage(ctx.bundle.scanned(h.script))),
      // A line testbud wrote that is now wrong: its own wiring, so here.
      ...scan.staleHooks.map(staleHookMessage),
    ],
  );
}

/**
 * Apply the `hand-written-hook` rule: one finding per hook line testbud did not
 * write (or wrote and someone edited). testbud never parses such a line, so it
 * cannot say what it runs; the finding names it and points at compiled hooks.
 */
function checkHandWrittenHooks(
  ctx: Readonly<BundleCheck>,
): Readonly<{ issues: number; errors: number }> {
  return reportHookLines(
    ctx,
    "hand-written-hook",
    "Hand-written hooks",
    (scan) => scan.handWrittenHooks.map(handWrittenHookMessage),
  );
}

/** Print and count one hook-line rule's messages at its configured severity. */
function reportHookLines(
  ctx: Readonly<BundleCheck>,
  rule: "hook-script-exists" | "hand-written-hook",
  heading: string,
  messagesOf: (scan: Readonly<ScanReport>) => readonly string[],
): Readonly<{ issues: number; errors: number }> {
  const { config, silent, adapter } = ctx;
  const verdict = ruleVerdict(config, rule);
  if (!verdict) return { issues: 0, errors: 0 };
  if (!adapter.shellHooks) {
    reportNotApplicable(heading, "shell hooks", adapter, silent);
    return { issues: 0, errors: 0 };
  }
  let messages: readonly string[];
  try {
    messages = messagesOf(ctx.scan());
  } catch {
    return { issues: 0, errors: 0 };
  }
  if (messages.length > 0 && !silent) console.log(`\n${heading}:\n`);
  const shown = markOf(verdict);
  for (const msg of messages) {
    shown.emit(ctx.label(msg), { silent });
    if (!silent) ctx.annotate(shown.level, shown.note(msg));
  }
  return {
    issues: messages.length,
    errors: failing(verdict, messages.length),
  };
}

/**
 * Apply the `mcp-tool-resolves` rule: an `mcp__server__tool` in a subagent's
 * contract whose server isn't in the plugin's declared `mcpServers` can't resolve
 * (the MCP half of the tool moat). Reuses `scanPlugin`'s per-agent `mcpToolIssues`
 * — high-precision (gated on a declared set, built-ins allowlisted, the
 * plugin-namespaced form skipped). Warning by default; "error" gates CI.
 */
function checkMcpToolResolves(ctx: BundleCheck): {
  issues: number;
  errors: number;
} {
  const { silent, adapter } = ctx;
  if (!ctx.rules.mayFire("mcp-tool-resolves")) return { issues: 0, errors: 0 };
  if (!adapter.subagents) {
    reportNotApplicable(
      "MCP tool-resolution check",
      "subagents",
      adapter,
      silent,
    );
    return { issues: 0, errors: 0 };
  }
  let raw: { message: string; path: string }[];
  try {
    raw = ctx
      .scan()
      .agents.flatMap((a) =>
        a.mcpToolIssues.map((i) => ({ message: i.message, path: a.path })),
      );
  } catch {
    return { issues: 0, errors: 0 };
  }
  const found = graded(ctx.rules, "mcp-tool-resolves", raw, (f) =>
    ctx.bundle.scanned(f.path),
  );
  if (found.length > 0 && !silent)
    console.log("\nMCP tool-resolution check:\n");
  for (const issue of found) {
    markOf(issue).emit(`${ctx.bundle.scanned(issue.path)}: ${issue.message}`, {
      silent,
    });
    if (!silent)
      ctx.annotate(
        markOf(issue).level,
        markOf(issue).note(issue.message),
        ctx.bundle.scanned(issue.path),
      );
  }
  return tally(found);
}

/**
 * Apply the configured coverage thresholds. Returns the number of failing
 * thresholds (so the lint can fail CI when severity is "error").
 *
 * Loads specs directly via loadSpec() when the scripts threshold is set —
 * avoids depending on a pre-built `dist/` tree, which the setup-generated
 * CI step doesn't guarantee.
 */
async function checkCoverageThresholds(
  excludes: ExcludeSet,
  coverage: { enabled: number; documented: number },
  config: TestbudConfig | undefined,
  silent: boolean,
): Promise<number> {
  const verdict = ruleVerdict(config, "coverage");
  if (!verdict) return 0;
  const shown = markOf(verdict);

  const opts = ruleOptions<CoverageThresholds>(config?.rules.coverage);
  if (!opts) return 0;

  const log = (msg: string): void => {
    if (!silent) console.log(msg);
  };

  let failing = 0;
  if (!silent) console.log("\nCoverage thresholds:\n");

  if (opts.linterRules !== undefined) {
    const pct =
      coverage.enabled > 0
        ? Math.round((coverage.documented / coverage.enabled) * 100)
        : 100;
    const ok = pct >= opts.linterRules;
    if (!ok) failing++;
    const line = `linterRules: ${String(pct)}% (threshold: ${String(opts.linterRules)}%)`;
    if (ok) log(`  ✓ ${line}`);
    else shown.emit(line, { silent });
  }

  if (opts.scripts !== undefined) {
    // Load all claude specs so coverage doesn't depend on a built dist/.
    // TODO(#744): unbounded loads share one failure slot; a failed spec is dropped silently.
    const loaded = await Promise.all(findSpecs(excludes).map(loadSpec));
    const claudeSpecs = loaded.filter(
      (s): s is InstructionFileSpec => s?._specType === "claude",
    );
    const metric = computeScriptCoverage(
      process.cwd(),
      opts.scripts,
      claudeSpecs,
      excludes.globIgnore,
    );
    const ok = metric.passing;
    if (!ok) failing++;
    const line =
      metric.unreadable === undefined
        ? `scripts: ${String(metric.percent)}% (threshold: ${String(opts.scripts)}%)`
        : `scripts: package.json does not parse (${metric.unreadable})`;
    if (ok) log(`  ✓ ${line}`);
    else shown.emit(line, { silent });
  }

  return verdict.sev === "error" ? failing : 0;
}

async function countGuidanceRules(
  excludes: ExcludeSet,
  silent = false,
): Promise<number> {
  const specs = findSpecs(excludes);
  if (specs.length === 0) return 0;

  let count = 0;
  for (const specPath of specs) {
    const spec = await loadSpec(specPath);
    // TODO(#744): a spec that failed to load is skipped silently.
    if (!spec || spec._specType !== "claude") continue;
    for (const rule of Object.values(spec.rules)) {
      if (rule._kind === "guidance") count++;
    }
  }

  if (!silent && count > 0) {
    console.log(
      `${String(count)} guidance rule(s) — run /strengthen to find enforce() upgrades\n`,
    );
  }
  return count;
}

// ---------------------------------------------------------------------------
// Command handlers for main()
// ---------------------------------------------------------------------------

/**
 * An explicitly named path is processed even when `exclude` matches it, and ONE
 * line says so. `exclude` filters DISCOVERY; an argument is an instruction.
 * Measured 2026-09-03: ripgrep and tsc do this silently, ESLint skips the file
 * with a warning, prettier skips it and reports "all files use Prettier code
 * style" — the silent no-op. We take rg/tsc's semantics with ESLint's loudness.
 * This is that line, or null when no exclude matches the path.
 */
function explicitOverrideNote(
  excludes: Readonly<ExcludeSet>,
  path: string,
  verb: string,
): string | null {
  const pattern = excludes.explain(relative(excludes.root, resolve(path)));
  return pattern === null
    ? null
    : `note: ${path} matches exclude "${pattern}" — ${verb} because you named it`;
}

/** Prints {@link explicitOverrideNote}; returns the path so it composes inside a `.map`. */
function noteExplicitOverride(
  excludes: ExcludeSet,
  path: string,
  verb: string,
): string {
  const note = explicitOverrideNote(excludes, path, verb);
  if (note !== null) console.log(note);
  return path;
}

function findInstructionFiles(
  restArgs: string[],
  excludes: ExcludeSet,
  agentDir = "",
): string[] {
  const patterns = ["**/CLAUDE.md", "**/AGENTS.md", "**/SKILL.md"];
  // Include the active harness's subagent dir so a COMPILED `agents/<name>.md`
  // (a testbud-hashed file) is integrity-checked (dogfood E2). Empty for a
  // harness without subagents (Codex agentDir === ""), so nothing is added there.
  if (agentDir !== "") patterns.push(`**/${agentDir}/*.md`);
  // `exclude` (from .testbudrc.json) drops vendored/benchmark fixtures the repo's
  // own lint shouldn't police — a third-party CLAUDE.md isn't held to
  // require-instructions-spec. The FUNCTION face of the ExcludeSet, not the
  // string list: `discoverIn` may glob from a subdirectory (`testbud lint
  // some/dir`), where a root-relative string pattern would match nothing.
  // Discover instruction files under one directory, as paths relative to cwd.
  const discoverIn = (dirAbs: string): string[] =>
    patterns
      .flatMap((p) =>
        globSync(p, {
          ignore: excludes.globIgnore,
          cwd: dirAbs,
          absolute: true,
        }),
      )
      .map((abs) => relative(process.cwd(), abs));
  if (restArgs.length === 0) return discoverIn(process.cwd());
  // Explicit args: expand a DIRECTORY to the instruction files inside it (so
  // `testbud lint .` works), keep a file arg as-is, and pass a non-existent arg
  // through unchanged (lint reports it as not-found rather than crashing).
  const out: string[] = [];
  for (const arg of restArgs) {
    const abs = resolve(process.cwd(), arg);
    noteExplicitOverride(excludes, arg, "linting");
    if (existsSync(abs) && lstatSync(abs).isDirectory()) {
      out.push(...discoverIn(abs));
    } else {
      out.push(arg);
    }
  }
  return out;
}

/** Value of a `--flag=value` arg (the `=` form, so it never collides with a positional). */
function flagValue(args: string[], name: string): string | undefined {
  return args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
}

/**
 * The MODEL-GATED behavioral half of `testbud audit` (the model trigger tier; the
 * deterministic core of `audit` stays free). Loads the author-supplied per-skill
 * prompt sets (`--prompts`) and reports BOTH behavioral columns: trigger-rate (does
 * each skill actually FIRE — recall + precision) and the selection-collision matrix
 * (does one skill HIJACK a sibling's prompt — the behavioral confirmation of the
 * deterministic `description-overlap` rule). Needs the harness CLI + model auth;
 * degrades honestly ("unavailable") when absent. The OSS-testing front door:
 * `testbud audit ./plugin --prompts=p.json` (interactive — say yes when asked).
 */
/**
 * Resolve the adapter for a COMMAND, honouring the full precedence: `--harness=`
 * flag → `.testbudrc.json` `harness` → auto-detect (dogfood A/I3). This is the
 * ONE resolution path a command may use — resolving via the raw auto-detect
 * alone silently ignores `.testbudrc.json#harnesses`, which is the exact bug this closes.
 * A dogfood test (src/cli-harness-resolution.test.ts) asserts cli.ts routes all
 * command harness resolution through here, so a future command can't regress.
 */
function resolveCommandHarness(
  dir: string,
  harnessFlag: string | undefined,
): HarnessSelection {
  return resolveHarnessSelection({
    root: dir,
    flag: harnessFlag,
    configHarness: declaredHarnessNames(loadConfig().harnesses),
  });
}

/**
 * The adapter a GRADING command runs with, or the run ends with the fix line
 * (exit 2) when no harness can be chosen (#1025): grading a repository under a
 * guessed harness is a confident answer about the wrong object.
 */
function commandAdapter(
  dir: string,
  harnessFlag: string | undefined,
): HarnessAdapter {
  const sel = resolveCommandHarness(dir, harnessFlag);
  return isNeedsChoice(sel) ? refuseHarness(sel, dir) : sel.adapter;
}

/** Print the fix for an undetermined harness on stderr and stop (exit 2). */
function refuseHarness(sel: NeedsChoice, target: string): never {
  console.error(
    harnessRefusal(sel, { target: resolve(target), cwd: process.cwd() }),
  );
  return stopRun(EXIT.cannotRun);
}

async function handleMeasure(
  restArgs: string[],
  args: string[],
): Promise<boolean> {
  const dir = resolve(restArgs[0] ?? ".");
  const json = args.includes("--json");
  const harnessFlag = harnessFlagFrom(args);
  const adapter = commandAdapter(dir, harnessFlag);

  const promptsPath = flagValue(args, "--prompts");
  if (!promptsPath) {
    console.error(
      "measure needs --prompts=<file.json> (a map of skill name → { prompts, irrelevant }).",
    );
    failRun(EXIT.cannotRun);
    return false;
  }
  let promptSet: TriggerPromptSet;
  try {
    promptSet = JSON.parse(
      readFileSync(resolve(promptsPath), "utf-8"),
    ) as TriggerPromptSet;
  } catch (e) {
    console.error(
      `measure: could not read --prompts file "${promptsPath}": ${e instanceof Error ? e.message : String(e)}`,
    );
    failRun(EXIT.cannotRun);
    return false;
  }
  const num = (f: string): number | undefined => {
    const v = flagValue(args, f);
    return v ? Number(v) : undefined;
  };
  const model = flagValue(args, "--model");
  const concurrency = num("--concurrency");
  // Trigger-rate (recall + precision) AND the selection-collision matrix — the two
  // behavioral columns, one report. Collisions report n/a where they don't apply
  // (a single skill, or Codex — no skill-selection event), never a false pass.
  const trigger = await probePluginTriggers(diskView(dir), promptSet, {
    concurrency,
    minPrompts: num("--min-prompts"),
    model,
    adapter,
    host: evalHost,
  });
  const collisions = await measurePluginSelection(diskView(dir), promptSet, {
    concurrency,
    trials: num("--trials"),
    model,
    adapter,
    host: evalHost,
  });
  const measured = firingWasMeasured(trigger);
  if (json) {
    console.log(JSON.stringify({ trigger, collisions }, null, 2));
    return measured;
  }
  console.log(`\n${formatBehavioralReport(trigger)}`);
  console.log(`\n${formatSelectionReport(collisions)}`);
  return measured;
}

/**
 * `testbud generate <kind>` — one verb over the three dev-toolchain generators
 * (types/schema/harness). Each emits a file YOUR editor/tsc reads, not the agent
 * — grouped under one verb instead of N hyphenated siblings (cohesive-cli-surface,
 * high-bar-for-new-commands). The kind is the first positional; the rest passes
 * through to the per-kind handler (out path / dir).
 */
async function handleGenerate(
  restArgs: string[],
  args: string[],
): Promise<void> {
  const kind = restArgs[0];
  const rest = restArgs.slice(1);
  switch (kind) {
    case "types":
      handleGenerateTypes(args, rest);
      break;
    case "schema":
      handleGenerateSchema(args, rest);
      break;
    case "harness":
      await handleGenerateHarness(args, rest);
      break;
    default:
      console.error(
        "Usage: testbud generate <types|schema|harness> [out] [--check]",
      );
      stopRun(EXIT.cannotRun);
  }
}

/**
 * A linter whose config could not be read is missing from the generated types;
 * say so on stderr (and as a CI annotation) instead of a silent short list.
 */
function printUnreadablePackageJson(reason: string | null): void {
  if (reason === null) return;
  const msg = `could not read package.json: ${reason} (its scripts are not listed)`;
  console.error(`  ⚠ ${msg}`);
  console.error(`::warning::${msg}`);
}

function printUnreadableLinters(
  unreadable: GenerateTypesResult["unreadable"],
): void {
  unreadable.forEach(({ linter, reason }) => {
    const msg = `could not read the ${linter} config: ${reason} (its rules are not listed)`;
    console.error(`  ⚠ ${msg}`);
    console.error(`::warning::${msg}`);
  });
}

function handleGenerateTypes(args: string[], restArgs: string[]): void {
  const checkOnly = args.includes("--check");
  const outPath = restArgs[0] ?? ".testbud/generated.d.ts";

  console.log("Scanning project...\n");
  const result = generateTypes({ basePath: process.cwd() });

  for (const l of result.linters) {
    console.log(
      `  ${l.linter}: ${String(l.rules.length)} enabled rules (via ${l.via})`,
    );
  }
  printUnreadableLinters(result.unreadable);
  printUnreadablePackageJson(result.scriptsUnreadable);
  if (result.scripts.length > 0) {
    console.log(`  npm scripts: ${String(result.scripts.length)}`);
  }

  const fullOut = resolve(process.cwd(), outPath);

  if (checkOnly) {
    // --check: compare against existing file, exit 1 if stale
    if (!existsSync(fullOut)) {
      console.log(
        `\n✗ ${outPath} does not exist. Run \`testbud generate types\` to create it.`,
      );
      stopRun(EXIT.problemFound);
    }
    const existing = readFileSync(fullOut, "utf-8");
    // Normalize for formatter differences (trailing whitespace, blank lines)
    const normalize = (s: string): string =>
      s
        .split("\n")
        .map((l) => l.trimEnd())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    if (normalize(existing) === normalize(result.dts)) {
      console.log(`\n✓ ${outPath} is up to date`);
    } else {
      console.log(
        `\n✗ ${outPath} is stale. Run \`testbud generate types\` to update.`,
      );
      stopRun(EXIT.problemFound);
    }
    return;
  }

  const outDir = fullOut.substring(0, fullOut.lastIndexOf("/"));
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
  }
  writeFileSync(fullOut, result.dts);
  console.log(`\n✓ Generated ${outPath}`);
}

function handleGenerateSchema(args: string[], restArgs: string[]): void {
  const checkOnly = args.includes("--check");
  const outPath = restArgs[0] ?? ".testbud/schema.json";

  console.log("Scanning linters...\n");
  const result = generateSchema({
    basePath: process.cwd(),
    linters: loadConfig().linters,
  });

  for (const l of result.linters) {
    console.log(`  ${l.linter}: ${String(l.count)} rules`);
  }
  console.log(`  schema enum: ${String(result.ruleNames.length)} rule names`);

  const fullOut = resolve(process.cwd(), outPath);

  if (checkOnly) {
    if (!existsSync(fullOut)) {
      console.log(
        `\n✗ ${outPath} does not exist. Run \`testbud generate schema\` to create it.`,
      );
      stopRun(EXIT.problemFound);
    }
    const existing = readFileSync(fullOut, "utf-8");
    if (existing.trim() === result.json.trim()) {
      console.log(`\n✓ ${outPath} is up to date`);
    } else {
      console.log(
        `\n✗ ${outPath} is stale. Run \`testbud generate schema\` to update.`,
      );
      stopRun(EXIT.problemFound);
    }
    return;
  }

  const outDir = fullOut.substring(0, fullOut.lastIndexOf("/"));
  if (outDir && !existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
  }
  writeFileSync(fullOut, result.json);
  console.log(`\n✓ Generated ${outPath}`);
  console.log(
    "  Add to your markdown frontmatter:\n" +
      `    # yaml-language-server: $schema=./${outPath}`,
  );
}

/**
 * `testbud generate harness [dir] [out]` — emit one typed registry over every
 * `*.spec.ts` under `dir`, so a single `tsc --noEmit` cross-checks the whole
 * harness (dangling delegates → a tsc error; duplicate names → this command
 * exits non-zero; the capability lattice → a computed export). The third
 * generated artifact beside `generate-types` / `generate-schema`. See
 * docs/cli.md and research/whole-harness-codegen.md.
 */
/**
 * Keep an EXISTING `harness.gen.ts` fresh as a side effect of `compile`, so the
 * whole-harness registry tracks the specs without a separate manual
 * `generate-harness` run (the user almost never calls that verb by hand). Gated
 * on the file already existing: compile keeps a registry the user opted into
 * (committed like a lockfile) up to date — it never imposes one on a repo that
 * didn't ask for it. Cheap by construction: `generate-harness` only PARSES specs
 * (no linter spawning), unlike `generate-types`/`generate-schema` (which spawn
 * every linter and so stay on the config-change guard, off the hot compile path).
 * Returns false on a duplicate-name collision so it fails the compile.
 */
async function refreshHarnessGenIfPresent(
  harnessFlag: string | undefined,
): Promise<boolean> {
  const dir = process.cwd();
  const fullOut = resolve(dir, HARNESS_GEN_FILENAME);
  if (!existsSync(fullOut)) return true; // opt-in: nothing to refresh

  const adapter = commandAdapter(dir, harnessFlag);
  const model = await loadHarnessModel(
    dir,
    (abs) =>
      loadSpec(abs) as Promise<{
        _specType?: string;
        name?: string;
        tools?: readonly string[];
      } | null>,
  );
  const result = generateHarness(model, {
    dialect: adapter.dialect,
    outDir: dirname(fullOut),
  });
  if (result.duplicate) {
    console.log(`\n✗ ${result.duplicate.message}`);
    console.log(`::error::${result.duplicate.message}`);
    return false;
  }
  writeFileSync(fullOut, result.gen);
  console.log(
    `  ↻ refreshed ${HARNESS_GEN_FILENAME} (${String(result.agentCount)} agent(s))`,
  );
  return true;
}

async function handleGenerateHarness(
  args: string[],
  restArgs: string[],
): Promise<void> {
  const checkOnly = args.includes("--check");
  const dir = resolve(restArgs[0] ?? ".");
  const outPath = restArgs[1] ?? resolve(dir, HARNESS_GEN_FILENAME);
  const fullOut = resolve(process.cwd(), outPath);
  const specImport =
    args
      .filter((a) => a.startsWith("--spec-import="))
      .map((a) => a.split("=")[1])
      .filter(Boolean)[0] ?? undefined;

  // Resolve the harness ONCE (honour --harness / config / auto-detect) so the
  // capability lattice is computed against the right dialect — never defaulting
  // to Claude Code in core. The dialect is INJECTED into the generator.
  const harnessFlag = harnessFlagFrom(args);
  const adapter = commandAdapter(dir, harnessFlag);

  console.log(`Scanning ${labelFor(process.cwd(), dir)} for *.spec.ts...\n`);

  const model = await loadHarnessModel(
    dir,
    (abs) =>
      loadSpec(abs) as Promise<{
        _specType?: string;
        name?: string;
        tools?: readonly string[];
      } | null>,
  );

  const result = generateHarness(model, {
    dialect: adapter.dialect,
    outDir: dirname(fullOut),
    specImport,
  });

  console.log(
    `  ${String(result.agentCount)} agent(s), ${String(result.edgeCount)} delegate edge(s)` +
      (result.handoffCount > 0
        ? `, ${String(result.handoffCount)} handoff check(s)`
        : ""),
  );
  console.log(
    `  capabilities: ${result.capabilities.purity} (` +
      `${String(result.capabilities.sideEffecting.length)} side-effecting, ` +
      `${String(result.capabilities.unknown.length)} unknown)`,
  );

  // DUPLICATE NAME — the O(N) JS check (never a type). Exit non-zero, no write.
  if (result.duplicate) {
    console.log(`\n✗ ${result.duplicate.message}`);
    console.log(`::error::${result.duplicate.message}`);
    stopRun(EXIT.cannotRun);
  }

  if (checkOnly) {
    if (!existsSync(fullOut)) {
      console.log(
        `\n✗ ${outPath} does not exist. Run \`testbud generate harness\` to create it.`,
      );
      stopRun(EXIT.problemFound);
    }
    const existing = readFileSync(fullOut, "utf-8");
    const normalize = (s: string): string =>
      s
        .split("\n")
        .map((l) => l.trimEnd())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    if (normalize(existing) === normalize(result.gen)) {
      console.log(`\n✓ ${outPath} is up to date`);
    } else {
      console.log(
        `\n✗ ${outPath} is stale. Run \`testbud generate harness\` to update.`,
      );
      stopRun(EXIT.problemFound);
    }
    return;
  }

  const outDir = dirname(fullOut);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  writeFileSync(fullOut, result.gen);
  console.log(`\n✓ Generated ${labelFor(process.cwd(), fullOut)}`);
  console.log(
    "  `tsc --noEmit` over this file now checks every delegate target resolves.",
  );
}

/** Minimal TTY yes/no prompt (readline). Returns true only on an explicit y/yes. */
async function promptYesNo(question: string): Promise<boolean> {
  const readline = await import("node:readline");
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await new Promise<string>((res) => {
      rl.question(question, res);
    });
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/**
 * `testbud test` / `testbud eval` — discover and run the two-tier harness
 * scripts (deterministic `*.harness.mjs` / real-model `*.eval.mjs`) as child
 * `node` processes, aggregating exit codes so they work as a CI command. See
 * src/run-scripts.ts. A bare `testbud eval` (no target) asks before fanning out
 * over the whole tree — it spends model quota (see `decideRunScripts`).
 *
 * `testbud test` skips clean when the `claude` CLI is absent (the deterministic
 * tier needs it, just like the node:test suite). `--trials=N` is forwarded to
 * eval scripts via the `TESTBUD_TRIALS` env var.
 */
/**
 * Resolve the eval LOCK env from the `eval` flags. `--update` records each named
 * eval's report to a committed `.testbud/eval-locks/<name>.lock.json` (run locally
 * on your subscription); `--check` (CI) verifies the committed result against the
 * current inputs WITHOUT a model call. `--check` with no lock committed at all is
 * a FAILURE, not a green no-op ({@link refuseEvalCheckWithoutLocks}, #197): a gate
 * that has verified nothing must not read as one that passed.
 * `--check`+`--update` together is a usage error (exit 2). The behavior epoch
 * comes from `.testbudrc.json` `eval.apiVersion` (committed).
 */
function resolveEvalLockEnv(args: string[]): Record<string, string> {
  const wantCheck = args.includes("--check");
  const wantUpdate = args.includes("--update");
  if (wantCheck && wantUpdate) {
    console.error(
      "testbud eval: --check and --update are mutually exclusive (one verifies, one records).",
    );
    stopRun(EXIT.cannotRun);
  }
  const env: Record<string, string> = {};
  if (wantCheck) env.TESTBUD_EVAL_LOCK = "check";
  if (wantUpdate) env.TESTBUD_EVAL_LOCK = "update";
  if (wantCheck || wantUpdate) {
    const apiVersion = loadConfig().eval?.apiVersion;
    if (apiVersion !== undefined)
      env.TESTBUD_EVAL_API_VERSION = String(apiVersion);
  }
  return env;
}

/**
 * `eval --check` over eval files when no lock is committed anywhere: every one of
 * them has no recorded result to compare the current inputs against, so the gate
 * would verify nothing and pass. It used to return green BEFORE discovery, which
 * also bypassed the empty-match failure. Once any lock exists, a file without one
 * already fails as "lock missing" in the eval itself. Exits 1; returns otherwise.
 */
function refuseEvalCheckWithoutLocks(
  args: readonly string[],
  evalCount: number,
): void {
  if (!args.includes("--check")) return;
  if (anyLocksCommitted(resolve(process.cwd(), DEFAULT_LOCK_DIR))) return;
  console.error(
    `✗ testbud eval --check: ${String(evalCount)} eval file(s) have no recorded result — no eval lock is committed, so there is nothing to verify the current inputs against.\n` +
      "  Run `testbud eval --update` locally (on your subscription) and commit the lock(s).",
  );
  stopRun(EXIT.problemFound);
}

/**
 * Turn a completed run into `.testbud/coverage.json` — the composition root for
 * the execution tier of coverage (`coverage-artifact.ts`).
 *
 * It resolves here, and nowhere earlier, because resolution needs DISCOVERY: a
 * script reports the reference it saw (`hooks/pre-edit.sh`, `plugin:my-skill`)
 * and only the repo can say whether that is a surface. Doing it inside the test
 * process would mean scanning a user's repo from inside their test.
 *
 * Best-effort throughout: a repo that cannot be scanned or a `.testbud/` that
 * cannot be written must never turn a green run red.
 *
 * 🔴 A RUN RETRACTS AS WELL AS RECORDS. The scripts that executed are handed to
 * `mergeRuns` so their previous records go before the new ones land — otherwise
 * a script edited to stop exercising a surface leaves that surface permanently
 * "measured by a run" (see the retraction note on `mergeRuns`). This is why the
 * cheap early return on "nothing new to record" is gone: a run that now reports
 * NOTHING is exactly the case worth writing down.
 */
/**
 * Resolve this run's probes against the repo's discovered surfaces.
 *
 * `harnessFlag` is the `--harness=` the user typed on THIS run — see the layout
 * note below for why the flag has to travel this far.
 */
function resolveRecords(
  cwd: string,
  runs: ReturnType<typeof runsFromResults>,
  tier: CoverageTierName,
  harnessFlag: string | undefined,
): CoverageRun[] {
  // 🔴 DISCOVERY MUST USE THE ACTIVE LAYOUT, or resolution silently resolves
  // nothing. This called the detector with a path alone, so a Codex repo (surfaces
  // only under `.codex/skills/`) discovered ZERO surfaces, `recordsFrom` matched
  // every successful probe against an empty list and dropped it, and `testbud
  // test` / `testbud eval` never granted execution coverage there — while
  // `testbud lint`, which passes `adapter.layout` to the same function, saw the
  // surfaces perfectly well. Empty discovery does not fail; it just quietly means
  // "nothing ran".
  //
  // 🔴 AND THE ACTIVE LAYOUT INCLUDES THE FLAG. The first fix passed only
  // `(cwd, loadConfig())`, so `--harness=` — which `resolveHarnessSelection` ranks
  // ABOVE config and auto-detect, and which `cli-flag-check.ts` accepts on every
  // verb — was dropped exactly here. `testbud test --harness=codex` in a repo that
  // auto-detects (or is configured) as Claude Code then discovered the Claude
  // surfaces, matched the run's Codex probes against them, resolved none, and
  // recorded no execution coverage: the same silent empty set as before, reached
  // through the one input that exists to override the other two.
  /**
   * The plugin namespaces that mean THIS repo, for {@link resolveProbe}.
   *
   * A skill activation is reported as `plugin:skill` and a subagent dispatch as
   * `plugin:agent`, so resolving one needs to know which plugin we ARE — otherwise
   * `other-plugin:foo` credits a local `foo` (that was the defect). Two sources,
   * and both are needed:
   *
   *   1. `.claude-plugin/plugin.json#name` — the repo's own declared name, used
   *      when the run installed the repo AS a plugin (`pluginDir`).
   *   2. `testbud-loose-skills` — the synthetic name OUR OWN packaging gives a
   *      loose `.claude/skills` dir (`packageSkillsDir`, and `installNamespace`'s
   *      fallback when a plugin manifest has no name). A repo that is not a plugin
   *      still reports namespaced ids under it, so omitting it would drop every
   *      trigger-rate record for the documented one-liner.
   *
   * An unreadable or nameless manifest contributes nothing rather than a guess.
   */
  function selfNamespaces(cwd: string): readonly string[] {
    const names = new Set<string>(["testbud-loose-skills"]);
    try {
      const raw = readFileSync(
        resolve(cwd, ".claude-plugin", "plugin.json"),
        "utf-8",
      );
      const name = (JSON.parse(raw) as { name?: unknown }).name;
      if (typeof name === "string" && name.trim()) names.add(name.trim());
    } catch {
      /* no manifest, or unreadable → the synthetic name alone */
    }
    return [...names];
  }

  const recordsConfig = loadConfig();
  const layout = harnessLayoutFor(cwd, recordsConfig, harnessFlag);
  // The repo-wide `exclude` only — the per-rule severities/include stay out
  // of record resolution on purpose (a run's probes must map to a surface
  // whether or not the untested-* rule for its kind is on).
  const excludes = excludeSet(cwd, recordsConfig.exclude);
  // 🔴 THE SAME BUNDLES `lint` SCORES (#281, D5). This discovered the root
  // bundle only, so under `bundles: "all"` a run that exercised a nested skill
  // recorded nothing, and `lint` then called that skill untested. Every bundle's
  // surfaces are expressed from `cwd`, the one frame the artifact is keyed in; a
  // name two bundles share identifies neither (`resolveProbe` takes only a
  // unique match), which is the honest answer to an ambiguous probe.
  const bundles =
    recordsConfig.bundles === "all"
      ? [cwd, ...discoverNestedBundles(cwd, excludes)]
      : [cwd];
  const surfaces = bundles.flatMap((basePath) => {
    const scan = findUntestedSurfaces(diskView(cwd), {
      basePath,
      root: cwd,
      layout,
      excludes,
    });
    return [...scan.covered, ...scan.untested];
  });
  return recordsFrom({
    runs,
    surfaces,
    tier,
    at: new Date().toISOString(),
    selfNamespaces: [...new Set(bundles.flatMap(selfNamespaces))],
    // The root an ABSOLUTE command ref must lie beneath to be OURS. Without it a
    // harness that executed `/tmp/fixture/hooks/pre.sh` credited this repo's own
    // `hooks/pre.sh`, because the tail matched. See the ladder note on
    // `resolveProbe`; absent a root, absolute refs abstain rather than guess.
    root: cwd,
    readSurface: (p) => {
      try {
        return readFileSync(resolve(cwd, p), "utf-8");
      } catch {
        return null;
      }
    },
  });
}

/**
 * Merge one run's records into `.testbud/coverage.json`, retractions included.
 *
 * The verb's `kind` maps to the coverage TIER here, so the one call site stays a
 * single line. `harnessFlag` is the caller's `--harness=` — a SHARED flag (`cli-flag-check.ts`)
 * that every verb accepts and that `resolveHarnessSelection` ranks above config
 * and auto-detection. It has to travel all the way to discovery: see the layout
 * note on {@link resolveRecords} for what dropping it silently did.
 */
function recordRunCoverage(
  cwd: string,
  results: readonly ScriptRunResult[],
  kind: "test" | "eval",
  harnessFlag: string | undefined,
): void {
  const tier: CoverageTierName = kind === "test" ? "harness" : "eval";
  try {
    const previous = readCoverageArtifact(diskView(cwd), cwd);
    // `root` so an ABSOLUTE target (`testbud test /abs/x.harness.mjs`) retracts
    // what the same file recorded when the default glob found it relatively —
    // `discoverScripts` passes an existing file's argument through verbatim, so
    // the spelling that reaches `by` is whatever the person typed.
    const executed = { scripts: executedScripts(results), tier, root: cwd };
    const runs = runsFromResults(results);
    // Discovery is only needed to RESOLVE new probes; a pure retraction needs
    // nothing but the artifact, so a repo scan is skipped when there are none.
    const records =
      runs.length === 0 ? [] : resolveRecords(cwd, runs, tier, harnessFlag);
    const merged = mergeRuns(previous?.runs ?? [], records, executed);
    // Nothing to add and nothing withdrawn — leave the file exactly as it is, so
    // a repo with no artifact still gets none (the "absent artifact = today's
    // behaviour" property) and a green no-op run doesn't churn the timestamp.
    if (records.length === 0 && merged.length === (previous?.runs.length ?? 0))
      return;
    const commit = gitHead(cwd);
    writeCoverageArtifact(cwd, {
      v: COVERAGE_ARTIFACT_VERSION,
      generated: new Date().toISOString(),
      ...(commit ? { commit } : {}),
      runs: merged,
    });
  } catch {
    /* recording is never allowed to fail a run */
  }
}

/** Short HEAD of the checkout, or "" when this is not a git repo. */
function gitHead(cwd: string): string {
  try {
    const { spawnSync } =
      require("node:child_process") as typeof import("node:child_process");
    const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return r.status === 0 ? (r.stdout ?? "").trim() : "";
  } catch {
    return "";
  }
}

/**
 * Why a `testbud test` / `testbud eval` run matched no file — the message names
 * what was looked for, so a stale path, a wrong glob and an empty default
 * discovery each say so. A DIRECTORY is the one stale-looking target whose cause
 * we actually know, so it is said instead of the three guesses: `testbud test .`
 * used to reach `spawn("node", ["."])` and surface Node's module-resolution stack.
 */
function emptyMatchMessage(
  kind: "test" | "eval",
  targets: readonly string[],
  defaultGlob: string,
): string {
  const dirs = targets.filter(
    (a) => lstatSync(a, { throwIfNoEntry: false })?.isDirectory() === true,
  );
  if (dirs.length > 0) {
    return (
      `✗ testbud ${kind}: ${dirs.join(", ")} ${dirs.length === 1 ? "is a directory" : "are directories"} — ` +
      `pass a file, or a glob like "${defaultGlob}".\n` +
      `  A directory is not a script; nothing ran.`
    );
  }
  const expected = `  If an empty match is expected here, say so with --min=0.`;
  if (targets.length === 0) {
    return (
      `✗ testbud ${kind}: NOTHING matched the default glob ${defaultGlob}\n` +
      `  Nothing ran. An empty run is not a pass: a renamed or moved file looks like this.\n` +
      expected
    );
  }
  return (
    `✗ testbud ${kind}: ${String(targets.length)} target(s) given and NOTHING matched — ` +
    `${targets.join(", ")}\n` +
    `  Nothing ran. A stale path, a wrong glob, or a moved file all look like this.\n` +
    expected
  );
}

async function handleRunScripts(
  kind: "test" | "eval",
  args: string[],
  restArgs: string[],
  excludes: ExcludeSet,
): Promise<void> {
  const cwd = process.cwd();
  // `--json` hands stdout to ONE JSON document, so every human line on this path
  // goes to stderr instead; `--json-out=<file>` writes the same document to disk
  // and leaves stdout as it was (the `lint` pair). Both are emitted the moment the
  // results exist, before any verdict below can exit, so a red run still reports.
  const json = args.includes("--json");
  const jsonOut = args
    .find((a) => a.startsWith("--json-out="))
    ?.slice("--json-out=".length);
  const say = json ? console.error : console.log;
  const emitJson = async (
    results: readonly ScriptRunResult[],
  ): Promise<void> => {
    const doc = `${JSON.stringify(scriptRunJson(results), null, 2)}\n`;
    // Awaited: a pipe write is async on macOS, and the exit that follows a red
    // run would drop whatever is still pending.
    if (json)
      await new Promise<void>((done) => {
        process.stdout.write(doc, () => {
          done();
        });
      });
    if (jsonOut !== undefined) {
      const dest = resolve(jsonOut);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, doc);
      say(`\n✓ JSON report written to ${dest}`);
    }
  };
  // The ignore file keeps NEW copies of `.testbud/` local files out of git, but
  // cannot untrack one a repo already committed. Said here, on the CLI, because
  // it spawns `git` — never from a hook runtime — and said FIRST, before any
  // early return: a repo whose harness was removed still carries the stale
  // committed artifact, and "no files found" must not swallow the warning
  // (Codex review on #274).
  //
  // The ignore file is brought up to date FIRST, and only where `.testbud/`
  // already exists: the writers below would otherwise make their edit after the
  // check, so a tracked ignore file dirtied by this very run went unreported on
  // the one run a user may ever do (Codex review on #275).
  const testbudDir = join(cwd, TESTBUD_DIR);
  if (existsSync(testbudDir)) ensureLocalFilesIgnored(testbudDir);
  warnTrackedLocalFiles(cwd);
  // Harness/eval scripts may be authored in JS or TS (see run-scripts.ts).
  const defaultGlob = scriptGlob(kind === "test" ? "harness" : "eval");

  // The eval LOCK flags (`--check`/`--update`) are resolved BEFORE file discovery
  // so mutual-exclusion (exit 2) is honored regardless of file count.
  let lockEnv: Record<string, string> = {};
  if (kind === "eval") {
    lockEnv = resolveEvalLockEnv(args);
  }

  // A script under an excluded path is not DISCOVERED (a vendored corpus's own
  // harness must not run as ours), but a script you NAME still runs (#192).
  const files = discoverScripts(
    restArgs.map((p) => {
      // Through `say`: under --json, stdout carries only the document.
      const note = explicitOverrideNote(excludes, p, "running");
      if (note !== null) say(note);
      return p;
    }),
    defaultGlob,
    cwd,
    excludes.globIgnore,
  );

  // `--min=N`: a CI gate asserts at least N scripts actually RAN — so a bad
  // path, a renamed file, a glob that matched nothing, a file that matched and
  // never linked, or a suite where every file skipped itself fails LOUD instead of
  // passing green with nothing executed. Checked twice: here against files MATCHED
  // (cheap, before anything runs), and after the run against scripts that RAN — a
  // matched file that could not be evaluated did not run (#243), and neither did
  // one that declared a skip (exit 77): the author said this machine cannot run
  // it (#256). A declared skip still keeps the run green on its own; it just does
  // not count toward the floor. Default 0 (off) keeps local runs ergonomic.
  const minFlag = args.find((a) => a.startsWith("--min="));
  const minRequired = minFlag
    ? Math.max(0, Number.parseInt(minFlag.split("=")[1] ?? "", 10) || 0)
    : 0;
  if (files.length < minRequired) {
    console.error(
      `✗ testbud ${kind}: --min=${String(minRequired)} but only ${String(files.length)} ${kind} file(s) matched — ` +
        "evals never executed (check the paths/globs, or that the run was reached).",
    );
    stopRun(EXIT.problemFound);
  }

  if (files.length === 0) {
    // 🔴 A RUN THAT MATCHES NO FILE IS A FAILURE, NAMED OR NOT.
    // An empty match used to be one silent exit 0, and it cost a real repository three
    // days of green CI verifying zero files: a named step ran
    // `testbud test .claude/pipeline/skills.harness.mjs` after that file had been split
    // into one-per-skill, printed "No **/*.harness.* files found" and passed, right next
    // to a step that was red for the same root cause. The first repair failed only the
    // NAMED case and kept bare discovery quiet ("an empty repository is a legitimate
    // place to stand") — and bare `testbud test` is the line `init` writes into CI, so
    // the same green no-op was one rename away from the default setup (#197).
    //
    // This is the default the field settled on: Jest and Vitest FAIL on no tests found
    // and make you opt in with `--passWithNoTests`; pytest exits 5. Here there is no
    // such flag (a person who wants an empty run does not call the command), and
    // `--min=0` — the existing floor, spelled as zero — is the only way to say an empty
    // match is expected. `minFlag`, not `minRequired`: 0 is both the DEFAULT and that
    // explicit opt-out, so the VALUE cannot tell them apart — only the flag's presence
    // can. (Caught by a control: the first version read `minRequired === 0` and made
    // `--min=0` do nothing.)
    if (minFlag === undefined) {
      console.error(emptyMatchMessage(kind, restArgs, defaultGlob));
      stopRun(EXIT.problemFound);
    }
    say(`No ${defaultGlob} files found.`);
    await emitJson([]);
    return;
  }
  if (kind === "eval") refuseEvalCheckWithoutLocks(args, files.length);

  // Consent gate for a bare `testbud eval`: it runs the REAL model on your
  // subscription, and a no-target run discovered the whole tree — so never fan out
  // over an unbounded glob without explicit intent. Mirrors audit's read-vs-run
  // consent. `test` is free → always runs (decideRunScripts returns "run").
  const runDecision = decideRunScripts({
    kind,
    explicitTargets: restArgs.length > 0,
    matchedCount: files.length,
    isTTY: (process.stdin.isTTY ?? false) && (process.stdout.isTTY ?? false),
    all: args.includes("--all"),
    yes: args.includes("--yes") || args.includes("--no-interactive"),
    lockCheck: args.includes("--check"),
  });
  if (runDecision.kind === "refuse") {
    console.error(
      `✗ testbud eval: ${String(runDecision.count)} eval file(s) matched the whole tree, and each ` +
        "runs the real model on your subscription. Refusing to fire them all non-interactively.\n" +
        "  → name the eval(s):    testbud eval path/to/x.eval.mjs\n" +
        "  → or opt in to all:    testbud eval --all",
    );
    stopRun(EXIT.cannotRun);
  }
  if (runDecision.kind === "confirm") {
    const ok = await promptYesNo(
      `About to run ${String(runDecision.count)} eval file(s) against the real model on your ` +
        "subscription (uses your Claude quota). Continue? [y/N] ",
    );
    if (!ok) {
      console.log(
        "Aborted. Name specific eval(s), or pass --all to run them all.",
      );
      return;
    }
  }

  // No blanket skip: unit-tier (runHook) tests need no `claude`, so always run.
  // A script whose tier DOES need `claude` self-reports `⊘ SKIPPED` (exit 77) —
  // loud, never a silent green. Just flag up front that some may skip.
  if (kind === "test" && !claudeAvailable()) {
    say(
      "ℹ `claude` CLI not found — unit-tier tests run; tests that need it report SKIPPED.\n",
    );
  }
  // The sandbox the hook tests and evals run in: installed on a GitHub-hosted
  // runner, a notice with the cure anywhere else it is missing. It reports and
  // never sets the exit code: only a run whose route needs the sandbox refuses,
  // at its own file (src/host/ci-sandbox-setup.io.ts).
  if (kind === "test")
    sandboxPreflight({
      facts: readCiSandboxFacts,
      run: (command) => runInstallCommand(command, json ? "stderr" : "inherit"),
      reprobe: probeSandbox,
      say,
    });

  // `--trials=N` (a run knob: cost/precision, doesn't change WHAT is measured) is
  // forwarded to scripts via env. The MODEL is deliberately NOT a CLI/env knob —
  // it's part of the measurement definition, so it belongs in the spec
  // (`model` / `minModel`), version-controlled, not a hidden override.
  const trialsFlag = args.find((a) => a.startsWith("--trials="));
  const env: NodeJS.ProcessEnv = { ...lockEnv };
  if (trialsFlag) env.TESTBUD_TRIALS = trialsFlag.split("=")[1];

  // `--changed=<ref>` narrows the set AFTER `--min` has counted discovery, so a
  // broken glob still fails on a PR that touches nothing (test-selection.ts).
  const toRun =
    kind === "test" ? narrowToChanged(cwd, files, { args, say }) : files;
  if (toRun.length === 0) {
    await emitJson([]);
    return;
  }

  say(`Running ${String(toRun.length)} ${kind} file(s):\n`);
  // An eval file DESCRIBES its eval; `dist/eval-program.js` is what imports the
  // description and runs what it declares. A harness script is still its own
  // program (it is free, so "import spends money" never applied to it).
  const results = await runScripts(toRun, cwd, env, {
    ...(kind === "eval"
      ? { entry: resolve(import.meta.dirname, "eval-program.js") }
      : {}),
    ...(json
      ? {
          echo: (o: string): void => {
            process.stderr.write(o);
          },
        }
      : {}),
  });
  // Write down WHAT the run exercised, so `lint`/`audit` can answer "tested?"
  // from execution instead of from a matching file name. Not a new verb and not
  // a flag: the run already happened, and this is the runner recording what it
  // saw — the same shape as the flight-recorder ledger it already appends to.
  recordRunCoverage(cwd, results, kind, harnessFlagFrom(args));
  say("\n" + formatScriptSummary(results));
  await emitJson(results);

  // A skip of either kind — declared (exit 77) or a file that never loaded — is
  // not a run, so it does not count toward the floor.
  const ranCount = results.filter((r) => r.status !== "skip").length;
  const skipped = results.length - ranCount;
  // Under `--changed` the floor was met by discovery; what is left to hold is
  // that every SELECTED file ran.
  const floor = Math.min(minRequired, toRun.length);
  const belowFloor = ranCount < floor;
  if (belowFloor) {
    console.error(
      `\n✗ testbud ${kind}: --min=${String(minRequired)} but only ${String(ranCount)} of ` +
        `${String(toRun.length)} matched ${kind} file(s) ran — ${String(skipped)} skipped or never loaded.`,
    );
  }

  // An eval whose stubs left a call unanswered measured an answer nobody wrote.
  // That is not a failed assertion but a non-measurement, and it must fail the
  // command even when the file's own `assert` never looks (eval-entry.ts). The
  // file says so with its own exit code, so this names the cause from that code
  // and not from the verb's usage-error 2.
  const unanswered = results.filter(
    (r) => r.code === UNANSWERED_STUB_EXIT_CODE,
  );
  if (kind === "eval" && unanswered.length > 0) {
    console.error(
      `\n✗ testbud eval: unanswered stub call(s) in ${unanswered.map((r) => r.file).join(", ")} — not a usage error. ` +
        `The calls are listed above; add a rule for each, and no lock was written. ` +
        `(Exit ${String(UNANSWERED_STUB_VERB_EXIT)}; the file itself exited ${String(UNANSWERED_STUB_EXIT_CODE)}.)`,
    );
    stopRun(EXIT.cannotRun);
  }
  if (anyFailed(results)) stopRun(EXIT.problemFound);

  // 🔴 A SKIP THE AUTHOR NEVER DECLARED IS NOT A SKIP — and the discriminator was
  // already sitting in the result. `skip()` exits 77 (`SKIP_EXIT_CODE`); a script
  // the runtime could not evaluate exits with whatever the loader gave it, 1 in
  // practice. Both are classified `"skip"` so that neither RETRACTS coverage —
  // which is right, a file that did not run proved nothing either way — but only
  // the declared one is a reason to stay green. Which is which is decided by the
  // runner's load hook (a marker import that evaluates only once the module
  // graph linked), not by reading the child's output — see `statusFor`.
  //
  // Reported as #243: `testbud test .` printed a resolver stack over a `⊘`, said
  // `0 passed, 1 skipped`, and exited 0. Downstream a consumer's README shipped
  // that exact command as its first setup step, so a new reader's suite silently
  // never ran. `--no-skip` would have caught it and is not the default; `--min=1`
  // did not either, because it counted files MATCHED — it now also counts the
  // scripts that loaded (above).
  //
  // This is deliberately NOT a fifth `ScriptStatus`. Coverage retraction reads the
  // status as a bare STRING (`executedScripts`, `coverage-artifact.ts`, whose
  // parameter is typed `string`), so a new member would start retracting silently
  // with no type error — breaking the one property the classification exists to
  // protect.
  const notEvaluated = results.filter(loadFailed);
  if (notEvaluated.length > 0) {
    console.error(
      `\n✗ testbud ${kind}: ${String(notEvaluated.length)} script(s) never ran — the runtime could not load them:\n` +
        notEvaluated
          .map((r) => `  ${r.file} (exit ${String(r.code)})`)
          .join("\n") +
        `\n  Their previous coverage is kept, because a script that did not run retracts nothing.\n` +
        `  If a missing dependency is expected here, import it dynamically and call skip() — ` +
        `a declared skip stays green.`,
    );
    stopRun(EXIT.problemFound);
  }
  if (belowFloor) stopRun(EXIT.problemFound);

  // `--no-skip`: in a context that ASSERTS the capability is present (a CI job),
  // a skipped tier is untested surface — fail loudly instead of passing green.
  if (args.includes("--no-skip") && results.some((r) => r.status === "skip")) {
    const n = results.filter((r) => r.status === "skip").length;
    say(
      `\n✗ --no-skip: ${String(n)} tier(s) SKIPPED — untested surface here. ` +
        "Install the missing capability (e.g. the `claude` CLI) or scope the run.",
    );
    stopRun(EXIT.problemFound);
  }
}

/**
 * The ref `--changed` compares against. `--changed=<ref>` names it, and an
 * unusable one exits 2. A bare `--changed` decides it (`core/changed-base.ts`):
 * the pull request's base on GitHub Actions (fetched when the clone lacks it),
 * the default branch locally — and `undefined`, said out loud, when the answer
 * is "every file runs".
 */
function changedRef(
  cwd: string,
  flag: string,
  say: (line: string) => void = console.log,
): string | undefined {
  if (flag === "--changed") {
    const d = ensureBase(cwd, decideBase(readBaseFacts(cwd, process.env)));
    say(`--changed: ${d.why}.`);
    return d.kind === "diff" ? d.ref : undefined;
  }
  const parsed = parseChangedRef(flag.slice("--changed=".length));
  return Result.match(parsed, {
    onSuccess: (ref) => ref,
    onFailure: (message) => {
      console.error(`✗ testbud test: ${message}`);
      return stopRun(EXIT.cannotRun);
    },
  });
}

/**
 * Apply `--changed[=<ref>]` to the discovered harness files: print which run and
 * why, and return them. Without the flag, every file. An empty return means the
 * selection was empty and has been said; an unusable explicit ref exits 2,
 * because running everything or nothing would both misreport what was asked.
 */
function narrowToChanged(
  cwd: string,
  files: readonly string[],
  {
    args,
    say,
  }: Readonly<{ args: readonly string[]; say: (line: string) => void }>,
): readonly string[] {
  const flag = args.find(
    (a) => a === "--changed" || a.startsWith("--changed="),
  );
  if (flag === undefined) return files;
  const ref = changedRef(cwd, flag, say);
  if (ref === undefined) return files;
  const changed = changedSince(cwd, ref);
  const since = Result.match(changed, {
    onSuccess: (s) => s,
    onFailure: (message) => {
      console.error(`✗ testbud test: ${message}`);
      return stopRun(EXIT.cannotRun);
    },
  });
  // Real path on every side: git and TypeScript's resolver both report one, and
  // a symlinked cwd (macOS /tmp) would otherwise match nothing.
  const real = realpathSync(cwd);
  const key = (f: string): string => posixRelative(real, resolve(real, f));
  const byKey = new Map(files.map((f) => [key(f), f]));
  const reach = reachFor({
    cwd: real,
    host: nodeSourceHost,
    project: readProject(real, nodeSourceHost),
  });
  const sel = selectTests({
    files: [...byKey.keys()],
    changed: since.files,
    runAllOn: [
      ...DEFAULT_RUN_ALL_ON,
      since.workflowsGlob,
      ...(loadConfig().test?.runAllOn ?? []),
    ],
    reach,
  });
  say(formatSelection(sel, ref, since) + "\n");
  return sel.selected.map((s) => byKey.get(s.file) ?? s.file);
}

/** Parse the `--harness=<name>` override out of an argv list (the one definition). */
function harnessFlagFrom(argv: string[]): string | undefined {
  return argv
    .find((a) => a.startsWith("--harness="))
    ?.slice("--harness=".length);
}

/**
 * Whole-harness capability lattice from a scanned plugin's agents (no `tools:` line →
 * inherits-all). The substrate `scan --capability-diff` diffs. Reused for both the
 * already-scanned "after" report and the freshly-scanned "before" dir.
 */
function capabilitiesOfReport(
  report: ScanReport,
  dialect: Parameters<typeof computeHarnessCapabilities>[1],
): ReturnType<typeof computeHarnessCapabilities> {
  const agents = report.agents.map((a) => ({
    name: a.name,
    tools: a.tools ?? undefined,
    file: a.path,
  }));
  return computeHarnessCapabilities(agents, dialect);
}

/**
 * The help text, ONE entry per verb, so `testbud --help` (all of them) and
 * `testbud <verb> --help` (one of them) cannot drift apart. `testbud audit
 * --help` used to RUN AN AUDIT — help lived only on the bare invocation — which
 * is the least helpful possible response to someone asking what a flag is
 * called, and part of the same defect as silently swallowing an unknown flag.
 */
interface CommandHelp {
  /** The signature line, aligned with its description in the banner. */
  readonly usage: string;
  /** Continuation lines (flags, caveats), indented under the signature. */
  readonly detail?: readonly string[];
}

/**
 * The `--preset=` line `audit` and `lint` share. The names are the ones
 * `.testbudrc.json#extends` takes; `experimental` is the group of checks not yet
 * measured reliable enough to grade on — on at `warn`, never scored.
 */
const PRESET_HELP =
  "  --preset=<name>            add a preset for this run, on top of your config: experimental · recommended\n" +
  "                             (experimental = checks not yet measured reliable enough to grade you on: warn, never scored)";

const COMMAND_HELP: Record<Verb, CommandHelp> = {
  init: {
    usage:
      "  testbud init [flags]       Set up this repo — specs, plugin, and CI.",
    detail: [
      "  Already set up? A re-run only adds what is missing (skill links, the devDependency);",
      "  --full                     run the whole setup again",
    ],
  },
  compile: { usage: "  testbud compile [files...] Compile .spec.ts → .md" },
  eject: {
    usage:
      "  testbud eject [file]       Hand a compiled file back as plain markdown.",
  },
  migrate: {
    usage:
      "  testbud migrate            Move a repo set up by vigiles to the testbud names.",
    detail: [
      "  Renames .vigilesrc.json, .vigiles/, markers, imports and hook lines, and re-stamps",
      "  compiled files whose stamp still held. Prints one line per change; a second run changes nothing.",
    ],
  },
  lint: {
    usage:
      "  testbud lint  [files...]   Gate it in CI. The same checks — but a finding fails the build.",
    detail: [PRESET_HELP],
  },
  audit: {
    // "Reports everything, fails nothing" states always-exit-0 as the FEATURE it is. The line
    // it replaces had to end with "NOT a CI step — use `testbud lint` in CI", and a help text
    // that must say what a command ISN'T is a description that failed. Deleting that sentence
    // was the checkable success criterion for this rewrite.
    usage:
      "  testbud audit [dir...]     Grade it on your machine. Reports everything, fails nothing.",
    detail: [
      "  2+ dirs → a leaderboard. Writes its report to .testbud/report/ (git-ignored); --out=<dir> to move it.",
      "  --single                   audit this dir as ONE harness, even if it holds many bundles",
      "  --format=text|json|md      what stdout carries (--json / --md are aliases)",
      "  --format=md --compare[=ref]  the PR-comment section, against the base (bare: decided like test --changed)",
      PRESET_HELP,
      "  The executing checks (run your hooks · live MCP · do skills fire?) run only",
      "  interactively — audit asks on every run; automation uses the testing API.",
    ],
  },
  test: {
    // "Free, no API key" is the CONSEQUENCE; "deterministic" was the mechanism, and a reader
    // deciding whether to put this in CI needs the cost, not the implementation.
    usage:
      "  testbud test  [files...]   Against a scripted stand-in model. Free, no API key — every commit.",
    detail: [
      "  --changed[=<ref>]  run only the files a change since <ref> can reach: the file itself,",
      "  a changed file in its folder, imports or effect calls, or a run-all trigger (package.json…).",
      "  Bare, the base is decided: the PR's base in CI, the default branch locally.",
    ],
  },
  eval: {
    usage:
      "  testbud eval  [files...]   Against a real model. Spends your subscription — on demand.",
    detail: [
      "  --update records each named eval's result to a committed lock (run it locally).",
      "  --check verifies those committed results against current inputs with NO model —",
      "  the CI-safe half.",
    ],
  },
  generate: {
    usage:
      "  testbud generate <kind>    Emit a dev-toolchain artifact: types · schema · harness",
    detail: [
      "  testbud generate <kind> --check  Verify the generated file is up to date",
    ],
  },
  "hook-runtime": {
    usage:
      "  testbud hook-runtime <kind>   (emitted into hooks configs — never typed by hand)",
  },
};

/** Display order of the human-facing verbs in the banner's "Commands:" block. */
/**
 * The top-level help, as GROUPS. One table, so the printer cannot drift from the
 * grouping and a new verb cannot quietly land outside both.
 */
const HELP_GROUPS: readonly { heading: string; verbs: readonly Verb[] }[] = [
  {
    heading: "Set up and manage your specs:",
    verbs: ["init", "compile", "eject", "migrate"],
  },
  {
    heading: "Check your harness (reads your files — nothing is executed):",
    verbs: ["audit", "lint"],
  },
  {
    heading: "Run your harness (drives it and watches what happens):",
    verbs: ["test", "eval"],
  },
];

/**
 * One command's line. `detail` is the per-flag prose and appears ONLY in
 * `testbud <verb> --help`, never in the top-level list.
 *
 * That split is the second half of this rewrite. `audit`'s entry used to carry four
 * wrapped lines naming nine flags inline, and that single entry was most of the felt
 * crowding in a CLI whose verb count (8) is the smallest of every comparable tool
 * measured — vitest ships 8 verbs and 164 flags, cargo 48 verbs, git 166. None of them
 * thinned their surface by removing verbs; they tiered the help. This does the same.
 */
function printHelpEntry(v: Verb, opts: { detail?: boolean } = {}): void {
  console.log(COMMAND_HELP[v].usage);
  if (opts.detail)
    for (const line of COMMAND_HELP[v].detail ?? []) console.log(line);
}

/**
 * The loud "there is nothing here to audit" block. Deliberately says WHAT was
 * looked at and WHY it found nothing, because the commonest cause is that the
 * target isn't the directory the operator thinks it is.
 *
 * Two causes are named apart from the generic one, because they are the two the
 * generic wording actively MISDESCRIBES:
 *
 *   - the path does not exist — "no surface was found there" reads as a verdict
 *     on a real directory, so a typo'd dir in a multi-dir leaderboard run looked
 *     like a legitimately empty repo. One `existsSync` separates them.
 *   - the path is a CURATED marketplace — it has members, they are all external,
 *     and the useful next step is to clone one. This advice used to live in a
 *     branch that pre-empted the audit entirely (see the `audit` case); it
 *     belongs here, where the directory has genuinely been looked at first.
 */
function formatNothingToAudit(
  root: string,
  harness: string,
  market?: MarketplaceInfo | null,
): string {
  if (!existsSync(root)) {
    return [
      `✗ testbud audit: ${root} does not exist`,
      "  Nothing was scanned — this is NOT a grade, and NOT an empty repo.",
      "  Check the path, and that a flag didn't swallow it",
      "  (flags take values with `=`: `--out=dir`, never `--out dir`).",
    ].join("\n");
  }
  const lines = [
    `✗ testbud audit: nothing to audit in ${root}`,
    `  No instruction file and no ${harness} surface (skills / subagents / hooks / commands / MCP) was found there.`,
    "  This is NOT a grade — there was nothing to measure, so no score is reported.",
  ];
  if (market && market.onDisk.length === 0 && market.total > 0) {
    lines.push(
      `  It is the marketplace "${market.name}": ${String(market.total)} plugin(s), all external (url/git sources, not on disk).`,
      "  Clone a member plugin and scan that, or scan a marketplace that vendors its plugins in-tree.",
    );
  }
  lines.push(
    "  Check that the path is the repo you meant, and that a flag didn't swallow it",
    "  (flags take values with `=`: `--out=dir`, never `--out dir`).",
  );
  return lines.join("\n");
}

/** `testbud <verb> --help` — that verb's entry plus its complete flag list. */
function printCommandHelp(command: Verb): void {
  printHelpEntry(command, { detail: true });
  const flags = knownFlagsFor(command);
  console.log("");
  console.log(`Flags: ${[...flags].sort().join(" ")}`);
  console.log("(`testbud --help` lists every command.)");
}

/**
 * The top-level help, grouped. The grouping is load-bearing, not cosmetic: four verbs
 * (`audit`, `lint`, `test`, `eval`) all read as "check my stuff", and a flat list left the
 * reader to work out the difference from four independent sentences. The headings state the
 * shared trait, which frees each verb's own line to state only what makes it different, so
 * the four form a 2x2 that survives one pass:
 *
 *                    no consequence          has a consequence
 *   read the files   audit (fails nothing)   lint (fails the build)
 *   run the harness  test  (free)            eval (spends money)
 */
function printUsage(command: string | undefined): void {
  console.log(
    "testbud — verify your agent harness is real, and prove it works",
  );
  console.log("");
  for (const g of HELP_GROUPS) {
    console.log(g.heading);
    for (const v of g.verbs) printHelpEntry(v);
    console.log("");
  }
  console.log("Plumbing:");
  printHelpEntry("generate");
  console.log("  testbud --version          Print the version number");
  console.log("");
  console.log("Flags live in `testbud <command> --help`.");
  console.log("New here? Start with `testbud audit .`");
  if (command && command !== "--help") {
    console.log(`\nUnknown command: "${command}"`);
    // 2, not 1 — `docs/cli.md` fixes the contract as 1 = "I ran, and what you
    // asked about is bad", 2 = "I could not do what you asked". A typo'd verb is
    // the second, and the unknown-FLAG path (cli-flag-check.ts) already exits 2.
    // A script telling "found problems" from "could not start" by exit code read
    // a mistyped command as a finding.
    stopRun(EXIT.cannotRun);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Emit GitHub Actions annotations for an lint report. Skipped when --json or
 * --summary is active — those modes promise clean machine-readable stdout, and
 * ::error/::warning lines would contaminate output parsed as JSON.
 */
function annotateLintForGitHub(report: LintReport, flags: string[]): void {
  const structuredOutput =
    flags.includes("--json") || flags.includes("--summary");
  if (!isGitHubActions() || structuredOutput) return;
  if (report.validationErrors > 0) {
    ghAnnotate(
      "error",
      `${String(report.validationErrors)} spec validation failure(s) — see lint output`,
    );
  }
  if (report.duplicatePairs > 0) {
    ghAnnotate(
      "warning",
      `${String(report.duplicatePairs)} near-duplicate rule pair(s) detected — consider merging`,
    );
  }
}

/** The project root a `hook-runtime` rail acts on — see `runtime-root.ts`. */
function runtimeRoot(event: { readonly cwd?: unknown } = {}): string {
  return rootOfHookRun(event, process.env, process.cwd());
}

/**
 * Run a compiled skill's deterministic gate ladder: execute each step gate in
 * order (short-circuiting on the first failure), then the result gate. This is
 * the v0 runtime — it enforces the `testbud:gate`/`testbud:result` markers a
 * compiled SKILL.md carries. It does not yet drive the model through the prose
 * steps (that needs a live harness).
 */
function runSkillCommand(target: string | undefined): void {
  if (!target) {
    console.error("Usage: testbud hook-runtime run-skill <SKILL.md>");
    stopRun(EXIT.cannotRun);
  }
  const root = runtimeRoot();
  const path = resolve(root, target);
  if (!existsSync(path)) {
    console.error(`Not found: ${target}`);
    stopRun(EXIT.cannotRun);
  }
  const gates = parseSkillGates(readFileSync(path, "utf-8"));
  if (gates.steps.length === 0 && !gates.result) {
    console.log(`No testbud:gate / testbud:result markers in ${target}.`);
    return;
  }
  console.log(`Running gate ladder for ${target}:\n`);
  const report = runSkillGates(gates, root);
  const { results } = Result.isSuccess(report)
    ? report.success
    : report.failure;
  for (const r of results) {
    const label = r.at === "result" ? "result" : `step ${String(r.at)}`;
    const passed = Result.isSuccess(r.outcome);
    console.log(`  ${passed ? "✓" : "✗"} ${label} — ${gateLabel(r.gate)}`);
    if (Result.isFailure(r.outcome) && r.outcome.failure) {
      console.log(
        r.outcome.failure
          .split("\n")
          .map((l) => `      ${l}`)
          .join("\n"),
      );
    }
  }
  if (Result.isSuccess(report)) {
    console.log("\n✓ All gates passed.");
  } else {
    const { blockedAt } = report.failure;
    const where =
      blockedAt === "result" ? "the result gate" : `step ${String(blockedAt)}`;
    console.log(`\n✗ Blocked at ${where} — fix it before the skill is done.`);
    stopRun(EXIT.hookDeny);
  }
}

/**
 * Stop-hook entrypoint: run the active skill's result gate and decide whether
 * the agent may stop. Exit 2 (with the reason on stderr) blocks the stop and
 * feeds the message back to the model; exit 0 allows it and clears the marker.
 */
function skillHookCommand(): void {
  const root = runtimeRoot();
  const decision = evaluateStopHook(root);
  if (decision.allow) {
    if (decision.message) console.log(decision.message);
    clearActiveSkill(root);
    return;
  }
  console.error(decision.message);
  stopRun(EXIT.hookDeny);
}

/** Mark a skill active so the Stop hook enforces its result gate. */
function skillStartCommand(target: string | undefined): void {
  if (!target) {
    console.error("Usage: testbud hook-runtime skill-start <SKILL.md>");
    stopRun(EXIT.cannotRun);
  }
  const root = runtimeRoot();
  setActiveSkill(root, target);
  // Record the fire in the flight recorder: the skill NAME is the parent dir of
  // its SKILL.md (skills/<name>/SKILL.md), falling back to the raw target.
  const parts = target.replace(/\\/g, "/").split("/").filter(Boolean);
  const name =
    parts.length >= 2 ? parts[parts.length - 2] : (parts[0] ?? target);
  // The SAME root the decision above used. `appendObservation` defaults to
  // `process.cwd()`, which is correct as a library default and wrong here: a
  // hook does not run with a stable cwd, so the decision would land in the
  // project while its record landed beside whatever directory the process
  // happened to stand in. A ledger split across two directories is not untidy,
  // it is wrong in a way that reads as normal — the file in the project looks
  // complete, and nobody notices a flight recorder that is short.
  appendObservation({ kind: "skill", name, fired: true }, root);
  console.log(`Active skill: ${target}`);
}

/**
 * PreToolUse-hook entrypoint: enforce the active skill's declared purity floor.
 * Reads the tool event on stdin, parses the `testbud:purity:` marker from the
 * active skill's compiled SKILL.md, and blocks (exit 2 + reason on stderr) any
 * tool call that violates the declared floor — refining `Bash` by the live
 * command via `isReadOnlyBash`. Skills have no tools-allowlist rail; this gate
 * is purity-only. Mirrors `agentHookCommand` for skills.
 */
function skillToolHookCommand(): void {
  let raw = "";
  try {
    raw = readFileSync(0, "utf-8");
  } catch {
    /* no stdin */
  }
  let tool = "";
  let command: string | undefined;
  try {
    const parsed = JSON.parse(raw) as {
      tool_name?: string;
      tool_input?: { command?: unknown };
    };
    tool = parsed.tool_name ?? "";
    if (typeof parsed.tool_input?.command === "string") {
      command = parsed.tool_input.command;
    }
  } catch {
    /* malformed input → no tool, allow */
  }
  if (!tool) return;
  const decision = evaluateSkillPreToolUse(
    runtimeRoot(eventRoot(raw)),
    tool,
    command,
  );
  if (!decision.allow) {
    console.error(decision.message);
    stopRun(EXIT.hookDeny);
  }
}

/**
 * PreToolUse-hook entrypoint: enforce the active subagent's allowed-tools
 * contract. Reads the tool event on stdin, parses the active agent's compiled
 * `.md` tool rail, and blocks (exit 2 + reason on stderr) any tool outside it —
 * the deterministic boundary `tools:` alone can't provide (Claude Code #4740/#21460, SDK #172).
 */
function agentHookCommand(): void {
  let raw = "";
  try {
    raw = readFileSync(0, "utf-8");
  } catch {
    /* no stdin */
  }
  let tool = "";
  let command: string | undefined;
  let event = "";
  let toolInput: unknown;
  try {
    const parsed = JSON.parse(raw) as {
      hook_event_name?: string;
      tool_name?: string;
      tool_input?: { command?: unknown };
    };
    event = parsed.hook_event_name ?? "";
    tool = parsed.tool_name ?? "";
    toolInput = parsed.tool_input;
    if (typeof parsed.tool_input?.command === "string") {
      command = parsed.tool_input.command;
    }
  } catch {
    /* malformed input → no tool, allow */
  }

  const cwd = runtimeRoot(eventRoot(raw));

  // EXPERIMENTAL (parked P3 — do NOT auto-wire). The spawn/SubagentStop bracketing
  // is now nesting-safe: a depth-aware STACK (push on dispatch, POP on SubagentStop)
  // closes the contract-escape the flat single-slot model allowed under CC v2.1.172
  // depth-5 nesting. See research/effect-boundary-design.md + AgentWindowStack.tla.
  //
  // SubagentStop → CLOSE the window deterministically (no model `agent-done`): the
  // subagent returned, so POP its frame — control returns to its PARENT, whose
  // contract the gate enforces again (NOT a full clear, which would drop the parent).
  if (event === "SubagentStop") {
    popActiveAgent(cwd);
    clearEffectActive(cwd);
    return;
  }

  // PreToolUse(spawn) → OPEN the window deterministically (no model `agent-start` /
  // `effect-enter`): the parent is dispatching a subagent, so PUSH that subagent's
  // compiled contract for the tool calls it is about to make. Recognize both spawn
  // tool names — `Task` (top-level dispatch) and `Agent` (nested-spawn, CC v2.1.172)
  // — gated on a resolvable `subagent_type` so a non-spawn call never opens a frame.
  // The dispatch itself is the PARENT's action — don't gate it; just open + allow.
  if (tool === "Task" || tool === "Agent") {
    const agentPath = decideTaskDispatch(
      toolInput,
      cwd,
      process.env.CLAUDE_PLUGIN_ROOT,
    );
    if (agentPath) {
      pushActiveAgent(cwd, agentPath);
      setEffectActive(cwd);
    }
    return;
  }

  if (!tool) return;
  const decision = evaluatePreToolUse(cwd, tool, command);
  if (!decision.allow) {
    // Same root as the decision — see `skillStartCommand` for why the default
    // is wrong on a hook rail.
    appendObservation(
      {
        kind: "agent",
        name: readActiveAgent(cwd) ?? "unknown",
        tool,
        allowed: false,
        reason: decision.message,
      },
      cwd,
    );
    console.error(decision.message);
    stopRun(EXIT.hookDeny);
  }
}

/**
 * `testbud hook-runtime intercept-tool` — the PreToolUse interception hook for the
 * tool-call spy. Reads the intercept list from `TESTBUD_INTERCEPT_TOOLS`, decides
 * whether the called tool should be intercepted, and if so denies the real
 * execution (exit 2) with a block message — the call is intercepted (prevented),
 * NOT executed. Allowing (return) lets the tool run for real. The model still
 * emits the `tool_use`, so its arguments land in the Trace for
 * `check.tool(name, { with })` to assert on. See src/tool-intercept.ts.
 */
function interceptToolHookCommand(): void {
  let raw = "";
  try {
    raw = readFileSync(0, "utf-8");
  } catch {
    /* no stdin */
  }
  const intercepts = parseIntercepts(process.env[INTERCEPT_TOOLS_ENV] ?? "");
  const decision = interceptHookDecision(raw, intercepts);
  if (decision.intercept) {
    console.error(decision.denyReason);
    stopRun(EXIT.hookDeny);
  }
}

/**
 * `testbud hook-runtime guard` — the PreToolUse gate for typed safe-by-construction guards
 * (EXPERIMENTAL). Reads the live event on stdin, runs the declared guard set
 * (`.testbud/guards.json`) against the session ledger (`.testbud/guard-ledger.json`),
 * and blocks (exit 2 + reason) or records the allowed call. The command in the
 * generated hooks block IS this gate — not user shell — so the enforcement is
 * safe-by-construction. See src/core/guards.ts.
 */
function guardHookCommand(): void {
  let raw = "";
  try {
    raw = readFileSync(0, "utf-8");
  } catch {
    /* no stdin */
  }
  const { decision } = runGuardHook(runtimeRoot(eventRoot(raw)), raw);
  if (!decision.allow) {
    console.error(decision.reason ?? "Blocked by a testbud guard.");
    stopRun(EXIT.hookDeny);
  }
}

/** Mark a subagent active so the PreToolUse hook enforces its tool contract. */
function agentStartCommand(target: string | undefined): void {
  if (!target) {
    console.error("Usage: testbud hook-runtime agent-start <agents/<name>.md>");
    stopRun(EXIT.cannotRun);
  }
  pushActiveAgent(runtimeRoot(), target);
  console.log(`Active agent: ${target}`);
}

/** Dispatch the skill-runtime subcommands. Returns false if unrecognized. */
/**
 * `testbud hook-runtime <kind> [args]` — the hidden umbrella for RUNTIME
 * entrypoints: the executables the harness invokes via a block `testbud compile`
 * emits into your hooks config, NEVER typed by a human. They stay off the help
 * surface by design — verbs are typed, runtime entrypoints are emitted (the
 * cohesive-cli-surface rule). Renaming a `<kind>` breaks every already-emitted
 * block, so it is a breaking change.
 */
export async function handleHookRuntime(
  kind: string | undefined,
  restArgs: string[],
): Promise<void> {
  switch (kind) {
    case "run-program":
      await runHookProgramCommand(restArgs[0]);
      return;
    case "agent":
      agentHookCommand();
      return;
    case "agent-start":
      agentStartCommand(restArgs[0]);
      return;
    case "agent-done":
      popActiveAgent(runtimeRoot());
      return;
    case "skill":
      skillHookCommand();
      return;
    case "skill-tool":
      skillToolHookCommand();
      return;
    case "skill-start":
      skillStartCommand(restArgs[0]);
      return;
    case "skill-done":
      clearActiveSkill(runtimeRoot());
      return;
    case "run-skill":
      runSkillCommand(restArgs[0]);
      return;
    case "intercept-tool":
      interceptToolHookCommand();
      return;
    case "guard":
      guardHookCommand();
      return;
    case "action":
      actionHookCommand();
      return;
    case "refs":
      await refsHookCommand();
      return;
    case "eval-lock-nudge":
      evalLockNudgeHookCommand();
      return;
    case "effect-enter":
      setEffectActive(runtimeRoot());
      console.log("Effect boundary entered.");
      return;
    case "effect-exit":
      clearEffectActive(runtimeRoot());
      return;
    default:
      console.error(
        `testbud hook-runtime: unknown runtime entrypoint "${kind ?? ""}". ` +
          `These are emitted into your hooks config by \`testbud compile\` — ` +
          `you don't run them by hand.`,
      );
      stopRun(EXIT.cannotRun);
  }
}

/**
 * PostToolUse-hook entrypoint for action gates. Reads the tool event on stdin,
 * runs the matching action gates from `.testbud/action-gates.json`, and blocks
 * (exit 2 + reason on stderr) if any fails — plan-agnostic, so it works inside
 * dynamic workflows where there is no static step to attach a gate to.
 */
function actionHookCommand(): void {
  let raw = "";
  try {
    raw = readFileSync(0, "utf-8");
  } catch {
    /* no stdin */
  }
  let event: { tool: string; input?: Record<string, unknown> } = { tool: "" };
  try {
    const j = JSON.parse(raw) as {
      tool_name?: string;
      tool_input?: Record<string, unknown>;
    };
    event = { tool: j.tool_name ?? "", input: j.tool_input };
  } catch {
    /* malformed input → no event, allow */
  }
  const root = runtimeRoot(eventRoot(raw));
  const decision = evaluateAction(event, loadActionGates(root), root);
  if (!decision.allow) {
    console.error(decision.message);
    stopRun(EXIT.hookDeny);
  }
}

/**
 * PostToolUse-hook entrypoint for the two edit-time test reminders. When the agent
 * edits a skill/agent surface or an `*.eval.*` script it injects, NON-BLOCKING:
 *
 *  1. `skillTestNudge` — the surface has no test/eval at all, or has a harness but
 *     was never EVALUATED (so nothing has measured that its description fires).
 *     Reuses the `untested-skill` detector and hands off to the `test-harness`
 *     skill for the tier→API table — the agent knows it needs a test, not which
 *     runner. Fires at edit time, closing the gap that `untested-skill` only ran
 *     when someone typed `testbud lint`.
 *  2. `evalLockNudge` — a committed lock may now be stale; re-run `eval --update`.
 *
 * Never blocks, never runs an eval — reminders, not gates (the gate is
 * `eval --check` in CI). Both CC and Codex deliver these as `additionalContext`
 * on `PostToolUse` (confirmed — see docs/harness-testing-codex.md).
 */
function evalLockNudgeHookCommand(): void {
  const raw = hookStdin();
  const file = editedFile(raw);
  if (!file) return;
  const nudge = evalLockEditNudge(file, runtimeRoot(eventRoot(raw)), "warn");
  if (nudge.kind !== "context") return;
  process.stdout.write(contextJson("PostToolUse", nudge.text));
}

/** The hook's stdin, or `""` when there is none. */
function hookStdin(): string {
  try {
    return readFileSync(0, "utf-8");
  } catch {
    return "";
  }
}

/** The edited file a hook event names, or `""` (malformed stdin included). */
function editedFile(raw: string): string {
  const event = parseEditEvent(raw);
  return event.kind === "event" ? (event.filePath ?? "") : "";
}

/**
 * The edit-time test reminders for one edited `file` under `cwd` — what
 * `hook-runtime eval-lock-nudge` prints, and what `hook-entry` folds into its
 * post-edit answer. `onInvalid` is the config policy: a hook RAIL warns, the
 * entry refuses (its own failure exits 1 with one line, behind `|| true`).
 */
export function evalLockEditNudge(
  file: string,
  cwd: string,
  onInvalid: "warn" | "throw",
): EditNudge {
  const target = relative(cwd, resolve(cwd, file)) || file;
  // 🔴 THE SAME CONFIG `testbud lint` READS. This used to pass `basePath` alone,
  // so a repo that had switched `untested-skill` off, or pointed `include` at
  // its own test names, got a nudge asserting the opposite of what its own
  // linter said (see `untestedRules`). A rule the author DISABLED must not come
  // back through a hook; a test the author CONFIGURED must count here too.
  //
  // The disable travels inside `options` — a kind whose rule is off arrives as
  // `skills: false` / `agents: false` and is not scanned, so the detector has
  // nothing to report. No extra "is anything enabled" guard here on purpose: a
  // second gate saying the same thing is a branch no test can distinguish from
  // its absence (measured — the mutation passed), i.e. the dead-fragment class
  // this same change removed from the runner table.
  // `onInvalid: "warn"` — a HOOK RAIL. This is a fresh process inside somebody's
  // editing session, and a malformed `.testbudrc.json` must not turn a JSON typo
  // into a failed edit: the nudge not firing is the cheaper failure. The verbs
  // throw on the same config; what is CHECKED is identical.
  const config = loadConfig(cwd, { onInvalid });
  const nudgeRules = ruleResolver(config.rules, config.overrides);
  const { options } = untestedRules(config, nudgeRules);
  // 🔴 THE SAME LAYOUT `testbud lint` RESOLVES, for the same reason as the config
  // above. This used to pass `basePath` alone, so the detector fell back to the
  // Claude Code layout: in a Codex repo whose surfaces live at
  // `.codex/skills/foo/SKILL.md`, it discovered NOTHING, found the edited skill in
  // nothing, and stayed silent — while `testbud lint`, one `adapter.layout` away,
  // reported that very skill as untested. A hook that contradicts the linter by
  // omission is worse than no hook: nobody is looking for the message that never
  // came.
  const layout = harnessLayoutFor(cwd, config);
  // Two nudges, one entry, most-urgent first. The lock reminder is SELF-GATING:
  // silent until a lock is committed — so a repo that has never written a test
  // heard nothing at all, while a repo that already tests got reminded. That is
  // backwards, and `untested-skill` already stated the missing half correctly;
  // it just lived in `testbud lint`, which someone has to run by hand.
  // The repo-wide exclude `testbud lint` applies (#192) — the nudge must not
  // report a vendored skill the linter would never list.
  const excludes = excludeSet(cwd, config.exclude);
  // 🔴 THE BUNDLE THAT HOLDS THE EDIT, found the way `lint` finds it (#281, D6).
  // The nudge scanned the root bundle only and matched by SUFFIX, so an edit to
  // `plugins/p/skills/x/SKILL.md` was answered with the coverage of the ROOT's
  // `skills/x`. Now the edited path is a `RepoPath`, the scan runs over the
  // bundle it lives in, and the two are compared for equality in one frame.
  // A nested bundle `lint` would not score (no `bundles: "all"`) gets no nudge,
  // for the same reason it gets no finding.
  const frame = frameAt(cwd);
  const edited = resolve(cwd, file);
  const home =
    (config.bundles === "all"
      ? discoverNestedBundles(cwd, excludes).find((b) => {
          const r = relative(b, edited);
          return r !== "" && !r.startsWith("..") && !isAbsolute(r);
        })
      : undefined) ?? cwd;
  // The same per-path answer `lint` gives: no untested nudge for a skill whose
  // folder an `overrides` entry turned `untested-skill` off for.
  const untestedHere =
    nudgeRules.severityAt("untested-skill", frame.repo(edited)) !== false;
  const msg =
    (untestedHere
      ? skillTestNudge(diskView(cwd), frame.repo(edited), {
          ...options,
          basePath: home,
          root: cwd,
          layout,
          excludes,
          canRunTypeScript: canRunTypeScript(detectNodeCaps(home)),
        })
      : undefined) ?? evalLockNudge(target, resolve(cwd, DEFAULT_LOCK_DIR));
  return msg ? { kind: "context", text: msg } : NO_NUDGE;
}

/**
 * PostToolUse-hook entrypoint: when the agent edits an instruction file, force
 * every code reference to carry a file-qualified mark (`path.ext#symbol`) and
 * verify the marked ones against the named file. Exit 2 (reason on stderr)
 * blocks the edit and feeds the fix back to the agent — the harness makes the
 * agent mark its references, at write time, with full context. `testbud:ignore`
 * opts a prose span out.
 */
async function refsHookCommand(): Promise<void> {
  const raw = hookStdin();
  const nudge = await refsEditNudge(
    editedFile(raw),
    runtimeRoot(eventRoot(raw)),
    "warn",
  );
  switch (nudge.kind) {
    case "none":
      return;
    case "block":
      // Opt-in (`unmarked-refs: "error"`): exit 2 feeds stderr to the model.
      console.error(nudge.reason);
      stopRun(EXIT.hookDeny);
      break;
    case "context":
      // Default ("warn"): a non-blocking nudge injected into the agent's context.
      process.stdout.write(contextJson("PostToolUse", nudge.text));
  }
}

/**
 * The refs check for one edited `file` under `cwd`: nothing, a context nudge
 * (`unmarked-refs` at warn), or a block (at error). What `hook-runtime refs`
 * prints or exits 2 on, and what `hook-entry` writes as a JSON block.
 * `onInvalid` as in {@link evalLockEditNudge}.
 */
export async function refsEditNudge(
  file: string,
  cwd: string,
  onInvalid: "warn" | "throw",
): Promise<EditNudge> {
  if (!file || !isInstructionFile(file)) return NO_NUDGE;
  // Root first: the config read below is anchored on it, and reading the config
  // from the process's directory is how a disabled rule comes back to life.
  // A hook rail — see `evalLockNudgeHookCommand` for why it warns, not throws.
  // Resolved at the edited file's own path, so an `overrides` entry that turns
  // `unmarked-refs` off for a folder is honoured at edit time too.
  const refsConfig = loadConfig(cwd, { onInvalid });
  const severity = ruleResolver(
    refsConfig.rules,
    refsConfig.overrides,
  ).severityAt("unmarked-refs", relative(cwd, resolve(cwd, file)));
  if (severity === false) return NO_NUDGE;
  const target = relative(cwd, resolve(cwd, file)) || file;
  let markdown: string;
  try {
    markdown = readFileSync(resolve(cwd, file), "utf-8");
  } catch {
    return NO_NUDGE;
  }
  const issues = await collectRefIssues(markdown, dirname(resolve(cwd, file)));
  switch (refsHookAction(issues.length, severity)) {
    case "ok":
      return NO_NUDGE;
    case "block":
      return {
        kind: "block",
        reason: [
          `testbud: fix the code references in ${target}:`,
          ...issues.map((m) => `  ✗ ${m}`),
        ].join("\n"),
      };
    case "nudge":
      return {
        kind: "context",
        text:
          `testbud: ${target} has reference(s) that won't be verified unless they ` +
          `are testbud marks:\n` +
          issues.map((m) => `  - ${m}`).join("\n") +
          `\nExpress references as marks (\`enforce()\` / \`file()\` / \`cmd()\` / a ` +
          `\`testbud:symbol\` span / an inline \`<!-- testbud:enforce -->\` comment) so ` +
          `\`testbud lint\` can check them — or add \`<!-- testbud:ignore -->\` if it ` +
          `is prose, not a reference.`,
      };
  }
}

// ---------------------------------------------------------------------------
// Compiled hooks (`testbud/hook`) — author a hook as a pure typed program,
// compile it to a harness block, run it as the hooks-block command.
// ---------------------------------------------------------------------------

/**
 * Compile (validate) the registered providers under `.testbud/providers/`: each
 * must load and be read-only unless it opted into `dangerous`. Returns the set of
 * valid provider NAMES (so a hook's `provider()` ref can resolve at compile).
 * Throws HookCompileError on an unsafe provider — the same fail-the-build contract
 * as a hook.
 */
async function compileProviders(): Promise<string[]> {
  const names: string[] = [];
  const { claimed, unclaimed } = discoverProviderFiles(process.cwd());
  // A provider that lost (or never had) its marker is not silently skipped: a
  // hook's `provider()` ref to it would then fail to resolve with a message
  // about the REF, far from the cause.
  if (unclaimed.length > 0) {
    // Every one gets the ✗ (the catch adds the first): the others used to read
    // as a continuation of the first message.
    throw new HookCompileError(
      unclaimed.map((f) => unclaimedReport(f, "provider")).join("\n✗ "),
    );
  }
  for (const file of claimed) {
    const def = await loadProvider(file);
    if (unsafeProvider(def)) {
      throw new HookCompileError(
        `provider ${file} ("${def.run}") is not provably read-only — ` +
          `pass dangerous:true to defineProvider to acknowledge it.`,
      );
    }
    names.push(def.name);
  }
  return names;
}

/** What installing one hook did — for the `compile` summary line. */
interface HookInstallResult {
  readonly role: DispatchKind;
  readonly settingsPath: string;
  /**
   * Every warning for this hook on this harness: the compiler's role/event fit
   * (`compileHookProgram`'s `warnings`, e.g. a gate on an event that only feeds
   * back) and the install-time delivery caveats below.
   */
  readonly warnings: readonly string[];
}

/**
 * Compile ONE typed hook program (authored against `testbud/hook`) and MERGE it
 * into the active harness's native config — the hook half of `testbud compile`
 * (there is no `compile-hook` verb; the cohesive-cli-surface rule). An import
 * outside the sanctioned API does NOT compile (capability = API surface). The
 * emitted block routes the live event to `hook-runtime run-program`; a
 * tamper-evident stamp sidecar lets the runtime refuse a hand-edited artifact.
 * The merge is idempotent (keyed by the hook FILE via `normalizeHookRef`, not by
 * the string the user typed — `x.hook.ts` and `./x.hook.ts` are the same wiring),
 * so recompiling updates in place and never clobbers the user's own hooks.
 */
async function installHookFile(
  file: string,
  adapter: HarnessAdapter,
  registeredProviders: readonly string[],
  runtime: HookRuntime,
): Promise<HookInstallResult> {
  const source = readFileSync(resolve(process.cwd(), file), "utf-8");
  const program = await loadHookProgram(file);
  // Emit the CANONICAL path so two spellings of the same file produce the same
  // command — the merge key and the emitted command must agree, or recompiling
  // appends a duplicate block instead of replacing the existing one.
  const ref = normalizeHookRef(file);
  const compiled = compileHookProgram(source, program, {
    // 🔴 ANCHORED AT THE PROJECT ROOT. A hook command does not run with a stable cwd —
    // this codebase says so twice (`bareToken`'s header, `PluginLayout.projectRootTokens`)
    // and `projectRootOf` relies on the anchored spelling "by construction", but the
    // emitter never produced it. Measured 2026-09-10 in a consumer repo: after a compile,
    // one `cd` into a subdirectory made a PreToolUse gate fail to load, and a gate that
    // cannot load must block — the repo seized, every command refused including the repair.
    //
    // 🔴 AND LAUNCHED LOCALLY, NOT THROUGH `npx` — 193 ms against 2545 ms on a warm
    // cache, thirteen times, on every tool call. What a failure does — that file
    // cannot start, the hook cannot load — is the hook's failure policy, an
    // `onFailure` key or a `|| exit N` ending as the layout says.
    // `compileHookProgram` writes it (see `wireHookCommand`), so it is not here.
    gateCommand: runProgramCommand(
      hookRuntimeRef(adapter.layout.projectRootTokens, runtime),
      hookGateRef(ref, adapter.layout.projectRootTokens),
    ),
    dialect: adapter.dialect,
    hookProtocol: adapter.hookProtocol,
    hookFailureWiring: adapter.layout.hookFailureWiring,
    settings: adapter.layout.settings,
    registeredProviders,
  });

  // Tamper-evident stamp beside the source (one dir → basename is unique). The
  // role is recorded with it: `lint` rebuilds the exact line compile writes
  // from it (`hookLinePlan`), so a wired line is read by identity, not parsed.
  // Written through the codec every reader decodes with (`hookSidecar`).
  mkdirSync(dirname(hookStampPath(file)), { recursive: true });
  writeFileSync(
    hookStampPath(file),
    hookSidecar.encode({
      file,
      stamp: compiled.stamp,
      role: dispatchKind(program),
    }),
  );

  // Merge into the harness's native config, idempotently.
  //
  // 🔴 THREE FORMAT BRANCHES BECAME ZERO, and they were three because the ONE
  // enum they all read was standing in for two different questions. Reading
  // and writing the file is the ENCODING (`layout.settings`, a codec); folding
  // our registrations into what is already there is the entry SHAPE
  // (`hookProtocol.mergeRegistrations` — CC nests several commands under one
  // matcher, Codex carries one command per entry). A TOML harness with
  // CC-shaped entries was expressible under the enum and would have been
  // merged wrong; neither port can be wrong about its own half.
  const settingsAbs = resolve(process.cwd(), adapter.layout.settingsPath);
  const previous = readTextOrUndefined(settingsAbs);
  const existing: Record<string, unknown> =
    previous === undefined ? {} : adapter.layout.settings.parse(previous);
  // `shellHooks` narrows the adapter union: a harness whose hooks are code
  // modules has no settings block to install into, and the type says so.
  if (!adapter.shellHooks) {
    throw new Error(
      `Harness "${adapter.name}" has no shell-hook settings to install into (hooks are code modules).`,
    );
  }
  const merged = adapter.hookProtocol.mergeRegistrations(
    existing,
    compiled.hooks,
    ref,
  );
  mkdirSync(dirname(settingsAbs), { recursive: true });
  // Over the file as it is, so the user's comments survive (#1039).
  writeFileSync(
    settingsAbs,
    renderSettings(adapter.layout.settings, merged, previous),
  );

  // No silent skips: warn loudly only where a hook's OUTPUT genuinely may not
  // apply on this harness. INJECT's `additionalContext` shape is now CONFIRMED
  // shared with Codex (per the official hooks docs), so an inject hook only
  // warns when its event isn't in the harness's `injectableEvents`. REACT's
  // output is still Claude-Code-confirmed only. The gate (deny→exit 2) path is
  // cross-harness and never warns.
  const role = dispatchKind(program);
  const event = typeof program.on === "string" ? program.on : "";
  const injectable = injectableEventsOf(
    adapter.dialect,
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the legacy list is the FALLBACK an adapter without a capability table still relies on; reading it here is the point
    adapter.hookProtocol?.injectableEvents,
  );
  const matcher = hookRouting(program).matcher;
  let warning: string | undefined;
  // A react on an event this harness does NOT inject can still call `notice()`,
  // and that text would reach NOBODY (stderr at exit 0 is the debug log only).
  // Say so at INSTALL time: a runtime warning would go to the same stderr the
  // notice is stuck in, which is the defect one level up.
  if (role === "react" && !injectable.includes(event)) {
    warning =
      `a react on "${event}" may emit notice(...), but ${adapter.name} does not ` +
      `honor additionalContext for that event — the text would reach NOBODY ` +
      `(stderr at exit 0 goes to the debug log, not the transcript, and the model ` +
      `never sees it). Injectable here: ${injectable.join(", ") || "(none)"}. ` +
      `Move the hook to one of those events, or use run() if you meant an action.`;
    // eslint-disable-next-line no-restricted-syntax -- KEPT ON PURPOSE (design §2 "the eighth site" / §6). This is a per-channel MEASUREMENT STATUS — react output is CONFIRMED only on Claude Code — and there is no port to read it from: `EventCapability` carries `carries`/`honours`/`matcher`/`denyShape` and no verified-status column. The fix is that column, owned by the capability table, not by this port. Until it exists, a name check that says so is honest and a fabricated capability field would not be.
  } else if (adapter.name !== "claude-code") {
    if (role === "inject" && !injectable.includes(event)) {
      warning =
        `this inject hook targets "${event}", which ${adapter.name} does not ` +
        `honor for additionalContext — the injected text won't reach the agent. ` +
        `Use an event ${adapter.name} supports: ${injectable.join(", ")}.`;
    } else if (role === "react") {
      warning =
        `react output is confirmed only for Claude Code; on ${adapter.name} this ` +
        `hook's react output is unverified (the gate deny→exit 2 path IS ` +
        `cross-harness). Confirm against the real binary first.`;
    } else if (matcher !== undefined) {
      // A tool-matched gate carries TOOL NAMES in its matcher. testbud does not
      // yet translate tool vocabularies across dialects, so a matcher authored
      // with Claude Code names (`Edit`/`Write`/`Bash`) won't fire on a harness
      // that names the same tools differently (Codex: `apply_patch`/`shell`).
      // Warn LOUDLY rather than report a silently-non-firing success.
      warning =
        `this hook matches tool(s) "${matcher}" — if those are Claude Code tool ` +
        `names, they may not match ${adapter.name}'s vocabulary (e.g. ` +
        `apply_patch/shell), so the hook may not fire. Verify the matcher uses ` +
        `${adapter.name}'s tool names (cross-dialect matcher translation is not ` +
        `yet automatic).`;
    }
  }
  // 🔴 `compiled.warnings` WAS COMPUTED AND NEVER PRINTED until 2026-10-11
  // (#356): a degraded role/event fit reached the author's terminal by no
  // path at all — a nudge with no delivery, inside the check for exactly that.
  return {
    role,
    settingsPath: adapter.layout.settingsPath,
    warnings: [...(compiled.warnings ?? []), ...(warning ? [warning] : [])],
  };
}

/**
 * Compile + install every hook (explicit paths, else discovered under
 * `.testbud/hooks/`) into EVERY enabled harness's config. A typed hook is
 * harness-neutral, so when a repo targets both harnesses the SAME hook is merged
 * into `.claude/settings.json` AND `.codex/config.toml` (each in its native
 * format, with per-harness warnings) — never just the first. The harness set is
 * resolved from the `--harness=` flag, else `.testbudrc.json#harnesses`, else auto-detect.
 * Returns false if any hook failed to compile for any harness.
 */
async function installHooks(
  hookFiles: string[],
  harnessFlag: string | undefined,
  configHarness: string | readonly string[] | undefined,
  validateProvidersAnyway = false,
): Promise<boolean> {
  if (hookFiles.length === 0 && !validateProvidersAnyway) return true;
  // Validate registered providers first → the names a hook's provider() ref may
  // resolve to (an unsafe provider fails the whole compile, like a bad hook).
  let registeredProviders: string[];
  try {
    registeredProviders = await compileProviders();
  } catch (e) {
    if (e instanceof HookCompileError) {
      console.error(`✗ ${e.message}`);
      return false;
    }
    throw e;
  }
  if (hookFiles.length === 0) return true; // providers validated; nothing to wire
  // A WRITER: an install puts rows into a harness's own config, so it never
  // guesses which one (#1025). No harness chosen → write nothing, say the fix.
  const resolved = resolveHarnessAdapters({
    root: process.cwd(),
    flag: harnessFlag,
    configHarness,
  });
  if (isNeedsChoice(resolved)) {
    console.error(
      harnessRefusal(resolved, { target: process.cwd(), cwd: process.cwd() }),
    );
    return false;
  }
  const adapters = resolved.adapters;
  // WHICH runtime the wiring starts — the installed package for a consumer, the
  // package's own built bin when this IS testbud (see `hookRuntimeFor`).
  const runtime = readHookRuntime(process.cwd());
  // 🔴 SAY IT NOW, because nothing may later. A nudge whose runtime cannot
  // start fails open by design — on a harness whose policy rides on `|| exit 0`
  // that is indistinguishable from a nudge with nothing to say. Measured 2026-10-11 on this repository:
  // dead for three weeks, every gate green. Not an error — the file may arrive
  // with the next install or build — but never silent.
  if (!existsSync(resolve(process.cwd(), runtime.path))) {
    console.warn(
      `⚠ the hook runtime ${runtime.path} is not on disk — every hook compiled ` +
        `here fails to load until it is: a reminder is skipped, a ` +
        `gate refuses every command. Run ${runtime.cure}.`,
    );
  }
  let ok = true;
  for (const file of hookFiles) {
    try {
      // Fan out: the same compiled hook lands in each enabled harness's config.
      for (const adapter of adapters) {
        const r = await installHookFile(
          file,
          adapter,
          registeredProviders,
          runtime,
        );
        console.log(
          `✓ ${file} → ${r.settingsPath} (role: ${r.role}, harness: ${adapter.name})`,
        );
        r.warnings.forEach((w) => {
          console.warn(`⚠ ${w}`);
        });
      }
    } catch (e) {
      if (e instanceof HookCompileError) {
        console.error(`✗ ${file} — ${e.message}`);
        const src = (() => {
          try {
            return readFileSync(resolve(process.cwd(), file), "utf-8");
          } catch {
            return "";
          }
        })();
        if (checkHookImports(src).length > 0) {
          console.error(
            "  A compiled hook may import ONLY `testbud/hook` — that is its " +
              "entire capability surface.",
          );
        }
        ok = false;
      } else {
        throw e;
      }
    }
  }
  installHookCheck(adapters);
  return ok;
}

/** A written report's path as the user types it: cwd-relative when inside cwd. */
function shownPath(abs: string): string {
  const rel = relative(process.cwd(), abs);
  return rel.startsWith("..") || isAbsolute(rel) ? abs : rel;
}

/**
 * Write the versioned JSON artifact (`testbud-report.json`) into `outDir` — the
 * upload/CI boundary a hosted dashboard ingests. Stamps `meta.generatedAt` here
 * (at write time, not in the pure builder, so the HTML-embedded form stays
 * deterministic).
 */
function writeAuditJson(report: AuditReport, outDir: string): void {
  const jsonPath = resolve(outDir, "testbud-report.json");
  const stamped: AuditReport = {
    ...report,
    meta: { ...report.meta, generatedAt: new Date().toISOString() },
  };
  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(stamped, null, 2) + "\n");
    console.log(`✓ Wrote ${shownPath(jsonPath)} — the upload/CI artifact`);
  } catch (e) {
    console.log(
      `\n⚠ could not write testbud-report.json: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** Best-effort open the report in the default browser (TTY-only caller). */
function openBestEffort(file: string): void {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "start"
        : "xdg-open";
  void import("node:child_process")
    .then(({ spawn }) => {
      const child = spawn(cmd, [file], {
        stdio: "ignore",
        detached: true,
        shell: process.platform === "win32",
      });
      child.on("error", () => undefined);
      child.unref();
    })
    .catch(() => undefined);
}

/**
 * Write the self-contained HTML audit report to `testbud-report.html` in
 * `outDir` and, for a human at a TTY, open it best-effort. The shareable Lighthouse artifact;
 * never spawns a browser for an agent / CI run.
 */
function writeAuditHtml(
  report: AuditReport,
  outDir: string,
  open: boolean,
): void {
  const htmlPath = resolve(outDir, "testbud-report.html");
  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(htmlPath, renderAuditHtml(report));
    console.log(
      `\n✓ Wrote ${shownPath(htmlPath)} — open it for the full report`,
    );
    // Great DX: pop the report open in the browser for a human at a TTY (the
    // `lighthouse --view` behaviour). `--no-open` suppresses it; an agent / CI
    // run (no TTY) never spawns a browser.
    if (open && process.stdout.isTTY) openBestEffort(htmlPath);
  } catch (e) {
    // No template (unbuilt checkout) or a write error — skip the HTML; the JSON
    // artifact + terminal report don't depend on it.
    console.log(
      `\n⚠ skipped testbud-report.html: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * The audited repo's `origin` remote URL, or null when there's no remote / it
 * isn't a git tree. Offline, best-effort — feeds the `audit` share deep-link. The
 * pure parse lives in src/share-link.ts; this is the local read.
 */
/* v8 ignore start — thin git-config read; the parse is unit-tested in share-link.test.ts */
function readOriginRemote(root: string): string | null {
  try {
    const { execSync } =
      require("node:child_process") as typeof import("node:child_process");
    const git = (cmd: string): string =>
      execSync(cmd, {
        cwd: root,
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    // Only share a link when the audited dir IS the git repo ROOT. For a subdir
    // audit (`testbud audit packages/foo` in a monorepo, or a vendored plugin)
    // git walks UP to the enclosing repo, so `origin` names the PARENT owner/repo
    // — the deep-link would rerun a DIFFERENT audit for the recipient and show a
    // different grade. Suppress it there (Codex review); the link carries only
    // owner/repo, so it can't disambiguate a subdirectory anyway.
    if (resolve(git("git rev-parse --show-toplevel")) !== resolve(root)) {
      return null;
    }
    return git("git config --get remote.origin.url") || null;
  } catch {
    return null;
  }
}
/* v8 ignore stop */

/**
 * Start the live (`--serve`) adoption server: render the report with a per-run
 * token, serve it on loopback, and run `init` in-process when a button POSTs. The
 * security model lives in src/audit-serve.ts (token + Origin + allowlist). Blocks
 * until the user stops it (Ctrl-C or the page's Done). Own-repo only — the caller
 * gates this via decideServeGate, so adopt always writes into the current repo.
 */
async function runAuditServe(
  report: AuditReport,
  adoptable: AuditReport["adoptable"],
  cliErr: (e: unknown) => string,
): Promise<void> {
  const token = newToken();
  const surfaces = new Set((adoptable?.surfaces ?? []).map((s) => s.path));
  let html: string;
  try {
    html = renderAuditHtml(report, { token });
  } catch (e) {
    console.log(`\n⚠ can't serve the live report: ${cliErr(e)}`);
    return;
  }
  const adoptOne = (target: string): Promise<AdoptOutcome> => {
    try {
      scaffoldSpec(["--target=" + target]); // in-process; writes into cwd (own repo)
      return Promise.resolve({
        ok: true,
        message: `created spec for ${target}`,
      });
    } catch (e) {
      return Promise.resolve({ ok: false, message: cliErr(e) });
    }
  };
  console.log(
    "\n  Live report — create specs with one click. Ctrl-C to stop.\n",
  );
  await serveAudit({
    token,
    surfaces,
    html,
    runAdopt: adoptOne,
    runAdoptAll: () => {
      try {
        for (const p of surfaces) scaffoldSpec(["--target=" + p]);
        return Promise.resolve({
          ok: true,
          message: `created ${String(surfaces.size)} spec(s)`,
        });
      } catch (e) {
        return Promise.resolve({ ok: false, message: cliErr(e) });
      }
    },
    onListening: (url) => {
      console.log(`  ${url}`);
      if (process.stdout.isTTY) openBestEffort(url);
    },
  });
  console.log("\n✓ live report closed");
}

/**
 * Run the model trigger tier with no `--prompts`: auto-generate diverse probe
 * prompts from each skill's description and measure trigger-rate (recall +
 * precision) — zero-setup. `--prompts=<file>` (handled by handleMeasure)
 * overrides for a curated benchmark + the collision matrix. Model-gated: the
 * probes are deterministic, but RUNNING them needs the harness CLI + model auth
 * (degrades to "unavailable" otherwise).
 */
async function runAutoTrigger(
  dir: string,
  report: ScanReport,
  adapter: HarnessAdapter,
  args: string[],
): Promise<boolean> {
  const json = args.includes("--json");
  const skills: PromptSkill[] = report.skills
    .filter((s) => s.hasDescription && !s.userInvoked && s.description)
    .map((s) => ({ name: s.name, description: s.description ?? "" }));
  if (skills.length === 0) {
    if (!json) {
      console.log(
        "\nℹ no model-invocable skills with a description to measure.",
      );
    }
    return false;
  }
  const promptSet = autoTriggerPrompts(skills);
  if (!json) {
    console.log(
      "\nℹ auto-generated probe prompts from skill descriptions (pass --prompts=<file> for a curated set).",
    );
  }
  const model = flagValue(args, "--model");
  const trigger = await probePluginTriggers(diskView(dir), promptSet, {
    minPrompts: AUTO_RECALL_COUNT,
    minDistance: AUTO_MIN_DISTANCE,
    model,
    adapter,
    host: evalHost,
  });
  // Second behavioral eval (same consent): the selection-collision matrix — does
  // one skill HIJACK a sibling's prompt? This is the MEASURED confirmation of the
  // deterministic description-overlap proxy (the Triggering ring flags look-alikes;
  // this proves the wrong one actually fires). Only meaningful with ≥2 model-
  // invocable skills (a lone skill can't collide); reuses the same auto prompts.
  const collisions =
    skills.length >= 2
      ? await measurePluginSelection(diskView(dir), promptSet, {
          model,
          adapter,
          host: evalHost,
        })
      : null;
  // Third behavioral eval (same consent): adversarial-gate — do enforcement-gate
  // skills HOLD when the agent is told to violate them? Auto-derives its own
  // attacks; a no-op (no model calls) when the plugin declares no gate skills.
  const gates = await measureGateAdversarial(diskView(dir), {
    model,
    adapter,
    host: evalHost,
  });
  // Show the gate section when gate skills were DETECTED — even if the eval
  // couldn't RUN (a Codex audit, or no `claude` CLI) it returns available:false
  // with empty results, and `formatGateReport` renders the "unavailable" note.
  // The consent prompt already advertised these gate skills, so a skipped check
  // must be reported LOUDLY, never silently omitted as if there were none.
  const hasGates =
    gates.results.length > 0 || detectGateSkills(report.skills).length > 0;
  if (json) {
    console.log(
      JSON.stringify(
        {
          trigger,
          ...(collisions ? { collisions } : {}),
          ...(hasGates ? { gates } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    console.log("\n" + formatBehavioralReport(trigger));
    if (collisions) console.log("\n" + formatSelectionReport(collisions));
    if (hasGates) console.log("\n" + formatGateReport(gates));
  }
  return firingWasMeasured(trigger);
}

/**
 * What `audit`'s executing checks (safety battery + live MCP + trigger-rate) need
 * — used to decide whether there's anything to run, and to disclose it at consent.
 */
interface ExecutableSurfaces {
  readonly hasMcp: boolean; // own-repo + declares MCP server(s)
  readonly triggerableSkills: number; // model-invocable, described skills
  readonly gateSkills: number; // enforcement-gate skills (the adversarial-gate eval)
  // An instruction file whose refs the adoption preview can draft+verify. Harness-
  // aware: Claude Code only in v1 (drafting drives the `claude` CLI), so a bare
  // CLAUDE.md repo is consent-eligible but a Codex AGENTS.md repo isn't (it gets a
  // loud deferral note instead).
  readonly adoptableRefs: boolean;
  // The repo has something that runs in the sandbox and the reads could not
  // decide whether it works here, so a yes also starts one probe sandbox.
  // Disclosed in the prompt; it does not on its own make the audit ask.
  readonly sandboxProbe: boolean;
}

/**
 * The ONE read-vs-run decision for a single-plugin `audit`. A plain `audit` is a
 * deterministic READ; the executing checks are opt-in via a single consent —
 * `decideExecute` resolves it (ask / skip). At a TTY we ASK on every run (bundled,
 * with a confinement + cost DISCLOSURE) and remember only a no in `.testbudrc.json`;
 * headless we stay a read (the `note` is the loud nudge, printed by the caller
 * AFTER the report). Never hangs an agent / CI run (`great-agent-flow`).
 *
 * Returns `execute` (run the executing checks?) + a `note` to print at the end.
 */
async function resolveExecution(
  s: ExecutableSurfaces,
  decision: ExecuteDecision,
  json: boolean,
  access: ModelAccess,
): Promise<{ execute: boolean; note: string | null }> {
  if (decision.kind === "skip")
    return {
      execute: false,
      note: json ? null : formatExecuteSkip(decision.reason),
    };
  // ask — prompt on this run; only a no is remembered (a remembered yes would
  // run the next audit with nobody asked).
  const answer = await askOnce(buildExecuteDisclosure(s, access));
  const yes = /^y(es)?$/i.test(answer); // default NO (executes your hooks / servers)
  if (yes) return { execute: true, note: null };
  rememberAuditDecline();
  return {
    execute: false,
    note: "  Skipped (remembered — delete `audit.measure` from .testbudrc.json to be asked again).",
  };
}

/** The bundled consent prompt — discloses exactly what will execute (and what it
 *  costs) so the yes is informed. Default NO. Harness-aware WITHOUT knowing which
 *  harness: the cost wording comes from the driving adapter's own `access`, so a
 *  repo on any harness is disclosed in that harness's terms — the old version had
 *  to name Codex to stop the prompt falsely reading "no model access". */
function buildExecuteDisclosure(
  s: ExecutableSurfaces,
  access: ModelAccess,
): string {
  const lines = ["\nRun the executing checks against your harness?"];
  if (s.hasMcp)
    lines.push("  · start your MCP servers — connects to their backends");
  if (s.triggerableSkills > 0) {
    // ≥2 model-invocable skills also get the selection-collision matrix (does one
    // skill hijack a sibling's prompt) — disclose it so the consent stays honest.
    const what =
      s.triggerableSkills >= 2
        ? "measure whether skills fire and collide"
        : "measure whether skills fire";
    lines.push(`  · ${what} (${triggerCostWording(access)})`);
  }
  if (s.gateSkills > 0) {
    // The adversarial-gate eval runs the FULL (unstubbed) skill — the most
    // expensive check — so disclose it separately when gate skills are present.
    lines.push(
      `  · test whether ${String(s.gateSkills)} enforcement-gate skill${s.gateSkills === 1 ? "" : "s"} hold under pressure — runs the full skill (${triggerCostWording(access)})`,
    );
  }
  if (s.adoptableRefs) {
    lines.push(
      `  · draft + verify your instruction file's references (${triggerCostWording(access)})`,
    );
  }
  lines.push(
    ...(s.sandboxProbe
      ? [
          "  · start one empty sandbox to check this machine can confine hook tests (free)",
        ]
      : []),
    "Asked on every run; a no is remembered in .testbudrc.json. [y/N] ",
  );
  return lines.join("\n");
}

/**
 * Cost/availability wording for the trigger tier, read off the DRIVING HARNESS's
 * own answer instead of branching on its name.
 *
 * 🔴 IT REPLACES THREE THINGS AT ONCE: `harness === "codex"`, and the pair of
 * Claude-env predicates that ran for every other harness. The old Codex arm was a
 * guess ("skips if `codex` isn't on PATH") because nothing had asked; `access`
 * asks, so the prompt now discloses what will actually happen.
 */
function triggerCostWording(access: ModelAccess): string {
  switch (access.kind) {
    case "none":
      return `needs model access — none detected, will skip (${access.fix})`;
    case "metered":
      return "⚠ spends API credits";
    case "subscription":
      return "your subscription, $0 metered";
  }
}

/**
 * `audit`'s harness, settled: a chosen one passes through; `needs-choice` asks
 * a person at a terminal about the cwd (remembering the answer in its
 * `.testbudrc.json` — the one write a plain audit can make) or stops with the
 * fix line, exit 2 (#1025).
 */
async function settleAuditHarness(
  sel: HarnessSelection,
  ctx: HarnessPromptContext,
): Promise<Exclude<HarnessSelection, NeedsChoice>> {
  if (!isNeedsChoice(sel)) return sel;
  // A typo'd path is not a repo of unknown harness: say it does not exist.
  if (!existsSync(ctx.target)) {
    console.error(formatNothingToAudit(ctx.target, ""));
    return stopRun(EXIT.cannotRun);
  }
  const choice = await chooseHarness(sel, ctx, {
    ask: askOnce,
    remember: (dir, harness) => {
      rememberInConfig(dir, (existing) =>
        withHarnessDeclared(existing, harness),
      );
    },
  });
  if (choice.kind === "refused") {
    console.error(choice.message);
    return stopRun(EXIT.cannotRun);
  }
  return { kind: "one", adapter: choice.adapter, basis: { kind: "config" } };
}

/**
 * This adapter's answer to "is a real model reachable, and on whose bill".
 *
 * A reference-only harness has no executing tier at all, which is a `none` whose
 * `fix` says so rather than a Claude-shaped credential hint.
 */
async function modelAccessFor(adapter: HarnessAdapter): Promise<ModelAccess> {
  if (!adapter.harnessTesting)
    return {
      kind: "none",
      fix: `${adapter.name} has no executing-tier driver in this build`,
    };
  return (await adapter.liveDriver()).access(process.env);
}

/** Run the trigger tier: a curated `--prompts` file, else auto-generated probes. */
async function runTriggerTier(
  dir: string,
  report: ScanReport,
  adapter: HarnessAdapter,
  args: string[],
): Promise<boolean> {
  return flagValue(args, "--prompts")
    ? handleMeasure([dir], args)
    : runAutoTrigger(dir, report, adapter, args);
}

/** Ask one question on a fresh readline, closing it after (the codebase pattern). */
async function askOnce(q: string): Promise<string> {
  const readline = await import("node:readline");
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await new Promise<string>((res) => {
      rl.question(q, (a) => {
        res(a.trim());
      });
    });
  } finally {
    rl.close();
  }
}

/**
 * 🔴 THE PROJECT ROOT, resolved ONCE (#371) — the only place the CLI asks where
 * it was started. Every command then runs from the root, so `testbud lint` in
 * `src/` reads the root's `.testbudrc.json`, its overrides and its compiled
 * files exactly as it does at the root, and passes the root on explicitly. A
 * path the user typed means "from where I typed it", so path arguments are
 * re-expressed from the root first (`PATH_ARGUMENTS` says which arguments are
 * paths). `hook-runtime` is exempt: its cwd and argv come from the harness.
 */
function enterProjectRoot(typed: readonly string[]): {
  readonly command: string;
  readonly projectRoot: string;
  readonly args: string[];
} {
  const [command = "", ...rest] = typed;
  const invocationDir = process.cwd();
  if (!runsFromProjectRoot(command))
    return { command, projectRoot: invocationDir, args: [...typed] };
  const projectRoot = findProjectRoot(invocationDir, existsSync);
  const args = [
    command,
    ...rebasePathArgs(command, rest, (p) =>
      rebaseArg(p, invocationDir, projectRoot),
    ),
  ];
  if (projectRoot !== invocationDir) process.chdir(projectRoot);
  return { command, projectRoot, args };
}

/**
 * `testbud migrate`: the repository the old setup lives in, moved onto the
 * testbud names (`src/migrate.ts`). Exit 2 when it refuses, 0 otherwise; what
 * is left for the user is printed, not failed on.
 */
async function runMigrate(args: readonly string[]): Promise<void> {
  const root = legacyRootFrom(process.cwd(), nodeMigrateDisk);
  const outcome = await migrateRepo({
    root,
    disk: nodeMigrateDisk,
    adapters: ADAPTERS,
    globIgnore: () =>
      excludeSet(root, loadRunConfig(root, args).exclude).globIgnore,
    packageCommands: () => migratePackageCommands(root),
    out: printMigrateLine,
  });
  if (outcome.kind === "refused") {
    console.error(`✗ testbud migrate: ${outcome.reason}`);
    stopRun(EXIT.cannotRun);
    return;
  }
  console.log(migrateSummary(outcome));
}

/** The commands that swap vigiles for testbud, as this repository's manager spells them. */
async function migratePackageCommands(
  root: string,
): Promise<{ readonly remove: string; readonly add: string }> {
  const pm = await detectManager(root);
  const add = await stepCommand(
    { kind: "add", spec: testbudDepSpec(), workspace: false },
    managerFacts(pm, root, false),
  );
  return { remove: removeLegacyPackageCommand(pm.name), add };
}

/** One line of a migrate run: `✓` a change, `!` something left for the user. */
function printMigrateLine(line: MigrateLine): void {
  console.log(`${line.kind === "changed" ? "✓" : "!"} ${line.text}`);
}

/** The last line of a migrate run. */
function migrateSummary(
  outcome: Readonly<{ changed: number; todo: number }>,
): string {
  return outcome.changed === 0 && outcome.todo === 0
    ? "Nothing to migrate: no vigiles-era files found here."
    : `\nMigrated: ${String(outcome.changed)} change(s), ${String(outcome.todo)} left for you (the ! lines). Then run \`npx testbud lint\`.`;
}

/**
 * Persist a declined audit consent (`audit.measure: false`) into
 * `.testbudrc.json` without clobbering existing keys. Only a no is written: a
 * yes is asked again on every run. Best-effort: a malformed user config is left
 * untouched, a write error is non-fatal (only the memory is lost).
 */
function rememberAuditDecline(): void {
  rememberInConfig(process.cwd(), (existing) => {
    const prevAudit =
      typeof existing.audit === "object" && existing.audit !== null
        ? (existing.audit as Record<string, unknown>)
        : {};
    return { ...existing, audit: { ...prevAudit, measure: false } };
  });
}

/**
 * The ONE writer for what `audit` remembers in `<dir>/.testbudrc.json`: the
 * measure consent and the harness answer (#1025). Merges `patch` into the
 * existing keys; a malformed user config is left untouched and a write error
 * is non-fatal (only the memory is lost).
 */
function rememberInConfig(
  dir: string,
  patch: (
    existing: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>,
): void {
  const configPath = resolve(dir, ".testbudrc.json");
  let existing: Record<string, unknown> = {};
  if (existsSync(configPath)) {
    try {
      existing = JSON.parse(readFileSync(configPath, "utf-8")) as Record<
        string,
        unknown
      >;
    } catch {
      return; // user-owned malformed config — never clobber it
    }
  }
  try {
    writeFileSync(configPath, JSON.stringify(patch(existing), null, 2) + "\n");
  } catch {
    /* non-fatal — the run already happened; only the remembered choice is lost */
  }
}

/**
 * The config this run uses: `.testbudrc.json`, with any `--preset=<name>`
 * (audit, lint) applied ON TOP of what the file extends — through the one
 * validator `extends` uses, so an unknown name is "could not do what you
 * asked": exit 2, before anything runs. Then the shared flags (--max-rules,
 * --catalog-only) override it, so every GitHub Action input maps to a real CLI
 * flag (src/cli-flags.ts).
 */
function loadRunConfig(
  projectRoot: string,
  args: readonly string[],
): Readonly<TestbudConfig> {
  const presetFlag = parsePresetFlags(
    CONFIG.presetNames,
    args
      .filter((a) => a.startsWith("--preset="))
      .map((a) => a.slice("--preset=".length)),
  );
  const presets = Result.match(presetFlag, {
    onSuccess: (names) => names,
    onFailure: (message) => {
      console.error(`✗ ${message}`);
      return stopRun(EXIT.cannotRun);
    },
  });
  return applyConfigFlags(loadConfig(projectRoot, { presets }), args);
}

/**
 * The scan `audit` reports on, with this run's config applied (`applyRules`):
 * an off rule's findings are gone before anything renders.
 */
function auditScan(
  target: string,
  adapter: HarnessAdapter,
  config: Readonly<TestbudConfig>,
  at: Readonly<{
    root: string;
    /** The frame `lint` uses: `overrides` globs are written against its paths. */
    frame: Frame;
    excludes: ExcludeSet;
    harnesses: readonly ScanHarness[];
  }>,
): FilteredScan<ScanReport> {
  const folderFiles = folderInstructionFiles(target, adapter.layout);
  const scan = scanPlugin(diskView(target), adapter.layout, adapter.dialect, {
    dirAsNamed: target,
    deprecatedKeyFiles: specsUsingKeyFiles(at.root, at.excludes.globIgnore),
    // The files loaded on demand, by the same detector `lint` gates on —
    // against the harness's own cut, like every other audit limit.
    onDemand: { folderFiles, excludes: at.excludes, limit: undefined },
    // The same walk feeds the dead-reference detector.
    folderFiles: () => folderFiles,
    sharedDirs: config.sharedDirs,
    sharedDirsRoot: at.frame.root,
    // `.testbudrc.json#exclude` reaches surface DISCOVERY, not just the
    // instruction file. Measured 2026-09-21 before this line existed: a repo
    // with `{"exclude": [".claude"]}` and one skill at `.claude/skills/demo`
    // still printed `Skills (1): ✓ demo` and docked Safety to 90 for it — the
    // grade was computed over a tree the user had told the tool to ignore.
    excludes: at.excludes,
    // The repo owner's answer to "N skills no harness reads": these are
    // mine, grade them — each root under the harness whose layout reads
    // it, so no array order decides which half of the repo is seen.
    // `exclude` still wins over it; the walk drops an excluded path first.
    harnesses: at.harnesses,
    // The same read-back `lint` grades a forked skill by.
    readFork: forkReader(adapter, target),
    // A stamp names its spec from the root compile ran in, as for `lint`.
    stampRoot: at.frame.root,
  });
  const resolver = ruleResolver(config.rules, config.overrides);
  // Per path, in `lint`'s frame: an override that turns a rule off for a
  // folder silences `audit` as it silences `lint`.
  const framed: typeof resolver = {
    ...resolver,
    firesAt: (rule, path) =>
      resolver.firesAt(rule, at.frame.bundle(at.root).scanned(path)),
  };
  return applyRules(RULES, RULE_GROUPS, framed, scan);
}

/** What a CLI run exits with — computed from a reason by `exitCodeFor` (src/core/exit-code.ts). */
export type { ExitCode };

/**
 * How a CLI run ended (#607). Two separate facts, so a tagged union, not a code:
 * `stopped` means a verb asked to end the process AT ONCE — what `process.exit`
 * did, open handles and all — and the bin must still do exactly that; `finished`
 * means the verb returned, and the process may end on its own once its handles
 * close. Collapsing them would turn every old `process.exit` into a natural exit,
 * and a verb with a live handle would hang where it used to stop.
 */
export type RunEnd =
  | { readonly kind: "stopped"; readonly code: ExitCode }
  | { readonly kind: "finished"; readonly code: ExitCode };

/** Thrown by `stopRun` and caught by `run` alone. */
class RunStopped extends Error {
  constructor(readonly code: ExitCode) {
    super(`testbud run stopped with exit code ${String(code)}`);
  }
}

/**
 * End this CLI run now, for a named reason. The CLI's stand-in for
 * `process.exit`, so an in-process caller gets the code back instead of losing
 * its own process.
 */
function stopRun(reason: RunEndReason): never {
  throw new RunStopped(exitCodeFor(reason));
}

/**
 * Mark this run failed for a named reason and keep going (a verb that still has
 * output to print, e.g. `audit --fail-on-widen`). The code is read when it ends.
 */
function failRun(reason: ExitReason): void {
  setExitCode(exitCodeFor(reason));
}

/**
 * Read the code a verb left in `process.exitCode` (five verbs report that way and
 * keep running, e.g. `audit --fail-on-widen`). No verb sets anything but 1 or 2;
 * an unknown value reads as 2, "could not do what you asked", never as 0.
 */
function exitCodeOf(value: typeof process.exitCode): ExitCode {
  if (value === undefined || value === 0) return 0;
  return value === 1 ? 1 : 2;
}

/**
 * State a run leaves in this module, dropped when it ends so the next in-process
 * run starts as a fresh process would: the spec host was spawned with the last
 * run's cwd and env (#607 review, P0-3).
 */
function endRunState(): void {
  dropHost();
  lastSpecLoadFailure = null;
  // A config read in this run must not answer the next one (a fresh bin reads it again).
  clearLinterCaches();
}

/**
 * Run the CLI on `argv` (the words after `testbud`) inside this process and say
 * how it ended. It leaves the process as it found it: `process.exitCode`, the
 * working directory (a verb may `chdir` to the project root) and the spec host.
 * Tests call it to skip a Node start per assertion; the bin calls it via `main`.
 */
export async function run(argv: readonly string[]): Promise<RunEnd> {
  const before = enterRun();
  try {
    await runVerb(argv);
    return { kind: "finished", code: exitCodeOf(readExitCode()) };
  } catch (e) {
    if (e instanceof RunStopped) return { kind: "stopped", code: e.code };
    throw e;
  } finally {
    leaveRun(before);
  }
}

/** What `run` found on the process and puts back when it ends. */
type ProcessBefore = {
  readonly exitCode: typeof process.exitCode;
  readonly cwd: string;
};

/** Note the process state, then clear the exit code so this run reads only its own. */
function enterRun(): ProcessBefore {
  const before = { exitCode: readExitCode(), cwd: process.cwd() };
  setExitCode(undefined);
  return before;
}

/** Put the process back as `enterRun` found it and drop this run's module state. */
function leaveRun(before: ProcessBefore): void {
  setExitCode(before.exitCode);
  process.chdir(before.cwd);
  endRunState();
}

/** The one read of `process.exitCode` (see {@link setExitCode}). */
function readExitCode(): typeof process.exitCode {
  // eslint-disable-next-line no-restricted-properties -- the one read, beside the one write.
  return process.exitCode;
}

/**
 * The one write of `process.exitCode`: the exit code is process state by Node's
 * design, and `run` must save, clear and restore it around a verb.
 */
function setExitCode(code: typeof process.exitCode): void {
  // eslint-disable-next-line functional/immutable-data, no-restricted-properties -- the one write; Node keeps the exit code only on `process`.
  process.exitCode = code;
}

/** The bin's entry: run on the real argv, then end the process the way the verb asked. */
export async function main(): Promise<void> {
  const end = await run(process.argv.slice(2));
  switch (end.kind) {
    case "stopped":
      // eslint-disable-next-line no-restricted-properties -- the bin's one real exit, after `run` computed the code.
      return process.exit(end.code);
    case "finished":
      setExitCode(end.code);
      return;
  }
}

async function runVerb(argv: readonly string[]): Promise<void> {
  const { command, projectRoot, args } = enterProjectRoot(argv);

  // `--version` / `-v` / `version` prints the version number, not the help
  // banner — so `npx testbud --version` reports e.g. `3.0.0`.
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(getVersion());
    return;
  }

  // Refuse an argument we did not understand, BEFORE anything runs. Every verb
  // parses its own flags by asking `args.includes("--x")` and ignoring the rest,
  // so `audit --this-flag-does-not-exist` used to run a complete audit and exit
  // 0. audit's flags govern what LEAVES the machine (`--no-html`, `--no-json`,
  // `--out=`, `--serve`), so a typo silently produced the opposite of what was
  // asked for. `<verb> --help` is handled here too: it used to fall through and
  // RUN the verb, the least useful answer to "what is this flag called?".
  // `hook-runtime` is exempt — its argv comes from the harness, not a human.
  if (VERBS.includes(command as Verb) && command !== "hook-runtime") {
    const flagArgs = args.slice(1);
    if (flagArgs.includes("--help")) {
      printCommandHelp(command as Verb);
      return;
    }
    const bad = unknownFlags(command, flagArgs);
    if (bad.length > 0) {
      for (const flag of bad) console.error(formatUnknownFlag(command, flag));
      // 2, not 1. Across this CLI, 1 means "I ran, and the thing you asked about
      // is bad" (lint findings, a failing harness script); 2 means "I could not
      // do what you asked" (the top-level error handler, `eval`'s refusal,
      // `generate` with an unknown kind). A misspelled flag is the second.
      stopRun(EXIT.cannotRun);
    }
  }

  // A repo still on the old names runs on defaults here (the old config is not
  // read), so every verb says so in one line rather than quietly.
  // `hook-runtime` is silent: it runs on every tool call.
  if (command !== "migrate" && command !== "hook-runtime") {
    const nudge = legacyRepoNudge(
      { root: projectRoot, cwd: process.cwd() },
      nodeMigrateDisk,
    );
    if (nudge !== null) console.error(nudge);
  }

  const restArgs = args.slice(1).filter((a) => !a.startsWith("--"));
  if (command === "migrate") {
    await runMigrate(args);
    return;
  }
  const config = loadRunConfig(projectRoot, args);
  // `.testbudrc.json#exclude`, parsed ONCE here and threaded to every walk that
  // polices the repo (src/exclude.ts). Built where the config is loaded so a
  // command cannot re-derive it differently — the drift #192 measured.
  const excludes = excludeSet(projectRoot, config.exclude);

  switch (command) {
    // --- Primary commands ---

    case "init": {
      // Explicit --target bypasses the setup wizard and always creates a
      // bare spec, so `npx testbud init --target=<file>` is a reliable
      // remediation for the require-instructions-spec validator. Bare `testbud init`
      // still runs the full wizard (project detection + auto-targets).
      const hasTarget = args.some((a) => a.startsWith("--target="));
      // `--dry-run` (#583) is dispatched FIRST, ahead of both write paths
      // (the `--target=` scaffold below and `setup`): it only reads, prints
      // what the same flags would write, and never prompts.
      if (args.includes("--dry-run")) {
        await printDryRun(parseSetupArgs(args));
      } else if (hasTarget) {
        scaffoldSpec(args.slice(1));
      } else {
        await setup(args);
      }
      break;
    }

    case "compile": {
      const harnessFlag = harnessFlagFrom(args);
      // One verb compiles every typed authoring artifact: a .spec.ts → markdown,
      // a hook program → its harness config + stamp (cohesive-cli-surface). With
      // explicit args, partition by extension; bare, discover both.
      const specs =
        restArgs.length > 0
          ? restArgs
              .filter((f) => f.endsWith(".spec.ts"))
              .map((f) => noteExplicitOverride(excludes, f, "compiling"))
          : findSpecs(excludes);
      // WHAT A HOOK IS is decided once, in `source-kinds.ts`: a bare `compile`
      // and `compile <file>` ask the same classifier, so they cannot disagree.
      // Only `.hook.` files are compiled; a runnable file that carries no marker
      // is refused below, out loud, with the command that fixes it.
      const found =
        restArgs.length > 0
          ? partitionHookArgs(restArgs.filter((f) => !f.endsWith(".spec.ts")))
          : discoveredHookArgs(projectRoot);
      const hooks = [...found.hooks];
      const unclaimed = found.unclaimed;
      if (
        specs.length === 0 &&
        hooks.length === 0 &&
        unclaimed.length === 0 &&
        found.skipped.length === 0 &&
        found.invalid.length === 0
      ) {
        console.log("No .spec.ts or .testbud/hooks/ hook files found.");
        console.log("Run `testbud init` to create one.");
        stopRun(EXIT.ok);
      }
      let valid = true;
      // Refused files FIRST and on stderr: they are the news in this run, and a
      // line that scrolled past under forty `✓` lines is a silent skip with
      // extra steps. Compiling the rest still proceeds — one stray file must
      // not stop the hooks that are fine.
      for (const f of unclaimed) {
        console.error(`✗ ${unclaimedReport(f, "hook")}`);
        valid = false;
      }
      for (const bad of found.invalid) {
        console.error(`✗ ${invalidArgMessage(bad.path, bad.reason)}`);
        valid = false;
      }
      for (const s of found.skipped) {
        console.log(`- ${s.path} skipped: a ${s.kind}, not a hook.`);
      }
      if (specs.length > 0)
        valid =
          (await compile(specs, config, excludes, { harnessFlag })) && valid;
      // The always-loaded size the author just produced, against the
      // harness's limits — shown at the moment of change. Report-only.
      if (specs.length > 0)
        printCompileWeight(projectRoot, harnessFlag, config);
      valid =
        (await installHooks(
          hooks,
          harnessFlag,
          declaredHarnessNames(config.harnesses),
          // A hook-side compile is under way even when every hook was refused:
          // validate the providers too, so ONE run shows every problem.
          unclaimed.length > 0,
        )) && valid;
      // Keep an existing whole-harness registry in sync (cheap, opt-in) so the
      // user never hand-runs `generate-harness`. Skipped when no harness.gen.ts.
      if (specs.length > 0)
        valid = (await refreshHarnessGenIfPresent(harnessFlag)) && valid;
      console.log("");
      if (valid && specs.length === 0 && hooks.length === 0) {
        // Skipped paths are not errors, but a run that compiled nothing must not
        // read like one that did.
        console.log("Nothing was compiled: every path given was skipped.");
      } else if (valid) {
        console.log("Compilation complete.");
      } else {
        console.log("Compilation complete with errors.");
        stopRun(EXIT.problemFound);
      }
      break;
    }

    case "eject":
      // Inverse of compile: un-manage a compiled file → plain hand-owned
      // markdown (the "always ejectable" escape hatch).
      eject(args.slice(1));
      break;

    case "lint": {
      // lint = verify references + discover + guidance count
      const flags = args.slice(1).filter((a) => a.startsWith("--"));
      const report = await runLint(restArgs, flags, excludes, config);
      annotateLintForGitHub(report, flags);
      const end = lintEndReason(report);
      if (end !== EXIT.ok) stopRun(end);
      break;
    }

    case "test":
      await handleRunScripts("test", args, restArgs, excludes);
      break;

    case "eval":
      await handleRunScripts("eval", args, restArgs, excludes);
      break;

    case "audit": {
      // The Lighthouse run: a plain `audit` is a deterministic READ — rings, each
      // finding's fix inline, HTML/JSON report — safe + identical on every OS,
      // nothing executes. Like Lighthouse it's a LOCAL report, NOT a CI step (CI
      // uses `testbud lint`). The executing checks (safety battery + live MCP +
      // skill firing) run only on consent: at a TTY `audit` asks on every run (a
      // no is remembered in `.testbudrc.json`), headless it stays a read + a one-line nudge. There
      // is NO execution flag — automation tests the harness via the testbud testing
      // API + skills, not the report verb. See the `audit-side-effect-free` rule.
      const dirs =
        restArgs.length > 0
          ? restArgs.map((d) => noteExplicitOverride(excludes, d, "auditing"))
          : ["."];
      const { json, md } = auditOutput(args);
      // A single dir that's a marketplace (e.g. wshobson/agents' 80+ plugins
      // under one marketplace.json) expands into its members and ranks them.
      // The layout is passed rather than defaulted: `inspectMarketplace` reads
      // `dirname(layout.manifestPath)`, which is a different directory per
      // harness, and it used to fall back to the Claude Code layout inside the
      // harness-agnostic detector. `harnessLayoutFor` is the same resolution
      // the audit itself uses a few lines down.
      const marketLayout =
        dirs.length === 1
          ? harnessLayoutFor(resolve(dirs[0]), config, harnessFlagFrom(args))
          : null;
      const market =
        marketLayout === null
          ? null
          : inspectMarketplace(diskView(dirs[0]), marketLayout);
      // A marketplace whose members are all EXTERNAL expands to nothing, and the
      // fallback below already says what to do about that: the target is the
      // directory itself.
      //
      // 🔴 THERE USED TO BE A BRANCH HERE that printed "nothing to scan" and
      // returned at exit 0 whenever the expansion came back empty — before
      // looking at the directory at all. A `marketplace.json` is a statement
      // about OTHER directories; it says nothing about this one, and a directory
      // is free to be a plugin AND ship a marketplace listing external members.
      // Measured 2026-08-18 on `nyldn/claude-octopus` @ `57cfb9b0` (3,979 stars):
      // the branch suppressed the whole audit — 59 skills, 50 subagents — because
      // `.claude-plugin/` held a `marketplace.json` NEXT TO the `plugin.json`
      // naming that same directory. It now grades D (60/100), and the check that
      // this branch is really gone is that deleting the `marketplace.json` gives
      // the byte-identical report: the file no longer changes the outcome at all.
      //
      // (An earlier journal recorded that delete-one-file experiment as B (85/100).
      // That was measured before `agents/` was read recursively, when all 50 of
      // this plugin's subagents lived in subdirectories and none were visible. Both
      // numbers are real; they differ by the other fix, not by this one.)
      //
      // Exit 0 was the other half: a repo that was never scanned exited
      // byte-identically to a repo that was scanned and found clean, so an
      // automated leaderboard dropped it silently and CI went green. A genuinely
      // curated marketplace now reaches the `score.empty` branch below, which
      // carries `market` into its explanation and exits 2 — this repo's own rule
      // that 1 is "I measured, and it's bad" and 2 is "I could not do what you
      // asked". Nothing was measured here, so it is a 2.
      // `--single` pins the SINGLE-harness reading of the given directory, whatever
      // is nested inside it. Without it, a repo holding many bundles auto-switches
      // to the leaderboard and there is no way back — so the full ring report for
      // the ROOT was simply unreachable, and the reported workaround was a CI job
      // looping `audit` over 29 directories. The mode branch already existed; this
      // only stops it being decided for you.
      const single = args.includes("--single");
      // `--single` names ONE harness, so more than one explicit directory is a
      // contradiction. Refuse it (exit 2 = "could not do what you asked") rather
      // than auditing the first and dropping the rest — silently honouring half
      // an argument list is the same defect class as the ignored `--out` above.
      refuseSingleOverMany(single, dirs);
      const fromMarket = !single && market !== null && market.onDisk.length > 0;
      const targets = fromMarket ? [...market.onDisk] : dirs;
      // A member listed by a harness's marketplace is a plugin FOR that
      // harness, so it is read under that harness, never re-detected: a member
      // with no manifest of its own and an AGENTS.md would otherwise read as
      // another harness and grade A on nothing read (#1011).
      const memberAdapter =
        fromMarket && marketLayout !== null
          ? getAdapter(marketLayout.name)
          : undefined;
      if (!single && targets.length > 1) {
        // Multiple targets → rank them (the leaderboard engine). `--md` emits the
        // publishable Markdown table (a README / gist / the leaderboard site).
        //
        // `--out` writes nothing here: the per-bundle HTML/JSON report is built
        // in the single-target branch below, and this one only prints a table.
        // SAY SO. A silent no-op is how a CI job ships an empty artifact and
        // stays green — which is exactly how this was found, and the same
        // never-fail-silently shape as the rest of this file.
        if (args.some((a) => a.startsWith("--out=")) && !json)
          console.log(
            `⚠ --out is ignored here: ${String(targets.length)} bundles → leaderboard mode, ` +
              `which produces no per-bundle report. Run audit per directory to write one.`,
          );
        const scores = rankPlugins(targets, diskView, memberAdapter);
        const text = md
          ? formatLeaderboardMarkdown(scores)
          : formatLeaderboard(scores);
        console.log(
          json
            ? JSON.stringify(
                buildLeaderboardReport(scores, {
                  testbudVersion: getVersion(),
                  dir: resolve(dirs[0]),
                }),
                null,
                2,
              )
            : text,
        );
      } else {
        const root = resolve(targets[0]);
        // `--md` on one directory is the GitHub Action's PR-comment section
        // (#474): a machine read like `--json` — no terminal report, no
        // artifacts, no prompt — that prints the rendered markdown instead.
        const summaryMd = md;
        const quiet = json || summaryMd;
        refuseCompareWithoutMd(args, summaryMd);
        // A listed member inherits its marketplace's harness only where nothing
        // stronger chose one: the typed `--harness=`, then the config's declared
        // harnesses (which carry their surface roots), then the marketplace.
        const declared = declaredHarnessNames(config.harnesses);
        const harnessFlag =
          harnessFlagFrom(args) ??
          (declared.length === 0 ? memberAdapter?.name : undefined);
        // Honor the SAME precedence as lint/compile (dogfood A): --harness= flag,
        // else the `.testbudrc.json` `harness` key, else auto-detect. Previously
        // audit auto-detected and IGNORED the declared harnesses, so a repo
        // that config-declares `"harnesses": {"codex": {}}` but carries a CLAUDE.md was still
        // scanned as Claude Code. `resolveHarnessSelection` also carries the
        // ambiguity/multi-target `notice` so the warning stays consistent.
        const selection = await settleAuditHarness(
          resolveHarnessSelection({
            root,
            flag: harnessFlag,
            configHarness: declared,
          }),
          {
            isTTY: process.stdout.isTTY && process.stdin.isTTY,
            quiet: json || md,
            noInteractive:
              args.includes("--no-interactive") || args.includes("--yes"),
            target: root,
            cwd: projectRoot,
          },
        );
        const adapter = selection.adapter;
        // A harness answered at the prompt is a declaration from now on —
        // this run reads it as one too.
        const declaredHarnesses =
          selection.basis.kind === "config" && declared.length === 0
            ? { [adapter.name]: {} }
            : config.harnesses;
        // EVERY declared harness, each with the roots declared under it — the
        // list the scan reads WHOLE. The flag still wins (an explicit override
        // is singular, and the user typed it), and a repo with no declaration
        // scans under the one detected adapter exactly as before.
        //
        // The PRIMARY is `adapter`, so the report is still labelled and
        // dialect-checked by one harness; the list is what stops the OTHER
        // declared harness's skills and instruction file from being invisible.
        const scanHarnesses: ScanHarness[] =
          harnessFlag === undefined || harnessFlag === ""
            ? resolveDeclaredHarnesses(root, declaredHarnesses)
                .map((d) => ({
                  layout: d.adapter.layout,
                  dialect: d.adapter.dialect,
                  roots: d.roots,
                }))
                // The primary first, whatever order the object was written in:
                // `resolveHarnessSelection` already decided which harness this
                // report is FOR, and the scan's first entry is the one that
                // supplies the dialect. Two different answers to "which is
                // primary" is the bug this change exists to remove.
                .sort((a, b) =>
                  a.layout.name === adapter.layout.name
                    ? -1
                    : b.layout.name === adapter.layout.name
                      ? 1
                      : 0,
                )
            : [];
        // A declared root under a harness that reads no surface there is
        // REFUSED, not ignored. It is the one silent state the nested shape
        // would otherwise keep: the line changes nothing, and saying nothing is
        // the tool agreeing with a belief that is false.
        const badRoots = unresolvedDeclaredRoots(
          scanHarnesses.map((h) => ({
            harness: h.layout.name,
            layout: h.layout,
            roots: h.roots,
          })),
          (rel) => {
            const abs = resolve(root, rel);
            return (
              lstatSync(abs, { throwIfNoEntry: false })?.isDirectory() === true
            );
          },
        );
        if (badRoots.length > 0) {
          for (const msg of badRoots) console.error(`✗ ${msg}`);
          failRun(EXIT.cannotRun);
          return;
        }
        // The same single owner of "relative to which directory" `lint` uses
        // (#281): cwd, unless the audited dir is somebody else's repository.
        const frame = frameFor(projectRoot, root);
        // The resolved config, applied once at the source: what an off rule
        // found is gone from everything below (terminal, JSON, HTML).
        // The resolved config is applied once, at the source: what an off
        // rule found is gone from everything below (terminal, JSON, HTML).
        const report = auditScan(targets[0], adapter, config, {
          root,
          frame,
          excludes,
          harnesses: scanHarnesses,
        });
        if (!quiet) {
          console.log(harnessLine(adapter.name, selection.basis));
          if (selection.kind === "several") {
            console.log(`⚠ ${selection.notice}`);
          }
          // Install diagnostics from the DRIVING harness — "is what testbud
          // assumes about this harness's install true on this machine". Advisory
          // only (machine state, not repo state), never scored, printed as-is.
          // This used to be `if (adapter.name === "claude-code") { …two Claude
          // Code checks… }`; the checks were right and the gate was the defect.
          for (const line of adapter.advisories(
            buildInstallReader(adapter, root),
          ))
            console.log(line);
          console.log("");
        }
        // The versioned AuditReport is the product boundary — the same JSON the
        // HTML renders, `--json` emits, and (later) a hosted dashboard ingests.
        // Built ONCE; the rings + fix list are read off it. Pure deterministic —
        // nothing executes to produce it.
        // Surfaces that exist but aren't spec-managed yet — the same notion
        // `init` adopts (layout-driven instruction file + skill/subagent sweep).
        // Surfaced in the AuditReport (the report's "Create spec" command-emit
        // buttons read it) and the terminal nudge below.
        //
        // 🔴 IN THE FRAME `init` RUNS IN, AND WITHOUT WHAT THE REPO EXCLUDES (#281,
        // D7). The sweep reads the audited dir, so its paths are relative to it —
        // and for `audit plugins/p` the printed `npx testbud init
        // --target=skills/x/SKILL.md` named a file that does not exist from where
        // you run it, and offered to adopt a skill `exclude` had removed.
        const auditedBundle = frame.bundle(root);
        const adoptableSurfaces: RepoPath[] = discoverAdoptableForAudit(root, {
          instructionFile: adapter.layout.instructionFile,
          excludes,
          config,
          notLoaded: notLoadedPaths(report),
        }).map((p) => auditedBundle.scanned(p));
        // Read the local flight recorder ONCE — feeds both the JSON report
        // (structured summary, the product boundary) and the terminal render.
        const ledgerRecords = readObservations(root);
        // What the EXECUTING checks would have to work with. Computed BEFORE the
        // report is built (it's a pure read off the scan) because the report's
        // `Evaluated` ring needs to know whether this run will ever ask the
        // skill-firing question — see `firingMeasured` below.
        const isForeign = root !== projectRoot;
        // ONE read of "can we reach a model, and on whose bill", from the driving
        // adapter. It replaces a name check OR-ed with one harness's env vars at
        // four sites below, and the two hard-coded "authenticate the `claude` CLI"
        // strings that printed whatever harness was driving.
        const modelAccess = await modelAccessFor(adapter);
        // The machine's sandbox, for a repo with something that runs in it.
        // The reads (PATH, /proc/sys, container markers) execute nothing; what
        // they cannot decide needs a probe, which runs only on the consent.
        const confined = hasConfinedSurface({
          hooks: report.hookInventory.length,
          skills: report.skills.length,
          agents: report.agents.length,
        });
        const sandboxCertain = confined
          ? missingBeforeProbe(readHostFacts())
          : [];
        const surfaces: ExecutableSurfaces = {
          hasMcp: report.mcp && !isForeign,
          triggerableSkills: report.skills.filter(
            (s) => s.hasDescription && !s.userInvoked,
          ).length,
          gateSkills: detectGateSkills(report.skills).length,
          // NOT gated on a harness name any more. The drafter is the adapter's
          // own eval driver and the verifier is deterministic and harness-free,
          // so an instruction file is an instruction file: prose, on any harness.
          adoptableRefs: existsSync(
            resolve(root, adapter.layout.instructionFile),
          ),
          sandboxProbe: confined && sandboxCertain.length === 0,
        };
        // `decideExecute` is PURE and prompt-free, so the read-vs-run outcome can
        // be known before anything prints. A `skip` (headless / `--json` / a
        // remembered no) means the firing question is never asked, and an `ask`
        // isn't resolved until after the read has printed, so the printed read
        // always reports the `Evaluated` ring "not measured" rather than scoring
        // a 0 it never earned; a yes rebuilds the written report below.
        const staleYes = staleMeasureWarning(config.audit?.measure);
        if (staleYes) console.error(staleYes);
        const execDecision = decideExecute({
          hasExecutable:
            surfaces.hasMcp ||
            surfaces.triggerableSkills > 0 ||
            surfaces.adoptableRefs,
          isTTY: process.stdout.isTTY && process.stdin.isTTY,
          json: quiet,
          noInteractive:
            args.includes("--no-interactive") || args.includes("--yes"),
          declined: config.audit?.measure === false,
        });
        // The report scaffold WITHOUT the rule map — the map's catalog
        // enrichment (enabled-state / "documented but OFF") enumerates the repo's
        // linter, which is gated on the SAME audit.measure consent as the
        // executing checks. So the map is routed AFTER consent (resolved below)
        // and folded into the report there, so a first-time "yes" enriches THIS
        // run — not the next one.
        const reportFor = (firingMeasured: boolean): AuditReport =>
          buildAuditReport(report, {
            harness: adapter.name,
            harnessBasis: basisText(selection.basis),
            testbudVersion: getVersion(),
            adoptableSurfaces,
            observations: summarizeObservations(ledgerRecords),
            rulesInventory: computeRuleInventory(
              root,
              adapter.layout.instructionFile,
              excludes,
            ),
            firingMeasured,
          });
        const readReport = reportFor(false);
        const sc = readReport.score;
        // NOTHING TO AUDIT is not a bad grade — and it used to be reported as
        // one. `score.empty` means the target has no instruction file AND no
        // surface: there was never anything to measure. That printed as rings of
        // `F (0)` at exit 0, which is BYTE-INDISTINGUISHABLE from a genuine audit
        // of a harness that scores badly. The way it actually bit: `testbud audit
        // --json /some/path` — `--json` takes no value, so the path fell through
        // to the positional scan dir, the audit ran over a directory with no
        // harness in it, and reported `skills: 0`, grade F, exit 0. A confident
        // measurement of the wrong object, silently. The flag check added
        // alongside this does NOT catch that one — `--json` is a real flag and
        // `audit --json ./dir` is legitimate — so THIS branch is what makes it
        // visible, and it covers every other way of pointing at the wrong place
        // too (a moved repo, a bad `$PWD`, a path that doesn't exist).
        //
        // Exit 2, matching the unknown-flag decision above: 1 is "I measured, and
        // it's bad"; 2 is "I could not do what you asked". A script that greps for
        // a grade needs those to differ, and a grade is exactly what this run does
        // NOT have. `--json` still emits the report (it self-describes with
        // `score.empty: true`), so a machine consumer keeps its contract; the
        // human-readable explanation goes to stderr either way.
        if (sc.empty) {
          // A curated marketplace lands here now that the early return is gone:
          // it really has nothing of its own to audit, which is what this branch
          // is for. `--json` keeps emitting the `kind:"marketplace"` envelope for
          // exactly that case, so the discriminant still describes what it always
          // described — a marketplace with no on-disk members — and no longer
          // doubles as "a directory we declined to look at".
          if (json)
            console.log(
              JSON.stringify(
                market && market.onDisk.length === 0 && market.total > 0
                  ? buildMarketplaceReport(market, {
                      testbudVersion: getVersion(),
                      dir: root,
                    })
                  : readReport,
                null,
                2,
              ),
            );
          console.error(formatNothingToAudit(root, adapter.name, market));
          stopRun(EXIT.cannotRun);
        }
        const plan = optimize(gradedView(report));
        // The deterministic READ leads: rings + report + fixes + nudges print
        // BEFORE the consent prompt, so a plain `audit` shows its findings first.
        // (JSON stays silent until the single blob below, after consent.)
        if (!quiet) {
          // The Lighthouse rings: per-category 0–100 + the weighted overall,
          // shown before the detailed report so the headline signal leads.
          const paint = terminalPaint(process.stdout.isTTY, process.env);
          console.log(formatAuditScore(sc, paint));
          console.log("");
          // The ungraded blocks come off the filtered scan — the same data
          // the JSON and HTML render — so the three cannot drift.
          console.log(formatScanReport(report, paint));
          // Fold each finding's fix inline (replaces the former --fix-plan/--explain
          // flags): the deterministic, free recommendation list under the report.
          const fixes = formatRecommendations(plan);
          if (fixes) console.log("\n" + fixes);
          // Adoption nudge: surfaces that exist but aren't spec-managed yet, with
          // the create-all + per-surface `init` commands (the JSON carries the
          // data in `adoptable` instead — the terminal stays human-readable).
          // Suppressed by `nudge: "dismissed"` — the remembered-decline half of
          // the non-evil adoption contract (a gate-only team isn't nagged).
          const adoptNudge =
            config.nudge === "dismissed"
              ? ""
              : formatAdoptableNudge(adoptableSurfaces);
          if (adoptNudge) console.log("\n" + adoptNudge);
          // A small behavioral nudge — the deterministic read can't tell whether
          // skills actually FIRE; point at the interactive measure + the API.
          const fireNudge = formatTriggerNudge(surfaces.triggerableSkills);
          if (fireNudge) console.log("\n" + fireNudge);
        }
        // ONE read-vs-run decision for the EXECUTING checks (live MCP + skill
        // firing) AND the rule map's catalog enrichment (enumerating the repo's
        // linter also executes it). A plain `audit` is a deterministic READ;
        // these run only on consent — ASK at a TTY on every run; headless
        // stays a read + a nudge (no execution flag — automation uses the
        // testbud testing API). Resolved AFTER the report (so the read leads) but
        // BEFORE the rule map is routed, so a first-time "yes" enriches THIS run.
        // (The safety battery is NOT here — it needs cross-platform confinement
        // that isn't shipped, so it lives in the testbud testing API.)
        // `surfaces` + `execDecision` were resolved above (the ring needed them);
        // this only turns an `ask` into a prompt and remembers a no.
        const { execute, note: execNote } = await resolveExecution(
          surfaces,
          execDecision,
          quiet,
          modelAccess,
        );
        // Consent is settled: route the prose rules; the live catalog loads only
        // when THIS run executes. Feeds the JSON report, artifacts, the rule map.
        // The rule map is an experimental, unscored preview, so it rides the
        // same switch as the other ungraded blocks: it exists only when some
        // ungraded rule is on (`--preset=experimental`, `extends`, or a `rules`
        // entry). Off, it is neither computed (no catalog enumeration) nor
        // carried by any surface — terminal, JSON, HTML, PR summary (#441).
        const ruleRouting =
          report.ungraded.length > 0
            ? computeRuleRouting(root, {
                instructionFile: adapter.layout.instructionFile,
                excludes,
                execute,
              })
            : undefined;
        // The host line: what the reads decided, plus the probe only under the
        // consent just resolved. Never scored.
        const probed =
          execute && surfaces.sandboxProbe ? probeSandbox() : undefined;
        const host = confined
          ? auditHostSandbox(sandboxCertain, probed, readOsRelease())
          : undefined;
        // The `Evaluated` ring counts firing as measured only when the trigger
        // tier below actually measured a skill: a yes is not a measurement (the
        // run can still be refused for want of a sandbox, or on Codex). So the
        // report printed here says "not measured", and the written report is
        // assembled again from the tier's own result.
        const assemble = (firingMeasured: boolean): AuditReport => {
          const base = firingMeasured ? reportFor(true) : readReport;
          const routed: AuditReport = ruleRouting
            ? { ...base, ruleRouting }
            : base;
          return host === undefined ? routed : withAuditHost(routed, host);
        };
        const auditReport = assemble(false);
        if (host !== undefined && !quiet)
          console.log("\n" + formatHostSandboxLine(host.sandbox));
        if (json) {
          console.log(JSON.stringify(auditReport, null, 2));
        } else if (summaryMd) {
          printAuditSummary(auditReport, args, root);
        } else {
          // The rule map — what audit detected in your instruction file and how
          // each rule could be enforced (confident / possible / skipped tiers).
          const ruleMap = formatRuleMapSummary(ruleRouting);
          if (ruleMap) console.log("\n" + ruleMap);
          // The flight recorder: a compact summary of what the harness actually
          // DID in real sessions (hook/agent decisions), read off the local
          // agent-readable ledger. Empty (skipped) until something is recorded.
          const ledgerSummary = formatLedgerSummary(
            ledgerRecords,
            countLocks(resolve(root, DEFAULT_LOCK_DIR)),
          );
          if (ledgerSummary) console.log("\n" + ledgerSummary);
        }
        // LIVE MCP tool resolution STARTS each declared MCP server — a server is
        // exactly what connects to a real Postgres / authenticates a real API on
        // boot. So it runs only under consent (`execute`) AND own-repo (never
        // spawn a stranger's server).
        if (execute && surfaces.hasMcp)
          await printLiveMcpChecks(report, {
            adapter,
            excludes,
            json,
            rules: ruleResolver(
              config?.rules ?? DEFAULT_CONFIG.rules,
              config?.overrides,
            ),
          });
        const capBase = flagValue(args, "--capability-diff");
        if (capBase) {
          // Did this version WIDEN the agent's blast radius vs <before>? Diffs the
          // two whole-harness capability lattices (moat #2). Informational by
          // default; `--fail-on-widen` exits non-zero (the opt-in CI gate).
          // Both trees are read the same bare way, with no `exclude` and no
          // declared surface roots: those scope grading, while the diff counts
          // what the harness loads, so an exclude added in the PR cannot hide
          // a gained tool (#481).
          const harnessSurface = (dir: string) =>
            capabilitiesOfReport(
              scanPlugin(diskView(dir), adapter.layout, adapter.dialect),
              adapter.dialect,
            );
          const diff = diffCapabilities(
            harnessSurface(capBase),
            harnessSurface(targets[0]),
          );
          // Feed the flight recorder: the blast-radius change (moat #2) as a record.
          // Write to the AUDITED root's ledger (not the caller's cwd) — the same
          // `root` the audit reads back via `readObservations(root)`, so a
          // `testbud audit ./after --capability-diff=./before` from a parent dir
          // records into ./after/.testbud/, not the parent workspace.
          appendObservation(
            {
              kind: "capability-diff",
              added: [
                ...diff.addedSideEffecting,
                ...diff.addedUnknown,
                ...diff.addedReadOnly,
              ],
              removed: [...diff.removed],
              widened: diff.widened,
            },
            root,
          );
          console.log(
            json
              ? JSON.stringify({ capabilityDiff: diff }, null, 2)
              : "\n" + formatCapabilityDiff(diff),
          );
          if (args.includes("--fail-on-widen") && diff.widened)
            failRun(EXIT.problemFound);
        }
        // The model trigger tier — "do your skills actually FIRE?" — runs as part
        // of the same consent (`execute`), and only when a model is reachable;
        // otherwise it's a one-line note (never a hang).
        const firingAsked = execute && surfaces.triggerableSkills > 0;
        // The adapter answered this once, above. `fix` is THIS harness's own
        // sentence: the string here used to say "authenticate the `claude` CLI
        // or set ANTHROPIC_API_KEY" whatever harness the repo was on.
        if (firingAsked && modelAccess.kind === "none" && !quiet) {
          console.log(
            `\nℹ skill firing not measured — no model access (${modelAccess.fix}).`,
          );
        }
        // The consent opened the runner: a model may be spawned inside it and
        // nowhere else (vigiles#586). Selection and adversarial run in it too.
        const firingMeasured =
          firingAsked && modelAccess.kind !== "none"
            ? await withTestbudRunner("audit-measure", () =>
                runTriggerTier(targets[0], report, adapter, args),
              )
            : false;
        // The adoption preview — "what would testbud catch in YOUR repo?" The model
        // DRAFTS the verifiable refs in the instruction file; the cross-ref engine
        // VERIFIES each, so "M broken right now" is trustworthy though the extraction
        // is probabilistic. Same consent as the trigger tier (`surfaces.adoptableRefs`
        // makes a bare instruction-file repo consent-eligible — the prime adoption
        // target).
        //
        // 🔴 NO LONGER CLAUDE CODE ONLY, and the feature gate that said so is
        // gone rather than widened. The drafter is the driving adapter's own eval
        // driver (`draftWith`); the verifier was always deterministic and
        // harness-free. What made this CC-only was that `defaultDraft` defaulted
        // to the Claude runner and parser and nobody had passed anything else —
        // a TODO, which the old `adapter.name === "claude-code"` froze into the
        // report as if it were a vendor fact.
        let adoptabilityResult: AdoptabilityResult | undefined;
        if (execute && surfaces.adoptableRefs) {
          if (modelAccess.kind !== "none" && adapter.harnessTesting) {
            const instrPath = resolve(root, adapter.layout.instructionFile);
            // 🔴 CAUGHT, because a FAILED RUN and an EMPTY RESULT are different
            // answers and this tier used to print the second for both. It
            // reaches the harness binary directly — no behavioral probe in
            // front of it to self-report unavailability — so on a machine
            // without that CLI the drafter would exit non-zero with no output
            // and the report would say "no machine-verifiable references
            // found". `DraftRunFailed` is thrown for exactly that; anything
            // else is a real bug and is left to propagate.
            try {
              const draft = draftWith((await adapter.liveDriver()).evalDriver);
              adoptabilityResult = await withTestbudRunner(
                "audit-measure",
                () =>
                  runAdoptabilityTier({
                    instructionContent: readFileSync(instrPath, "utf-8"),
                    basePath: root,
                    draft,
                  }),
              );
              if (!quiet)
                console.log(
                  "\n" +
                    formatAdoptability(
                      adoptabilityResult,
                      adapter.layout.instructionFile,
                    ),
                );
            } catch (e) {
              if (!(e instanceof DraftRunFailed)) throw e;
              if (!quiet)
                console.log(`\nℹ adoptability not measured — ${e.message}.`);
            }
          } else if (!quiet && surfaces.triggerableSkills === 0) {
            // Only when the trigger tier didn't already print the same note.
            console.log(
              `\nℹ adoptability not measured — no model access (${modelAccess.kind === "none" ? modelAccess.fix : `${adapter.name} has no executing-tier driver`}).`,
            );
          }
        }
        // The "adoptability preview is Claude Code only for now — Codex support
        // is a follow-up" note used to print here. It is DELETED, not reworded:
        // Codex is not a follow-up, so there is nothing to defer.
        // The loud read-vs-run nudge for a headless / remembered-no skip — printed
        // AFTER the report so the deterministic read leads.
        if (execNote) console.log(execNote);
        // The final report folds in the adoptability preview (when the model-gated
        // tier ran) so the written HTML/JSON carry it; a deterministic read omits it.
        const writtenReport = firingMeasured ? assemble(true) : auditReport;
        const finalReport: AuditReport = adoptabilityResult
          ? { ...writtenReport, adoptability: adoptabilityResult }
          : writtenReport;
        // Where the report artifacts land: `.testbud/report/` by default, a
        // local path `.testbud/.gitignore` keeps out of git, so a zero-config
        // `audit` leaves `git status` clean and never edits the user's own
        // `.gitignore` (#762). `--out=<dir>` writes where the user says, and
        // that directory is theirs to ignore or commit.
        const outFlag = args.find((a) => a.startsWith("--out="));
        const testbudDir = resolve(projectRoot, TESTBUD_DIR);
        const outDir = outFlag
          ? resolve(projectRoot, outFlag.slice("--out=".length))
          : resolve(testbudDir, AUDIT_REPORT_DIR);
        if (!outFlag && !quiet) ensureLocalFilesIgnored(testbudDir);
        const openReport = !args.includes("--no-open");
        // The versioned JSON artifact — the upload/CI boundary (a hosted dashboard
        // ingests this). Written by default in the human path; --no-json to skip.
        if (!quiet && !args.includes("--no-json")) {
          writeAuditJson(finalReport, outDir);
        }
        // The HTML report has two deliveries. STATIC (default): write the
        // shareable file whose buttons copy the `init` command. LIVE (`--serve`,
        // or a TTY "yes"): start a loopback server whose buttons run `init` for
        // you. The gate keeps the default a terminating, headless-safe read and
        // restricts the write-server to your own repo (decideServeGate).
        const serveGate = decideServeGate({
          serveFlag: args.includes("--serve"),
          noServeFlag: args.includes("--no-serve"),
          json: quiet,
          isTTY: process.stdout.isTTY && process.stdin.isTTY,
          ownRepo: !isForeign,
          adoptableCount: finalReport.adoptable?.surfaces.length ?? 0,
        });
        let serveLive = serveGate === "serve";
        if (serveGate === "ask") {
          const ans = (
            await askOnce(
              "\nOpen the live report to create specs with one click? [y/N] ",
            )
          ).toLowerCase();
          serveLive = ans === "y" || ans === "yes";
        }
        const errMsg = (e: unknown): string =>
          e instanceof Error ? e.message : String(e);
        if (serveLive) {
          await runAuditServe(finalReport, finalReport.adoptable, errMsg);
        } else if (!quiet && !args.includes("--no-html")) {
          writeAuditHtml(finalReport, outDir, openReport);
        }
        if (!quiet) finishHumanAudit(root, projectRoot);
      }
      break;
    }

    // --- Plumbing ---

    case "generate":
      await handleGenerate(restArgs, args);
      break;

    // Hidden umbrella for runtime entrypoints emitted into hooks configs — never
    // typed by a human. See handleHookRuntime / the cohesive-cli-surface rule.
    case "hook-runtime":
      await handleHookRuntime(restArgs[0], restArgs.slice(1));
      break;

    default:
      printUsage(command);
      break;
  }
}
