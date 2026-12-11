# Migrating between versions

The migration tables for names the testing API and the adapter kit renamed or moved, with what to write instead.

## The battery's bypass refuses what it cannot honour

`runGuardrail` and `experimental_runPluginGuards` parse `unconfinedBattery`
once, before any case runs, for a compiled hook and a command string alike.
Beside it, an option that needs the sandbox is a type error, and a
`TypeError` naming both options in plain JavaScript. Each used to be dropped
silently while every case ran unconfined.

| Was                                                                                       | Write instead                                                                                                        |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `unconfinedBattery` beside `sandbox: "strict"`                                            | drop one: `"strict"` refuses every unconfined run                                                                    |
| `unconfinedBattery` beside `recordEgress: true` or `egress`                               | drop one: both need the sandbox's proxy                                                                              |
| `unconfinedBattery` beside `writable`                                                     | drop one: `writable` widens a sandbox the bypass turns off                                                           |
| one options object shared by a confined run and an unconfined one (`writable` always set) | build each run's options on its own: the type is a union, `BatteryBypassOption`, so the bypass arm has no `writable` |
| `interface X extends RunGuardrailOptions` (or `RunPluginGuardsOptions`)                   | `type X = RunGuardrailOptions & { … }`: both are type aliases now, and an interface cannot extend a union            |

## Migrating to v70: one `sandbox` option, `userSettings`

Every runner (`runHook`, `runScript`, `runHarnessTest`, `runEval`,
`measureTriggerRate`) takes the same `sandbox` value, parsed once before
anything runs: `"auto"` (the default), `"strict"`,
`{ external: "<what isolates it>" }` or `{ dangerouslyUnsandboxed: "<why>" }`.
A removed spelling is a type error, and a `TypeError` naming the replacement in
plain JavaScript.

