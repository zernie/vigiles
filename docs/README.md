# Documentation — index

**New here? Start with the [README](../README.md)** for the pitch and a 5-minute
quick start, or try the **[live demo at vigiles.sh](https://vigiles.sh)** — grade
any repo in your browser.

Everything above [Experimental and beta](#experimental-and-beta--may-change-in-any-release)
is stable: see [STABILITY.md](../STABILITY.md) for what that promises.

---

## Get started

- [`install.md`](install.md) — what `npx vigiles init` writes into your repo (dependency, skill links, hook rows), per package manager and repository layout; Yarn PnP; upgrading from the plugin install.
- [`github-action.md`](github-action.md) — run vigiles in CI: the composite Action, every input, the sticky PR comment, versioning.
- [`agent-setup.md`](agent-setup.md) — agent setup & workflows in one guide: what `init` does, per-agent recipes (Claude Code / Codex / multi-agent / Cursor), non-interactive setup, and CI.
- [`for-plugin-authors.md`](for-plugin-authors.md) — the plugin-author journey end to end: scan a draft, fix what it flags, make your skills fire, rank against a marketplace, gate it in CI.

## Grade your harness (`audit`)

- [`audit.md`](audit.md) — the local report: the six rings and which ones count toward the grade, how the A–F grade is computed, what a plain audit never does, the one consent for the checks that execute, every flag, and the JSON contract.

## Check one part of your harness

Each page walks one surface from the cheapest check to the most expensive: static (`lint` / `audit`), then a deterministic test, then an eval on a real model.

- [`checking/instruction-files.md`](checking/instruction-files.md) — CLAUDE.md / AGENTS.md: references real, rules enabled, size, then present in context, then behaviour.
- [`checking/hooks.md`](checking/hooks.md) — matcher and event valid, blocks really block, `runHook` / the disaster battery, wired in, behaviour.
- [`checking/skills.md`](checking/skills.md) — frontmatter, collisions, description budget, loads in the harness, trigger rate, A/B cost.
- [`checking/subagents.md`](checking/subagents.md) — tool contract, dangerous tool combinations, typed outcome, behaviour via the Task tool.
- [`checking/output-styles.md`](checking/output-styles.md) — an output style loads, what each reply printed, and the eval tier.

## Check your instruction files (`lint`)

- [`verifying-instruction-files.md`](verifying-instruction-files.md) — the master guide: the three rule types (`enforce` / `guidance` / `guard`), verified references, and the before/after tables. Holds the [full validation-rules matrix](verifying-instruction-files.md#the-validation-rules--the-full-matrix).
- [`markdown-mode.md`](markdown-mode.md) — verify rules in plain markdown with inline `<!-- vigiles:enforce -->` comments, no TypeScript.
- [`skills.md`](skills.md) — authoring a SKILL.md; the prose-vs-gates split.
- [`skills-monorepo.md`](skills-monorepo.md) — adopt vigiles in a CI-tested skill library or a plain `.claude/` repo (no `plugin.json`).

## Test your harness (`test`)

- [`harness-testing.md`](harness-testing.md) — task-first how-to: when a check is a test and when it is an eval, then pick what you want to test (hook / safety-hook battery / wiring / skill firing / behaviour) and the tier that answers it, with a copy-paste first test and CI.
  - [`harness-testing-claude-code.md`](harness-testing-claude-code.md) — Claude Code specifics: `scriptModel`, `${CLAUDE_PLUGIN_ROOT}` / plugin `extensions` / the `Skill` tool, the srt sandbox.
  - [`harness-testing-codex.md`](harness-testing-codex.md) — Codex specifics: `runHarnessTest(codexAdapter, spec)` against real `codex exec`, the Responses mock, what maps and what doesn't.
- [`non-js-harnesses.md`](non-js-harnesses.md) — running vigiles on a project in Kotlin, Go or anything else non-JS: what needs Node and what does not.

## Evals on a real model (`eval`)

- [`evals.md`](evals.md) — A/B a skill, plugin, model, or rule change on real coding tasks: the metric triple (bill / target / blast-radius), the worked example, and why it's affordable on your subscription.
- [`migrating-from-promptfoo.md`](migrating-from-promptfoo.md) — move existing skill evals onto the subscription: the concept + assertion mapping, a worked side-by-side, and the honest gaps.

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

## Why it's built this way

- [`what-vigiles-catches.md`](what-vigiles-catches.md) — the problems vigiles handles: prevented / caught / measured, biggest first.
- [`commands-and-how-they-relate.md`](commands-and-how-they-relate.md) — how `audit` / `lint` / `test` / `eval` / `init` fit together.
- [`comparison.md`](comparison.md) — before/after tables, the determinism breakdown, and what vigiles composes with rather than replaces.
- [`sandboxing.md`](sandboxing.md) — what the sandbox isolates vs records: IO / `rm -rf`, the three network modes, tiers and limits.
- [`faq.md`](faq.md) — the front-door FAQ.

## Experimental and beta — may change in any release

A name that starts with `experimental_` promises nothing between releases, and a
**beta** entry can change in a minor release.
[`experimental.md`](experimental.md) lists what is experimental today and what has
to be true before the prefix comes off; [STABILITY.md](../STABILITY.md) marks the
beta entries.

- [`compiled-hooks.md`](compiled-hooks.md) — author a hook as a pure typed function against the closed `vigiles/hook` vocabulary and compile it (beta, [`api/hook.md`](api/hook.md); testing one: [`api/hook-testing.md`](api/hook-testing.md)).
- Compiled skills and subagents — a typed `experimental_skill` spec ([`skills.md`](skills.md#2-declarative-typed-spec--skill----experimental), [`purity`](skills.md#pure-skills--purity--experimental)) and the `experimental_agent` subagent contract in [`railway-subagents.md`](railway-subagents.md): a typed outcome, flat workers, asserted without a model judge.
- [`emit-channel.md`](emit-channel.md) — `experimental_emitTool`: a skill returns a typed result by calling a tool, so an inline skill can carry an output contract; when to prefer the stable `output:` instead.
- [`rule-proof.md`](rule-proof.md) — does a linter rule actually fire? `experimental_ruleProof` proves one configuration on a planted pair, then lists the files it flags (beta, [`api/rule-proof.md`](api/rule-proof.md)).
- [`api/fixtures.md`](api/fixtures.md) — `experimental_stub` (tool stubs on PATH) and disposable services for evals (beta).
