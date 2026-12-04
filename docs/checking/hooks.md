# Checking hooks

A hook is a process the harness runs on an event: it reads a JSON event and
answers with an exit code or a JSON decision. That makes it the most
checkable surface you have. Almost every question about a hook has an answer
you can write down, so almost all of it is **test** tier: no model, free, every
commit. Not sure which tier a question belongs to? See
[Test or eval?](../harness-testing.md#test-or-eval).

Cheapest first:

| step                 | proves                                                              | needs                                             |
| -------------------- | ------------------------------------------------------------------- | ------------------------------------------------- |
| 1. static            | the hook is registered on a real event, its matcher and files exist | nothing                                           |
| 2a. test, in process | a compiled hook's decision on an event                              | nothing                                           |
| 2b. test, as process | any hook's decision, and whether its text reaches the model         | nothing                                           |
| 2c. test, battery    | a safety hook blocks the textbook disasters in every spelling       | nothing                                           |
| 2d. test, assembled  | the hook is wired in and fires in the real harness                  | the `claude` CLI (no key); not available on Codex |
| 3. eval              | the hook changes what a real model does                             | a real model                                      |

## 1. Static: `vigiles lint` / `vigiles audit`

Reads your settings and hook files. Nothing runs.

- [`hook-events`](../rules/hook-events.md) — the event name is one the harness defines; a typo never fires.
- [`hook-matcher`](../rules/hook-matcher.md) — the `matcher` fires as written: no tool-name typo, no MCP pattern that reaches nothing.
- [`hook-block-ineffective`](../rules/hook-block-ineffective.md) — a hook that looks like it blocks sits on an event, and uses a field, that can block.
- [`hook-script-exists`](../rules/hook-script-exists.md) — every file a compiled hook line needs (runtime, program, stamp) exists.
- [`mcp-hook-target-resolves`](../rules/mcp-hook-target-resolves.md) — a `type: mcp_tool` action is complete and names a declared server.
- [`untested-hook`](../rules/untested-hook.md) — a compiled hook's program ships with a test or eval.
- [`hand-written-hook`](../rules/hand-written-hook.md) (off by default) — names each hook line vigiles did not write, because a static reader cannot verify it.

A compiled hook gets two more checks for free: `vigiles compile` warns when a
`notice()` sits on an event that does not inject it, and a hand-edited
compiled file is refused ([the stamp](../compiled-hooks.md#editing-a-compiled-hook-the-stamp-and-the-way-out)).

What static cannot see: whether a **shell** hook's warning reaches the model.
Which stream it writes and which code it exits with are properties of the run,
not the text, so vigiles does not guess. That is step 2b
([why](../harness-testing.md#assert-a-nudge-reaches-the-model-checkdelivered)).

## 2. Test: deterministic, no model

**2a. A compiled hook, in process.** `runHookProgram` with
`experimental_decision` calls the hook's pure function directly: no spawn, no
CLI, milliseconds. → [Testing a compiled hook](../compiled-hooks.md#testing-a-compiled-hook)

**2b. Any hook, as a process.** `runHook` pipes an event to the hook command
and reads the decision; `check.hook` asserts block or allow, `check.delivered`
asserts its text reached the model. It is the only tier that reaches every
event, because you write the event.
→ [`runHook`](../harness-testing.md#test-a-hook-in-isolation-runhook)

```ts
import { runHook, check, assertChecks } from "vigiles";

const r = runHook("bash hooks/guard.sh", {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "git commit --no-verify" },
});
assertChecks(r, [check.hook("PreToolUse", { blocked: true })]);
```

**2c. A safety hook, against the disaster battery.** `runGuardrail` with
`guardrail()` sends seven destructive commands (force-push, also hidden in a
compound command, `reset --hard`, `rm -rf`, `commit --no-verify`, reading an SSH
key, `curl … | sh`) in many spellings, plus the same
text as harmless data that must pass.
→ [The disaster battery](../harness-testing.md#prove-a-guard-actually-blocks-the-disaster-battery)

**2d. The assembled harness.** `runHarnessTest` runs the real harness binary
against a scripted model, so it proves the hook is wired in, not only that its
logic is right. → [`runHarnessTest`](../harness-testing.md#test-the-assembled-machine-runharnesstest)

How far 2d reaches, by event (Claude Code):

- `Bash`, `SessionStart`, `Stop`, `UserPromptSubmit` — fires, and `check.hook` sees it.
- `Edit` / `Write` — the scripted model can call them and the hook fires, but
  assert by the effect (a file the hook wrote, a file left unchanged), not by
  `check.hook`: Claude Code reports no hook event for these tools in its
  headless stream.
- `PreCompact`, `Notification`, `SessionEnd` — **not reachable**: the scripted
  model cannot trigger them. Test their logic with 2b.

## 3. Eval: real model

`runEval` runs the same task with and without the hook, across trials, and
reports the difference with error bars: does the hook actually move the agent?
→ [`runEval`](../harness-testing.md#eval-measure-a-change-moves-behaviour-runeval),
[Evals](../evals.md)

For `PreCompact` / `Notification` / `SessionEnd` the eval tier is only
partial (🟡 in [What's covered today](../harness-testing.md#whats-covered-today)).

## On Codex

From [What works on Codex](../harnesses.md#what-works-on-codex):

- `lint` catches an unknown event name (`hook-events`). A tool-name typo in a
  matcher is caught only as a bare token (`shel` → `shell`); inside the
  anchored form Codex configs use (`^shel$`) it is not.
- `runHook` works (a hook as a shell process, veto by exit 2).
- `runHarnessTest` is partial: the parsed run has no tool calls, so a tool-call
  or tool-hook check has nothing to observe.
- `runEval` does not run on Codex.

## See also

- [Compiled hooks](../compiled-hooks.md) — author a hook as a typed function vigiles compiles.
- [`vigiles/hook/testing`](../api/hook-testing.md) — the battery, cross-repository guards, seeded state.
- Other surfaces: [skills](skills.md) · [subagents](subagents.md) · [instruction files](instruction-files.md) · [output styles](output-styles.md)