| Was                                                                                           | Write instead                                                                                                                                   |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox: { off: "<why>" }`                                                                   | `sandbox: { dangerouslyUnsandboxed: "<why>" }`                                                                                                  |
| `sandbox: false`                                                                              | `sandbox: { dangerouslyUnsandboxed: "<why>" }`: the reason is printed with the run                                                              |
| an opt-out because a container or a throwaway VM already isolates the run                     | `sandbox: { external: "<what isolates it>" }`; under `TESTBUD_EXPECT_SANDBOX=1` it runs only where a container or hosted-runner marker is found |
| an opt-out beside `writable` (it was dropped silently)                                        | drop one: `writable` exists only inside the sandbox, so the pair is a `TypeError`                                                               |
| a `runEval` opt-out beside `env: { kind: "local", inherit: "all" }` (it was dropped silently) | drop one: `inherit: "all"` already runs without the sandbox, so the pair is a `TypeError`                                                       |
| `runHarnessTest({ settings })`                                                                | `runHarnessTest({ userSettings })`: the user layer of the run's throwaway HOME, never the project                                               |
| `userSettings` on a spec typed over two harnesses                                             | type the spec over one harness: a settings record is one harness's format                                                                       |
| an eval arm's `settings` on a harness that takes no settings file for one run                 | put what it holds in the arm's project: `runEval` now refuses the arm before trial 1                                                            |
| the `SandboxMode` type                                                                        | `SandboxOption`                                                                                                                                 |

`EvalArm.settings` keeps its name. `EvalArm<A>` takes an adapter type, so an
arm typed over two harnesses refuses `settings` at compile time; nothing infers
`A` from a spec, so the runtime check above is what catches the rest.

## Migrating to the sandbox default

`runHook` and `runScript` run your own code in the sandbox (srt: Seatbelt on
macOS, bubblewrap on Linux). Where the sandbox cannot run, they refuse and
name the fix. Only your own `sandbox: { dangerouslyUnsandboxed: "<why>" }` runs code without it.
A confined run reads what you can, minus credential stores; writes only a
scratch directory, its `cwd` and any `writable` paths; and reaches no
network. A deny in the sandbox counts only when the hook lets a harmless
canary through, and testbud never re-runs a hook outside the sandbox to find
out more.

| What turns red                                                                | Write instead                                                                                    |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| a hook that writes outside scratch and `cwd`                                  | `writable: ["/abs/dir"]` (a credential store is a `TypeError`)                                   |
| a hook that needs the network                                                 | `egress: { allow: ["host"] }`                                                                    |
| a fail-closed guard the sandbox breaks (`verdict: "inconclusive"`)            | give it what it needs, or fix its fail-closed branch                                             |
| a guard that denies every call, or keys on the tool name only                 | declare its `condition`, or `sandbox: { dangerouslyUnsandboxed: "<why>" }`                       |
| a test on a machine with no working sandbox (it now throws)                   | install what the error names, or `sandbox: { dangerouslyUnsandboxed: "<why>" }`                  |
| a test asserting `filesWritten === undefined`                                 | `sandbox: { dangerouslyUnsandboxed: "<why>" }` for that run, or assert the list                  |
| `r.blocked` on a timed-out or inconclusive run (it now throws)                | `r.verdict`                                                                                      |
| `sandbox: false`                                                              | `sandbox: { dangerouslyUnsandboxed: "<why>" }` (`false` is a `TypeError` since v70)              |
| `sandbox: false` (or `{ off }`) beside `recordEgress`/`egress`                | drop one: both need the sandbox, so the pair is a `TypeError`                                    |
| a machine that must never run unconfined                                      | set `TESTBUD_EXPECT_SANDBOX=1`: a run without the sandbox refuses                                |
| `runGuardrail` on a machine with no working sandbox (it now throws)           | install what the error names, or `unconfinedBattery: { reason }`                                 |
| `runGuardrail(hook, set, { sandbox: { off } })` to skip the sandbox           | `unconfinedBattery: { reason }`: `sandbox` does not move the battery                             |
| a `runHarnessTest` whose own hooks write outside the run or reach the network | `sandbox: { dangerouslyUnsandboxed: "<why>" }` for that run: an inline world is confined now too |
| a `runHarnessTest` with a plugin extension and `sandbox: false` (now refused) | `sandbox: { dangerouslyUnsandboxed: "<why>" }`: someone else's code needs the reason             |

## Migrating to `HookRunResult.verdict`

A `runHook` result names its decision in `verdict`: `"blocked"`, `"allowed"`,
`"timed-out"` or `"inconclusive"`. `blocked: false` is also what a run with no
decision reports, so a test that reads it can pass having seen nothing.

| Was                                            | Write instead                                                     |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| `assert.ok(r.blocked)`                         | `assert.equal(r.verdict, "blocked")`                              |
| `assert.ok(!r.blocked)`                        | `assert.equal(r.verdict, "allowed")`                              |
| `row.blocked` on a `runGuardrail` row          | `row.run` first: `"timed-out"` and `"inconclusive"` are no answer |
| `h.notRun` from `experimental_runPluginGuards` | `h.timedOut` and `h.inconclusive` hold the unanswered ids now     |

## Migrating to v67

v67 groups the adapter kit's helpers into three objects in `testbud/harness/kit`,
each with a declared type (`ConformanceKit`, `LayoutHelpers`, `SettingsCodecs`).
The functions behave as before.

| Removed                             | Write instead                           |
| ----------------------------------- | --------------------------------------- |
| `assertAdapterConformance(adapter)` | `conformance.assert(adapter)`           |
| `runAdapterConformance(adapter)`    | `conformance.run(adapter)`              |
| `assertAdapterLoadsHooks(adapter)`  | `conformance.assertLoadsHooks(adapter)` |
| `surfaceDirs(layout)`               | `layouts.surfaceDirs(layout)`           |
| `executableSourceDirs(layout)`      | `layouts.executableSourceDirs(layout)`  |
| `layoutClaims(layout, path)`        | `layouts.claims(layout, path)`          |
| `jsonSettingsCodec`                 | `settingsCodecs.json`                   |
| `tomlSettingsCodec`                 | `settingsCodecs.toml`                   |

## Migrating `runHarnessTest`

`runHarnessTest` takes the adapter first and one `project`. The run happens in a
byte copy of that project, under a clean throwaway HOME; the harness loads the
project's own settings, hooks and skills natively. There are no aliases: the old
keys are a type error, and a refusal in plain JavaScript.

| Removed                                        | Write instead                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `runHarnessTest({ … })` with no adapter        | `runHarnessTest(claudeCodeAdapter, { … })`                                                |
| `runHarnessTest({ adapter: codexAdapter, … })` | `runHarnessTest(codexAdapter, { … })`                                                     |
| `plugin: "./p"` / `pluginDir: "./p"`           | `extensions: [{ kind: "plugin", dir: "./p" }]`                                            |
| `skillsDir: ".claude/skills"`                  | `project: { dir: "." }` (the project's own skills load natively)                          |
| `fixture: { "a.txt": "…" }`                    | `project: { files: { "a.txt": "…" } }`                                                    |
| your repo as the working directory             | `project: { dir: "." }`                                                                   |
| `transcript: true`                             | nothing: the stream is always captured                                                    |
| a check that passed on a run it could not read | the check is _unknown_ and the assertion throws; `verdict: "pass" \| "fail" \| "unknown"` |

## Migrating to v66

v66 removes public names that had another public way in, and types no public
signature uses. Nothing behaves differently.

| Removed                                                       | Write instead                                                                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `parseClaudeRun` from `testbud/harness/claude-code`           | `paid_claudeEvalDriver.parse` from `testbud/eval`                                                                |
| `parseCodexRun` from `testbud/harness/codex`                  | `(await codexAdapter.harnessTestDriver()).parseRun`                                                              |
| `codexLiveDriver` from `testbud/harness/codex`                | `await codexAdapter.liveDriver()`                                                                                |
| the types `Refused`, `EnforcementRef`, `KitSet`, `DockerExec` | no replacement: no public signature uses them; inline the shape if you named one                                 |
| the type `AuthoredPurity`                                     | `AuthoredPurity` from `testbud/spec`: the `purity` of a skill or subagent spec names it, so v67 exports it again |

## Migrating to v57

v57 spawns a real model only inside a testbud runner: `npx testbud eval <file>`,
the consented half of `testbud audit`, or the one programmatic door,
`paid_runEval(defineEval({ … }))`. Anywhere else the spawn throws "testbud
refused to spawn a model … outside a testbud runner". Before, a direct
`paid_runEval(spec)` call returned a report and exited 0 on a broken trial while
`testbud eval` exited 1 for the same eval (vigiles#416); now both share one code path.
`paid_runEval` takes an eval description (what `defineEval` returns), never
throws on a failed run, returns `{ kind: "passed" | "measured" | "failed" | "skipped" |
"refused" }` (`passed`, `measured` and `failed` carry `report`; `measured` means
no `assert` was declared, so nothing could fail the run), and sets
`process.exitCode` as `testbud eval` would exit. There are no aliases.

| Removed in v57                                                           | Write instead                                                                                                                                                              |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `paid_runEval(spec)`                                                     | an eval file: `export default defineEval({ runEval: spec, assert })`, run by `npx testbud eval <file>`; in a script, `paid_runEval(defineEval({ runEval: spec, assert }))` |
| `paid_measureTriggerRate(spec, opts)`, incl. its `evalDriver` option     | `defineEval({ measureTriggerRate: spec, evalDriver, assert })` in a `*.eval.mjs` file                                                                                      |
| `paid_measureSelectionMatrix(dir, opts)`                                 | `defineEval({ measureSelectionMatrix: { pluginDir: dir, ...opts }, assert })`; `assertNoCollision` stays on `testbud/harness/claude-code`                                  |
| a standalone `paid_judge(…)`, or `paid_judged(…)` with its default judge | call it inside an eval's `measure` or `checks`; outside a runner it refuses (an injected `judge` spawns nothing and still runs)                                            |
| a top-level `await` of any runner in an eval file                        | `export default defineEval({ … })` (already refused at load)                                                                                                               |
| `node <file>.eval.mjs`                                                   | `npx testbud eval <file>`                                                                                                                                                  |

```ts
import { defineEval } from "testbud";
import { paid_runEval } from "testbud/eval";

