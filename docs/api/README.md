# API by entry

vigiles ships one npm package with several **entries** (the `exports` of `package.json`). Each entry serves one audience, and each public name lives in exactly one entry, so you can pick the page by what you are doing and every name on it is imported from the path in the first column.

This table is the one list of entries. The Stability column is the entry's own ([STABILITY.md](../../STABILITY.md) says what each level promises): **stable** (depend on it) or **beta** (usable, may change in a minor release). A name that starts with `experimental_` can change in any release, whatever its entry.

For signatures and option types, see the generated [API reference](https://zernie.github.io/vigiles/api/). These pages say what each name is for and show the typical calls. What belongs to no single entry (picking a runner, the `Trace` model, imports and harness selection) is in the sections [below](#picking-a-runner), and the migration tables for renamed names are in [Migrating between versions](migrating.md). The task-first how-to is [Testing your harness](../harness-testing.md).

| Entry                            | Who it is for                                                                | Page                                             | Stability |
| -------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------ | --------- |
| `vigiles`                        | anyone testing a harness: run a hook, script or agent, assert with `check`   | [vigiles.md](vigiles.md)                         | stable    |
| `vigiles/eval`                   | measuring on a real model: A/B runs, skill trigger rates, reading the report | [eval.md](eval.md)                               | stable    |
| `vigiles/spec`                   | authors of a `.spec.ts` instruction-file spec                                | [spec.md](spec.md)                               | stable    |
| `vigiles/hook/testing`           | proving a guard blocks, and testing a compiled hook in process               | [hook-testing.md](hook-testing.md)               | stable    |
| `vigiles/harness/claude-code`    | tests that drive or read Claude Code specifically                            | [harness-claude-code.md](harness-claude-code.md) | stable    |
| `vigiles/harness/codex`          | tests that drive or read Codex specifically                                  | [harness-codex.md](harness-codex.md)             | stable    |
| `vigiles/harness/kit`            | authors of a new harness adapter                                             | [harness-kit.md](harness-kit.md)                 | stable    |
| `vigiles/vitest`, `vigiles/jest` | registering the vigiles matchers in vitest or jest (no names exported)       | [matchers.md](matchers.md)                       | stable    |

## Beta entries

Usable, but they may change in a minor release. Each page says so under its title.

| Entry                | Who it is for                                                     | Page                           | Stability |
| -------------------- | ----------------------------------------------------------------- | ------------------------------ | --------- |
| `vigiles/hook`       | authors of a compiled hook                                        | [hook.md](hook.md)             | beta      |
| `vigiles/fixtures`   | what a test runs against: tool stubs on PATH, disposable services | [fixtures.md](fixtures.md)     | beta      |
| `vigiles/rule-proof` | proving a linter rule actually fires on a planted pair            | [rule-proof.md](rule-proof.md) | beta      |

## Which entry do I import from?

- **"Does my hook block?"** `vigiles` (`runHook`, `check`, `assertChecks`).
- **"Does my skill fire, does my change help?"** declare it with `defineEval` from `vigiles`, run it with `npx vigiles eval`, or call the runners from `vigiles/eval`.
- **"I write the spec for my CLAUDE.md."** `vigiles/spec`.
- **"I write a hook that must not be wrong."** `vigiles/hook`, and test it with `vigiles/hook/testing`.
- **"Does my safety guard really block `rm -rf` and force-push, in every spelling?"** `vigiles/hook/testing` (`runGuardrail`, `guardrail`).
- **"I am teaching vigiles a new harness."** `vigiles/harness/kit`.

## Picking a runner

Four runners, keyed on the question you actually have. The first three are free
and deterministic; only the last needs a model.

| Your question                                                  | Runner                                                  | Result              | Cost                |
| -------------------------------------------------------------- | ------------------------------------------------------- | ------------------- | ------------------- |
| does my **helper script** do what it claims?                   | `runScript`                                             | `ScriptRunResult`   | free                |
| does my **hook** block what it says it blocks?                 | `runHook`                                               | `HookRunResult`     | free                |
| does the **assembled harness** behave (hooks+settings+skills)? | `runHarnessTest`                                        | `HarnessTestResult` | free, needs the CLI |
| does the **real model** pick my skill / do the job?            | `measureTriggerRate` / `runEval` evals (`vigiles eval`) | reports             | **paid**            |

`runHarnessTest` is deterministic and **free** despite its `model:` field — those
are _scripted_ turns (`ModelTurn[]`) served by a mock. Nothing reaches a real
model at that tier.

**`runScript` is the primitive; `runHook` is it plus the hook protocol** (event →
stdin, exit code → allow/deny). A **hook** has a _decision_; a **script** has
_effects_ — so `ScriptRunResult` deliberately carries no `decision` field.

**Both streams, always.** `ScriptRunResult`, `HookRunResult` and
`HarnessTestResult` all carry `stdout` **and** `stderr`. That matters more than
it looks: advisory output — including vigiles's own compiled-hook `notice()` —
goes to **stderr**, so a hand-rolled `execFileSync` runner (which returns stdout
alone on success) silently deletes it and reports a healthy react hook as dead.

**`filesWritten` is `undefined` until something records it.** Writes are captured
by diffing the work dir, which only a confined run does. `undefined` means
"nobody looked"; `[]` means "looked, wrote nothing" — `check.writes` fails on
the former instead of passing vacuously.

## The `Trace` model

Every tier produces one **`Trace`**: the observable record of a run. A
`runHarnessTest` result _is_ a `Trace`, and so is the `ctx` handed to a `runEval`
`measure` or check. Its fields:

| Field           | What it holds                                                      |
| --------------- | ------------------------------------------------------------------ |
| `toolCalls`     | every tool the agent invoked (name + input)                        |
| `hooks`         | each `HookFire` — `name`, `event`, `exitCode`, `blocked`, `output` |
| `output`        | the agent's final answer                                           |
| `modelRequests` | what actually reached the model (did injected context land?)       |
| `turns`         | number of agent turns                                              |
| `file(p)`       | read a file from the post-run filesystem                           |
| `sh(cmd)`       | run a shell command against the post-run filesystem (eval ctx)     |
| `usage`         | `{ costUsd, durationMs, inputTokens, outputTokens }` (eval)        |

`trace.hooks` is **recorded**, not inferred: each `HookFire` comes from the CLI's
stream events, so a test asserts a hook _actually_ fired and blocked — no marker
file the hook had to write. The stream is always captured, on the harness and eval tiers alike; a check
over a run that captured nothing throws instead of passing.

## Where the reference lives

Each part of the testing reference sits on the page of the entry its names are
imported from:

| Topic                                              | Page                                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| assertions, the `check` vocabulary, `assertChecks` | [`vigiles`: how checks work](vigiles.md#how-checks-work)                                            |
| testing a compiled hook in process                 | [`vigiles/hook/testing`](hook-testing.md#test-a-compiled-hook-in-process)                           |
| the guard battery (`runGuardrail`, `disasters`, …) | [`vigiles/hook/testing`](hook-testing.md#prove-a-guard-blocks-every-disaster)                       |
| a subagent's typed outcome                         | [`vigiles/spec`](spec.md#assert-a-subagents-outcome-without-a-model-judge)                          |
| vitest / jest matchers                             | [matchers](matchers.md)                                                                             |
| `measureTriggerRate` options                       | [`vigiles/eval`](eval.md#measuretriggerrate-options)                                                |
| `runEval`: arms or one, `checks` or `measure`      | [`vigiles/eval`](eval.md#runeval-one-runner-two-choices)                                            |
| significance and regression gating                 | [`vigiles/eval`](eval.md#significance--regression-gating)                                           |
| the selection-collision matrix (Claude Code only)  | [`vigiles/harness/claude-code`](harness-claude-code.md#catch-one-skill-stealing-a-siblings-prompts) |

## Imports &amp; harness selection

**One door per reader.** Every public name lives behind exactly one entry; the
[API by entry](#api-by-entry) index lists them, each with its page.

**In a `*.eval.mjs` file the runners below are DECLARED, not called** —
`export default defineEval({ measure: spec })` — because importing a file that
calls one spends real money. See
[eval files describe their eval](../harness-testing.md#eval-files-describe-their-eval).

**The testing surface splits by reader, not by test tier.** The package root is
the free testing surface; there is no `vigiles/test` — the bare package name _is_
the testing surface — and the old `vigiles/unit` / `vigiles/integration` /
`vigiles/e2e` / `vigiles/testing` barrels are gone. Tiers were never a property
of the module graph: express them where they belong, in test-file naming and
runner config (`vitest --project integration`), the way `@playwright/test` does.

**Every runtime export on `vigiles/eval` that can call a model is named `paid_`.** The import path
warns once, at the top of the file; the name warns at every call site, which is
where the money is spent. Same device the package already uses for
`experimental_` on every call site. ⚠️ The prefix overstates slightly —
`paid_judged(rubric, { judge: myFn })` runs your function and bills nothing, and
the `measure*` family takes an injectable `evalDriver`; only the DEFAULT path
calls a model. `metered_` would be exact but reads a beat slower, and a warning
that isn't absorbed at a glance isn't a warning. Types are **not** prefixed: a
type cannot be called, so it cannot bill.

Two consequences worth stating plainly:

- **Free is not fast.** `runHarnessTest` spawns a real `claude` under the sandbox
  and can take ~40 seconds. It bills nothing, so it is on the free root, and the
  import no longer warns you about the wall clock.
- **The report readers are free and unprefixed, on `vigiles/eval`.** `compare`,
  `assertRates`, `assertNoRegression` and friends read a report without running
  anything; their only reader just ran an eval, so they sit beside the runners.
  To forbid spending in CI, match the `paid_*` names, not the door. The report
  TYPES (`EvalReport`, `EvalSpec`, …) are on `vigiles`, since `defineEval`
  speaks them too.

**Selecting a harness.** The runners (`runHook`, `runHarnessTest`, `runEval`) are
harness-agnostic; `runHarnessTest` takes the adapter as its first argument:

```ts
import { runHarnessTest } from "vigiles";
import { claudeCodeAdapter } from "vigiles/harness/claude-code";
import { codexAdapter } from "vigiles/harness/codex";

const spec = { project: { dir: "." }, model: [{ text: "done" }] };
await runHarnessTest(claudeCodeAdapter, spec); // Claude Code
await runHarnessTest(codexAdapter, spec); // a second harness
```

`codexAdapter` comes from `vigiles/harness/codex`. Nothing in `vigiles` changes
when the harness changes; unused adapters tree-shake out. The CLI can't take an
import, so it **auto-detects** the harness from the repo. For the full
adapter/import model and the capability matrix, see
[`docs/harnesses.md`](../harnesses.md).

## See also

- [Testing your harness](../harness-testing.md): the task-first how-to guide.
- [`docs/harnesses.md`](../harnesses.md): harness selection and the capability matrix.
- [Migrating between versions](migrating.md): the migration tables for renamed names.
