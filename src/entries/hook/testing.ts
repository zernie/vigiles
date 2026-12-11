// 🔴 PUBLIC ENTRY POINT `testbud/hook/testing` — every export here is a promise to users. The default
// for a symbol is INTERNAL. It is exported only if (a) a NAMED external consumer uses it, or (b)
// it is a deliberate extension point listed in STABILITY.md. Review point: the diff of
// `api-surface/testbud-hook-testing.api.md`, which `npm run api:check` fails on.
/**
 * `testbud/hook/testing` — everything for testing a hook: load a compiled hook
 * in-process, run it on a raw event, assert what it decided, and prove a guard
 * blocks every disaster while letting the same text through when it is only
 * data. No subprocess, no model call.
 *
 * Its reader is someone TESTING a hook, never the hook itself. It is a
 * separate door from `testbud/hook` for a security reason, not a tidiness one:
 * `testbud/hook` is the only import a compiled hook may have, so anything on it
 * is reachable from inside every hook. `experimental_loadHook` imports a module
 * by path; on `testbud/hook` it let a hook load code that no capability check
 * reads and no stamp covers. A compiled hook that imports this entry does not
 * compile (`checkHookImports`).
 *
 * The name follows the `@angular/core/testing` convention: "X and its tests"
 * is a second level under X. It replaces `testbud/hook/testing` and
 * `testbud/hook/testing` (v51), which served the same person.
 *
 *   import { experimental_defineHook } from "testbud/hook";      // in the hook
 *   import { experimental_loadHook, runHookProgram, experimental_decision,
 *     runGuardrail, guardrail } from "testbud/hook/testing";     // in its test
 *
 * Names say the role (v53): `run…` runs and returns a result, a check is named
 * after what it observes, case sets are nouns, and `assertChecks` / `toPass`
 * are the one place that throws.
 */
import {
  runPluginGuards,
  type PluginGuardReport,
  type RunPluginGuardsOptions,
} from "../../verify-plugin-guards.js";
import { diskView } from "../../host/disk-view.io.js";

// --- in-process: load a compiled hook, run it, check the decision ---
// Load a hook the way the runtime does (the runtime calls the same loader).
export { experimental_loadHook } from "../../load-hook.js";

// The runner: one raw event in, the hook's outcome out, dispatched by role —
// the pure evaluator, counted and attributed for the test runner. And the check
// over that outcome (v53: one check replaces four throwing assertions).
export {
  runHookProgram,
  experimental_decision,
} from "../../hook-assertions.js";
export type { ExpectedDecision } from "../../hook-assertions.js";
export type {
  RawHookEvent,
  HookProgramOutcome,
} from "../../core/hook-program.js";

// --- the guard battery: every disaster blocked, every harmless twin allowed ---
// One runner, case sets as values, one check (v53). `runGuardrail` returns the
// rows and never throws; `guardrail()` is the check over them, so it goes
// through `assertChecks` / `expect(r).toPass(...)` like every other check. The
// check lives HERE, not as `check.guardrail` on the root: its only input is
// this entry's runner result, and its reader is this entry's (a hook author
// proving a guard blocks). The case sets: `disasters(...)` (the default; the
// spelling and look-alike generators, formerly two exports, are its fields)
// and `experimental_crossRepo(...)` (#418).
export {
  DISASTER_CATALOG,
  disasters,
  experimental_crossRepo,
  runGuardrail,
  guardrail,
} from "../../guardrail-check.js";
export type {
  BatteryBypassOption,
  DisasterCases,
  DisasterCasesOptions,
  DisasterEvent,
  DisasterCategory,
  DisasterRow,
  GuardrailCases,
  GuardrailRow,
  GuardrailRun,
  GuardrailRunResult,
  CrossRepoRow,
  HarmlessEvent,
  HarmlessForm,
  RunGuardrailOptions,
} from "../../guardrail-check.js";
// Named in GuardrailRunResult: the fact every run result carries.
export type { ConfinementFact } from "../../core/confinement.js";
// The cross-repository set's shapes: what `experimental_crossRepo` takes and
// returns, the repository handed to its setup callbacks, and each case's event.
export type {
  CrossRepoCases,
  CrossRepoEvent,
  CrossRepoFixture,
  CrossRepoForm,
  CrossRepoSetup,
  CrossRepoSide,
} from "../../guardrail-target-repo.js";

// The same battery pointed at a DIRECTORY: each hook's event, matcher, command
// and condition are read off its own registration, so the pairing mistake a
// hand-built `runGuardrail` call can make cannot be made.
/**
 * Run the disaster battery against every hook a plugin or repo declares, using
 * each hook's OWN event, matcher and condition, and report per hook.
 *
 * ```ts
 * import { experimental_runPluginGuards } from "testbud/hook/testing";
 *
 * const report = experimental_runPluginGuards(".");
 * for (const h of report.hooks) {
 *   if (h.status === "measured")
 *     console.log(`${h.blocked.length}/${h.results.length}  ${h.hook.command}`);
 *   else console.log(`⊘ ${h.status}  ${h.hook.command} — ${h.reason}`);
 * }
 * for (const note of report.notes) console.log(note);
 * ```
 *
 * Nothing here needs a model or a key. The hooks it finds are the ones the
 * harness would load, so a hook that is present on disk but not registered is
 * absent from the report by construction — which is the correct answer, and the
 * one you would not get by globbing `hooks/*.sh`.
 *
 * ⚠️ It RUNS each reachable hook, and a hook is a program you did not
 * necessarily write, so every one runs isolated (as `trusted: false` runs a
 * hook) in `cwd`, or in `dir` when no `cwd` is given. A machine with no
 * sandbox refuses; `unconfinedBattery: { reason }` is the only bypass.
 *
 * @experimental Days old, with no consumer outside this repository. The REPORT
 * SHAPE is the part most likely to move — specifically whether `not-applicable`
 * stays one status or splits by cause, and whether the per-hook counts stay id
 * arrays. The prefix comes off when that shape survives sweeping several real
 * third-party repos unchanged; see docs/experimental.md.
 *
 * @param dir - the plugin or repo root to read hooks from.
 *
 * @beta
 */
export function experimental_runPluginGuards(
  dir: string,
  opts: RunPluginGuardsOptions = {},
): PluginGuardReport {
  return runPluginGuards(diskView(dir), opts);
}
export type {
  PluginGuardReport,
  SweptHook,
  SweptHookOutcome,
  // What the sweep found DECLARED but cannot drive — a `prompt`/`http`/
  // `mcp_tool`/`agent` action. Named here so `report.unmeasurable` is foldable.
  NonCommandHookAction,
  RunPluginGuardsOptions,
} from "../../verify-plugin-guards.js";

// Seed + read a compiled hook's NAMED STATE from a test. A throttled guard only
// does anything interesting against an OLD fact, and "old" is not something a
// test can produce by waiting. It is here and not on `testbud/hook` on purpose:
// `testbud/hook` is the only import a compiled hook may have, and its guarantee
// is that it hands out no writer. `StateFact` / `Duration` in these signatures
// are `testbud/hook`'s.
export { experimental_hookState } from "../../hook-state-store.js";
export type {
  HookStateHandle,
  SeedStateOptions,
} from "../../hook-state-store.js";
