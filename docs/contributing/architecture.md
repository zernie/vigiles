# How vigiles stops a defect

For contributors. Read this before you add a check, change a rule's severity, or touch what a command prints. It answers one question: **when someone gets their harness wrong, which part of vigiles stops it, and how strongly?**

It describes what is built. The user-facing versions are [Commands & how they relate](../commands-and-how-they-relate.md) and [What vigiles catches](../what-vigiles-catches.md). The engine's target shape is in `src/CLAUDE.md`, the one place this public repo keeps unbuilt internals.

## The map: two ladders, three rungs each

vigiles answers two different questions, so it has two ladders. Each ladder has the same three rungs, and every rung is opt-in and stronger than the one before it:

```
                    SEE                     CHECK                       PREVENT
                    shows it,               fails CI on it              it cannot happen
                    never fails

ARE THE FILES       1. audit           →    2. lint               →     3. compile
RIGHT?              local report            the CI gate                 the wrong file is
                                            (same rules as audit)       never written

DOES THE AGENT      4. run ledger      →    5. harness tests      →     6. compiled hooks
BEHAVE RIGHT?       what the hooks and      runHook → harness test      the forbidden action is
                    runners saw, locally    → eval                      denied at loop time
```

- **Ladder 1** checks the harness _as written_: instruction files, skills, agents, settings, hooks, `.mcp.json`.
- **Ladder 2** checks what happens _when the agent runs_.
- The ladders do not stack. Compiled hooks are not "stronger than compile". They guard a different thing.

Every step below uses the same card: **you opt into · it guarantees · it cannot · built on · where it lives**.

## Ladder 1: are the files right?

### 1. `audit` (see)

|                    |                                                                                                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **you opt into**   | nothing: `npx vigiles audit`                                                                                                                                                                                                                      |
| **it guarantees**  | every finding `lint` would report, graded into four scored rings (Truthfulness, Triggering, Structure, Safety) and two advisory ones (Tested, Evaluated); a deterministic read, identical on every OS, that writes nothing and runs no one's code |
| **it cannot**      | stop anything: nothing fails                                                                                                                                                                                                                      |
| **built on**       | `audit-side-effect-free`: the two checks that execute (live MCP, trigger rate) run only after a human's interactive yes; `measured-before-it-counts`: only a measured rule counts in the score                                                    |
| **where it lives** | `src/audit-score.ts` (rings), `src/audit-report.ts` (the `AuditReport` JSON everything renders from), `report/` (the HTML page), `decideExecute` in `src/scan-trigger-suggest.ts` (the consent)                                                   |

### 2. `lint` (check)

|                    |                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **you opt into**   | a CI step (`vigiles lint`, or the GitHub Action); `init` writes `"extends": "vigiles:recommended"`                                          |
| **it guarantees**  | a finding at `error` cannot merge; deterministic, free, no model; reads the whole harness, compiled files included                          |
| **it cannot**      | stop a mistake from being written; judge behaviour                                                                                          |
| **built on**       | `one-detector-no-drift` (the same rules as `audit`), `lint-rule-calibration` (severity tracks confidence)                                   |
| **where it lives** | the rule set `src/rules/index.ts`, one doc per rule in `docs/rules/`, findings through `emitFinding` (`src/lint-findings.ts`), `action.yml` |

`lint` has its own opt-in steps inside it, by **rule group** (`src/rules/groups.ts`):

| group          | what its rules find                    | in `lint`                                         | in `audit`          |
| -------------- | -------------------------------------- | ------------------------------------------------- | ------------------- |
| `structural`   | a genuine defect, no false positives   | `error` under `vigiles:recommended`               | scored              |
| `workflow`     | work not done yet (a test per surface) | `error` only with `init --strict`                 | scored              |
| `nudge`        | advice, or a known-noisy check         | `warn` at most, never fails                       | scored              |
| `experimental` | measured below the precision bar       | off; `vigiles:experimental` turns it on at `warn` | shown, never scored |

### 3. `compile` (prevent)

