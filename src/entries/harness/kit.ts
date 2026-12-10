// 🔴 PUBLIC ENTRY POINT `vigiles/harness/kit` — every export here is a promise to users. The default for a
// symbol is INTERNAL. It is exported only if (a) a NAMED external consumer uses it, or (b) it is
// a deliberate extension point listed in STABILITY.md (the adapter kit is the example). "Might
// be useful" is neither. Review point: the diff of `api-surface/vigiles-harness-kit.api.md`, which
// `npm run api:check` fails on.
/**
 * `vigiles/harness/kit` — the harness-adapter authoring kit.
 *
 * Everything you need to teach vigiles a new harness, in one import: the five
 * port interfaces to implement, the `HarnessAdapter` bundle that groups them,
 * the conformance kit to validate yours, and the driver ports the test and
 * eval runners call. vigiles ships a Claude Code adapter; building your own is welcome and
 * supported — see `docs/authoring-an-adapter.md`.
 *
 *   import {
 *     type HarnessAdapter, type HarnessDialect, type PluginLayout,
 *     type HarnessRuntime, type HookProtocol, type ModelMock,
 *     conformance,
 *   } from "vigiles/harness/kit";
 *
 *   export const myHarnessAdapter = {
 *     name: "my-harness", …
 *   } satisfies HarnessAdapter; // not `: HarnessAdapter`, which widens `name`
 */
import {
  assertAdapterConformance,
  assertAdapterLoadsHooksWith,
  runAdapterConformance,
  type ConformanceKit,
} from "../../adapter-conformance.js";
import { diskView } from "../../host/disk-view.io.js";

export type {
  HarnessAdapter,
  // What `detect` returns and what `install` reads: an adapter implements both.
  DetectSignal,
  InstallReader,
  AdapterCapabilities,
  // The parts a HarnessAdapter is built from: the fields every adapter has,
  // the capability flags, and the ports each flag makes present.
  AdapterBase,
  HarnessTestCaps,
  TestingPorts,
  ShellHookPorts,
} from "../../core/adapter.js";
// What the adapter's fields and ports produce and receive.
export type {
  HarnessVocabulary,
  VocabularyTerm,
  TermStatus,
  RetiredTerm,
} from "../../core/vocabulary.js";
export type {
  EventCapabilityTable,
  EventCapability,
  EventPayload,
  DenyShape,
  HookChannel,
} from "../../core/event-capability.js";
export type { InstructionBudget } from "../../core/instruction-weight.js";
export type { OnDemandFileLimit } from "../../core/on-demand-limits.js";
export type { ModelAccess, SkillFiringSignal } from "../../core/live-driver.js";
export type { VersionCheck } from "../../core/version-check.js";
export type {
  HookConditionSupport,
  HookConditionCall,
  HookConditionVerdict,
} from "../../core/hook-condition.js";
// What `liveDriver()` returns, for an adapter with executing audit tiers.
export type { HarnessLiveDriver } from "../../core/live-driver.js";
export type { HarnessDialect } from "../../core/dialect.js";
export type {
  FrontmatterLeniency,
  FrontmatterLoadRules,
} from "../../core/frontmatter-read.js";
// `HarnessDialect.experimental_hookMatcherSubjects`: what each event's matcher selects.
export type {
  HookMatcherSubject,
  HookMatcherSubjects,
} from "../../core/matcher-subjects.js";
// `HarnessDialect.experimental_agentFiles`: which agents-directory files register.
export type {
  AgentFileRules,
  AgentFileScope,
  UnnamedAgentFile,
} from "../../core/agent-files.js";
export type {
  PluginLayout,
  SkillDiscovery,
  SurfaceDirs,
  SurfaceKind,
  HookFailureWiring,
  // `PluginLayout.manifestSurfaces` and `.lspServers`: what a manifest lists by path.
  ManifestSurfaces,
  ManifestSurfaceKey,
  ManifestSurfaceCombine,
  ManifestKeyBase,
  LspServerSources,
} from "../../core/layout.js";
// `PluginLayout.outputStyles` is on the port, so an adapter author must be able
// to name its type and the request its `reached` reads.
export type {
  OutputStyle,
  OutputStyleRules,
  StyleSelection,
} from "../../core/output-style.js";
// `HarnessAdapter.skillFence` is the port a harness implements to keep a
// skill's `access` promise; an author names its request and its answer.
export type {
  SkillFenceLowering,
  SkillFencePort,
  SkillFenceRequest,
  SkillFileOnDisk,
  AgentFileOnDisk,
  ForkReading,
} from "../../core/skill-fence.js";
export type { ForkOpenReason } from "../../core/trifecta-fix.js";
// `HarnessDialect.skillListing` is on the port too: an author implementing it
// names the rules and the one skill its `entry` reads.
export type {
  ListedSkill,
  ListingLimit,
  SkillListingBudget,
  SkillListingRules,
} from "../../core/skill-listing.js";
// The driver PORTS: what `harnessTestDriver()` returns (the free test tier)
// and what an eval driver supplies (the paid tiers). An adapter implements
// them, so their types live on this door.
export type {
  HarnessTestDriver,
  HarnessDriverContext,
  FileRead,
  HookSignals,
  ParsedRun,
  HarnessWorld,
  PreparedWorld,
} from "../../core/harness-driver.js";
export type {
  AgentRunArgs,
  AgentRunner,
  EvalDriver,
  ModelOutputParser,
  ParsedModelRun,
  RunOut,
} from "../../core/eval-driver.js";
// The derived readers. They are part of the port's surface, not helpers: an
// adapter author reads a layout through them, and they are what replaced the
// `surfaceDirs` / `intraRefDirs` FIELDS.
/**
 * The instruction-chain vocabulary `PluginLayout.instructionChain` speaks.
 *
 * Exported because the method is on the port: without these an adapter author
 * cannot write a return type, which makes the interface unimplementable from
 * outside this package.
 */
