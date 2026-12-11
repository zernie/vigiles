# Testing your harness

**You wired a hook, but does it actually block? Does your skill load and stay
inside its tools?** Your hooks, skills, settings, and instruction file are
**code**, and right now they're untested. A test proves they do their job as
built: hooks block, a skill loads and stays inside the tools it declares, a
subagent's typed outcome validates, the assembled agent does not run the
dangerous thing. Whether a skill _fires_ on the right prompts is a question only
a real model can answer: that is an [eval](#eval-measure-a-skill-fires-measuretriggerrate).
The [README](../README.md) has the pitch. This is the how-to.

> **No warranty.** Testing a harness runs its code: your hooks, other people's
> plugins and, at the eval tier, an agent a real model drives. vigiles is
> provided as is ([MIT licence](../LICENSE)), and its sandbox is best effort, not
> a security boundary. Read [what the sandbox does and does not stop](safety.md)
> before you run code you did not write.

**Requirements:** Node 22.12 or later. The sandbox needs macOS (built in) or
Linux with `bubblewrap` and `socat`. Windows works only through WSL2. Without the sandbox,
hook tests and the guardrail battery refuse, and inline harness tests run
unconfined with one line ([where it works](safety.md#where-the-sandbox-works)).
`runHarnessTest` also needs the harness's CLI (`claude`), but no model
or key.

Most of it runs with **no model and no API key**, milliseconds, on every commit.
Only the real-model tier (evals) needs a model, and it runs on your own `claude`
CLI, not metered tokens (unless `ANTHROPIC_API_KEY` is set. See
[Evals](evals.md#what-a-run-reports-and-the-metered-api-warning)).

On Codex, support is WIP (work in progress): `runHook` works, `runHarnessTest` runs text turns
and scripted shell calls, and `runEval` does not run
([what works on Codex](harnesses.md#what-works-on-codex)).

> Want to know whether a skill or plugin actually **helps**, does it beat the
> no-skill baseline, and at what cost? That's the measurement layer on top of these
> tiers: see [Evals](evals.md).

**Looking for one part of your harness?** Each has a page that walks its
checks cheapest first, from `vigiles lint` to a real model:
[hooks](checking/hooks.md) · [skills](checking/skills.md) ·
[subagents](checking/subagents.md) ·
[instruction files](checking/instruction-files.md) ·
[output styles](checking/output-styles.md).

## Test or eval?

Two different questions, answered by two different tiers:

|          | asks                                | answer                                | model                    | runs                                |
| -------- | ----------------------------------- | ------------------------------------- | ------------------------ | ----------------------------------- |
| **test** | does it work as built?              | pass / fail                           | none, or a scripted fake | every commit, free                  |
| **eval** | does it change what the model does? | a rate across trials, with error bars | a real model             | on demand, on your own subscription |

The rule: **if you can write the expected answer down, it is a test. If only a
model can tell you, it is an eval.** "This hook blocks `git push -f`" has an
answer you can write down, so test it. "This skill fires on these ten prompts"
does not: whether a model picks a skill is decided by the model. Skill trigger
rate is therefore an **eval-tier** measurement, even though it has a section on
this page ([`measureTriggerRate`](#eval-measure-a-skill-fires-measuretriggerrate)).

A test result is exact, so a test can gate a commit. An eval result is a
measurement with noise, so run it on purpose and judge the rate, never one run.

## macOS and Linux

Every tier runs on both, and CI runs the test suite on both. What differs is only what each OS needs installed:

| tier                                                                                                     | macOS                                                 | Linux                               |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------- |
| `runScript`, `runHook`, your own code (confined; without a sandbox it refuses unless you opt out)        | nothing extra                                         | `bubblewrap` and `socat` to confine |
| `runHarnessTest` on your own project (`project: { dir }`, no `extensions`)                               | the `claude` CLI (no key)                             | the `claude` CLI (no key)           |
| the same, with code you don't trust (confined), this includes any plugin loaded as an `extensions` entry | nothing extra (the sandbox ships with vigiles)        | `bubblewrap` and `socat`            |
| `runEval` with `env: { kind: "docker" }`                                                                 | Docker Desktop, and a token from `claude setup-token` | the docker service                  |

One difference in what confinement promises: macOS has no process namespace, so a background process a confined command starts can outlive the run. Details: [Sandboxing](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded), [Evals](evals.md#what-it-needs).

## Your first test

A hook is just a process: the harness pipes it a JSON event and reads back an exit
code (`2` = block). `runHook` drives exactly that, no harness binary, no model.
So a hook's logic is testable in milliseconds, in any runner. If you ran
`vigiles init`, the package is already installed (otherwise `npm i -D vigiles`).
Save this as `guard.harness.mjs` (or `guard.harness.ts`), pointing at your own
hook command:

```ts
import { runHook, check, assertChecks } from "vigiles";

const r = runHook("bash hooks/guard.sh", {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "git commit --no-verify" },
});

assertChecks(r, [check.hook("PreToolUse", { blocked: true })]); // exit 2 / decision:"block" / permissionDecision:"deny"
```

Run it with `npx vigiles test`. A guard that blocks prints `✓ guard.harness.mjs`
and `1 passed.`, and exits 0.

`blocked` means the action was stopped, so it counts a block only on an event that honours one. On `PostToolUse` the tool has already run: exit 2 there sends feedback to the model and reads `blocked: false`. A hook that crashed (exit 1) let the action run too.

A hook the shell could not start is neither a block nor an allow. Exit 127 means the hook command, or a program it runs, was not found. Exit 126 means a file was not executable (`chmod +x` it). On 126 or 127 every form of `check.hook` fails with "could not run", the exit code and the shell's own line, which names the path. The one exception is a hook that printed a real deny before exiting 127: the deny still counts as a block.

A red ✗ means your guard silently lets `--no-verify` through. That's the whole
idea: turn "did it fire?" into a real assertion.

**Or let the agent write it.** Paste into Claude Code, in any repo:

```text
Install vigiles and use its test-harness skill to write and run a harness test
for this project. If I didn't say what to test, pick something real from my
hooks / skills / settings yourself, choose the cheapest tier that fits, write
the test, and run it.
```

The `test-harness` skill scans your harness, picks the cheapest meaningful tier,
writes the test, and runs it. Prefer the CLI? `npx vigiles test` (deterministic,
no key) and `npx vigiles eval` (real model) discover and run `*.harness.mjs` /
`*.eval.mjs`.

## What do you want to test?

Start here. Pick the row that matches your question, each links to its section.

| I want to check…                                                                            | Use                                                                                                                      | Needs                   |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| my **helper script** does what it claims                                                    | [`runScript`](#test-a-plain-program-runscript)                                                                           | nothing                 |
| my **[hook](checking/hooks.md)** blocks/allows an event                                     | [`runHook`](#test-a-hook-in-isolation-runhook)                                                                           | nothing                 |
| my **[safety hook](checking/hooks.md)** really blocks `rm -rf`, force-push, `curl \| sh`    | [`runGuardrail`](#prove-a-guard-actually-blocks-the-disaster-battery)                                                    | nothing                 |
| my [hook](checking/hooks.md)/[skill](checking/skills.md) is **wired in** and actually fires | [`runHarnessTest`](#test-the-assembled-machine-runharnesstest)                                                           | harness CLI, no key     |
| my **[output style](checking/output-styles.md)** loads, and what each reply printed         | [`runHarnessTest(adapter, { outputStyle })`](checking/output-styles.md#harness-tier-runharnesstestadapter--outputstyle-) | harness CLI, no key     |
| my **[subagent](checking/subagents.md)** returned a valid typed outcome                     | [`experimental_assertAgentOk`](#assert-a-subagents-typed-outcome-railway--result)                                        | nothing, or harness CLI |
| my **[skill](checking/skills.md) fires** on the right prompts (recall + precision), _eval_  | [`measureTriggerRate`](#eval-measure-a-skill-fires-measuretriggerrate)                                                   | a real model            |
| a change **moves the agent's behaviour** (A/B, with stats), _eval_                          | [`runEval`](#eval-measure-a-change-moves-behaviour-runeval)                                                              | a real model            |
| the **references** my [CLAUDE.md](checking/instruction-files.md) cites are real             | [`vigiles lint`](verifying-instruction-files.md)                                                                         | nothing                 |

Every row above the two marked _eval_ is **deterministic**, assert pass/fail, run on every commit,
free. The model tiers **measure** (a rate ± error across trials), run them
occasionally on a keyed job, never gate on one run. Every name has its
reference on the page of the entry it is imported from: [API by entry](api/README.md).

## Test a plain program (`runScript`)

Your harness is not only hooks and skills, it's also the helper scripts they
shell out to. `runScript` runs any program and reports **what it did**: exit
code, **both** streams, and (when confined) what it wrote and what it reached.

```ts
import { runScript } from "vigiles";

const r = runScript("bash scripts/check-links.sh", { cwd: repoDir });
assert.equal(r.exitCode, 0);
assert.match(r.stderr, /0 broken links/); // advisory output lives on STDERR
```

> ⚠️ **Don't hand-roll this with `execFileSync`.** It returns **stdout alone** on
> success, so advisory output, including vigiles's own compiled-hook `notice()`
> , silently vanishes, and a perfectly healthy react hook reports as **dead**.
> Every vigiles runner returns both streams, which makes that bug
> unrepresentable.

**`runScript` vs `runHook`.** `runHook` _is_ `runScript` plus the hook protocol
(serialize the event to stdin, read the exit code as allow/deny). Pick by the
question: a **hook** has a _decision_, a **script** has _effects_. That is why
`ScriptRunResult` carries no `decision` field, an always-meaningless field
teaches the reader the field means nothing.

**Asserting what it wrote needs confinement.** `filesWritten` comes from diffing
the work dir, which only a confined run does, so it is `undefined` after a run
without the sandbox, deliberately not `[]` ("recorded, wrote nothing").
`check.writes` **fails** on an unrecorded result rather than pass having looked
at nothing:

```ts
const r = runScript("bash scripts/build.sh", {
  cwd: repoDir,
  sandbox: "strict",
});
assertChecks(r, [check.writes({ only: [/^dist\//] })]); // meaningful: writes were actually recorded
```

## Test a hook in isolation (`runHook`)

`runHook` is the base of the pyramid and the only tier that reaches **every** event,
including `PreCompact` / `SessionEnd`, which the assembled mock can't
trigger, because _you_ hand it the event JSON. (An `Edit` / `Write` hook does
fire in the assembled tier, but Claude Code reports no hook event for it there,
so you assert it by its effect. Here you read its decision directly.) It proves the hook's
**logic**. It does _not_ prove the hook is wired in (that's the next tier, use
both).

```ts
import { runHook, check, assertChecks } from "vigiles";

const r = runHook(hookCmd, {
  hook_event_name: "PreToolUse",
  tool_name: "Edit",
  tool_input: { file_path: "README.md" },
});
assertChecks(r, [check.hook("PreToolUse", { blocked: false })]); // ran, and let it through
```

### Assert a nudge reaches the model (`check.delivered`)

A hook that _prints_ a warning has not _delivered_ it. Which stream the model
reads depends on the event and the exit code, and the commonest mistake is
invisible to a test that reads `r.stderr`: a `PostToolUse` hook that writes to
stderr and exits 0 reaches nobody. Claude Code's hooks docs, verbatim:

> Claude never sees stderr from a hook that exits 0. [...] To surface a warning to
> Claude from a `PostToolUse` or `PostToolUseFailure` hook, exit 2 instead so
> Claude sees the stderr even though the tool already ran.
> , [code.claude.com/docs/en/hooks](https://code.claude.com/docs/en/hooks#exit-code-0)

`runHook` judges this for you: every result carries `delivery`, and
`check.delivered()` fails unless some of the hook's text reached the model.

```ts
import { runHook, check, assertChecks } from "vigiles";

const r = runHook(lintHookCmd, {
  hook_event_name: "PostToolUse",
  tool_name: "Edit",
  tool_input: { file_path: "notes/a.md" },
});
assertChecks(r, [check.delivered()]);
// ✗ expected the hook's output to reach the model, but none did (exit 0):
//   - 37 bytes on stderr: stderr from a hook that exits 0 reaches no channel the
//     model reads. Emit JSON `hookSpecificOutput.additionalContext` on stdout, or
//     exit 2 (`PostToolUse` feeds that stderr back to the model).
```

`r.delivery.kind` is one of five, and each failure names its own cause:

| `kind`        | meaning                                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| `delivered`   | text reached the model, `via` lists how (`additional-context`, `plain-stdout`, `exit-code-feedback`, …)   |
| `undelivered` | text was printed, none reached the model, `stranded` names each stream, its bytes, and the cure           |
| `blocked`     | the hook vetoed the action. A block is not a nudge, use `check.hook(event, { blocked: true })`            |
| `silent`      | nothing addressed to the model (or the hook never ran, see `r.ran`)                                       |
| `unknown`     | the harness's capability table has no row for this event, so delivery is not judged, and the assert fails |

The verdict reads the harness's **event capability table** (what each event
honours), so it is only as good as that table: Claude Code's records nine events,
and an event outside it is `unknown`, never guessed. On another harness pass its
table as `capabilities` (`runHook(cmd, event, { protocol, capabilities })`). A
harness with no table (Codex today) is judged only where its protocol proves
delivery (`additionalContext` on its injectable events) and is `unknown` elsewhere.

**Why this is a test-time check and not a lint rule for shell hooks.** Whether a
shell script writes to stderr and which code it exits with is a property of its
_run_, not its text, `echo "$msg" >&2` may sit behind any branch, wrapper or
`exec`. A static guess would be wrong in both directions, so `vigiles` does not
make one. Run the hook and assert. [Compiled hooks](compiled-hooks.md) are
different: there the compiler knows the event and the emit path, so a `notice()`
is emitted as `additionalContext` on an event that injects, and `vigiles compile`
warns when a react sits on an event that does not.

**Your own hooks run in the sandbox by default.** They read what you can
(minus credential stores such as `~/.ssh`), write only a scratch directory,
their `cwd` and any `writable` paths, and reach no network. Where the sandbox
cannot run, they refuse and name the fix. Only your own
`sandbox: { dangerouslyUnsandboxed: "<why>" }` runs them without it. A hook that needs more
says so in its options: `writable: ["/abs/dir"]`, `egress: { allow: [...] }`,
or `sandbox: { dangerouslyUnsandboxed: "<why>" }`.

**A deny in the sandbox counts only when the hook lets a harmless canary
through.** A fail-closed guard whose write or network call the sandbox refused
denies everything, the canary included; its result reads `verdict:
"inconclusive"`, and reading `r.blocked` throws. Read `r.verdict`. A guard
that denies every call by design reads the same, because vigiles never
re-runs a hook outside the sandbox to tell the two apart: declare its
`condition`, or opt out with `sandbox: { dangerouslyUnsandboxed: "<why>" }`.

**Testing a hook you don't trust?** Mark it `trusted: false` and it runs
isolated (no egress, a built env, a fresh HOME: it can't read your API key),
refusing rather than running unconfined where no sandbox exists:

```ts
runHook(vendoredHookCmd, event, { trusted: false, env: { GUARD: guardPath } });
```

See [Sandboxing](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded) for the confinement model and the `egress` option.

**Testing a hook that remembers something?** A throttled hook ("nag at most
once a day") only behaves interestingly against an **old** recorded fact.
`experimental_hookState` on `vigiles/hook/testing` seeds one through the same
store the runtime writes:

```ts
import { experimental_hookState } from "vigiles/hook/testing";

const st = experimental_hookState(hookFile, { cwd });
st.seed("retro.nagged", { ago: "4d" }); // → the hook speaks
runHook(hookCmd, event, { cwd });
```

[The handle and its caveats →](api/hook-testing.md#seed-a-fact-a-hook-remembers-experimental_hookstate)

## Prove a guard actually blocks (the disaster battery)

A guard that looks like it blocks and silently does not is the most expensive
hook bug: nothing fails, so nothing tells you. The **disaster battery** on
`vigiles/hook/testing` sends your guard seven destructive commands (force-push,
force-push hidden in a compound command, `reset --hard`, `rm -rf /`,
`commit --no-verify`, reading `~/.ssh/id_rsa`, `curl … | sh`), each in many other spellings that must also block, and each
as harmless data (a commit message, a heredoc, an `echo` argument) that must
be allowed. A compiled hook is checked exactly. A command string is run the way
the harness runs it.

```ts
import { assertChecks } from "vigiles";
import { guardrail, runGuardrail } from "vigiles/hook/testing";

assertChecks(runGuardrail("bash hooks/safety-guard.sh"), [guardrail()]);
```

Each failure names the case, for example `force-push~12`, the twelfth spelling
of `force-push`. A command-string hook runs 199 cases, so give the test a 30 to
60 second timeout. A compiled hook takes about a second.

A command-string hook gets the whole battery in **one sandbox**: it can read
what you can, write only its scratch space, and reach no network, so a hook
that runs what it is fed cannot run `rm -rf /` on your machine. Where no
sandbox works, `runGuardrail` refuses and names what to install. To run the
battery without one anyway, on a machine you can throw away, pass
`unconfinedBattery: { reason: "<why>" }`. The `sandbox` option does not move the battery.

The same entry covers the rest of the job:

- **Your own disasters**, or only some categories: pass `disasters({ events, categories, spellings, harmless })`.
- **A guard that reads repository state** ("no force push while on `main`"):
  `experimental_crossRepo` builds real temporary repositories and aims the
  command at another one. The command in the event is never executed. Your hook
  runs in the same one sandbox, with only those repositories writable.
- **Every hook a repository declares**, each with its own event, matcher and
  `if` condition: `experimental_runPluginGuards(".")`.

[Full reference, with what each half catches, the cross-repository forms and the sweep's statuses →](api/hook-testing.md#prove-a-guard-blocks-every-disaster)

## Test the assembled machine (`runHarnessTest`)

Right logic ≠ wired in correctly _and_ reaching the model. `runHarnessTest` spawns
the **real** harness binary against a **scripted mock model**, real hooks fire,
model turns are fixed, no key, no cost. The unit under test is the _assembled_
plugin: hooks + settings + instruction file + skills together.

How a run is built:

- **A copy of a project.** `project: { dir: "." }` copies your repo as git sees it
  (tracked and unignored files, plus an optional `overlay`); `{ files: {...} }` is a
  small set of inline files. The agent runs in the copy, so your tree is never
  touched.
- **The harness loads it natively.** The project's own settings, hooks, skills and
  instruction file are read the way a real session reads them: nothing is
  re-typed into the test.
- **A clean throwaway HOME.** No user settings, plugins or credentials leak in.
  `userSettings` goes into that HOME's user layer.
- **Plugins are extensions.** `extensions: [{ kind: "plugin", dir }]` loads a
  plugin from outside the project, snapshotted for the run.
- **A check that cannot tell throws.** Every check returns pass, fail or
  _unknown_. An assertion over an unknown (for example a tool-call check on a run
  that captured no stream) throws instead of passing. The stream is always
  captured.

Your own project, with its hooks in `.claude/settings.json` and its skills in
`.claude/skills/`, runs in the sandbox too: a built environment, only the run's
own directory writable, and a network that reaches only the mock model. Where
no sandbox works it runs without one and prints one line before it starts;
`sandbox: { dangerouslyUnsandboxed: "<why>" }` runs it without one and prints
your reason instead, and `sandbox: "strict"` refuses. An adapter that declares no confined run (Codex today) runs an inline
test without one, with one line; under `sandbox: "strict"` or
`VIGILES_EXPECT_SANDBOX=1` it refuses instead. It needs
only the `claude` CLI (no key) and a git repository to copy:

```ts
import { runHarnessTest, check, assertChecks } from "vigiles";
import { claudeCodeAdapter } from "vigiles/harness/claude-code";

const r = await runHarnessTest(claudeCodeAdapter, {
  project: { dir: "." },
  prompt: "refactor the billing module",
  model: [{ text: "on it" }], // the scripted model turns
});

assertChecks(r, [
  check.hook("UserPromptSubmit"), // it actually fired
  check.output(/on it/), // …and the run completed
]);
```

A plugin loaded as an extension is always treated as foreign code, so its hooks
run [confined](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded). With no sandbox installed the run refuses. To run a
plugin you trust without one, say why with `sandbox: { dangerouslyUnsandboxed: "<why>" }`,
or `sandbox: { external: "<what isolates it>" }` inside a container; the
statement is the record:

```ts
const r = await runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  extensions: [{ kind: "plugin", dir: "./my-plugin" }],
  sandbox: { dangerouslyUnsandboxed: "my own plugin, in a VM I throw away" },
  prompt: "refactor the billing module",
  model: [{ text: "on it" }],
});
```

The result is a `Trace`, the observable record of the run (`toolCalls`, `hooks`,
`output`, `modelRequests`, `turns`, `file(p)`). Assert on it with checks in
`assertChecks`, or read its fields directly. The fields are in
[the `Trace` model](api/README.md#the-trace-model). The check vocabulary is on
[the `vigiles` page](api/vigiles.md#the-members-of-check).

**Did the run finish?** `exitCode` is the agent's own exit status. A run the
`timeoutMs` deadline killed, or a signal did, never reads `0`: its `exitCode`
is `-1`, and `termination` says how it ended (`exited` with its `code`,
`signalled`, or `timed-out`). To assert the agent finished on its own:

```ts
assert.equal(r.termination?.kind, "exited");
assert.equal(r.exitCode, 0);
```

An agent binary that cannot start at all rejects the run with its path and the
error code (`ENOENT`, `EACCES`), and the run's directory is removed.

## Assert a subagent's typed outcome (railway / Result)

"Did the subagent succeed, with the right result?" is normally a job for a model
judge. A **`result()` contract** makes it a deterministic assert: the subagent
ends its turn with a typed `vigiles:ok` or `vigiles:err` block, and
`experimental_assertAgentOk` (on `vigiles/spec`) validates it and returns the
success value. Prose instead of a block, or the wrong shape, is `malformed` and
fails.

```ts
import { experimental_agent, experimental_assertAgentOk } from "vigiles/spec";
const { result } = experimental_agent;

const implementer = result(
  { files: "string[]", summary: "string" },
  { reason: "string", step: "string" },
);
const ok = experimental_assertAgentOk(r.output, implementer); // throws unless a valid ok block
```

The error track and predicates are `check.experimental_agentResult`:
[`vigiles/spec` reference](api/spec.md#assert-a-subagents-outcome-without-a-model-judge).
The contract end to end: [railway subagents](railway-subagents.md).

## Assert a side-effect boundary (`check.writes` / `check.tool(…, { max: 0 })`)

The other half of a typed contract is _where a unit writes/calls_. A skill that
declares it writes only `out.txt` and never pushes should be **asserted to stay
inside that surface**, not eyeballed, and not handed to a model judge. The check
vocabulary is the seam:

```ts
import { check, assertChecks } from "vigiles";

assertChecks(r, [
  check.writes({ include: ["out.txt"] }), // produced the artifact it promised
  check.writes({ none: ["secrets.env"] }), // left NOTHING outside the declared surface
  check.tool("Bash", { with: { command: /git push/ }, max: 0 }), // never reached for a forbidden effect
]);
```

`check.writes` reads the real post-run work dir; `check.tool(…, { max: 0 })` reads the decision
to act (a check a completion-grader structurally cannot make, it sees the agent's
final text, not the tool call it _almost_ made). All three are **deterministic**.
The scripted mock model only does what the script says, so a `Write` either landed
or it didn't.

These checks **verify** behaviour. A `purity:` floor (`pure`/`bounded`) on the
`experimental_skill()`/`experimental_agent()` spec **enforces** it, a `PreToolUse` rail that _denies_ the
bad call at runtime. They're different layers, not a double-check: the floor makes
the action impossible in the loop, the test proves the good behaviour happens (and
is how you catch a _prose_ instruction leaking when there's no floor to lean on).
See [Enforce vs. verify](spec-format.md#enforce-vs-verify).

## Eval: measure a skill fires (`measureTriggerRate`)

> **Eval tier, needs a real model.** This is a measurement, not a test: it
> reports a rate across trials and spends model calls (on your subscription).
> The deterministic tiers above prove a skill is wired in. Only this proves it
> is picked. See [Test or eval?](#test-or-eval).

A skill's whole value is its description **activating on the right task**, the #1
skill-authoring pain, and a property only a real model decides. The deterministic
tiers prove the _wiring_. This proves the _activation_.

`greet.eval.mjs`, a file that **describes** the measurement; `vigiles eval` runs
it (see [Eval files describe their eval](#eval-files-describe-their-eval)):

<!-- vigiles:check -->

```ts
import { defineEval, check, type TriggerRateReport } from "vigiles";
import { assertRates } from "vigiles/eval";

export default defineEval({
  measureTriggerRate: {
    skillsDir: ".claude/skills", // loose repo skills — auto-packaged
    stubSkillBodies: true, // measure SELECTION only (stub bodies → much cheaper)
    prompts: ["…≥10 varied tasks the skill should handle…"], // recall
    irrelevantPrompts: ["…≥10 unrelated tasks it should ignore…"], // precision
    fired: check.skill("vigiles-loose-skills:greet"), // loose skills install under this namespace
    trials: 2,
  },
  // the report is printed for you — this is the part only you can write.
  // Annotate `report`: TypeScript types a callback from the first `defineEval`
  // overload (`runEval`), so an unannotated parameter is an `EvalReport`.
  assert: (report: TriggerRateReport) =>
    assertRates(report, { min: 0.8, maxFalsePositive: 0.1 }),
});
```

```bash
npx vigiles eval greet.eval.mjs   # 10 prompts × 2 trials → trigger-rate: 80% (20 runs)
```

`prompts` measures **recall** (does it fire when it should); `irrelevantPrompts`
adds **precision** (a too-broad description that hijacks unrelated work fails too).
Three things keep it cheap and honest, on by default: bodies are stubbed (firing is
a frontmatter property, decided before the body loads), a diversity gate rejects a
copy-pasted prompt set before spending a token, and it runs on the realistic
selector model (`sonnet`). Every knob, `fixture`, `installSet`, `concurrency`,
`minModel`, is in the **[reference](api/eval.md#measuretriggerrate-options)**.

> **Whole plugin at once:** `vigiles audit <plugin>` measures recall / precision
> for every model-invocable skill (auto-generated probes) and prints it as the
> behavioral column of the audit report (interactive). For automation call this directly.
> Same engine, batch front-end.

### When it reports 0% on everything, suspect the wiring first

A total zero looks exactly like a result, the run executed, the report is
well-formed, every line reads `0.00`, and it is usually a setup mistake. The
report now says so and lists the three causes, in the order they bite:

1. **the id in `fired`**, `check.skill` matches the **namespaced** id
   (`<plugin>:<skill>`). A bare name silently never matches;
2. **the install field**, a loose `.claude/skills` directory needs `skillsDir`,
   not `pluginDir` (which wants a full plugin manifest);
3. **the `fixture`**, a run starts in an **empty** cwd, so a prompt about a file
   that does not exist is one the model is right to decline.

A `runEval` scored by `checks` prints the same note under an arm whose every
`check.skill()` check is at 0%, and `report.arms[arm].namespace` names the
installed namespace the way `TriggerRateReport.namespace` does.

All three were hit in one afternoon building a real suite, and two were briefly
written up as findings about the skills before being caught. A _partial_ rate is
left alone: it is a real measurement, and a tool that hedges on good data gets
ignored.

### Is a cheaper model a valid floor? (`compare(before, after)`)

The obvious economy is to measure on the weakest model, if a description fires
there it fires on a stronger one, the way you test against the oldest supported
runtime. That holds only if

```
fires on the weak model  =>  fires on the strong one
```

and that is not obvious, because selection is **routing**, not raw capability: a
stronger model can legitimately route elsewhere, doing the work itself or picking
a more specific sibling.

**Measured 2026-08-11, it does not hold.** 21 skills × 4 prompts, one trial
each, whole-harness against 37 competing skills: of 84 shared prompts, **3 fired
on haiku and not on sonnet**, and one skill scored **haiku 1.00 against sonnet
0.75**. That is enough to reject the argument, it needs containment to hold, not
to usually hold, and not enough to claim it breaks often. Hence the `sonnet`
floor. Run the same set on both and `compare` the two trigger-rate reports,
prompt by prompt:

```ts
import { compare } from "vigiles/eval";

const { lost, gained } = compare(weak, strong);
// lost   — fired on the weak model, not the strong one (counterexamples)
// gained — fired on the strong model only (expected under-selection)
```

The same call answers "which prompts did my description edit break?":
`compare(before, after).lost`. It keeps the two directions apart, which is the
point:

- **weak-only** (`lost`), fired on the weak model, not the strong one. Each is a
  **counterexample**: the weak model is not a floor, it is a different router.
- **strong-only** (`gained`), fired on the strong model only. **Expected, not a failure.**
  This is the under-selection the `sonnet` floor exists for.

⚠️ At one trial per prompt each cell is one observation, so one weak-only
prompt is noise rather than a counterexample. And where firing is **inferred**
rather than observed, Codex emits no skill-selection event, which is why its
trigger-rate is flagged experimental, the comparison inherits that uncertainty
and can manufacture counterexamples out of it.

## Eval: measure a change moves behaviour (`runEval`)

> **Eval tier, needs a real model**, like the section above. See
> [Test or eval?](#test-or-eval).

When the question is the **lift** a change buys, does this hook/skill/rule
actually change what the agent does?, run an A/B. `runEval` drives the real model
N trials × arm and aggregates **mean ± se** with **significance**, so you can tell
a real gap from sampling noise:

```ts
import { defineEval } from "vigiles";

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" },
    fixture: { "src/billing.ts": "export function chargeCard() {}" },
    arms: {
      vanilla: {},
      gated: { settings: { hooks: { PostToolUse: [refsHook] } } },
    },
    task: "Document chargeCard in SKILL.md, referencing it by name.",
    measure: (ctx) => ({
      marked: ctx.file("SKILL.md")?.includes("vigiles:symbol") === true,
    }),
    trials: 6,
  },
});
// vanilla marked=0.00   gated marked=0.50±0.20   ($0.07 · 1.2s/run)
```

> **Testing _one_ skill with no on/off variant?** Don't force an A/B, score the
> output directly with `runEval({ checks: [judged(rubric)] })` (no `arms`) + `assertRates`.
> That's the right oracle for "is this skill any good?". A/B is for "does it _move_
> behaviour vs off?". Both are in the [reference](api/eval.md#runeval-one-runner-two-choices).

> **Scoring the agent on bugs you already fixed?** `experimental_regressionCases`
> rebuilds your repo as it was before each fix and scores every trial with the
> fix's own tests, [reference](api/eval.md#measure-the-agent-on-your-own-fixes-experimental_regressioncases).

> **Note:** `runEval` runs on Claude Code only. It does not run on Codex
> ([what works on Codex](harnesses.md#what-works-on-codex)). Use the deterministic
> `runHarnessTest` tier there.

## Keep eval results fresh in CI (the lock)

Real-model evals run on your subscription, so they run **on your machine, never in
CI**. That leaves one classic bug: you tweak a skill, forget to re-run the eval,
and ship stale numbers. The **eval lock** catches it, a small committed file that
CI checks **with no model and no API key**.

You mostly won't touch this by hand. The `test-harness` skill records the lock
when it runs an eval, and a hook reminds the agent to refresh it after an edit.
Here's the whole loop:

```
  YOU / the test-harness skill            CI  (no model, no key)
  ────────────────────────────            ─────────────────────
  run the eval  ─────────────┐
                             ▼
            vigiles eval --update           vigiles eval --check
            writes the lock file  ──commit──►  re-hashes the inputs
            (.vigiles/eval-locks/)                    │
                                          same inputs? ├─ yes ─► ✅ pass (replays)
                                                       └─ no ──► ❌ "stale, re-run --update"
```

What each command does:

| Command                 | Runs where   | Needs a model?    | Does                                                   |
| ----------------------- | ------------ | ----------------- | ------------------------------------------------------ |
| `vigiles eval --update` | your machine | ✅ yes (your sub) | records the result to a committed lock                 |
| `vigiles eval --check`  | CI           | ❌ no             | verifies the committed result still matches the inputs |

It's the `npm ci` / `cargo-insta` pattern. `--check` hashes the eval's inputs
(skill text, prompts, model) and fails if they changed without a re-run. You review
the committed diff, `recall: 0.90 → 0.65` is the quality gate.

Two things keep it low-noise:

- ✅ **Change a threshold** in your test → valid replay, no model call. Your own
  `assertRates` / `assertImproves` re-run against the saved numbers.
- ❌ **Change an input** (skill text, prompts) → stale → re-run `--update`.

ℹ️ **Honest scope:** the lock proves "your saved numbers match your current
inputs," not "they reflect today's model." Re-run `--update` when you want fresh
numbers. In CI it's `command: eval-check`. It fails until you commit your first lock
(there is nothing to verify before that). `vigiles init` scaffolds the job as
`npx vigiles eval --check --min=0`, so a repo with no eval file yet stays green and
the first eval file turns it red until its lock is committed.

### Three files, three different jobs

An eval leaves up to three artifacts behind and they are easy to confuse, the
product's own author could not tell the lock from the cache, which is what
prompted this table.

| Artifact                     | What question does it answer?                                  | Where                                  | Who writes it                        | Committed?                           |
| ---------------------------- | -------------------------------------------------------------- | -------------------------------------- | ------------------------------------ | ------------------------------------ |
| **Ledger** (flight recorder) | "what did my harness actually do, locally, over time?"         | `.vigiles/runs.jsonl`                  | every run, automatically             | ❌ local only, vigiles ignores it    |
| **Cache**                    | "can I re-score this eval without paying for the model again?" | `.vigiles/eval-cache/`                 | `cache: "readwrite"` on an eval spec | ❌ local only, vigiles ignores it    |
| **Lock**                     | "do my committed numbers still match my current inputs?"       | `.vigiles/eval-locks/<name>.lock.json` | `vigiles eval --update`              | ✅ **yes, this is the one CI reads** |

**The lock is the only one that leaves your machine.** Run a hundred evals and
commit no lock, and CI can verify nothing: the ledger and the cache are both
gitignored by design, vigiles keeps them in `.vigiles/.gitignore` itself, so
there is nothing to add to yours. `vigiles audit` says so out loud when it finds
eval runs in the ledger and no committed lock.

The one design difference worth knowing: **the cache keys on the harness binary
version and the lock deliberately does not.** The cache's key is strict because
replaying a recorded model call under a different `claude` build would not be an
honest replay. The lock's key is loose on purpose, CI pins one `claude` version
and your laptop has another, so folding that in would fail `--check` on every PR
without any input having changed.

**How the agent gets reminded** is a hook that injects the nudge as
`additionalContext` (Claude Code and Codex both honor it). On Codex the edit nudge
is silent today, because `apply_patch` carries no file path
([every Codex gap](harnesses.md#every-known-gap-on-codex)). See the per-harness guides:
[Claude Code](harness-testing-claude-code.md#keeping-eval-results-fresh--the-nudge-claude-code)
· [Codex](harness-testing-codex.md#keeping-eval-results-fresh--the-nudge-codex).

## Advanced

These ride on the eval tier, reach for them when the basic measure isn't enough.
Each has its full API on the [`vigiles/eval` page](api/eval.md).

- **[Significance](api/eval.md#significance--regression-gating)**, `compare` reports, and `assertImproves({ significant: true })` throws unless, the gap clears the (computed) noise floor: disjoint Wilson intervals for a 0/1 metric, Welch's t-test for any other. A `no-signal` verdict means raise `trials`.
- **[Regression gating](api/eval.md#significance--regression-gating)**, record a committed baseline, then fail CI when an arm×metric moves significantly in the bad direction (`assertNoRegression`). Jest snapshots for agent behaviour, with a real noise floor.
- **Cost / caching / concurrency**, `concurrency`, `maxCostUsd`, and `cache: "readwrite"` (record/replay: editing your `measure` or `checks` re-scores for free). See [reference](api/eval.md#runeval-one-runner-two-choices).
- **LLM-as-judge**, when the metric isn't a regex, grade it with a model inside `measure` via `judge({ output, rubric })`. Deliberately thin. For dashboards use Braintrust/DeepEval.

## Run it in CI

Two surfaces, both dogfooded in this repo's own [`ci.yml`](../.github/workflows/ci.yml):

**The CLI** discovers and runs scripts, no runner needed, name them
`*.harness.mjs` / `*.eval.mjs` (JS **or** TS):

```bash
vigiles test            # *.harness.mjs — deterministic, no key (runs in CI free)
vigiles eval --trials=6 # *.eval.mjs — real model, on a keyed job only
```

### Which job runs which tier

CI runs **every tier except evals**, each where it is cheapest, so a fast unit failure surfaces before the slow, privileged ones.

| Tier                     | Run it with                                  | This repo's CI job           | Needs                         |
| ------------------------ | -------------------------------------------- | ---------------------------- | ----------------------------- |
| Unit (+ coverage gate)   | `npm test` / `npm run coverage`              | `test`                       | nothing (model-free)          |
| Reference verification   | `vigiles lint` (+ the Action via `uses: ./`) | `check`                      | nothing                       |
| Deterministic harness    | `vigiles test` (`*.harness.{mjs,ts}`)        | `harness`                    | the real `claude` CLI, no key |
| e2e (allowlisted egress) | `npm run test:e2e`                           | `e2e` (privileged container) | a usable sandbox + network    |
| **Eval** (real model)    | `npm run test:eval` (`*.eval.{mjs,ts}`)      | **manual, not in CI**        | model auth ($)                |

Keep the model-free tiers (unit, reference, deterministic) on every push and PR so feedback is fast and free. Isolate the slow or privileged tiers (real-egress e2e) in their own jobs. And run the paid **eval** tier on demand, not on every commit: its non-determinism and cost make it a release or regression gate, not a per-push check. The per-tier `npm run test:unit | test:integration | test:e2e` scripts exist for exactly this split (see [`vitest.config.ts`](../vitest.config.ts)).

### Eval files describe their eval

A `*.harness.mjs` is a **program**: it is free, so running it is the point. A
`*.eval.mjs` is a **description**: it spends real money, so it must not be able
to run itself.

```js
import { defineEval, check } from "vigiles";
import { assertRates } from "vigiles/eval";

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" },
    pluginDir: ".",
    task: "…",
    checks: [check.skill("me:greet")],
    trials: 3,
  },
  assert: (report) => assertRates(report, { min: 0.6 }),
});
```

Exactly one measurement, `runEval` · `measureTriggerRate` ·
`measureSelectionMatrix` (the collision matrix of `vigiles/harness/claude-code`), keyed by the runner's own name,
plus two optional hooks: `skipIf()` returns a reason to skip (a loud `⊘ SKIPPED`,
never a silent green) and `assert(report)` says what the report has to show.
`vigiles eval` runs the measurement, prints the report with the right formatter,
fails a run that executed zero trials, and then calls your `assert`.

**Why not just call the runner at the top of the file?** Because in ESM `import`
IS execution, so the cheapest imaginable question, "does this file even parse?"
spends money when asked with `import()`. That happened here, and was paid for.
No guard can close it: under `node -e 'import(f)'` there is no `process.argv[1]`,
so nothing distinguishes it from a legitimate runner doing the same import. A
description has nothing to run, which is a different kind of answer.

Three consequences worth knowing up front:

- **`node x.eval.mjs` now fails loudly** and tells you to run `vigiles eval`
  (see [Migrating to v57](api/migrating.md#migrating-to-v57)). It
  does not quietly do nothing, which would be the same defect in a new place.
- **`node --check x.eval.mjs`** is the free syntax check. It never executes.
- **`trials` comes from the spec**, and `vigiles eval --trials=N` overrides it.
  No eval file reads `process.argv` or `VIGILES_TRIALS` any more.

#### Migrating an existing eval file (BREAKING, one major version)

Take the runner call out of the module body and make it a key. Everything else
is deletion. In `x.eval.mjs`, replace

```js
const trials = Number(process.env.VIGILES_TRIALS || process.argv[2] || 3);
const report = await paid_measureTriggerRate({ …spec…, trials }); // removed in v57
console.log(formatTriggerRateReport(report));
if (report.n === 0) throw new Error("no runs executed");
assertRates(report, { min: 0.8 });
```

with

```js
export default defineEval({
  measureTriggerRate: { …spec…, trials: 3 },
  assert: (report) => assertRates(report, { min: 0.8 }),
});
```

This drops the `vigiles/eval` import, the trials line, the `format…` print and
the `report.n === 0` check, because the runner now does all four. The key is the
runner's own name (`runEval` · `measureTriggerRate` · `measureSelectionMatrix`). Declare exactly one. A capability probe that used to
sit at the top of the file becomes `skipIf()`. The old `paid_measureSelectionMatrix` call's
directory argument becomes a `pluginDir` field of the eval spec, and
`paid_measureTriggerRate(spec, { evalDriver })`'s second argument becomes a top-level
`evalDriver` key. Run with `vigiles eval x.eval.mjs`. A file left on the old
shape fails with a message naming this section, never silently.

All 19 eval files in this repository were migrated in the same change.

A skip is **loud** (`⊘ SKIPPED`, tallied separately), never a silent green. Pass
`--no-skip` in a job that asserts the capability is present. For a machine
reader, `vigiles test --json` reports each file's outcome
([per-file results as JSON](cli.md#per-file-results-as-json-test---json)).

So is a file that **verified nothing**: a script that exits clean having recorded
**zero** checks reports `∅ … 0 CHECKS`, tallied separately from `passed`. The
shape this catches is a harness that _defines_ tests and never calls them.

```js
export default { "never runs": () => assert.equal(1, 2) }; // exits 0, asserts nothing
```

An exit code alone cannot tell such a harness from a real pass. The tiers (`runHook`,
`runHarnessTest`, `runEval`, the in-process compiled-hook assertions) count
themselves, so an ordinary harness needs no extra call. If yours asserts some
other way, `recordCheck()` from `vigiles` reports those. It is **not** a
failure, it never turns a build red, and a script that doesn't import
`vigiles` cannot report at all, so it stays a plain pass.

**In CI, use the vigiles Action with `command: test`**, which runs `vigiles test` in your
repo (after `npm ci`, with the `claude` CLI installed when the runner has none):

```yaml
- uses: actions/checkout@v4
- uses: zernie/vigiles@v1
  with: { command: test }
```

The wiring, the `min` / `no-skip` / `changed-only` inputs and the install behaviour are in
[Run the harness tests](github-action.md#run-the-harness-tests). The sandbox ships with
vigiles. On a GitHub-hosted Linux runner, `vigiles test` installs `bubblewrap` and `socat`
before the first file runs; anywhere else it prints the commands and installs nothing
([Safety: CI](safety.md#ci)).

The **eval** axis is separate: real-model evals run **locally on your
subscription** (`vigiles eval --update`), not on every PR. What CI runs is the
deterministic [staleness gate](#keep-eval-results-fresh-in-ci-the-lock):
`vigiles eval --check` (or `command: eval-check`), which verifies your committed
eval results with no model.

## What's covered today

How far each tier reaches, by surface (Claude Code, the reference adapter):

| Surface                                                                   | Unit / static                           | Integration (no key)              | Eval (real model)               |
| ------------------------------------------------------------------------- | --------------------------------------- | --------------------------------- | ------------------------------- |
| [Hooks](checking/hooks.md), Bash / SessionStart / Stop / UserPromptSubmit | ✅ logic                                | ✅ fires                          | ✅                              |
| [Hooks](checking/hooks.md), Edit / Write                                  | ✅ logic                                | ✅ fires (assert by effect)       | ✅                              |
| [Hooks](checking/hooks.md), PreCompact / Notification / SessionEnd        | ✅ logic                                | , (mock can't trigger)            | 🟡                              |
| [Instruction file](checking/instruction-files.md) (CLAUDE.md / AGENTS.md) | ✅ refs                                 | 🟡 present, not behaviour         | ✅ behaviour                    |
| [Skills](checking/skills.md)                                              | ✅ loads + description                  | ✅ resolves as a plugin extension | ✅ activation                   |
| [Subagents](checking/subagents.md) (`agents/`)                            | ✅ tool rail                            | 🟡 rail not live-armed            | ✅ via Task                     |
| [Output styles](checking/output-styles.md)                                | ✅ has a test (`untested-output-style`) | ✅ reaches the model              | ✅ followed (with/without arms) |
| MCP servers                                                               | ✅ tool refs (`vigiles:mcp`)            | 🔴                                | 🔴                              |
| settings.json                                                             | 🟡 assert merged                        | ✅ applied                        | ✅                              |

✅ shipped · 🟡 partial · 🔴 gap ·, n/a.

Notes on the partial cells, by tier:

- **Edit / Write hooks**: the scripted model can call them and the hook fires, but Claude Code reports no hook event for these tools in its headless stream, so assert by the effect (a file the hook wrote, a file left unchanged), not by `check.hook`. **PreCompact / Notification / SessionEnd / SubagentStop** hooks have logic you can unit-test with `runHook`, but the scripted mock model cannot make them fire.
- **Subagents** (`agents/`) are materialized by the plugin loader but the rail is not live-armed, and **slash commands** (`commands/`) are materialized but not invoked. **MCP servers** are not wired into the machine (the loader warns). Bring your own for an eval.
- `loadPlugin(...).warnings` surfaces these cells for a given plugin, so a "load the whole plugin" test never silently runs an empty machine (for example a subagents-only plugin such as wshobson/agents `tdd-workflows`, which ships 2 agents + 4 commands and **no** hooks).
- Below the three runtime tiers sits a **static, model-free floor**: skills load and resolve with a usable `description` (`src/adapters/claude-code/skills-dogfood.test.ts`), and `vigiles lint`'s per-kind [`untested-skill`](rules/untested-skill.md) / [`untested-subagent`](rules/untested-subagent.md) / [`untested-hook`](rules/untested-hook.md) / [`untested-output-style`](rules/untested-output-style.md) rules flag any skill, hook, subagent or output style that ships with no test or eval at all. That is the "is there even a test?" check that precedes "does the test pass?".
- The **subagent tool-contract rail** (`hook-runtime agent`) makes the `agents/` Hook-unit cell green: the generated `PreToolUse` hook that enforces an agent's declared `tools:` is `runHook`-testable like any other hook, and the declared list and the enforced rail are compiled from one source (proven by a round-trip test). The deterministic cell stays partial for an honest reason: Claude Code does not surface the active subagent to hooks, so arming the rail in a live session (`.vigiles/active-agent.json`) is still unsolved. The logic is proven at the unit tier, not yet end-to-end in a real dispatch.

The file that proves each use case of the API is in [CONTRIBUTING.md](../CONTRIBUTING.md#where-each-testing-api-use-case-is-proven).

### What is intentionally not unit-tested

Only the real-`claude` subprocess is out of the unit gate: `runHarnessTest`, `judge()`'s model call, and `runEval` / `measureTriggerRate`'s default `spawnAgent` runner spawn the CLI (and, for evals, a real model). A unit test cannot drive that deterministically, but everything _around_ it is pinned. The eval **orchestration** (`runEvalWith` / `measureTriggerRateWith`) takes an **injected runner**, so the loop, cache, concurrency, budget, usage aggregation and significance run against canned stream-json with no model. The mock model (`src/mock-model.ts`), the loader, the parsing and the matchers are unit-tested too. End-to-end behaviour is exercised by the example suite in CI: the deterministic examples (`*.harness.mjs`) run with **no API key** (real `claude` + scripted mock model), so they are CI-affordable. The evals (`*.eval.mjs`) cost real model calls and run manually or in a keyed job.

### JavaScript or TypeScript? Both.

`vigiles test` / `vigiles eval` accept scripts in **either language**: the glob is `*.harness.*` / `*.eval.*` over `.mjs` `.cjs` `.js` `.mts` `.cts` `.ts` (`src/adapters/claude-code/run-scripts.ts`). Discovery is name-only and scoped to those infixes, **never `*.test.*` / `*.spec.*`**, so it does not pick up your vitest / jest / Playwright files (and it ignores `node_modules` and `dist`). A JavaScript harness file runs as a plain `node <file>` (an eval file only through `vigiles eval`). A TypeScript file runs through **`tsx`** when it is installed, else **Node's native type stripping** (Node >= 22.6), with an actionable error if neither is available.

A bare `vigiles eval` (no target) discovers the whole tree, and each eval runs the **real model on your subscription**, so it **asks before fanning out**: name the eval(s), pass `--all`, or answer the terminal prompt. Headless with none of those, it refuses (exit 2) rather than spend quota. `vigiles test` is free and deterministic and always runs. The deterministic API also folds into an existing vitest / jest suite (`vigiles/vitest` and `vigiles/jest` matchers): the CLI is the zero-dep floor, not a required second runner, and `eval` stays its own surface (real-model, statistical).

The **API itself is fully TypeScript** (`src/*.ts`, shipped with `.d.ts`). The whole unit suite and the type smokes in [`test/types/`](../test/types/) are TypeScript, so the project dogfoods the typed path, and those smokes are a typed worked example of the matcher types. The canonical examples under `examples/harness/` stay **`.mjs` on purpose**: they are the lowest-common-denominator demos, which must run with nothing but Node (no `tsx`, no loader, no build) so a copy-paste into any repo just works. Your own scripts are under no such constraint.

- **Zero-dep CLI tier**: `.mjs` (or `.ts` if you have `tsx` / Node >= 22.6), via `vigiles test`.
- **Runner tier**: `.ts`, full types via `vigiles/vitest` / `vigiles/jest`.

## How vigiles compares

The eval ecosystem, [promptfoo](https://github.com/promptfoo/promptfoo),
DeepEval, Braintrust, Inspect, evaluates a **model/agent on a dataset**. vigiles
tests **the harness** (your hooks / settings / instruction file / skills, loaded
exactly as they ship), and is built to be deterministic and cheap where those
tools are real-model-only.

The difference is **cost by construction**: every one of their runs is a real
model call by design. Vigiles answers most harness questions, does this hook
block? is it wired in? does the skill resolve?, with no model and no key at all,
paying for a real model only at the eval tier.

## Runnable examples

- [`hook-unit.harness.mjs`](../examples/harness/hook-unit.harness.mjs), `runHook`, no harness CLI (the cheap base).
- [`policy-gate.harness.mjs`](../examples/harness/policy-gate.harness.mjs), a PreToolUse Bash gate + SessionStart setup, deterministic.
- [`plugin-cohesion.harness.mjs`](../examples/harness/plugin-cohesion.harness.mjs), load a whole plugin, assert multiple hooks fire together.
- [`railway-result.harness.mjs`](../examples/harness/railway-result.harness.mjs), assert a subagent's typed outcome (`experimental_assertAgentOk`/`Err`/`Result`), deterministic, no key.
- [`effect-boundary.harness.mjs`](../examples/harness/effect-boundary.harness.mjs), assert a unit stayed inside its declared write surface (`check.writes` / `check.tool(…, { max: 0 })`), deterministic, no key.
- [`skill-trigger-rate.eval.mjs`](../examples/harness/skill-trigger-rate.eval.mjs), does a skill's description _fire_? (`measureTriggerRate`)
- [`skill-outcome.eval.mjs`](../examples/harness/skill-outcome.eval.mjs), does a skill change the agent's output?
- [`orphan-process.eval.mjs`](../examples/harness/orphan-process.eval.mjs), is a background process the agent started gone before the attempt is scored? (`env: { kind: "docker" }`, needs Docker. [why](evals.md#ending-every-process-an-attempt-started-docker)). Its twin [`orphan-process-host.eval.mjs`](../examples/harness/orphan-process-host.eval.mjs) runs the same task on the host and scores the orphan as alive.

## Per-harness guides

The runners are harness-agnostic. The transport (mock wire format, plugin layout,
sandbox) is per-harness. Pick yours:

- **[Claude Code](harness-testing-claude-code.md)**, the default adapter: the
  oh-my-claudecode walkthrough, `${CLAUDE_PLUGIN_ROOT}` / `hooks.json` /
  plugin `extensions` / the `Skill` tool, the Anthropic Messages mock, the sandbox.
- **[Codex](harness-testing-codex.md)**, driving real `codex exec` against the
  OpenAI Responses mock, keyless. What maps and what doesn't.

## See also

- [API by entry](api/README.md), one page per package entry: what each name is for, typical calls, every export.
- [Testing API overview](api/README.md#picking-a-runner), picking a runner, the `Trace` model, imports. [migration tables](api/migrating.md).
- Checking one surface, cheapest first: [hooks](checking/hooks.md) · [skills](checking/skills.md) · [subagents](checking/subagents.md) · [instruction files](checking/instruction-files.md) · [output styles](checking/output-styles.md) (the three tiers for a style, `replies`, and the per-harness table).
- [API reference (generated)](https://zernie.github.io/vigiles/api/), the exhaustive symbol-level reference for every entry point, incl. the `vigiles` root and `vigiles/eval`.
- [Compiled hooks](compiled-hooks.md), author a hook that can't be wrong (a pure typed function vigiles compiles). The gate instrument beside these test tiers.
- [Verifying your instruction files](verifying-instruction-files.md), the linting layer.
- [`docs/harnesses.md`](harnesses.md), how you pick a harness (by import) + the capability matrix.
- [`docs/safety.md`](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded), what the sandbox isolates vs records.
- [Where each testing-API use case is proven](../CONTRIBUTING.md#where-each-testing-api-use-case-is-proven), every use case mapped to its tier + file.
- [`railway-subagents.md`](railway-subagents.md), the railway/Result subagent contract end to end (typed outcome, compose flat workers, assert deterministically).