const outcome = await paid_runEval(defineEval({ runEval: spec, assert }), {
  trials: 3,
});
// outcome.kind: "passed" | "measured" | "failed" | "skipped" | "refused"
```

A skip prints `SKIPPED: <reason>` and sets no exit code.

## Migrating to v55

v55 makes `paid_runEval` the one task runner of `testbud/eval`. `paid_measure`
(one configuration scored by `checks`) and `paid_measureArms` (several scored by
`checks`) were the same operation under other names, so they are gone, with
their `defineEval` keys. A `runEval` spec now takes `arms` or none (one arm,
named `"default"`, configured at the top level), and `checks` or `measure(ctx)`
— exactly one of each, a type error and a refusal before the first trial in
plain JavaScript. The report is one `EvalReport` either way, and every reader
takes it. There are no aliases.

| Removed in v55                                                                                    | Write instead                                                                                                                               |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `paid_measure({ pluginDir, task, checks, … })`                                                    | `defineEval({ runEval: { env, pluginDir, task, checks, … } })` — no `arms`; read `report.arms.default` (v57: a bare spec is refused)        |
| `paid_measureArms({ arms, task, checks, … })`                                                     | `defineEval({ runEval: { env, arms, task, checks, … } })`                                                                                   |
| `defineEval({ measure: … })` / `defineEval({ measureArms: … })`                                   | `defineEval({ runEval: … })` — the same spec, plus `env`; `testbud eval` names the rewrite for a file that still has the old key            |
| the default `model: "sonnet"`                                                                     | `paid_runEval` defaults to `"haiku"`: set `model: "sonnet"` to keep measuring the same thing                                                |
| no `env` (the run inherited your HOME and environment)                                            | `env` is required: `{ kind: "local", inherit: "none" }`, or `{ kind: "local", inherit: "all", reason }` for what the old runners did        |
| the per-trial context check off                                                                   | on, as for every `runEval`: a trial whose instruction files missed the model is not scored; `experimental_contextCheck: false` turns it off |
| `report.n` / `report.perCheck[i].rate` / `.se` / `.passK`                                         | `report.arms.default.runs` / `.metrics[label]` / `.stats[label].se` / `.stats[label].passK` — the label is the check's, e.g. `tool(Bash)`   |
| `report.namespace` (`CheckReport`)                                                                | `report.arms[arm].namespace`                                                                                                                |
| `compareCheck(report, base, arm, i)` (internal, from `dist/eval.js`)                              | `compare(report, base, arm)[label]` — `{ gap, significant, verdict }`; `Object.keys(report.checks)` lists the labels in order               |
| `assertRates(checkReport, { min, per })`                                                          | `assertRates(report, { arm?, min, per })` — `arm` may be left out when the report has one; with `metric` it gates that one metric           |
| types `MeasureSpec`, `ArmsMeasureSpec`, `CheckReport`, `ArmsCheckReport`, `CheckRate` (`testbud`) | `EvalSpec` and `EvalReport` (whose `checks` maps each label to its `CheckJSON`)                                                             |
| type `CheckRateGate` (`testbud/eval`)                                                             | `ArmRateGate`, without `metric`                                                                                                             |

Two fixes ride along. `assertImproves` and `compare` read every metric as
higher-is-better, so a cheaper arm was a loss on a `cost` metric: pass
`lowerIsBetter: true` to `assertImproves` (it flips the verdict and the `by`
margin) and `lowerIsBetter: ["cost"]` to `compare`. And a lock over a
`checks`-scored eval now goes stale when the checks change, since the replayed
report is their scores.

## Migrating to v53

v53 makes every public name say its role (#418, #518): a runner is
`run<What>()` and returns a result, a value (an input, a case set) is a noun, a
check is named after what it observes with the constraint in its options, and
`assertChecks` / `toPass` are the one place that throws. The exceptions: a gate
over an aggregate report (`assertRates`, …), an assertion that narrows a type
(`experimental_assertAgentOk`, …), and the authoring vocabularies
`testbud/spec` / `testbud/hook`. The guard battery got the same shape: WHICH
cases run is a value you pass. On `testbud/hook/testing` unless noted. There
are no aliases.

| Removed in v53                                                                                                               | Write instead                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verifyGuardrail(hook, opts)`                                                                                                | `runGuardrail(hook, cases?, opts?).rows` — the result is `{ kind, hook, rows }`                                                                                         |
| `assertGuardrail(hook, opts)`                                                                                                | `assertChecks(runGuardrail(hook, cases?, opts?), [guardrail()])` (`assertChecks` from `testbud`)                                                                        |
| options `events` / `categories` / `spellings` / `harmless`                                                                   | `runGuardrail(hook, disasters({ events, categories, spellings, harmless }))`                                                                                            |
| option `experimental_targetRepo: { command, blocked, allowed, forms }`                                                       | `runGuardrail(hook, experimental_crossRepo({ command, blockIn, allowIn, forms }))`                                                                                      |
| `experimental_alternateSpellings(events)`                                                                                    | `disasters({ events }).spellings`                                                                                                                                       |
| `experimental_harmlessTwins(events)`                                                                                         | `disasters({ events }).harmless`                                                                                                                                        |
| `[...experimental_alternateSpellings(DISASTER_CATALOG), mine]`                                                               | `const d = disasters(); runGuardrail(hook, { ...d, spellings: [...d.spellings, mine] })`                                                                                |
| type `VerifyGuardrailOptions`                                                                                                | `RunGuardrailOptions` (how to run) + `DisasterCasesOptions` (which disasters)                                                                                           |
| type `GuardrailResult` (a row)                                                                                               | `DisasterRow`; the runner's result is `GuardrailRunResult`                                                                                                              |
| types `TargetRepoResult` / `TargetRepoCases` / `TargetRepoEvent` / `TargetRepoFixture` / `TargetRepoForm` / `TargetRepoSide` | `CrossRepoRow` / `CrossRepoSetup` (input; `CrossRepoCases` is the built set) / `CrossRepoEvent` / `CrossRepoFixture` / `CrossRepoForm` / `CrossRepoSide`                |
| `experimental_assertHookDenies(h, e)` / `…Allows` / `…Notices(h, e, m?)` / `…Silent`                                         | `assertChecks(runHookProgram(h, e), [experimental_decision("deny" \| "allow" \| "notice" \| "silent", m?)])` — `runHookProgram` on this entry is now the counted runner |
| `experimental_verifyPluginGuards(dir, opts)` (type `VerifyPluginGuardsOptions`)                                              | `experimental_runPluginGuards(dir, opts)` (type `RunPluginGuardsOptions`)                                                                                               |
| `check.hookFired(event, { blocked })` (`testbud`)                                                                            | `check.hook(event, { blocked })` — the serialized `kind` is now `hook`                                                                                                  |
| `check.egressOnly(hosts)` / `check.egressOnly([])` (`testbud`)                                                               | `check.egress({ only: hosts })` / `check.egress({ none: true })` — `kind` is now `egress`                                                                               |
| `check.skillContract(dir)` (`testbud`)                                                                                       | `readSkillContract(dir)` (`testbud`) — a reader, not a check                                                                                                            |
| `measureSelectionMatrix` (`testbud/harness/claude-code`)                                                                     | `paid_measureSelectionMatrix` — it calls a model; the `defineEval` key stays `measureSelectionMatrix`                                                                   |
| `codexEvalDriver` (`testbud/harness/codex`)                                                                                  | `paid_codexEvalDriver` — it drives a real `codex exec` turn                                                                                                             |
| `checkAdapterConformance` (`testbud/harness/kit`)                                                                            | `runAdapterConformance` — a runner returning `ConformanceResult`                                                                                                        |
| `parseShellCommand`, `parseFilePath`, `leafCommandsNormalized` (`testbud/hook`)                                              | none: internal. A hook reads `e.command` / `e.path`, which the runtime already parsed; an `e.command` method (`runs`, `touches`, …) is the vocabulary                   |