export type {
  InstructionChain,
  InstructionRole,
  InstructionScope,
  LoadedInstruction,
  NamedImport,
  NotLoadedReason,
  PatternFrom,
  UnloadedInstruction,
} from "../../core/instruction-chain.js";
/**
 * ⚠️ `SettingsCodec` was in the same position and is exported here for the same
 * reason: `PluginLayout.settings` has been typed as one since the codec landed,
 * and the authoring barrel never re-exported it, so `docs/api/harness-kit.md`
 * documents a field whose type a third party could not name. One line, and the
 * alternative is a port that cannot be implemented from outside.
 */
export {
  settingsCodecs,
  type SettingsCodec,
  type SettingsCodecs,
} from "../../core/settings-codec.js";
export type {
  ContainerImageDeclaration,
  HarnessRuntime,
  HomeFileSanitizer,
  KeptHomeFile,
  MockRoute,
  MockTrust,
  RequestCapture,
  RequestChannel,
  RunEnvPolicy,
  SanitizedHomeFile,
} from "../../core/runtime.js";
// What `HarnessRuntime.modelEgress` returns.
export type { ModelEgress } from "../../core/sandbox-route.js";
export type { HarnessImageRecipe } from "../../core/container.js";
export type {
  HookProtocol,
  InitHookCommand,
  InitHookKind,
  InitHookRow,
  InitRowFacts,
  LegacyHookPlugin,
  HookFailurePolicy,
} from "../../core/hook-protocol.js";
export type { ModelMock } from "../../core/model-mock.js";
export type { CanaryContext, HookCanaryTable } from "../../core/canary.js";
// What a driver's `startMock` returns: a mock whose harness output lacks the
// tool calls reports them here (`toolCalls`).
export type { HarnessMockHandle } from "../../core/harness-driver.js";
/**
 * The OpenAI Responses wire, for a mock model of a harness that speaks it: the
 * SSE stream that answers a request with a text message or a function call,
 * and the call results the agent sends back. Codex's mock is built on it.
 */
export {
  experimental_renderResponsesStream,
  experimental_responsesCallOutputs,
  type ResponsesOutput,
} from "../../core/responses-wire.js";

// The layout helpers: `layouts.surfaceDirs`, `layouts.executableSourceDirs`
// and `layouts.claims`, the helper every shipped adapter's `claims` uses.
export {
  layoutHelpers as layouts,
  type LayoutHelpers,
} from "../../core/surface-discovery.js";
export type {
  ConformanceKit,
  ConformanceResult,
} from "../../adapter-conformance.js";
// The capability probes: each key of the adapter's `harnessTest` record proven
// on the real binary (declared present) or refused by the runner (declared
// absent). The runner is passed in: `runHarnessTest` from `vigiles`.
export {
  experimental_runCapabilityProbe,
  type CapabilityKey,
  type CapabilityProbeResult,
  type CapabilityRunner,
} from "../../adapter-conformance.js";

/**
 * The conformance kit: `conformance.assert` throws naming every port that does
 * not hold, `conformance.run` returns the same findings for you to print, and
 * `conformance.assertLoadsHooks` round-trips a real settings file through the
 * adapter's layout (file IO, so it is a separate opt-in check).
 *
 * Composed here: `assertLoadsHooks` reads the file back through the disk view.
 *
 * @public
 */
export const conformance: ConformanceKit = {
  assert: assertAdapterConformance,
  run: runAdapterConformance,
  assertLoadsHooks: (adapter) => {
    assertAdapterLoadsHooksWith(adapter, diskView);
  },
};
// The registry the CLI detects through (`ADAPTERS`, `detectAdapter`, …) is the
// CLI's composition root, not an authoring tool: an adapter is a value you pass
// (`runHarnessTest(spec, { adapter })`), so it is not exported.
