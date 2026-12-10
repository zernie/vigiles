# Verifying your instruction files

**`vigiles lint` checks every reference in your CLAUDE.md against reality.** A dead file path, a missing script, a renamed symbol, or a linter rule that doesn't exist (or exists but is disabled) is caught before the agent trusts a stale claim and acts on it.

> The [README](../README.md) has the 30-second pitch. This is the full guide. For the testing layer, see [Testing your harness](harness-testing.md).

## Two ways to lint: a typed spec (the default) or plain markdown

**The default is a typed spec your agent writes.** `init` adopts your existing CLAUDE.md into one. The `edit-spec` and `strengthen` skills keep it current, so you rarely hand-write a `.spec.ts`. Prefer zero new files, or not ready for TypeScript? Plain markdown with inline comments lints too, and gives up nothing on reference verification.

### Markdown mode: the zero-setup floor

Add a comment to your existing CLAUDE.md and lint it:

```md
<!-- vigiles:enforce eslint/no-console "Route output through logger.ts" -->
```

```bash
npx vigiles lint CLAUDE.md
```

Each rule is checked against your real linter config. Typos get closest-match suggestions. Disabled rules are flagged. `vigiles lint` enforces them in CI. Zero install commitment, zero new files.

> **Want editor autocomplete?** Move the rules into a `vigiles:` YAML frontmatter block. `init` already generated the schema, so your editor's YAML language server autocompletes rule names and squiggles typos at edit time, no TypeScript required. [Frontmatter mode](#frontmatter-mode-parked) is parked: `lint` currently ignores such a block.

Under GitHub Actions `lint` emits `::error` annotations, and it exits code 2 on any failed rule, so CI fails fast.

Markdown mode is one of **two on-ramps**, and each adds value without requiring the other:

| On-ramp            | Where rules live                            | Build step        | When                                             |
| ------------------ | ------------------------------------------- | ----------------- | ------------------------------------------------ |
| **Plain markdown** | `<!-- vigiles:enforce ... -->` in the prose | none              | Try a rule on any `CLAUDE.md`, zero ceremony     |
| **Typed spec**     | `CLAUDE.md.spec.ts` → compiled markdown     | `vigiles compile` | You want compiler-grade guarantees + enforcement |

The markdown you edit stays the source of truth. The [typed spec](spec-format.md) is an optional authoring layer for full type checking, programmatic rule composition and `generate types`. Your agent writes the spec, and `vigiles eject` hands it back to plain markdown anytime, so graduating to a spec is never a one-way door.

#### What it does _not_ do (vs a typed spec)

- **No edit-time type safety.** A `.spec.ts` gets editor squiggles because rules are a type union. Inline strings surface typos only at `vigiles lint` time (still before CI).
- **No programmatic composition**: each comment stands alone.
- **No NCD duplicate detection**: that runs on spec-mode files.

That is fine for the adoption on-ramp. When you outgrow it, graduate to a spec.

#### Mixing with a spec: don't

Inline marks are checked in **every** instruction file, hand-written or spec-managed. When `init` adopts a file into a spec, its marks travel verbatim into the spec and back into the compiled markdown, so they are still checked; a finding in a compiled file names the spec, which is where you fix it. A mark you write outside a raw section of a spec does not survive the next compile, so keep marks in one place per file.

#### Graduating to a spec

When a dozen inline rules start crowding the prose:

```bash
npx vigiles init --target=CLAUDE.md
```

That scaffolds a `CLAUDE.md.spec.ts` beside your `CLAUDE.md`. Copy the enforce rules into the `rules:` block, delete the inline comments, and run `vigiles compile`, the markdown is rebuilt with a `sha256` header, and future edits flow through the spec. `vigiles eject` reverses it anytime.

#### `require-instructions-spec`

