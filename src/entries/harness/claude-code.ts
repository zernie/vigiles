// 🔴 PUBLIC ENTRY POINT `testbud/harness/claude-code` — every export here is a promise to users. The default for a
// symbol is INTERNAL. It is exported only if (a) a NAMED external consumer uses it, or (b) it is
// a deliberate extension point listed in STABILITY.md (the adapter kit is the example). "Might
// be useful" is neither. Review point: the diff of `api-surface/testbud-harness-claude-code.api.md`, which
// `npm run api:check` fails on.
/**
 * `testbud/harness/claude-code` — the Claude Code-specific harness pieces a *different*
 * harness would swap out: the plugin/repo loader (reads real Claude Code plugin
 * layouts) and the scriptable Anthropic Messages mock. Split from
 * the `testbud` root on purpose — the test API above is the stable surface; this
 * is the adapter, so a future `testbud/<other-harness>` can sit beside it.
 */
import type { PluginLayout } from "../../core/layout.js";
import {
  loadPlugin as loadPluginFromView,
  type LoadedPlugin,
} from "../../plugin-loader.js";
import { claudeCodeLayout } from "../../adapters/claude-code/layout.js";
import { diskView } from "../../host/disk-view.io.js";

// The adapter object is the door: its ports (`claudeCodeAdapter.layout`,
// `.dialect`, `.runtime`, `.hookProtocol`, `.modelMock`,
// `.harnessTestDriver()`) and Claude Code's tool catalog
// (`.builtinAgentTools`, `.sideEffectingTools`, `.unboundedTools`) are reached
// through it.
export {
  claudeCodeAdapter,
  type ClaudeCodeAdapter,
} from "../../adapters/claude-code/adapter.js";
export type { ClaudeCodeSkillOptions } from "../../adapters/claude-code/skill-fence.js";
export type { LoadedPlugin } from "../../plugin-loader.js";
// Named in LoadedPlugin.notLoaded: why a file or directory was not read.
export type { ReadFailure, ListFailure } from "../../core/file-view.js";
export type { ManifestPathProblem } from "../../manifest-surfaces.js";

/**
 * Load the real Claude Code harness at `pluginPath` (defaults to `claudeCodeLayout`).
 *
 * Composed here rather than re-exported: the loader reads through a file view,
 * and this entry is where the disk view is wired in.
 *
 * @public
 */
export function loadPlugin(
  pluginPath: string,
  layout: PluginLayout = claudeCodeLayout,
): LoadedPlugin {
  return loadPluginFromView(diskView(pluginPath), layout);
}
export {
  scriptModel,
  startMock,
  type TurnInfo,
  type MockHandle,
} from "../../mock-model.js";
// Claude Code's stream-json, parsed: the tool calls of a `transcript: true`
// run. A real-model run's whole result is `paid_claudeEvalDriver.parse`.
export { parseToolCalls, claudeAvailable } from "../../harness-test.js";
// Both spellings (relative and absolute `file_path`) of a Claude Code file-tool
// hook event, to feed `runHook` — the absolute one is what Claude Code sends.
export { fileToolEvents, type FileToolEventOptions } from "../../run-hook.js";
// The tool catalog as TYPES (the values are adapter fields).
export type {
  ClaudeCodeBuiltinTool,
  ClaudeCodeSideEffectingTool,
  ClaudeCodeReadOnlyTool,
  ClaudeCodeBoundedTool,
  ClaudeCodeUnboundedTool,
} from "../../adapters/claude-code/dialect.js";
// The typed builders: the same `experimental_agent` / `experimental_skill` as
// `testbud/spec`, plus a `purity` check against Claude Code's tool catalog.
export {
  experimental_agent,
  experimental_skill,
  type ClaudeCodeToolVocabulary,
} from "../../adapters/claude-code/typed-spec.js";
// The skill-selection matrix: which of your skills a real model picks. It is
// RUN by an eval file (`defineEval({ measureSelectionMatrix: … })`, vigiles#586);
// this door keeps the gate over its report and the report's types.
export { assertNoCollision } from "../../scan-behavioral.js";
export type {
  SelectionReport,
  SkillSelectionStat,
  SelectionOptions,
  SelectionMatrixOptions,
  // Named in SelectionMatrixOptions.prompts.
  TriggerPromptSet,
  SkillPrompts,
} from "../../scan-behavioral.js";
