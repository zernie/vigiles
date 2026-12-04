# Checking subagents

A subagent is an `agents/*.md` file: a name, a description, a `tools:` list and
a system prompt. The main agent hands it work through the `Task` tool. Its
declared contract (which tools, which result) has a written answer, so it is
**test** tier; whether the main agent dispatches it and what it does with a
real model is **eval** tier. See
[Test or eval?](../harness-testing.md#test-or-eval).

Cheapest first:

| step      | proves                                                                    | needs                   |
| --------- | ------------------------------------------------------------------------- | ----------------------- |
| 1. static | the frontmatter is valid and every declared tool is real                  | nothing                 |
| 2. test   | the tool-contract rail allows and denies right; a typed outcome validates | nothing, or harness CLI |
| 3. eval   | a real model dispatches the subagent and it does the work                 | a real model            |

## 1. Static: `vigiles lint` / `vigiles audit`

Reads the agent files. Nothing runs.

- [`subagent-frontmatter`](../rules/subagent-frontmatter.md) — `name` and `description` are present; `model` and `color` are not typos.
- [`frontmatter-valid`](../rules/frontmatter-valid.md) — the `---` block parses as YAML.
- [`subagent-tool-contract`](../rules/subagent-tool-contract.md) — every tool in `tools:` is real (no typo, nothing that is never available).
- [`disallowed-tools-contract`](../rules/disallowed-tools-contract.md) — a `disallowedTools:` entry is not a typo that blocks nothing.
- [`mcp-tool-resolves`](../rules/mcp-tool-resolves.md) — an `mcp__server__tool` names a declared server.
- [`lethal-trifecta`](../rules/lethal-trifecta.md) and [`delegation-trifecta`](../rules/delegation-trifecta.md) — no subagent's tools, its own or those it can delegate to, hold all three trifecta legs (the audit's Safety ring).
- [`untested-subagent`](../rules/untested-subagent.md) — the subagent ships with a test or eval.

If you author subagents in a typed spec, the compiler adds a check no linter
can make: a pipeline whose handoffs do not line up does not compile.
→ [Typed composition](../railway-subagents.md#typed-composition--handoffs-that-must-line-up)

## 2. Test: deterministic, no model

**The tool-contract rail.** `vigiles hook-runtime agent` is a generated
`PreToolUse` hook that enforces the declared `tools:` list. Being a hook, it
is tested with `runHook` like any other
([`runHook`](../harness-testing.md#test-a-hook-in-isolation-runhook)).
**Partial:** the rail is proven at the unit tier only. Claude Code does not
tell hooks which subagent is active, so arming it in a live session is not
solved ([testing tiers](../harness-testing.md#whats-covered-today)).

**A typed outcome.** Give the subagent a `result()` contract and it ends its
turn with a `vigiles:ok` or `vigiles:err` block. `experimental_assertAgentOk`
validates that block: a deterministic assert where you would otherwise pay a
model judge. It runs over plain text, or over `r.output` from
`runHarnessTest` (harness CLI, no key).
→ [Assert a subagent's typed outcome](../harness-testing.md#assert-a-subagents-typed-outcome-railway--result),
[Test the outcome deterministically](../railway-subagents.md#test-the-outcome-deterministically)

```ts
import { experimental_agent, experimental_assertAgentOk } from "vigiles/spec";
const { result } = experimental_agent;

const implementer = result(
  { files: "string[]", summary: "string" },
  { reason: "string", step: "string" },
);
const ok = experimental_assertAgentOk(output, implementer); // throws unless a valid ok block
```

Runnable: [`railway-result.harness.mjs`](../../examples/harness/railway-result.harness.mjs).

In `runHarnessTest` a plugin's subagents are loaded (materialized), but the
rail is not live-armed: 🟡 in
[What's covered today](../harness-testing.md#whats-covered-today).

## 3. Eval: real model

`runEval` with `check.subagent(name, [checks])` runs a task that should
dispatch the subagent through `Task`, then runs the checks over what the
**subagent** did, not only that `Task` fired.
→ [`runEval`](../harness-testing.md#eval-measure-a-change-moves-behaviour-runeval),
[Evals](../evals.md)

Runnable: [`subagent.eval.mjs`](../../examples/harness/subagent.eval.mjs)
(`check.subagent("code-reviewer", [check.tool("Read")])` on a vendored plugin).

## On Codex

From [What works on Codex](../harnesses.md#what-works-on-codex): subagent lint
rules and tool contracts **do not apply** (`subagents: false`; a Codex
`[agents]` table is a concurrency table), so they report n/a. `runEval` does
not run on Codex.

## See also

- [Railway subagents](../railway-subagents.md) — the typed-outcome contract end to end.
- Other surfaces: [hooks](hooks.md) · [skills](skills.md) · [instruction files](instruction-files.md) · [output styles](output-styles.md)