The built-in [`require-instructions-spec`](rules/require-instructions-spec.md) rule asks for a `.spec.ts` sibling for every `CLAUDE.md` / `AGENTS.md`. It is **narrow**: only a `.spec.ts` satisfies it. Inline `<!-- vigiles:enforce -->` comments and `vigiles:` frontmatter are still valid plain-markdown on-ramps, but they do **not** satisfy `require-instructions-spec`. The rule is off by default, so a markdown-mode repo with no config never sees it. `vigiles:recommended` turns it on at `error`. A markdown-mode repo that extends the preset turns the rule off for the files it keeps in markdown, per folder with an [`overrides`](configuration.md#overrides) entry, or for the whole repository with `"rules": { "require-instructions-spec": "off" }`, or puts `<!-- vigiles-disable require-instructions-spec -->` at the top of one file.

### Typed spec: the default

**You rarely hand-write one.** The `edit-spec` and `strengthen` skills write and update the spec from a plain-English ask. A hook recompiles it on save. The spec is what `init` sets up, and the agent manages it, not a chore. The deeper **compiler-grade guarantees** are gradual and opt-in, like TypeScript's `strict`, [why opt-in?](faq.md#why-are-the-strongest-guarantees-opt-in-not-the-default)

**Markdown mode is not a lesser tier for verification.** It squiggles rule typos at edit time (via the YAML schema `init` generates). Its [inline marks](#inline-marks), `vigiles:file`, `vigiles:cmd`, `vigiles:symbol`, `vigiles:enforce`, `vigiles:mcp`, verify file paths, scripts, symbols, and linter rules woven into the prose, exactly like the spec. If you have one instruction file and don't need to generate or share rules, stay in markdown. You give up nothing on reference verification.

**A typed spec adds one thing markdown can't: rules and instructions become composable, type-checked code.**

- **Compose and reuse.** Share a rule-set across many files or repos, generate rules programmatically, and let `tsc` make a stale reference _unrepresentable_ as you author: not just flagged on `lint`.
- **One hashed source.** `compile` stamps the emitted CLAUDE.md with an integrity hash, so agent edits to the spec and hand-edits to the artifact are caught. (This only matters once you've chosen the spec-as-source model. In markdown the file _is_ the source, so there's no drift to detect.)
- **Monotonicity proofs.** A rule can be strengthened (`guidance` → `enforce`) but never silently weakened or removed, gated by the proof system.

The spec is the default, and the clear choice once you're standardizing rules across a codebase, generating them, or wanting the integrity hash. For one instruction file, markdown is a fully capable floor you can stay on.

```typescript
// CLAUDE.md.spec.ts
import { instructionFile, enforce, guidance, file, prose } from "vigiles/spec";

export default instructionFile({
  commands: {
    "npm run build": "Compile TypeScript to dist/",
    "npm test": "Build and run all tests",
    // ✗ "npm run typecheck" → compile error: script not in package.json
  },

  sections: {
    types: prose`Type guards live in ${file("src/utils/narrowing.ts")}.`,
    // ✗ file("src/utils/type-helpers.ts") → compile error: file not found
  },

  rules: {
    "no-explicit-any": enforce(
      "@typescript-eslint/no-explicit-any",
      "Use unknown and narrow with type guards.",
    ),
    // ✗ if rule is disabled in config → compile error

    "research-first": guidance("Google unfamiliar APIs first."),
  },
});
```

`npx vigiles compile` turns that into CLAUDE.md. From there the loop runs itself: the agent edits the spec, hooks auto-compile, types catch typos in the editor, and CI catches drift.

## Three rule types

**`enforce()`**, delegated to a linter. vigiles verifies the rule exists in that linter AND is enabled in your project config. A disabled rule is a compile error, and so is an ESLint rule that no block of a config read whole sets, since ESLint runs it nowhere.

<!-- vigiles:ignore -->

```typescript
"no-any":    enforce("@typescript-eslint/no-explicit-any", "Use unknown and narrow."),
"no-print":  enforce("ruff/T201", "Use logging module."),
"no-unwrap": enforce("clippy/unwrap_used", "Use expect() with context."),
```

Supports ESLint, Stylelint, Ruff, Clippy, Pylint, RuboCop, Cedar, detekt, ktlint, Checkstyle, and golangci-lint. [Full linter support details →](linter-support.md)

**`guidance()`**, prose advice with no mechanical enforcement. Not untracked, though: guidance rules join the monotonicity proof system, so a rule can be strengthened (`guidance` → `enforce`) but never silently weakened or removed without an explicit allowlist.

**`guard()`**, reactive: runs a command when watched files change (e.g. `*.spec.ts` → `npx vigiles compile`). One declaration emits the hook for every supported system, Claude Code PostToolUse, husky pre-commit, CI, with no copy-pasting the trigger across each. [Full spec format →](spec-format.md)

## Verified references

`file()`, `cmd()`, `symbol()`, and `ref()` catch stale references at compile time:

```typescript
import { instructionFile, file, cmd, symbol, ref, prose } from "vigiles/spec";

export default instructionFile({
  sections: {
    architecture: prose`
      Core engine in ${file("src/core/compile.ts")}.
      Compile specs with ${symbol("src/core/compile.ts", "compileInstructionFile")}.
      Run ${cmd("npm test")} to verify.
      See ${ref("skills/strengthen/SKILL.md")} for the strengthen skill.
    `,
    // If any path / script / symbol is stale → compile error
  },
  // ...
});
```

### Inline marks

Without a spec, you verify a reference by writing a **mark** next to it in the markdown. `vigiles lint` finds the marks and checks each one. A `<!-- vigiles:… -->` comment it cannot parse is an error, so a typo in a comment mark fails `lint`. Three limits: `lint` reads one comment mark per line and only comments on one line, and a span mark that does not match its syntax is read as plain text, not reported. Five marks verify a reference, three opt a block or a file out of a check.

| Mark                                         | Written as   | Verifies                                                    |
| -------------------------------------------- | ------------ | ----------------------------------------------------------- |
| [`vigiles:enforce`](#vigilesenforce)         | HTML comment | the linter rule exists and is enabled                       |
| [`vigiles:file`](#vigilesfile)               | HTML comment | the file exists                                             |
| [`vigiles:cmd`](#vigilescmd)                 | HTML comment | the npm script exists                                       |
| [`vigiles:symbol`](#vigilessymbol)           | code span    | the file defines the symbol                                 |
| [`vigiles:mcp`](#vigilesmcp)                 | code span    | the MCP server has the tool                                 |
| [`vigiles:ignore`](#vigilesignore)           | HTML comment | opt-out: the next block or this line                        |
| [`vigiles:ignore-file`](#vigilesignore-file) | HTML comment | opt-out: the whole file                                     |
| [`vigiles:ignore-test`](#vigilesignore-test) | HTML comment | opt-out: this skill, subagent or output style needs no test |

A comment mark sits on its own line, under the rule it backs. A span mark is the text of an inline code span, so it reads as code in the rendered page. Marks inside code are examples, not marks, and are skipped: a fenced or indented code block (also inside a list item or a quote) and any other code span, even one that wraps onto the next line.

#### `vigiles:enforce`

```text
<!-- vigiles:enforce <linter>/<rule> "<why>" -->
```

All three pieces are required. There is no inline `guidance` mark: the prose around the comment _is_ the guidance, so one would be a tautology. `<linter>/<rule>` is the same reference format as `enforce()` in spec mode: all eleven linters, scoped plugin names (`eslint/@typescript-eslint/...`) and the vigiles-internal namespace (`vigiles/orphan-docs`) work here. `"<why>"` is a double-quoted string shown to the agent as context, with no newlines or embedded quotes. If you need either, move to a spec.

Binds a prose rule to the linter rule that enforces it. `lint` resolves the name against that linter's own rule catalog and reads your config to check the rule is turned on, so a typo or a disabled rule fails.

What `lint` does with each answer about the config:

| What the config says                                                    | Result                          |
| ----------------------------------------------------------------------- | ------------------------------- |
| the rule is on                                                          | ✓ pass                          |
| the rule is set to `off`                                                | ✗ fails: disabled               |
| ESLint: the whole config was read and no block sets the rule            | ✗ fails: exists but not enabled |
| no config found from where `lint` runs (it lives in a package, or `-c`) | `?` could not check, no failure |
| the linter's config could not be read, or only in part                  | `?` could not check, no failure |

A rule `lint` could not check never prints a ✓, and never fails your CI.

```markdown
- Always await promises.
<!-- vigiles:enforce eslint/no-floating-promises "An unawaited promise loses its error" -->
```

With a typo in the rule name, `lint` prints:

```text
✗ line 9: Rule "no-floating-promisez" not found in eslint.
```

#### `vigiles:file`

```text
<!-- vigiles:file <path> -->
```

Binds a rule to a file it names, most often the script or hook that enforces it. The path is relative to the repository root. Rename or delete the file and `lint` fails, so a rule never points at a script that is gone.

```markdown
- Never add a Co-Authored-By trailer; a hook blocks it.
<!-- vigiles:file hooks/git/pr-comment-block.sh -->
```

When the file is missing, `lint` prints:

```text
✗ line 4: File not found: "hooks/git/pr-comment-block.sh"
```

A hook line in `.claude/settings.json` that vigiles did not write is reported by [`hand-written-hook`](rules/hand-written-hook.md). This mark is how the rule that relies on that hook keeps its script path checked.

#### `vigiles:cmd`

```text
<!-- vigiles:cmd "<command>" -->
```

Binds a rule to a command. For `npm run <script>`, `npm test` and the other npm forms, `lint` checks the script exists in `package.json`. The quotes are required, because a command has spaces.

```markdown
- Run the suite before pushing.
<!-- vigiles:cmd "npm test" -->
```

With `npm run tset` instead, `lint` prints:

```text
✗ line 6: Script "tset" not found in package.json
```

#### `vigiles:symbol`

```text
`vigiles:symbol <file>#<name>`
```

Binds a mention of a function, class, method or constant to its definition. `lint` parses the file with [ast-grep](https://ast-grep.github.io) (JS/TS, Python, Ruby, Rust, CSS) and fails when the file no longer defines the name. `<file>::<name>` works too. In markdown mode the `refs-hook` asks for the mark when an edit leaves a code reference bare.

```markdown
- Compile specs with `vigiles:symbol src/core/compile.ts#compileInstructionFile`.
```

When the symbol is gone, `lint` prints:

```text
✗ CLAUDE.md:7 "realFun" is not defined in util.ts
```

#### `vigiles:mcp`

```text
`vigiles:mcp <server>#<tool>`
```

Binds a mention of an MCP tool to the server that serves it. `lint` reads `.mcp.json`, starts the server, lists its tools and fails on a renamed or removed one with a suggestion. This catches, for example, the GitHub MCP server renaming `create_issue` to `issue_write`, which otherwise fails silently.

If `.mcp.json` does not parse, `lint` cannot know which servers to start, so it fails instead of passing over the marks:

```text
✗ The vigiles:mcp marks in CLAUDE.md were not checked: .mcp.json does not parse.
```

```markdown
- File bugs with `vigiles:mcp github#create_issue`.
```

With a typo in the tool name, `lint` prints:

```text
✗ CLAUDE.md:10 MCP tool "github#create_isue" not found — did you mean "create_issue"?
```

#### `vigiles:ignore`

Written as `<!-- vigiles:ignore -->`. Opts one place out of a check. On its own line right before a fenced code block, it skips the references in that block (an illustrative typo, a placeholder). Anywhere on a line of an instruction file, it silences [`unmarked-refs`](rules/unmarked-refs.md) for that line.

#### `vigiles:ignore-file`

Written as `<!-- vigiles:ignore-file -->`. Opts the whole file out of the reference checks, for a page that is entirely illustrative. The doc-reference check honours it only on a line of its own, and there even inside a code block. [`unmarked-refs`](rules/unmarked-refs.md) honours it anywhere in the file, a code span included.

#### `vigiles:ignore-test`

Written as `<!-- vigiles:ignore-test -->`. Marks a skill, subagent or output style as deliberately untested. The coverage rules ([`untested-skill`](rules/untested-skill.md) and its siblings) report it as `exempt`, so the skip stays visible instead of silent.

Four more marks are written by `vigiles compile`, never by hand: `vigiles:gate` and `vigiles:result` in a skill's `SKILL.md` (see [skills](skills.md)), `vigiles:effect` around an `effect()` block, and `vigiles:purity:<level>` on a compiled agent or skill.

**Nothing to install for any language.** JS/TS and CSS use the grammars built into `@ast-grep/napi`; Python, Ruby and Rust use WebAssembly builds of their tree-sitter grammars that ship with vigiles (`@vscode/tree-sitter-wasm`). No install scripts run, so a default `npm install`, `pnpm add` or `yarn add` needs no approval, and those three languages need no platform-specific binary.

**Typo-safe at authoring time, too.** `vigiles generate types` emits a `.vigiles/generated.d.ts` so `enforce("eslint/no-consolee")` red-squiggles in your editor. `generate-schema` gives the YAML-frontmatter mode the same via your YAML language server. Both have `--check` CI freshness modes. [How it works →](linter-support.md#generate-types)

## From prose to enforced: the rule map (experimental)

> **Off by default.** The rule map is one of the experimental, not-graded sections (see [Experimental rules](configuration.md#experimental-rules)), so a plain `audit` does not print it and `audit --json` has no `ruleRouting` field. Turn it on the same way as the other experimental rules: `--preset=experimental` for one run, `"extends": "vigiles:experimental"` for the repository, or one experimental rule in `rules`. It never counts toward the score. Its "⚙ custom" lane means "no off-the-shelf lint rule matched", **not** "this rule is unenforced", a hand-written hook can enforce it.
>
> **Experimental / preview.** The rule map is a **heuristic, precision-first** read, genuinely useful, but it **won't catch every rule**, so treat it as a preview, not a settled report. That's why it sits low in the terminal + HTML report and is badged _experimental_. The reference checks above (files / scripts / symbols) and the [validation rules](#the-validation-rules-the-full-matrix) below are the settled, deterministic gates.

`vigiles audit` reads the prose rules in your instruction file and **maps** each one to how it could be enforced. This is a **read-only, deterministic** step, no model runs, nothing executes, and it's identical on every machine. It sorts your rules into these lanes (a fifth, ☰ **agent-note**, marks an agent instruction like "read X first" that isn't a code rule at all):

| Lane                  | Meaning                                                                                                                                             | The honest next step (opt-in)                                                                                                                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✓ **Enforceable now** | matches an off-the-shelf linter rule (ESLint or Pylint), and the map shows whether it's already on, one line away, or **documented but turned off** | enable it in your lint config (one line), or ask your agent to run the **`strengthen`** skill                                                                                                                           |
| ⛓ **Hook**            | an action a linter can't see (`git push`, "run tests before commit")                                                                                | author a [compiled hook](compiled-hooks.md), then `vigiles compile` wires it into your settings                                                                                                                         |
| ⚙ **Custom rule**     | no off-the-shelf rule fits, but a **custom one CAN** enforce it ("wrap API calls in a retry", "validate the input schema"), doable, not a dead end  | an **experimental** rule-**synthesis** step (not yet generally available) writes + gates a custom rule from codebase context, abstaining rather than shipping a checker it can't prove sound. Opt-in and never auto-run |
| ✎ **Judgment call**   | genuinely undecidable, no checker can decide it ("keep it readable", "write idiomatic code")                                                        | stays prose                                                                                                                                                                                                             |

**How sure is it? Three tiers, shown separately, nothing is silently dropped.** Because detection is precision-first, `audit` doesn't force every bullet into a lane. It reports three sets:

- **Confident**: cleared the precision bar. These get a lane in the table above.
- **Possible (review)**: rule-ish, but below the bar. A review list, so a declarative rule the confident tier misses (e.g. "Every function must have a docstring") is still surfaced for you to promote or ignore, not lost.
- **Skipped**: decided _not_ a rule, each with a one-word reason (setup step / description / index entry / no norm signal), so a wrong drop is eyeball-able.

The terminal shows the counts + a precision-first caveat. `audit --json` carries all three sets in full for a machine reader.

**Which linters, and what about a project with several?** The Enforceable-now lane matches against **two linters today: ESLint (JS/TS) and Pylint (Python)**. For both it reads your **live** rule set, installed **plugins** included, and tells a rule that's on from one you documented but left **off**.

A project can use **several linters at once** (a monorepo with JS _and_ Python). vigiles enumerates each linter it finds and **merges them into one map**, tagging every matched rule with its linter, so you see `eslint:no-floating-promises` ✓ on right next to `pylint:invalid-name` ⛔ off, never an ambiguous match, and nothing is dropped for being "the other language".

If no off-the-shelf rule fits, the **custom-rule** lane can synthesize a checker for **both** JS/TS (an ESLint rule) and Python (an ast-grep rule), gated so it abstains rather than ship a checker it can't prove sound. Ruff and more linters are on the roadmap. Everything the map still can't match gets a lane, hook or judgment call, so nothing is silently dropped.

> **Two different "which linters?" answers, don't conflate them.** The **rule map** (this feature) _suggests_ how prose could be enforced, and routes to **2** linters (ESLint, Pylint). Separately, [`enforce("eslint/no-console")`](#verified-references), the reference-verification engine, _verifies_ a rule **you already named** exists and is enabled, across **11** linters (ESLint, Stylelint, Ruff, Clippy, Pylint, RuboCop, Cedar, detekt, ktlint, Checkstyle, golangci-lint). The map is discovery. `enforce()` is verification.

**What runs a model is always a skill _you_ invoke**, on your own subscription, behind consent. `audit` maps and reports. It never rewrites your config, compiles a rule, or calls a model on its own. Installing vigiles does **not** start compiling anything.

> **"Compile" means one thing here.** `vigiles compile` builds your `CLAUDE.md` and hooks from typed sources, it is unrelated to the rule map above. The map's **custom-rule** lane hands off to a _synthesis_ skill, never to `vigiles compile`.

## The validation rules: the full matrix

Beyond the references above, `vigiles lint` runs a set of **deterministic validation rules** over your instruction files, skills, subagents, and hooks. Each has a default severity (`"warn"` / `"error"` / `false`) and is configured in `.vigilesrc.json`. Every rule is **deterministic**, no model, no API key, and links to its own reference doc.

**Not every rule applies to every harness.** A rule is scoped to the _surface_ it checks and runs only where the active harness has that surface. Where the surface doesn't exist, `vigiles lint` reports the rule as **n/a**, loud, never a silent pass or failure. That's what lets one config target Claude Code _and_ Codex without duplicating rules per harness.

| Surface (the gate)          | Rules                                                                                                                                                                                                                                                             | Applies to                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Instruction file &amp; Docs | `require-instructions-spec`, `mark-refs`, `symbol-refs`, `mcp-refs`, `coverage`, `unmarked-refs`, `orphan-docs`, `context-creep`, `context-truncation`, `compile-budget`, `deprecated-key-files`, `instruction-import-resolves`, `instruction-reference-resolves` | all harnesses                                             |
| Skills                      | `untested-skill`, `skill-frontmatter`, `description-overlap`, `skill-description-budget`, `frontmatter-valid`, `skill-resource-resolves`, `skill-missing-fence`                                                                                                   | all with skills                                           |
| Skill `allowed-tools`       | `skill-allowed-tools-typo`                                                                                                                                                                                                                                        | harnesses whose skills read `allowed-tools` (Claude Code) |
| Plugin layout               | `plugin-dir-layout`                                                                                                                                                                                                                                               | all with a plugin manifest                                |
| MCP                         | `mcp-config`                                                                                                                                                                                                                                                      | all with MCP                                              |
| Shell hooks                 | `untested-hook`, `hook-script-exists`, `hand-written-hook`, `hook-events`, `hook-matcher`, `hook-block-ineffective`                                                                                                                                               | Claude Code, Codex                                        |
| Subagents                   | `subagent-tool-contract`, `subagent-frontmatter`, `untested-subagent`, `mcp-tool-resolves`                                                                                                                                                                        | Claude Code (n/a on Codex, no subagents)                  |
| Output styles               | `untested-output-style`                                                                                                                                                                                                                                           | Claude Code (n/a on Codex, no styles)                     |
| Safety (skills + subagents) | `lethal-trifecta`, `delegation-trifecta`                                                                                                                                                                                                                          | all (subagent half n/a on Codex)                          |

The per-family tables below give each rule's default severity and what it checks.

**Experimental rules** are marked as such: checks vigiles ships but has not measured as reliable enough to grade you on. They are off by default, report at `warn` when you turn them on (`--preset=experimental`, or `"extends": "vigiles:experimental"`), and never count toward the `audit` score, see [experimental rules](configuration.md#experimental-rules).

### Spec &amp; references

A compiled file edited by hand is not in this table: [integrity](spec-format.md#hash-verification) is a fixed check that always fails `lint`, not a rule you configure.

| Rule                                                                  | Default                                         | What it checks                                                                                                                  |
| --------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [`require-instructions-spec`](rules/require-instructions-spec.md)     | `false`; `"error"` under `vigiles:recommended`  | Every CLAUDE.md / AGENTS.md, nested ones included, has a `.spec.ts` behind it (narrow, inline/frontmatter don't count)          |
| [`mark-refs`](rules/mark-refs.md)                                     | `"error"`                                       | A `vigiles:enforce` / `vigiles:file` / `vigiles:cmd` mark in an instruction file names something that exists                    |
| [`symbol-refs`](rules/symbol-refs.md)                                 | `"error"`                                       | A `vigiles:symbol path.ext#symbol` mark names a file that defines that symbol                                                   |
| [`mcp-refs`](rules/mcp-refs.md)                                       | `"error"`                                       | A `vigiles:mcp server#tool` mark names a tool its declared MCP server lists                                                     |
| [`coverage`](rules/coverage.md)                                       | `false`                                         | The spec covers enough of the project surface                                                                                   |
| [`spec-refs`](rules/spec-refs.md)                                     | `"error"`                                       | A compiled instruction file whose spec references a file, script or symbol that no longer exists                                |
| [`duplicate-rules`](rules/duplicate-rules.md)                         | `"warn"`                                        | Two rules **within one spec** saying the same thing (deterministic NCD similarity, no model)                                    |
| [`require-skill-spec`](rules/require-skill-spec.md)                   | `false`                                         | Every SKILL.md has a `.spec.ts` (the consistent parallel. Off by default)                                                       |
| [`compile-budget`](rules/compile-budget.md)                           | `"warn"`                                        | A compiled instruction file stays within its size budgets; `error` under `vigiles:recommended`                                  |
| [`deprecated-key-files`](rules/deprecated-key-files.md)               | `"warn"`                                        | A spec still uses the deprecated `keyFiles` map (loaded every request), with the migration                                      |
| [`instruction-import-resolves`](rules/instruction-import-resolves.md) | `"warn"`; `"error"` under `vigiles:recommended` | An `@path` import in a loaded instruction file names a file that exists, in the same letter case, reported at its file and line |

### Test coverage

| Rule                                                      | Default  | What it checks                                   |
| --------------------------------------------------------- | -------- | ------------------------------------------------ |
| [`untested-skill`](rules/untested-skill.md)               | `"warn"` | Every skill (`SKILL.md`) ships with a test/eval  |
| [`untested-subagent`](rules/untested-subagent.md)         | `"warn"` | Every subagent (`agents/*.md`) ships a test/eval |
| [`untested-hook`](rules/untested-hook.md)                 | `"warn"` | Every compiled hook program ships a test/eval    |
| [`untested-output-style`](rules/untested-output-style.md) | `"warn"` | Every output style ships a test/eval             |

### Reference marking

| Rule                                      | Default  | What it checks                                                                                                                   |
| ----------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [`unmarked-refs`](rules/unmarked-refs.md) | `"warn"` | Code-shaped references are marked (verifiable). Drives the [refs-hook nudge](#the-marking-nudge-what-happens-on-every-file-save) |

### Subagent contracts

| Rule                                                              | Default  | What it checks                                                                |
| ----------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------- |
| [`subagent-tool-contract`](rules/subagent-tool-contract.md)       | `"warn"` | A subagent's `tools:` are real (catalog cross-ref, never-available / typo)    |
| [`disallowed-tools-contract`](rules/disallowed-tools-contract.md) | `"warn"` | A subagent's `disallowedTools:` are real tools (a typo blocks nothing)        |
| [`subagent-frontmatter`](rules/subagent-frontmatter.md)           | `"warn"` | Subagent frontmatter valid (`name`+`description`; `model`/`color` not a typo) |

### Hooks &amp; MCP

| Rule                                                            | Default  | What it checks                                                                                                                             |
| --------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [`hook-events`](rules/hook-events.md)                           | `"warn"` | A hook registers under a real event name (a typo never fires)                                                                              |
| [`hook-matcher`](rules/hook-matcher.md)                         | `"warn"` | A hook `matcher` fires as written (typo · uncompilable · an MCP pattern reaching nothing or missing real server names · undeclared server) |
| [`hook-block-ineffective`](rules/hook-block-ineffective.md)     | `"warn"` | A hook that looks like it blocks actually can (right event + right deny field)                                                             |
| [`hook-script-exists`](rules/hook-script-exists.md)             | `"warn"` | A file a compiled hook line needs (runtime, program, stamp) exists                                                                         |
| [`hand-written-hook`](rules/hand-written-hook.md)               | `false`  | Every hook line vigiles did not write is named, so it can be compiled                                                                      |
| [`mcp-config`](rules/mcp-config.md)                             | `"warn"` | A declared MCP server can start (has a `command` or `url`)                                                                                 |
| [`mcp-tool-resolves`](rules/mcp-tool-resolves.md)               | `"warn"` | A subagent's `mcp__server__tool` names a declared (or built-in) server                                                                     |
| [`mcp-hook-target-resolves`](rules/mcp-hook-target-resolves.md) | `"warn"` | A `type: mcp_tool` hook names a declared server + a tool                                                                                   |

### Skill triggers

| Rule                                                                        | Default  | What it checks                                                                                                                                                                                             |
| --------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`skill-frontmatter`](rules/skill-frontmatter.md)                           | `"warn"` | Recommend explicit skill `name`+`description` (reliable trigger)                                                                                                                                           |
| [`description-overlap`](rules/description-overlap.md)                       | `"warn"` | No two model-invocable skills have near-identical descriptions                                                                                                                                             |
| [`skill-description-budget`](rules/skill-description-budget.md)             | `"warn"` | A model-invocable skill's description isn't so long the trigger is buried                                                                                                                                  |
| [`frontmatter-valid`](rules/frontmatter-valid.md)                           | `"warn"` | A skill/agent `---` block is valid YAML; a block the harness still reads only warns                                                                                                                        |
| [`skill-resource-resolves`](rules/skill-resource-resolves.md)               | `false`  | **Experimental**, off, never graded. On with `--preset=experimental`. A SKILL.md body's bundled-file refs (`scripts/`/`references/`) exist on disk                                                         |
| [`instruction-reference-resolves`](rules/instruction-reference-resolves.md) | `false`  | **Experimental**, off, never graded. On with `--preset=experimental`. A path an instruction file, skill, subagent or command names in its prose (a link, a path-shaped code span) exists in the repository |
| [`skill-allowed-tools-typo`](rules/skill-allowed-tools-typo.md)             | `"warn"` | A SKILL.md `allowed-tools` entry is not a one-character typo of a real tool (`Bsh` for `Bash`)                                                                                                             |
| [`skill-missing-fence`](rules/skill-missing-fence.md)                       | `"warn"` | A SKILL.md opens with a `---` fence (else it loads as body and never fires)                                                                                                                                |

### Structure

| Rule                                              | Default  | What it checks                                                                                    |
| ------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| [`plugin-dir-layout`](rules/plugin-dir-layout.md) | `"warn"` | No functional surface dir (skills/agents/commands) sits inside the `.claude-plugin/` manifest dir |

### Safety

| Rule                                                  | Default  | What it checks                                                                                                                 |
| ----------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [`lethal-trifecta`](rules/lethal-trifecta.md)         | `"warn"` | No unit (subagent / model-invocable skill) holds all three lethal-trifecta legs (read-private + ingest-untrusted + exfiltrate) |
| [`delegation-trifecta`](rules/delegation-trifecta.md) | `"warn"` | No subagent's _effective_ capability (own ∪ delegated-to) forms a lethal trifecta that no one unit shows                       |

### Instruction weight

| Rule                                                | Default   | What it checks                                                                                                                                                                                                                                            |
| --------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`context-creep`](rules/context-creep.md)           | `"error"` | Everything the harness loads at session start (instructions with the selected output style, the skill listing) is within the harness's own limits. Over a limit, it is no larger than the size `.vigiles/baseline.json` accepted (no entry → a note only) |
| [`context-truncation`](rules/context-truncation.md) | `"error"` | Each file the harness loads after launch (a folder's own `CLAUDE.md`, a path-scoped or folder rule) is within the harness's per-file cut, so no rule after the cut is lost. No baseline accepts one over it (n/a where the cut is not modelled)           |

### Docs hygiene

| Rule                                  | Default  | What it checks                                                                                                                                                                                           |
| ------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`orphan-docs`](rules/orphan-docs.md) | (opt-in) | A doc in a configured dir (default `docs/`) that no other `.md` references. Opt in via the `orphans` config block (instruction files exempt)                                                             |
| [`doc-refs`](rules/doc-refs.md)       | `false`  | `enforce()`/`file()`/`cmd()`/`ref()` quoted in a markdown ```ts fence resolves for real; **off by default**, measured 0 true positives over 2 582 files, because a fence in prose is a drawing of config |

### Configure

Set severities in `.vigilesrc.json`:

```json
{
  "rules": {
    "require-instructions-spec": "error",
    "mark-refs": "warn",
    "coverage": ["warn", { "scripts": 50, "linterRules": 5 }]
  }
}
```

Disable a rule for one file with `<!-- vigiles-disable require-instructions-spec -->` at the top of the markdown, or for a folder with an [`overrides`](configuration.md#overrides) entry.

`vigiles init` groups rules by confidence:

- **`structural`**: FP-safe correctness rules (broken tools / dead hooks / broken MCP / collisions), plus `require-instructions-spec`. `init` gates them at `error` by writing `"extends": "vigiles:recommended"` ([the preset](configuration.md#extends)). Each rule's own default stays `warn`, except `require-instructions-spec`, which is off until a repo opts in.
- **`workflow`**: opinionated rules a clean repo can still fail because the work isn't done yet (`untested-*`). On by default at `warn`, so they report and never fail CI. `--strict` writes them at `error`.
- **`nudge`**: recommendations / acknowledged-noisy (`frontmatter-valid`, `skill-frontmatter`, `unmarked-refs`). Stays `warn` and never gates.

`--warn-only` writes the whole gate at `warn` (nothing fails CI). See [the CLI guide](cli.md#init-flags).

## The marking nudge: what happens on every file save

**Verification only works on references that are marked.** `enforce()`, `file()`, `cmd()`, a `vigiles:symbol` span, or an inline `<!-- vigiles:enforce -->` are all marks. An agent could write a reference as plain prose, which nothing can verify. To close that gap, the plugin ships a **PostToolUse hook that nudges the agent to mark references, in the loop**, the moment it edits an instruction file.

The flow, from save:

1. **The agent edits** `CLAUDE.md` / `AGENTS.md` / `SKILL.md`.
2. **The refs-hook fires** (the post-edit hook, from the plugin or the hook rows `init` writes) and scans the saved file for **unmarked linter-rule references**: a slash-scoped name with no file extension, like `` `eslint/no-console` ``, and for `vigiles:symbol` marks whose target is missing. (Deliberately narrow: bare identifiers like `` `runHook` `` and file paths are **not** flagged, too noisy.)
3. **It reacts by the `unmarked-refs` severity** (`.vigilesrc.json`):
   - **`"warn"` (default) → a non-blocking nudge.** The hook injects a message into the agent's context. The agent, still editing that file, can fix the references on the spot. Nothing is blocked.
   - **`"error"` → block.** The hook returns a block decision to the agent until the references are marked or ignored.
   - **`false` → off.**
4. **The deterministic backstop:** on commit (a git pre-commit hook) and in CI, `vigiles lint` / `vigiles refs` re-run the same check: the floor that catches anything the in-loop nudge didn't.

⚠️ **What it deliberately does not do:** it can't force a _plaintext_ reference (no backticks, pure prose) to become a mark. Distinguishing a load-bearing reference from ordinary prose is undecidable. The hook catches the high-signal, low-noise case (a backticked linter-rule name). Bare identifiers, paths, and prose are left to the shipped instructions, not the hook.

ℹ️ **Harness note:** the in-loop nudge is a hook. It works on **Claude Code**. On Codex it is wired but **silent** today, because Codex edits through `apply_patch`, which carries no `file_path` for the hook to read ([#936](https://github.com/zernie/vigiles/issues/936), [every Codex gap](harnesses.md#every-known-gap-on-codex)). A harness without hooks doesn't get the per-save nudge, it falls back to the always-loaded instructions plus the `vigiles lint` CI floor. See the [`unmarked-refs` rule](rules/unmarked-refs.md).

## What changes with vigiles

The before/after table for Claude Code and Codex, and the split between what is deterministic and what an agent skill does, are in [What vigiles catches](what-vigiles-catches.md#what-changes-with-vigiles).

## Frontmatter mode (parked)

`vigiles:` YAML frontmatter mode is disabled in `lint` (`FRONTMATTER_MODE_ENABLED = false` in `src/cli-main.ts`): a `vigiles:` block is inert, never read, never verified, never a failure. The parser and `vigiles generate schema` are kept. The original frontmatter guide, with its schema and YAML language-server setup, is preserved in the comment at the end of this file.

## See also

- [Spec format reference](spec-format.md): every section and rule kind.
- [Linter support](linter-support.md): the 11 linters + `generate-types` / `generate-schema`.
- [CLI & CI reference](cli.md) · [Installing vigiles](install.md).
- [Compiled hooks](compiled-hooks.md): the deterministic **gate** instrument: author a hook that can't be wrong.
- [Skills monorepo adoption](install.md#adopting-in-a-skills-monorepo-no-pluginjson): a CI-tested skill library or a plain `.claude/` repo (no `plugin.json`).
- [Testing your harness](harness-testing.md): Layer 2.

<!-- PARKED FOR LAUNCH (moved here from the former Markdown mode page), the old "Level 0/1/2" ladder framing + the full YAML
`vigiles:` FRONTMATTER ("Level 1") mode docs. Frontmatter mode is now DISABLED in
lint (2026-06-28): the parser/code is KEPT (src/core/frontmatter.ts,
examples/frontmatter-CLAUDE.md, `vigiles generate schema`) but lint GATES it off
via `FRONTMATTER_MODE_ENABLED = false` in src/cli-main.ts, a `vigiles:` block is INERT
(not read, not verified, never fails a build). This is the two-on-ramp collapse taken
all the way (un-marketed → disabled), because a working-but-undocumented mode muddied
the spec-first story. NOT deleted: flip the flag to re-enable. To un-park the
DOCS: lift this content back above, re-enable the flag,
and restore the inner `<!~~ … ~~>` markers to real HTML comment markers (they are
written with `~~` here ONLY so a nested comment-close doesn't close this parked
comment).

=== Original three-rung ladder ===

There are three commitment levels. Each adds value without requiring the
next, like TypeScript's `any` → typed migration path.

| Level                   | Where rules live                             | Editor feedback                       | Build step        |
| ----------------------- | -------------------------------------------- | ------------------------------------- | ----------------- |
| **0, inline comments** | `<!~~ vigiles:enforce ... ~~>` in the prose  | none                                  | none              |
| **1, frontmatter**     | `vigiles:` YAML block at the top of the file | autocomplete + squiggles via YAML LSP | none              |
| **2, typed spec**      | `CLAUDE.md.spec.ts` compiled to markdown     | full TypeScript type checking         | `vigiles compile` |

Levels 0 and 1 are _markdown mode_, the subject of this doc. Level 2 is
spec mode. See the main README.

=== Original "Level 1, YAML frontmatter" section ===

When a handful of inline comments start to clutter the prose, or you want
**editor autocomplete and typo squiggles** without a TypeScript build,
promote your rules into a `vigiles:` block in the file's YAML frontmatter.

Format, rules are a list of `{ rule, why }` entries under `vigiles.enforce`:

```yaml
---
vigiles:
  enforce:
    - rule: "@typescript-eslint/no-explicit-any"
      why: "Use unknown and narrow"
    - rule: eslint/no-console
      why: "Route output through logger.ts"
    - rule: ruff/F401
      why: "No unused imports"
---
```

- `rule`: a `<linter>/<rule>` reference. All eleven linters (ESLint,
  Stylelint, Ruff, Clippy, Pylint, RuboCop, Cedar, detekt, ktlint, Checkstyle,
  golangci-lint), scoped plugin names,
  and the vigiles-internal namespace (`vigiles/orphan-docs`) work here, same
  as spec mode. Scoped ESLint plugin rules may be written bare
  (`@typescript-eslint/no-explicit-any`) or prefixed
  (`eslint/@typescript-eslint/no-explicit-any`).
- `why`: free text shown to the agent as context. Unlike the inline
  `"..."` string, frontmatter `why` can be any YAML scalar, including
  multi-line block scalars.

Both `rule` and `why` are required. Like inline mode, only `enforce` is
supported, the file body is the guidance.

Editor autocomplete and typo squiggles, generate a JSON Schema from your
project's _actual_ enabled rules:

```bash
npx vigiles generate schema
```

This writes `.vigiles/schema.json` with the `rule` field populated as an
enum of every enabled rule across your detected linters. Point your editor's
built-in YAML language server at it with a modeline as the first line of the
frontmatter:

```yaml
---
# yaml-language-server: $schema=./.vigiles/schema.json
vigiles:
  enforce:
    - rule: eslint/no-consolee # red squiggle: not in the enum
      why: "..."
---
```

Now VS Code, JetBrains, and neovim, all of which ship a YAML LSP, give you
autocomplete on rule names and a red squiggle on typos, at edit time, with
no TypeScript in the project. Re-run `generate schema` when your linter
config changes (or wire it into CI with `--check`).

What `vigiles lint` catches on a file with a `vigiles:` frontmatter block:

- Verify each `rule` reference against your real linter config.
- Emit closest-match suggestions on typos:
  `"no-consol"` → `did you mean "eslint/no-console"?`
- Flag rules that exist but are disabled in your linter config.
- Report malformed YAML frontmatter as an error (with a line number) rather
  than crashing, a broken block never silently drops your rules.
- Emit `::error` annotations under GitHub Actions.
- Exit with code 2 (hard error) on any failed rule, so CI fails fast.

Frontmatter findings appear in `--json` output too, as `findings` whose `rule`
is [`mark-refs`](rules/mark-refs.md). A complete, runnable file lives at
examples/frontmatter-CLAUDE.md.

=== Original "Combining levels in one file" ===

A file is checked for inline + frontmatter rules **only when it is not
managed by a spec**. When a file uses both inline comments and frontmatter,
both are verified. A rule that appears in **both** the frontmatter and an
inline comment is verified once, not twice (the inline declaration wins as the
first source), so lint never double-reports it.

=== Original "Choosing a level" ===

- Inline comments when you want to try a single rule with zero ceremony.
- Frontmatter when you have several rules and want editor feedback without a
  TypeScript build, the sweet spot for non-TS projects.
- Typed spec when you want the strongest guarantees: full type checking at
  authoring time, programmatic rule composition, NCD duplicate detection,
  and `generate types` type generation. Scaffold with `npx vigiles init`,
  then copy your rules in.
-->