|                    |                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **you opt into**   | writing a `.spec.ts` (`init` can adopt an existing file into one; `eject` always reverses it)                                                                                                                                                                                                                                             |
| **it guarantees**  | the wrong file is never written. A mistake in a closed vocabulary fails tsc: `experimental_agent({ tools: ["Bsh"] })`. A reference to the outside world fails the compile: `enforce("@typescript-eslint/no-floating-promises")` does not compile while that rule is off in your ESLint config. The output is SHA-stamped and lints clean. |
| **it cannot**      | keep the world from changing after compile. A rule gets turned off, a script gets deleted, someone hand-edits the file. That is why `lint` re-checks compiled files, and why a tampered stamp is fatal in `lint`.                                                                                                                         |
| **built on**       | `compiled-output-lints-clean`, `zero-config-by-default`; a spec is optional, for harness-structure rules no linter can express                                                                                                                                                                                                            |
| **where it lives** | `src/core/spec.ts` (builders), `src/core/compile.ts`, `src/core/linters.ts` (the cross-check against each linter's catalog and config), `generate types` (edit-time squiggles)                                                                                                                                                            |

## Ladder 2: does the agent behave right?

### 4. The run ledger (see)

|                    |                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| **you opt into**   | nothing: the shipped hooks and the test runners append to it                                                      |
| **it guarantees**  | a local record of what the harness did: which skills fired, which hooks blocked, which tool contracts were broken |
| **it cannot**      | catch a miss: a skill that should have fired and did not leaves no line                                           |
| **built on**       | the OBSERVE instrument; local only, never uploaded                                                                |
| **where it lives** | `.vigiles/runs.jsonl`, `src/observe.ts`, the `debug-my-harness` skill                                             |

### 5. Harness tests (check)

Three tiers, cheapest first. Push every question as far down as it can go.

| tier                                 | what it runs                                        | needs                       | runs in CI                              |
| ------------------------------------ | --------------------------------------------------- | --------------------------- | --------------------------------------- |
| `runHook`                            | one hook process, one synthesized event             | nothing                     | yes                                     |
| `runHarnessTest`                     | the real agent binary against a scripted mock model | the agent CLI, no key       | yes                                     |
| `paid_runEval`, `measureTriggerRate` | a real model, across arms × trials                  | the user's own subscription | no: a committed lock replays the result |

|                    |                                                                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **it guarantees**  | the first two tiers: a hook decides what it should, and the harness as shipped behaves under a scripted model. The third: a measured rate, does a skill fire, does behaviour move. |
| **it cannot**      | prove a real-model result. An eval is a sample, and a pass at one trial says little.                                                                                               |
| **built on**       | `pick-the-test-tier`                                                                                                                                                               |
| **where it lives** | `src/run-hook.ts`, the harness-test and eval runners, `src/mock-model.ts`; guide: [harness-testing.md](../harness-testing.md)                                                      |

### 6. Compiled hooks (prevent)

|                    |                                                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **you opt into**   | writing a `.hook.ts` against `vigiles/hook` (its entry points are `experimental_*`)                                                                                                                                                   |
| **it guarantees**  | the hook is a pure typed function from an event to a decision. The compiler writes the exit code and JSON, the matcher reads the command's syntax tree rather than a glob, and the artifact is SHA-stamped so a hand edit is refused. |
| **it cannot**      | guarantee the harness delivers the event, or stop a model that routes around the tool entirely. A strong default, never a wall.                                                                                                       |
| **built on**       | `hooks-are-safe-to-adopt`, `hook-startup-cost-is-watched`, `never-parse-hook-lines`                                                                                                                                                   |
| **where it lives** | `src/core/hook-program.ts`, guide: [compiled-hooks.md](../compiled-hooks.md)                                                                                                                                                          |

## How one check picks its rung

A new check goes as high up its ladder as its **decidability** allows, and no higher. Going higher is the bug: false confidence, or a gate that cries wolf. Every rule declares one of three buckets (`RuleBucket`, `src/core/rule.ts`):

| bucket                 | decided from                                             | highest rung                                                                                 | example                                          |
| ---------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `structural-closed`    | the file's own text, over a closed vocabulary            | prevent at tsc; `error` in `lint`                                                            | a misspelled tool name in an agent               |
| `external-decidable`   | the outside world: the disk, a linter's config, a server | prevent at compile; `error` in `lint`; never a type, because a type cannot read another file | an `enforce()` naming an ESLint rule that is off |
| `heuristic-behavioral` | a proxy, or only a real model                            | `warn` in `lint`, or a measurement                                                           | two skills whose descriptions read alike         |

A rule with a twin on the prevent rung records it in `upstreamPrevention`: one defect, two populations. The spec author is stopped at compile, and everyone else is caught by `lint`. The full calibration rules are in [`rules.md#lint-rule-calibration`](rules.md#lint-rule-calibration) and [`rules.md#measured-before-it-counts`](rules.md#measured-before-it-counts).

## What `lint` reports

| kind        | what it is                                                                                                     | configurable   | counts        | exit           |
| ----------- | -------------------------------------------------------------------------------------------------------------- | -------------- | ------------- | -------------- |
| **fatal**   | `lint` cannot give a true answer: a path you named does not exist, or a compiled file's hash no longer matches | no             | not a finding | 2              |
| **finding** | a rule fired: `{ rule, kind, message, count }`, kind being error, warning or unchecked                         | by its rule id | yes           | from its level |
| **note**    | context for a reader: `ℹ` lines, the "top undocumented" list (`·`)                                             | no             | no            | none           |

```
a pass ──► emitFinding(rule, …) ──► the run's findings list ──┬──► printed lines
                                                               ├──► summary totals
                                                               ├──► lint --json
                                                               └──► exit code
```

A tampered stamp is fatal because the file claims "compiled from this spec" and the claim is false. Each case has a one-command cure:

- `vigiles compile` keeps the spec.
- `vigiles eject` drops the stamp and makes the file hand-written.
- A vendored file you cannot recompile is excluded from `lint`.

## vigiles's own code: types first

Most defects found in `lint` were in vigiles's own verdicts, not in users' harnesses. vigiles's own code follows the same ladder:

- **a type first**: a union, a required field, a branded value, so the wrong code does not compile;
- **a lint rule** only where a type cannot say it;
- **old violations are grandfathered**, never copied. `eslint-suppressions.json` holds each file's count, and a count only goes down.

Each defect below was fixed by moving it up the ladder:

| defect in vigiles's report                                   | issue      | now                                                                                                             |
| ------------------------------------------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------- |
| the summary's error count disagreed with the ✗ lines printed | #767       | one call prints and counts (`emitFinding`); `src/lint-contract.test.ts` counts printed lines against the totals |
| a finding no rule owned, so no config could turn it off      | #567, #570 | won't type-check: a finding's `rule` is required                                                                |
| one hand edit reported by two detectors                      | #567       | unrepresentable: the second detector is deleted                                                                 |
| "✓ intact" printed for a file never compiled                 | #767       | won't type-check: the stamp verdict is a three-case union in an exhaustive `switch`                             |

## FAQ

**Does `lint` only validate markdown? Should it?** No, and it should not. More than half its passes read harness configuration: hook events in `settings.json`, `.mcp.json`, an agent's `tools:`, skill frontmatter. A defect in any of them breaks the agent. And compiled files go stale after compile (step 3, "it cannot").

**Should `lint` check existing files while compile, hooks and typed agents prevent errors by construction?** Yes, and that is the CHECK and PREVENT rungs of each ladder. But which rung a check _can_ reach is set by its decidability, not by its file type: a reference to the outside world can never be a type, and a heuristic can never be an `error`.

**Are `lint`'s rules only the reliable ones?** No: `audit` and `lint` run the same rules. Reliability is the severity: only the `structural` group fails CI by default, a heuristic is a warning, an experimental rule is off. What `audit` alone has is the score and the two executing checks, behind consent.

## Open questions

- **A heuristic rule gates CI.** `description-overlap` is `heuristic-behavioral`, but it sits in the `structural` group, so `vigiles:recommended` sets it to `error`. The ceiling test reads only the declared default. #950.
- **The exit code has a second owner.** `lintExitCode` still reads per-pass counters. `orphan-docs` and `duplicate-rules` at `error` exit 1, while every other error exits 2.
- **The stamp is parsed in four places.** One parse, one verdict, every reader takes the verdict.
- **A plain `lint` starts the MCP servers** a `vigiles:mcp` mark names, which no read-only path may do without consent. #949.
- **A new pass can still print ✗ with `console.log`.** The contract test sees only the passes its fixture triggers. A lint ban scoped to the lint passes would close it; `compile` and `audit` print the same marks, so a repo-wide ban does not fit.
- **Prose in contributor docs is not checked.** `rules.md` named two files that no longer existed until this page was written.
