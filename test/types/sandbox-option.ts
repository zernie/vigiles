/**
 * v70: one `sandbox` option for every runner, and `userSettings` for a harness
 * test's user layer. The removed spellings are type errors, never a silent
 * drop:
 *
 * - every runner takes the SAME `sandbox` type, so a spelling that works for
 *   one works for all;
 * - `false` and `{ off }` no longer compile anywhere;
 * - a harness test's `settings` no longer compiles: it is `userSettings`;
 * - a settings record is one harness's format, so `userSettings` on a spec
 *   typed over two harnesses, and `settings` on an arm typed over two, do not
 *   compile.
 */
import type {
  EvalArm,
  EvalSpec,
  HarnessTestSpec,
  RunScriptOptions,
  SandboxOption,
  TriggerRateSpec,
} from "vigiles";
import type { ClaudeCodeAdapter } from "../../dist/entries/harness/claude-code.js";
import type { CodexAdapter } from "../../dist/entries/harness/codex.js";

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
const same = <T extends true>(): T | undefined => undefined;

// One shape everywhere.
same<Same<NonNullable<RunScriptOptions["sandbox"]>, SandboxOption>>();
same<Same<NonNullable<HarnessTestSpec["sandbox"]>, SandboxOption>>();
same<Same<NonNullable<EvalSpec["sandbox"]>, SandboxOption>>();
same<Same<NonNullable<TriggerRateSpec["sandbox"]>, SandboxOption>>();

// The four spellings compile.
const ok: readonly SandboxOption[] = [
  "auto",
  "strict",
  { dangerouslyUnsandboxed: "a VM I throw away" },
  { external: "the CI container" },
];
void ok;

// @ts-expect-error -- `false` was removed: write { dangerouslyUnsandboxed: "<why>" }
const removedFalse: SandboxOption = false;
void removedFalse;

// @ts-expect-error -- `{ off }` was renamed to { dangerouslyUnsandboxed }
const removedOff: SandboxOption = { off: "my VM" };
void removedOff;

// @ts-expect-error -- one statement, not both
const both: SandboxOption = { external: "a", dangerouslyUnsandboxed: "b" };
void both;

const project = { files: {} };

// `userSettings` on one harness, or on the widened default, compiles.
const onClaude: HarnessTestSpec<ClaudeCodeAdapter> = {
  project,
  model: [],
  userSettings: { model: "x" },
};
const onCodex: HarnessTestSpec<CodexAdapter> = {
  project,
  model: [],
  userSettings: { model: "x" },
};
const widened: HarnessTestSpec = { project, model: [], userSettings: {} };
void [onClaude, onCodex, widened];

const retired: HarnessTestSpec = {
  project,
  model: [],
  // @ts-expect-error -- a harness test's `settings` is now `userSettings`
  settings: {},
};
void retired;

const twoHarnesses: HarnessTestSpec<ClaudeCodeAdapter | CodexAdapter> = {
  project,
  model: [],
  // @ts-expect-error -- a settings record is one harness's format
  userSettings: {},
};
void twoHarnesses;

// An arm's `settings`: open by default and on one harness, refused over two.
const arm: EvalArm = { settings: { hooks: {} } };
const claudeArm: EvalArm<ClaudeCodeAdapter> = { settings: { hooks: {} } };
// @ts-expect-error -- a settings record is one harness's format
const twoArm: EvalArm<ClaudeCodeAdapter | CodexAdapter> = { settings: {} };
void [arm, claudeArm, twoArm];
