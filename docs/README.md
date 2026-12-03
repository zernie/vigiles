# Documentation — index

How-to and reference docs for using vigiles. **New here? Start with the
[README](../README.md)** for the pitch and a 5-minute quick start, or try the
**[live demo at vigiles.sh](https://vigiles.sh)** — grade any repo in your browser.

The docs are grouped by what you're trying to do:

- **[Guides](#guides--help-me-do-x)** — step-by-step, task-first ("help me do X").
- **[Reference](#reference--the-exact-flag-symbol-or-rule)** — exact flags, symbols, rules.
- **[Explanation](#explanation--why-its-built-this-way)** — the reasoning and trade-offs.

---

## Guides — "help me do X"

### Verify your instruction files (the Lint layer)

- [`verifying-instruction-files.md`](verifying-instruction-files.md) — the master guide: the markdown → typed-spec ladder, the three rule types (`enforce` / `guidance` / `guard`), verified references, and the before/after tables. Holds the [full validation-rules matrix](verifying-instruction-files.md#the-validation-rules--the-full-matrix).
- [`markdown-mode.md`](markdown-mode.md) — the no-spec on-ramp: verify rules in plain markdown with inline `<!-- vigiles:enforce -->` comments, no TypeScript.
- [`skills-monorepo.md`](skills-monorepo.md) — adopt vigiles in a CI-tested skill library or a plain `.claude/` repo (no `plugin.json`).

### Test & measure your harness (the Test + Eval layers)

- [`harness-testing.md`](harness-testing.md) — task-first how-to: pick what you want to test (hook / safety-hook battery / wiring / skill firing / behaviour) and the tier that answers it, with a copy-paste first test and CI.
- [`testing-output-styles.md`](testing-output-styles.md) — testing an output style: the three tiers, `runHarnessTest(adapter, { outputStyle })`, `replies`, and which harnesses have styles.
  - [`harness-testing-claude-code.md`](harness-testing-claude-code.md) — Claude Code specifics: `scriptModel`, `${CLAUDE_PLUGIN_ROOT}` / plugin `extensions` / the `Skill` tool, the srt sandbox.
  - [`harness-testing-codex.md`](harness-testing-codex.md) — Codex specifics: `runHarnessTest(codexAdapter, spec)` against real `codex exec`, the Responses mock, what maps and what doesn't.
- [`measuring-skills.md`](measuring-skills.md) — A/B a skill, plugin, model, or rule change on real coding tasks: the metric triple (bill / target / blast-radius), the worked example, and why it's affordable on your subscription.
- [`migrating-from-promptfoo.md`](migrating-from-promptfoo.md) — move existing skill evals onto the subscription: the concept + assertion mapping, a worked side-by-side, and the honest gaps.

### Author & ship

- [`skills.md`](skills.md) — authoring a SKILL.md across the three on-ramps; the prose-vs-gates split.
- [`compiled-hooks.md`](compiled-hooks.md) — author a hook as a pure typed function against the closed `vigiles/hook` vocabulary and compile it, making whole classes of hook bugs unrepresentable (false confidence, matcher bypass, capability creep). A Bash gate reads the command as a `ShellCommand` and a file gate the path as a `FilePath`, built by `parseShellCommand` and `parseFilePath` ([the vocabulary](compiled-hooks.md#the-vocabulary)).
- [`railway-subagents.md`](railway-subagents.md) — the typed `Result` subagent contract: declare a typed outcome, compose flat workers, and assert the outcome deterministically (no model judge).
- [`for-plugin-authors.md`](for-plugin-authors.md) — the plugin-author journey end to end: scan a draft, fix what it flags, make your skills fire, rank against a marketplace, gate it in CI.
- [`github-action.md`](github-action.md) — run vigiles in CI: the composite Action, every input, the sticky PR comment, versioning.

### Harnesses, adapters & agents

- [`harnesses.md`](harnesses.md) — which harness vigiles targets and how you pick one (by import), plus the capability matrix.
- [`authoring-an-adapter.md`](authoring-an-adapter.md) — teach vigiles a new harness: the five ports, a worked skeleton, validating with the conformance kit.
- [`non-js-harnesses.md`](non-js-harnesses.md) — running vigiles on a harness whose project is Kotlin, Go or anything else non-JS: what needs Node and what does not.
- [`install.md`](install.md) — what `npx vigiles init` writes into your repo (dependency, skill links, hook rows), per package manager and repository layout; Yarn PnP; upgrading from the plugin install.
- [`agent-setup.md`](agent-setup.md) — agent setup & workflows in one guide: what `init` does, per-agent recipes (Claude Code / Codex / multi-agent / Cursor), non-interactive setup, and CI.

## Reference — "the exact flag, symbol, or rule"

- [`cli.md`](cli.md) — the full CLI: every verb and flag, `lint` vs `audit`.
- [`configuration.md`](configuration.md) — every `.vigilesrc.json` key: what it does, its default, an example.
- [`commands-and-how-they-relate.md`](commands-and-how-they-relate.md) — the mental model: how `audit` / `lint` / `test` / `eval` / `init` fit together, and why measuring "do my skills fire?" uses `init`, not `audit`.
- [`testing-matrix.md`](testing-matrix.md) — every use case of the harness-testing API mapped to the tier that tests it, and what each tier costs.
- [`api/`](api/README.md) — the API by entry: one page per import path (`vigiles`, `vigiles/eval`, `vigiles/spec`, …) — who it is for, typical tasks, and every exported name.
- [`testing-api.md`](testing-api.md) — the cross-cutting parts of the testing API: picking a runner, the `Trace` model, imports and harness selection, and the migration tables for renamed names.
- [`spec-format.md`](spec-format.md) — the typed `.spec.ts` format (target, sections, rules, verified references) — the source of truth.
- [`linter-support.md`](linter-support.md) — the 11 linters + `generate-types` / `generate-schema`.
- [`rule-proof.md`](rule-proof.md) — does a linter rule actually FIRE? `experimental_ruleProof` installs a repository's pinned ESLint or Ruff, proves one configuration on a planted pair, then lists the files it flags.
- [`adapter-api.md`](adapter-api.md) — the adapter API reference: every port field, the conformance functions, the driver ports.
- **Validation rules:** the [full matrix](verifying-instruction-files.md#the-validation-rules--the-full-matrix) lives in the linting guide; each rule has a doc under [`rules/`](rules/).
- **Library entry points** (grouped by concern so a future harness can sit beside the current one):
  - `vigiles/rule-proof` — `experimental_ruleProof`: run a linter configuration on a planted pair, then on a repository ([`rule-proof.md`](rule-proof.md)).
  - `vigiles/spec` — what a spec author imports: the builders (`instructionFile`, `enforce`, `guidance`, `file`, `cmd`, `symbol`, …), their types, the subagent-outcome assertion `experimental_assertAgentOk` (the error track and predicates are `check.experimental_agentResult` on `vigiles`), and the module-augmentation target for generated types. Compiling and verifying is the CLI's job (`vigiles compile`, `vigiles lint`).
  - `vigiles` (the package root) — the free testing surface: the harness/hook runners, the `check` vocabulary, the runner-agnostic assertions and the report types.
  - `vigiles/eval` — the moment you measure: the model-calling API, every name prefixed `paid_` (`paid_runEval` takes an eval description; `paid_judge`, `paid_judged`, `paid_claudeEvalDriver`), the free readers of their report (`compare`, `assertRates` — which also gates a trigger-rate report —, `assertImproves`, `assertNoRegression` with its `baseline` file), and `experimental_outputStyleArms`, which builds the arms of an output-style eval.
  - `vigiles/hook/testing` — prove a guard blocks every disaster: `runGuardrail`, `guardrail`, `disasters`, `experimental_crossRepo`, `DISASTER_CATALOG`, `experimental_runPluginGuards`, `experimental_hookState`.
  - `vigiles/fixtures` — what a test runs against: `experimental_stub` (tool stubs on PATH) and `experimental_startServices` / `experimental_dockerRuntime` (disposable services).
  - `vigiles/hook` — the compiled-hook vocabulary: the only import a compiled hook may have.
  - `vigiles/hook/testing` — test a compiled hook in-process: `experimental_loadHook`, `runHookProgram` and its check `experimental_decision`.
  - `defineEval` is on the **free** root, not here, and that is the point: a `*.eval.mjs` file DESCRIBES its eval and `vigiles eval` runs it, so importing one cannot spend. See [eval files describe their eval](harness-testing.md#eval-files-describe-their-eval).
  - `vigiles/harness/claude-code`, `vigiles/harness/codex` — the per-harness adapters.
  - `vigiles/harness/kit` — the adapter-authoring kit.
- **[API reference (generated) →](https://zernie.github.io/vigiles/api/)** — every exported symbol across all entry points, generated from the source. The hand-written guides here are the human-facing layer; this is the exhaustive symbol-level reference.

## Explanation — "why it's built this way"

- [`what-vigiles-catches.md`](what-vigiles-catches.md) — the taxonomy of problems vigiles handles: the prevented / caught / measured model, biggest-problem-first.
- [`comparison.md`](comparison.md) — before/after tables, the determinism breakdown, the flow diagram, and what vigiles composes with rather than replaces.
- [`sandboxing.md`](sandboxing.md) — what the sandbox isolates vs records (honestly): IO / `rm -rf`, the three network modes, tiers and limits.
- [`emit-channel.md`](emit-channel.md) — `experimental_emitTool`: a skill returns a typed result by calling a tool instead of ending its turn, which is how an INLINE skill can carry an output contract at all. Includes the measurements, and when to prefer the stable `output:` instead.
- [`experimental.md`](experimental.md) — what an `experimental_` name promises (nothing), what is experimental today, and what has to be true before the prefix comes off.
- [`faq.md`](faq.md) — the front-door FAQ across all four layers.
