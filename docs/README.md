# Documentation — index

**New here? Start with the [README](../README.md)** for the pitch and a 5-minute
quick start, or try the **[live demo at vigiles.sh](https://vigiles.sh)** — grade
any repo in your browser.

New words? See the [glossary](#glossary). On Codex? See [Codex at a glance](#codex-at-a-glance). An AI agent? See [the agent path](#for-ai-agents-install-vigiles-and-test-my-skills). Shipping a plugin? See [`for-plugin-authors.md`](for-plugin-authors.md): scan a draft, fix what it flags, make your skills fire, rank against a marketplace, gate it in CI.

## 1. See what's broken — `audit`

- [`audit.md`](audit.md) — the local report: the six rings and which ones count toward the grade, how the A–F grade is computed, what a plain audit never does, the one consent for the checks that execute, every flag, and the JSON contract.

## 2. Set it up — `init`

- [`install.md`](install.md) — what `npx vigiles init` writes into your repo (dependency, skill links, hook rows), per package manager and repository layout; Yarn PnP; upgrading from the plugin install.
- [`agent-setup.md`](agent-setup.md) — agent setup & workflows in one guide: what `init` does, per-agent recipes (Claude Code / Codex / multi-agent / Cursor), non-interactive setup, and CI.
- [`skills-monorepo.md`](skills-monorepo.md) — adopt vigiles in a CI-tested skill library or a plain `.claude/` repo (no `plugin.json`).
- [`non-js-harnesses.md`](non-js-harnesses.md) — running vigiles on a project in Kotlin, Go or anything else non-JS: what needs Node and what does not.

## 3. Gate it in CI — `lint`

- [`github-action.md`](github-action.md) — run vigiles in CI: the composite Action, every input, the sticky PR comment, versioning.
- [`verifying-instruction-files.md`](verifying-instruction-files.md) — the master guide: the three rule types (`enforce` / `guidance` / `guard`), verified references, and the before/after tables. Holds the [full validation-rules matrix](verifying-instruction-files.md#the-validation-rules--the-full-matrix).
- [`markdown-mode.md`](markdown-mode.md) — verify rules in plain markdown with inline `<!-- vigiles:enforce -->` comments, no TypeScript.

## 4. Prove it works — `test`

- [`harness-testing.md`](harness-testing.md) — task-first how-to: when a check is a test and when it is an eval, then pick what you want to test (hook / safety-hook battery / wiring / skill firing / behaviour) and the tier that answers it, with a copy-paste first test and CI.
  - [`harness-testing-claude-code.md`](harness-testing-claude-code.md) — Claude Code specifics: `scriptModel`, `${CLAUDE_PLUGIN_ROOT}` / plugin `extensions` / the `Skill` tool, the srt sandbox.
  - [`harness-testing-codex.md`](harness-testing-codex.md) — Codex specifics: `runHarnessTest(codexAdapter, spec)` against real `codex exec`, the Responses mock, what maps and what doesn't.

## 5. Measure it on a real model — `eval`

- [`evals.md`](evals.md) — A/B a skill, plugin, model, or rule change on real coding tasks: the metric triple (bill / target / blast-radius), the worked example, and why it's affordable on your subscription.
- [`migrating-from-promptfoo.md`](migrating-from-promptfoo.md) — move existing skill evals onto the subscription: the concept + assertion mapping, a worked side-by-side, and the honest gaps.

## Check one part of your harness

Each page walks one surface from the cheapest check to the most expensive: static (`lint` / `audit`), then a deterministic test, then an eval on a real model.

- [`checking/instruction-files.md`](checking/instruction-files.md) — CLAUDE.md / AGENTS.md: references real, rules enabled, size, then present in context, then behaviour.
- [`checking/hooks.md`](checking/hooks.md) — matcher and event valid, blocks really block, `runHook` / the disaster battery, wired in, behaviour.
- [`checking/skills.md`](checking/skills.md) — frontmatter, collisions, description budget, loads in the harness, trigger rate, A/B cost.
- [`checking/subagents.md`](checking/subagents.md) — tool contract, dangerous tool combinations, typed outcome, behaviour via the Task tool.
- [`checking/output-styles.md`](checking/output-styles.md) — an output style loads, what each reply printed, and the eval tier.
- [`skills.md`](skills.md) — writing a SKILL.md: what belongs in prose and what in a gate.

## Reference

- [`cli.md`](cli.md) — the full CLI: every verb and flag, exit codes, `lint` vs `audit`.
- [`configuration.md`](configuration.md) — every `.vigilesrc.json` key: what it does, its default, an example.
- [`rules/`](rules/) — one page per validation rule; the [full matrix](verifying-instruction-files.md#the-validation-rules--the-full-matrix) lists them all.
- [`api/`](api/README.md) — the library, one page per import path (`vigiles`, `vigiles/spec`, `vigiles/eval`, …): who it is for, typical tasks, every exported name. Every symbol with its signature: the [generated API reference](https://zernie.github.io/vigiles/api/).
- [`testing-api.md`](testing-api.md) — the cross-cutting parts of the testing API: picking a runner, the `Trace` model, imports and harness selection, the migration tables for renamed names.
- [`testing-matrix.md`](testing-matrix.md) — every use case of the testing API mapped to the tier that tests it, and what each tier costs.
- [`spec-format.md`](spec-format.md) — the typed `.spec.ts` format (target, sections, rules, verified references).
- [`linter-support.md`](linter-support.md) — the 11 linters + `generate-types` / `generate-schema`.
- [`integrity.md`](integrity.md) — the hash on every compiled file, and what happens when one is edited by hand.
- [`harnesses.md`](harnesses.md) — which harness vigiles targets and how you pick one, plus the capability matrix.
- [`authoring-an-adapter.md`](authoring-an-adapter.md) — teach vigiles a new harness: the five ports, a worked skeleton, the conformance kit; every port field is in [`adapter-api.md`](adapter-api.md).

## How it works, and why

- [`what-vigiles-catches.md`](what-vigiles-catches.md) — the problems vigiles handles: prevented / caught / measured, biggest first.
- [`commands-and-how-they-relate.md`](commands-and-how-they-relate.md) — how `audit` / `lint` / `test` / `eval` / `init` fit together.
- [`comparison.md`](comparison.md) — before/after tables, the determinism breakdown, and what vigiles composes with rather than replaces.
- [`sandboxing.md`](sandboxing.md) — what the sandbox isolates vs records: IO / `rm -rf`, the three network modes, tiers and limits.
- [`faq.md`](faq.md) — the front-door FAQ.

## For AI agents: install vigiles and test my skills

Run these from the repository root, in this order. Steps 1–5 call no model and need no API key. `init` ends by suggesting `npx vigiles compile`: skip it unless the user wants the typed spec; `lint` and `test` work without it.

```bash
npx vigiles audit --json --no-open   # 1. read-only grade: the AuditReport JSON on stdout, no browser
npx vigiles init --yes               # 2. set up without prompts
npx vigiles lint                     # 3. the CI gate: overlaps audit, adds vigiles: marks and linter rules
# 4. write a *.harness.ts or *.harness.mjs test (start from the scaffolded vigiles.harness.ts)
npx vigiles test                     # 5. run every *.harness.* file
```

| Step    | Success                                                                                     | Other exits                                                                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `audit` | `0`, whatever the grade                                                                     | `2`: nothing to audit (no instruction file, no surface), or a bad flag. On nothing to audit, `--json` still prints a report (grade `F`, `score.empty: true`), so check the exit code first |
| `init`  | `0`                                                                                         | `2`: a bad flag, or an unknown harness name (reported after the files are written)                                                                                                         |
| `lint`  | `0`; the last line reads `N finding(s): X error, Y warning — exit 0` (warnings do not fail) | `2`: a finding at `error` severity, or a bad flag                                                                                                                                          |
| `test`  | `0`: every script passed or was skipped                                                     | `1`: a script failed, or no `*.harness.*` file matched. `2`: a bad flag. A declared skip prints `⊘ SKIPPED`; add `--no-skip` to make a skip fail                                           |

- **No separate install after `init`.** `init` runs your package manager's install (`npm install --save-dev vigiles@latest`) itself, so a test can `import { runHook } from "vigiles"` right away. In a fresh clone of a repo already set up, run `npm install` first: the linked skills point into `node_modules`. With `--no-install`, install it yourself.
- **What `init` writes**, all inside the repository: the devDependency, skill links in `.claude/skills/` (`.agents/skills/` for Codex), hook rows, `.github/workflows/vigiles.yml`, `.vigilesrc.json`, a starter `vigiles.harness.ts`, a `<file>.spec.ts` beside each instruction file and skill it adopts (for example `CLAUDE.md.spec.ts`), `.vigiles/generated.d.ts` and `.vigiles/schema.json`. [Details](install.md).
- **Testing a skill** (does it load, does it stay inside its tools) drives the real `claude` CLI against a scripted model, so it needs `claude` installed but no key; not available on Codex. Without `claude` the test **fails** (exit `1`) unless it checks first and calls `skip()`: [the guard](checking/skills.md#no-claude-cli-skip-instead-of-failing). Whether a skill fires on a prompt is an eval. [Which test answers which question](harness-testing.md).
- **Ask the user before `npx vigiles eval`.** It runs a real model on the user's Claude subscription (on Codex, the trigger-rate check runs on their Codex login), and it uses their quota. Its own guard is narrow: with no file named, a headless run refuses (exit `2`) only when two or more `*.eval.*` files match; a single match runs, and `--yes` or `--all` skips the guard. So the user's yes is yours to get. [Evals](evals.md).

## Experimental and beta — may change in any release

Everything on this page outside this section is stable; [STABILITY.md](../STABILITY.md)
says what that promises and marks the beta entries. Here, a name that starts with
`experimental_` promises nothing between releases, and a **beta** entry can change
in a minor release. [`experimental.md`](experimental.md) lists what is experimental
today and what has to be true before the prefix comes off.

- [`compiled-hooks.md`](compiled-hooks.md) — author a hook as a pure typed function against the closed `vigiles/hook` vocabulary and compile it (beta, [`api/hook.md`](api/hook.md); testing one: [`api/hook-testing.md`](api/hook-testing.md)).
- Compiled skills and subagents — a typed `experimental_skill` spec ([`skills.md`](skills.md#2-declarative-typed-spec--skill----experimental), [`purity`](skills.md#pure-skills--purity--experimental)) and the `experimental_agent` subagent contract in [`railway-subagents.md`](railway-subagents.md): a typed outcome, flat workers, asserted without a model judge.
- [`emit-channel.md`](emit-channel.md) — `experimental_emitTool`: a skill returns a typed result by calling a tool, so an inline skill can carry an output contract; when to prefer the stable `output:` instead.
- [`rule-proof.md`](rule-proof.md) — does a linter rule actually fire? `experimental_ruleProof` proves one configuration on a planted pair, then lists the files it flags (beta, [`api/rule-proof.md`](api/rule-proof.md)).
- [`api/fixtures.md`](api/fixtures.md) — `experimental_stub` (tool stubs on PATH) and disposable services for evals (beta).

## Codex at a glance

Summarised from [what works on Codex](harnesses.md#what-works-on-codex), which has the reason for each row.

| Works                                                                         | Partial                                                                                                     | Not yet                                                 |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `lint`, `compile` and the deterministic `audit` on `AGENTS.md` and `SKILL.md` | `init`: comments in an existing `.codex/config.toml` are not kept                                           | Subagent lint rules and subagent tool contracts         |
| `runHook`: a hook as a shell process, veto by exit 2                          | Hook lint: an unknown event is caught; a tool-name typo only as a bare token                                | Skill firing in `runHarnessTest`                        |
|                                                                               | `runHarnessTest`: text turns only, no tool calls to observe                                                 | `runEval` (A/B arms): always drives Claude Code         |
|                                                                               | Trigger rate (`measureTriggerRate` + `paid_codexEvalDriver`): experimental, inferred from a `SKILL.md` read | The browser demo on vigiles.sh: grades Claude Code only |

## Glossary

- **Harness** — everything around the model that steers your agent: instruction files, skills, subagents, hooks, settings.
- **Instruction file** — `CLAUDE.md` or `AGENTS.md`: the prose rules the agent reads at the start of a session.
- **Skill** — a `SKILL.md` folder of instructions the agent loads when its description matches the task.
- **Subagent** — a helper agent with its own prompt and tool list that the main agent hands a task to.
- **Hook** — a script the harness runs on an event (before a tool call, after an edit, at session start); it can block the action.
- **Rule** — one check vigiles runs (see [`rules/`](rules/)), or a line in your instruction file that a linter rule can enforce.
- **Test** — a pass/fail check with no real model: a hook fed a fake event, or the agent driven by a scripted model.
- **Eval** — a measurement on a real model, repeated over trials, on your Claude subscription (on Codex, your Codex login).
- **Arm** — one side of an A/B eval: the setup with the thing under test, or the one without it.
- **Trial** — one run of one arm on one task; an eval repeats trials to average out model noise.
- **Blast radius** — the correctness column of an eval: did the code still work, as a 1/0 check over what the agent wrote.
- **R3** — the experimental eval tier where a skill performs a real side effect against a throwaway service container ([details](evals.md#experimental-real-side-effect-testing)).
- **srt** — `@anthropic-ai/sandbox-runtime`, the sandbox vigiles uses to confine code it did not write (Seatbelt on macOS, bubblewrap on Linux) ([details](sandboxing.md)).