The check fails, each in its own words, where the old assertion threw: a hook
that never ran ("NEVER RAN"), a case it never answered ("NOT RUN"), and a
cross-repository crossing whose control failed ("NOT A VERDICT"). Combining a
cross-repository set with `cwd` still throws; combining it with the disaster
options can no longer be written. The `forms` of `experimental_crossRepo` are
checked when the set is built, not when it runs.

## Migrating to v52

v52 pays down the export budget (zernie/vigiles#518): a check takes OPTIONS
instead of spawning a sibling, and the eval readers fold into the gates they
fed. There are no aliases: the old names are gone.

| Removed in v52                                                  | Write instead                                                                             |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `check.wrote(p)`                                                | `check.writes({ include: [p] })`                                                          |
| `check.didNotWrite(p)`                                          | `check.writes({ none: [p] })`                                                             |
| `check.noWrite(p)`                                              | `check.writes({ none: [p] })` — a string is now an EXACT path; use a RegExp for a pattern |
| `check.wroteOnly(list)`                                         | `check.writes({ only: list })` — the same, exact strings or RegExps                       |
| `check.blocked()`                                               | `check.hook(event, { blocked: true })` — the input must name `hook_event_name`            |
| `check.allowed()`                                               | `check.hook(event, { blocked: false })` — now FAILS on a hook that never ran              |
| `check.toolWith(n, args)`                                       | `check.tool(n, { with: args })`                                                           |
| `check.notTool(n)` / `check.notTool(n, args)`                   | `check.tool(n, { max: 0 })` / `check.tool(n, { with: args, max: 0 })`                     |
| `experimental_replyCount(m, { min, max })` (`testbud`)          | `check.turns({ matching: m, min, max })`                                                  |
| `experimental_eachReply(m)` (`testbud`)                         | `check.output(m, { eachReply: true })`                                                    |
| `experimental_assertAgentErr(out, c)` (`testbud/spec`)          | `assertChecks({ output: out }, [check.experimental_agentResult("err", c)])`               |
| `experimental_assertAgentResult(out, pred, c)` (`testbud/spec`) | `assertChecks({ output: out }, [check.experimental_agentResult(pred, c)])`                |
| `assertTriggerRate(report, gate)` (`testbud/eval`)              | `assertRates(report, gate)` — an empty gate now fails                                     |
| `readBaseline(path)` + `assertNoRegression(r, baseline, opts)`  | `assertNoRegression(r, { baseline: path, ...opts })` — a missing file fails               |
| `writeBaseline(path, reports)` (`testbud/eval`)                 | `assertNoRegression(reports, { baseline: path, update: true })`                           |

`ParsedAgentResult`, the type a predicate receives, moved from `testbud/spec` to
`testbud` with the check that uses it. `experimental_assertAgentOk` stays on
`testbud/spec`: it throws, so the success value it returns is narrowed. Check
`kind`s in a serialized report changed with the names (`toolWith` / `notTool` →
`tool`, `wrote` / `didNotWrite` / `noWrite` / `wroteOnly` → `writes`,
`blocked` / `allowed` → `hookFired`, `replyCount` → `turns`, `eachReply` →
`output`), so an `assertRates` `per:` keyed by an old kind needs the new one.

## Migrating to v51

v51 renames the entry points by audience and nests two families. There are no
aliases: the old paths stop resolving.

| Removed in v51        | Write instead                 |
| --------------------- | ----------------------------- |
| `testbud/battery`     | `testbud/hook/testing`        |
| `testbud/hook-test`   | `testbud/hook/testing`        |
| `testbud/claude-code` | `testbud/harness/claude-code` |
| `testbud/codex`       | `testbud/harness/codex`       |
| `testbud/adapter`     | `testbud/harness/kit`         |

`testbud`, `testbud/spec`, `testbud/eval`, `testbud/rule-proof`, `testbud/hook`,
`testbud/fixtures`, `testbud/vitest` and `testbud/jest` do not move. Every name
keeps its entry, so only the import path changes.

## Migrating to the v50 assertion form

| Removed in v50                                                                                                                                                                                                  | Write instead                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `assertToolUsed(r, n)` / `usedTool(t, n)`                                                                                                                                                                       | `check.tool(n)`                                                              |
| `assertToolNotUsed(r, n)`                                                                                                                                                                                       | `check.tool(n, { max: 0 })`                                                  |
| `assertToolCount(r, n, b)` / `toolCount(t, n)`                                                                                                                                                                  | `check.tool(n, { min, max })`                                                |
| `assertToolSequence(r, [a, b])`                                                                                                                                                                                 | `check.toolSequence([a, b])`                                                 |
| `assertToolUsedWith(r, n, fn)` / `toolUsedWith`                                                                                                                                                                 | `check.tool(n, { with: args })`, or `check(name, fn)`                        |
| `assertToolCalls(r, fn, msg)`                                                                                                                                                                                   | `check(msg, (t) => fn(t.toolCalls))`                                         |
| `assertSkillResolved(r, id)` / `skillResolved`                                                                                                                                                                  | `check.skill(id)` — and `fired: check.skill(id)`                             |
| `assertOutputContains(r, x)` / `outputContains`                                                                                                                                                                 | `check.output(x)`                                                            |
| `assertRequestContains(r, x)` / `requestContains`                                                                                                                                                               | `check.received(x)`                                                          |
| `assertHookFired(r, e, { blocked })` / `hookBlocked`                                                                                                                                                            | `check.hook(e, { blocked })`                                                 |
| `assertCreated(r, p)` / `assertNotCreated(r, p)`                                                                                                                                                                | `check.writes({ include: [p] })` / `check.writes({ none: [p] })`             |
| `assertHookBlocked(r)` / `assertHookAllowed(r)`                                                                                                                                                                 | `check.hook(event, { blocked: true })` / `{ blocked: false }`                |
| `assertDelivered(r)`                                                                                                                                                                                            | `check.delivered()`                                                          |
| `assertEgressOnly(r, list)`                                                                                                                                                                                     | `check.egress({ only: list })` (`[]` = no egress)                            |
| `assertNoWrite(r, p)` / `assertWroteOnly(r, list)`                                                                                                                                                              | `check.writes({ none: [p] })` / `check.writes({ only: list })`               |
| a flat check — `tool(…)`, `toolWith`, `notTool`, `onlyTools`, `skill`, `output`, `received`, `hookFired`, `blocked`, `allowed`, `wrote`, `didNotWrite`, `mcp`, `subagent`, `turns`, `cost`, `latency`, `tokens` | the same name on `check`: `check.tool(…)` (the v52 table below folds some)   |
| `inputTokens({ max })` / `outputTokens({ max })`                                                                                                                                                                | `check.tokens({ maxInput })` / `check.tokens({ maxOutput })`                 |
| `cacheTokens({ maxCreation, maxRead })`                                                                                                                                                                         | `check.tokens({ maxCache })` (written + served)                              |
| `skillContract(dir)`                                                                                                                                                                                            | `readSkillContract(dir)` (v53)                                               |
| `fileToolEvents(path)` from `testbud`                                                                                                                                                                           | `fileToolEvents(path)` from `testbud/claude-code`                            |
| `experimental_stub` from `testbud`                                                                                                                                                                              | `experimental_stub` from `testbud/fixtures`                                  |
| `experimental_startServices`, `experimental_dockerRuntime` from `testbud`                                                                                                                                       | the same names from `testbud/fixtures`                                       |
| `experimental_outputStyleArms` from `testbud`                                                                                                                                                                   | `experimental_outputStyleArms` from `testbud/eval`                           |
| `loadHook`, `assertHookDenies/Allows/Notices/Silent` from `testbud`                                                                                                                                             | `experimental_loadHook`, `experimental_assertHook*` from `testbud/hook-test` |
| `runHookProgram`, `RawHookEvent`, `HookProgramOutcome` from `testbud/hook`                                                                                                                                      | the same names from `testbud/hook-test`                                      |

Each goes in `assertChecks(r, [ … ])`, `expect(r).toPass(…)`, or a `runEval`'s
`checks` / a trigger-rate `fired:`.
