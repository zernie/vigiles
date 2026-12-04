# Checking instruction files

An instruction file — `CLAUDE.md`, `AGENTS.md`, a folder's own file, a rule
file — is prose the harness loads into the model's context. Two very different
questions apply. Are the things it **names** real (a linter rule, a file, a
command)? That has a written answer: **static**. Does the model **follow** it?
Only a model can say: **eval**. In between, a test can prove the file reached
the model, and no more. See [Test or eval?](../harness-testing.md#test-or-eval).

Cheapest first:

| step      | proves                                                                               | needs                                              |
| --------- | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| 1. static | every marked reference and `@` import resolves, the file fits what the harness loads | nothing                                            |
| 2. test   | the file's text reached the model in the real harness                                | the harness CLI (`claude` for Claude Code), no key |
| 3. eval   | a rule in the file changes what a real model does                                    | a real model                                       |

## 1. Static: `vigiles lint` / `vigiles audit`

Reads the file and your repository. Nothing runs. This is where vigiles is
strongest: a linter rule is checked against the linter's own catalog for
existing **and** being enabled.
→ [Verified references](../verifying-instruction-files.md#verified-references)

References:

- [`mark-refs`](../rules/mark-refs.md) — a `vigiles:enforce`, `vigiles:file` or `vigiles:cmd` mark names a rule that exists and is on, a file that exists, a command that runs.
- [`symbol-refs`](../rules/symbol-refs.md) — a `vigiles:symbol path.ext#symbol` mark names a file that defines that symbol.
- [`mcp-refs`](../rules/mcp-refs.md) — a `vigiles:mcp server#tool` mark names a tool its server lists.
- [`instruction-import-resolves`](../rules/instruction-import-resolves.md) — an `@path` import names a file that exists, in the same letter case.
- [`unmarked-refs`](../rules/unmarked-refs.md) — code-shaped references are marked, so they can be verified.
- [`instruction-reference-resolves`](../rules/instruction-reference-resolves.md) (experimental, off) — a path named in the prose exists. Until you turn it on, a bare path or command in prose is not checked: mark it.

Size, as the harness loads it:

- [`context-creep`](../rules/context-creep.md) — what loads at session start is within the harness's limit.
- [`context-truncation`](../rules/context-truncation.md) — a file loaded later (a folder's file, a path-scoped rule) fits the harness's per-file cut.

A file compiled from a `.spec.ts`:

- [`spec-refs`](../rules/spec-refs.md) — the spec's references still exist.
- [`compile-budget`](../rules/compile-budget.md) — the compiled file stays within its size budgets.
- [`duplicate-rules`](../rules/duplicate-rules.md) — no two rules in one spec say the same thing.
- [`deprecated-key-files`](../rules/deprecated-key-files.md) — the spec does not use `keyFiles`.
- Off by default: [`require-instructions-spec`](../rules/require-instructions-spec.md) (a spec behind each file) and [`coverage`](../rules/coverage.md) (the spec covers enough linter rules and scripts).
- A hand-edited compiled file always fails `lint`: that is [integrity](../spec-format.md#hash-verification), a fixed check rather than a rule.

The docs beside it have two opt-in rules: [`orphan-docs`](../rules/orphan-docs.md) and [`doc-refs`](../rules/doc-refs.md).

`vigiles audit`, run interactively, can also ask a live MCP server whether a
referenced tool exists (own repository only, after one consent).
→ [lint vs audit](../cli.md#lint-vs-audit--gate-vs-report)

## 2. Test: deterministic, no model

`runHarnessTest` loads the project's instruction files natively, then runs a
scripted model. `check.received` reads every request the model got, so it
proves the text arrived.
→ [`runHarnessTest`](../harness-testing.md#test-the-assembled-machine-runharnesstest)

```ts
import { runHarnessTest, check, assertChecks } from "vigiles";
import { claudeCodeAdapter } from "vigiles/harness/claude-code";

const r = await runHarnessTest(claudeCodeAdapter, {
  project: { files: { "CLAUDE.md": "Never edit generated/." } },
  prompt: "hi",
  model: [{ text: "ok" }],
});
assertChecks(r, [check.received("Never edit generated/.")]);
```

**Partial (🟡):** this proves the file is present, not that it is followed. A
scripted model does not read what it is sent.

## 3. Eval: real model

`runEval` runs a task with and without the rule and measures the difference
across trials. Every trial also checks that the project's instruction files
reached the model's first request; a trial where one is missing is not scored.
→ [`runEval`](../harness-testing.md#eval-measure-a-change-moves-behaviour-runeval),
[one runner, two choices](../api/eval.md#runeval-one-runner-two-choices),
[Evals](../evals.md)

## On Codex

From [What works on Codex](../harnesses.md#what-works-on-codex):

- `lint`, `compile` and the deterministic `audit` on `AGENTS.md` work.
- `runHarnessTest` is partial (text turns against real `codex exec`).
- `runEval` does not run on Codex.

## See also

- [Verifying your instruction files](../verifying-instruction-files.md) — marks, specs, the full rule matrix.
- [Markdown mode](../markdown-mode.md) — verifying a hand-written file with no spec.
- Other surfaces: [hooks](hooks.md) · [skills](skills.md) · [subagents](subagents.md) · [output styles](output-styles.md)
