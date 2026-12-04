# What vigiles catches — and prevents

> The [README](../README.md) has the pitch; this is the full list of harness problems vigiles handles, biggest first. Most tools only **lint** your harness — they flag a mistake after you've written it. vigiles also **prevents** whole classes of mistake by construction: with a typed spec or a compiled hook, the bug **can't be written** — it won't compile.

## Three ways a problem is handled

| Mode            | What it means                                                                         | Where                                                   |
| --------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| ✦ **Prevented** | Unrepresentable — it won't compile. The strongest guarantee: the mistake can't exist. | typed spec (`.spec.ts`), compiled hook (`vigiles/hook`) |
| ✓ **Caught**    | Flagged deterministically — free, no model, runs on every commit.                     | `vigiles audit` (report) · `vigiles lint` (CI gate)     |
| ◷ **Measured**  | Checked with a real model, on your own Claude subscription (no metered API).          | `vigiles test` · `vigiles eval`                         |

A single problem is often handled more than one way. For example, an over-powered agent is **caught** today and **prevented** the moment you put it under a typed purity floor.

## The matrix

Shipped capabilities, ordered by how badly the problem bites.

| #   | The problem (what silently breaks)                                                                                                                                                                                                                                                               | How vigiles handles it                                                                                                                                                                                                                                                                                                                                                                                 | Where                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| 1   | **A safety hook that looks like it blocks but silently doesn't.** Wrong JSON field, or a block decision on an event that can't block — the #1 verified hook pain.                                                                                                                                | ✦ **Prevented** — a compiled hook emits the protocol for you; you can't write the wrong field, and "block on a no-decision event" is a type error. ✓ **Caught** on a hand-written hook (the `hook-block-ineffective` check).                                                                                                                                                                           | `vigiles/hook` · audit · lint |
| 2   | **An agent that can read your secrets, take in untrusted text, _and_ send data out** — a prompt-injection data-leak path with no exploit code (the "lethal trifecta"). This applies _including_ when the three abilities are split across a delegation chain so no single agent looks dangerous. | ✓ **Caught** — the Safety check reads the tool list alone, per agent and across the delegation tree. ✦ **Prevented** under a typed purity floor.                                                                                                                                                                                                                                                       | audit · lint · spec           |
| 3   | **A subagent wired to a tool the harness silently drops** — a typo or a never-available tool — so it loses a capability it thinks it has.                                                                                                                                                        | ✓ **Caught** · ✦ **Prevented** — a typed spec won't compile with an unknown tool.                                                                                                                                                                                                                                                                                                                      | audit · lint · spec           |
| 4   | **A linter rule your instructions cite that doesn't exist, or exists but isn't enabled** — across ESLint, Ruff, Clippy, Pylint, RuboCop, Stylelint, and Cedar.                                                                                                                                   | ✓ **Caught** — the rule name is resolved against the linter's own catalog and its enabled state read from your config.                                                                                                                                                                                                                                                                                 | lint · audit                  |
| 5   | **A file, script, or code symbol the instructions reference that doesn't exist** — the agent reads the instruction, gets nothing, and continues.                                                                                                                                                 | ✓ **Caught** · ✦ **Prevented** — a verified reference in a typed spec.                                                                                                                                                                                                                                                                                                                                 | lint · audit · spec           |
| 6   | **A skill that never fires.** Three causes: its description collides with another so the wrong one runs; its frontmatter is missing the opening `---` fence (loads as plain body, no name/trigger); or a functional dir is misplaced inside `.claude-plugin/` where the harness can't see it.    | ✓ **Caught** — near-identical descriptions, missing fence, and misplaced dirs, all deterministically. ◷ **Measured** — does it _actually_ fire? recall + precision.                                                                                                                                                                                                                                    | audit · lint · eval           |
| 7   | **An MCP tool whose server isn't declared**, or a server that can't start (no command/url) — the tool call never resolves.                                                                                                                                                                       | ✓ **Caught**.                                                                                                                                                                                                                                                                                                                                                                                          | lint · audit                  |
| 8   | **A hook that never fires** — registered under a misspelled event name, or with a `matcher` that's a tool-name typo or a malformed/undeclared MCP form.                                                                                                                                          | ✓ **Caught** — close-typo + MCP-form, high-precision.                                                                                                                                                                                                                                                                                                                                                  | lint · audit                  |
| 9   | **A skill's bundled script or reference file that doesn't resolve** on disk.                                                                                                                                                                                                                     | ✓ **Caught**.                                                                                                                                                                                                                                                                                                                                                                                          | audit · lint                  |
| 10  | **A multi-agent pipeline whose steps hand off mismatched data** — step N's output doesn't supply step N+1's needs.                                                                                                                                                                               | ✦ **Prevented** — typed composition won't compile if the handoffs don't line up.                                                                                                                                                                                                                                                                                                                       | spec                          |
| 11  | **A compiled instruction file hand-edited out of sync** with its source.                                                                                                                                                                                                                         | ✓ **Caught** — a SHA-256 integrity check.                                                                                                                                                                                                                                                                                                                                                              | lint                          |
| 12  | **A `disallowedTools` deny-list entry that's a typo of a real tool**, so it blocks nothing.                                                                                                                                                                                                      | ✓ **Caught**.                                                                                                                                                                                                                                                                                                                                                                                          | lint · audit                  |
| 13  | **A subagent missing required frontmatter** (won't register), or an **invalid `model`/`color`** that silently falls back.                                                                                                                                                                        | ✓ **Caught**.                                                                                                                                                                                                                                                                                                                                                                                          | lint · audit                  |
| 14  | **A hyped skill that claims savings but doesn't help — or quietly breaks the output.**                                                                                                                                                                                                           | ◷ **Measured** — A/B on real coding tasks: the token bill, whether it hit its target, and whether the code still works.                                                                                                                                                                                                                                                                                | eval                          |
| 15  | **A guardrail you wrote that doesn't actually block the disaster battery** (force-push, `rm -rf`, `curl\|sh`, secret reads).                                                                                                                                                                     | ◷ **Measured** — runs your hook against the battery and proves the block.                                                                                                                                                                                                                                                                                                                              | testing                       |
| 16  | **A rule you wrote in prose that an off-the-shelf lint rule already enforces — but never turned on** (`no console.log`, `no any`, `no eslint-disable`, …). Written as a norm, enforced by nobody; the agent forgets it, review misses it.                                                        | ✓ **Caught** — the **rule map** (experimental preview) maps documented prose intents to the real lint rule and reports whether it's in your config; a `not-in-config` one is a one-line fix (copy-a-prompt in the report). Detection is precision-first — it won't catch every phrasing. No model, no exec.                                                                                            | audit                         |
| 17  | **Doc rot in a cross-linked corpus** — a stale code reference buried in a doc's example, or a doc that no other doc links to anymore (quietly dead, nothing routes a reader to it).                                                                                                              | ✓ **Caught** — inline reference marks (`file` / `cmd` / `symbol` / `enforce`) verify code references woven into _any_ `.md`, not just your instruction file; **opt-in** [orphan detection](rules/orphan-docs.md) flags docs nothing else references (for a hand-cross-linked corpus — it stays off for nav-managed doc sites like Docusaurus/MkDocs, where the page graph lives in config, not links). | lint                          |

| 18 | **Instructions heavy enough that the harness truncates them — or bills you for them on every single request.** Codex cuts AGENTS.md past 32 KiB _silently_, so rules simply stop reaching the model and nothing says which; Claude Code warns per file, which invites the fix that isn't one — moving text into a directory the harness loads anyway. | ✓ **Caught** — the weight report sums everything loaded **without being asked** (not just the instruction file), in that harness's own unit — chars for Claude Code, bytes for Codex — and states what it does when over: warn, or truncate in silence. The budget is reported, not gated — real repos routinely sit several times over it. What gates is the repo's **own recorded weight**: `lint` fails when the sum grows past the committed baseline, so a repo four times over starts green and cannot get heavier unnoticed. | audit · lint |
| 19 | **An output style that never loads — and a test of it that passes anyway.** Claude Code matches the `outputStyle` setting to a style's name exactly and loads no style, without an error, when it misses; a style can also print twice in one message when a Stop hook makes the agent reply again. | ✓ **Caught** — [`untested-output-style`](rules/untested-output-style.md) reports each style no test covers. ✦ **Prevented** in a test — `runHarnessTest(adapter, { outputStyle })` selects the style by the name in its file and throws when it never reaches the model; `replies` shows every reply, not only the last. ◷ **Measured** — whether a real model follows the style is an eval-tier question. | audit · lint · testing |

## On the roadmap

More real-world failures (mined from OSS plugin issues) are queued as deterministic `audit`/`lint` checks — same pattern, free and no model:

- **Secrets** hardcoded in config, or `settings.local.json` not gitignored.
- **Dangerous default permissions** (`Bash(*)`, blanket auto-approve).
- A `Read(.env)` deny that **Bash quietly bypasses**.
- A CLAUDE.md `@import` to a file that doesn't exist.
- An instruction file over the harness's silent **truncation limit**.

## What changes with vigiles

### Claude Code

|                                        | Without vigiles              | With vigiles                                                                                                                                         |
| -------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Instructions**                       | Hand-written CLAUDE.md       | Compiled from `.spec.ts` (build artifact)                                                                                                            |
| **Linter rule references**             | Trust-based (nobody checks)  | Verified at compile time against real config                                                                                                         |
| **File paths**                         | Rot silently when renamed    | `file()` references checked against filesystem                                                                                                       |
| **Commands**                           | Stale scripts go unnoticed   | `cmd()` references checked against package.json                                                                                                      |
| **Direct edits to CLAUDE.md**          | Anyone can, nobody knows     | PreToolUse hook blocks edits, redirects to spec                                                                                                      |
| **Linter config changes**              | CLAUDE.md drifts out of sync | PostToolUse hook auto-regenerates types                                                                                                              |
| **Spec edits**                         | N/A                          | PostToolUse hook auto-compiles to markdown                                                                                                           |
| **guidance → enforce upgrades**        | Manual guesswork             | `/strengthen` reads per-linter docs, suggests upgrades                                                                                               |
| **New lint rules from PR feedback**    | Copy-paste from review       | Experimental: the `pr-to-lint-rule` skill drafts the rule + tests via `@vigiles/rule-enforcer` behind a soundness gate (not yet generally available) |
| **Does a skill/plugin actually help?** | Unknown — stars + vibes      | A/B measured on real tasks: bill + correctness ([evals](evals.md))                                                                                   |
| **CI**                                 | Nothing to verify            | `vigiles lint` catches hand-edits (hash drift), disabled rules, stale refs                                                                           |

### Codex

|                               | Without vigiles                         | With vigiles                           |
| ----------------------------- | --------------------------------------- | -------------------------------------- |
| **Instructions**              | Hand-written AGENTS.md                  | Compiled from `.spec.ts`               |
| **Linter rule references**    | Trust-based                             | Verified at compile time               |
| **File paths / commands**     | Rot silently                            | Checked at compile time                |
| **Direct edits to AGENTS.md** | Undetected                              | CI catches hash mismatch               |
| **Hooks**                     | Hand-written `[hooks]` in `config.toml` | Compiled to that same native TOML      |
| **CI**                        | Nothing to verify                       | Same `vigiles lint` pipeline as Claude |

Codex reads hooks from `[hooks]` in `config.toml`, and vigiles compiles to that native format — `src/adapters/codex/codex.test.ts` asserts such a block loads with `${PLUGIN_ROOT}` expanded. What is _not_ claimed here is auto-recompilation on edit: run `vigiles compile` before committing, and CI catches drift. (This row read "Codex has no hook or plugin system" until 2026-09-09, contradicted by this repo's own adapter, which declares `shellHooks: true`.)

## What's deterministic vs what's not

**Everything vigiles compiles and lints is deterministic** — same input, same output, no LLM in the loop. The non-deterministic parts (authoring specs, suggesting upgrades, writing custom rules) are agent skills that run outside the compilation pipeline.

| Check                            | Deterministic? | How                                                                                  |
| -------------------------------- | -------------- | ------------------------------------------------------------------------------------ |
| Linter rule exists               | ✅ Yes         | Node API (`builtinRules`) or CLI (`ruff rule`, `rubocop --show-cops`)                |
| Linter rule is enabled in config | ✅ Yes         | `calculateConfigForFile` (ESLint), `--show-settings` (Ruff), `--show-cops` (RuboCop) |
| Cedar policy exists              | ✅ Yes         | Scan `.cedar/` and `cedar/` for `@id("...")` annotations, with filename fallback     |
| File path exists                 | ✅ Yes         | `fs.existsSync`                                                                      |
| npm script exists                | ✅ Yes         | Parsed from `package.json`                                                           |
| SHA-256 hash matches             | ✅ Yes         | Recompute and compare                                                                |
| Duplicate rule detection         | ✅ Yes         | Normalized Compression Distance (NCD) with fixed threshold                           |
| Orphan docs detection            | ✅ Yes         | Scan configured doc directories for `.md` files no other markdown references         |
| guidance → enforce suggestion    | ❌ No          | Agent reads linter docs, reasons about intent — `/strengthen` skill                  |
| PR comment → lint rule           | ❌ No          | `pr-to-lint-rule` drives `@vigiles/rule-enforcer` behind its blind-gold trust gate   |
| Spec content authoring           | ❌ No          | Agent or human writes the spec — vigiles verifies it                                 |

## What vigiles Does and Doesn't Validate in Markdown

vigiles validates vigiles-specific things in `.md` files: `<!-- vigiles:enforce ... -->` comments (inline mode) and `vigiles:` YAML frontmatter rules (frontmatter mode) — both on by default. It can also validate `enforce("...")` / `file("...")` / `cmd("...")` / `ref("...")` calls inside fenced TS/JS code blocks, but that one is **opt-in** (`doc-refs`, default off — see below). Same engines used for `.spec.ts` references.

Out of scope — use other tools:

| Concern                              | Use instead                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| Markdown formatting / structure      | [markdownlint](https://github.com/DavidAnson/markdownlint)                      |
| TS / JS syntax in code blocks        | [eslint-plugin-markdown](https://github.com/eslint/eslint-plugin-markdown)      |
| TS type-checking of code blocks      | [twoslash](https://shikijs.github.io/twoslash/) (TS official docs, Astro, etc.) |
| Markdown link validity (URLs, paths) | [markdown-link-check](https://github.com/tcort/markdown-link-check)             |
| Spell / prose / grammar              | [Vale](https://vale.sh/), [alex](https://github.com/get-alex/alex)              |

**Opt-in as of 2026-08-19 (`doc-refs`, default off).** Measured across two real repositories —
2 582 markdown files, 52 builder refs — this pass produced **0 true positives**, and every error it
had ever raised was false: design prose sketching an API that doesn't exist yet, and a third-party
`CLAUDE.md` vendored as benchmark data. The cause is structural, not a threshold: a fenced block in
prose is a _drawing_ of config, and the pass read it as config. Turn it on with
`{"rules": {"doc-refs": "error"}}` where markdown genuinely is the source. Full measurement and the
known gap: [docs/rules/doc-refs.md](rules/doc-refs.md).

**What counts as a ref (2026-08-19).** Blocks are PARSED, not pattern-matched. A ref is a call
whose callee is a bare `enforce` / `file` / `cmd` / `ref` identifier with a string-literal first
argument. That means a method call on some other object (`ctx.file("OUT")`), a mention inside a
comment (`// cmd("npm test")`), and a string containing one (`'cmd("x")'`) are all NOT refs — none
of them is a call expression to the builder. Until this release those three were matched by a
regex and reported as broken refs; `\b` sits happily after a `.`, and a regex has no notion of a
comment or a string literal. Parsing makes all three inexpressible rather than individually
excused.

**Scope (when enabled).** The pass reads `**/*.md` from the repo root and honours the top-level `exclude` in
`.vigilesrc.json`, so vendored or benchmark markdown (a third-party `CLAUDE.md` captured verbatim
as test data) can be kept out of it. Before 2026-08-19 `exclude` was not applied here at all, which
meant a repository vendoring other people's markdown had no way to reach a clean `lint` — and a
lint that cannot exit 0 gets its exit code discarded, at which point it gates nothing.

Illustrative code blocks (typo demos, template placeholders, speculative refs in design docs) opt out via `<!-- vigiles:ignore -->` immediately before the fence, or `<!-- vigiles:ignore-file -->` anywhere in a file that's entirely illustrative. Placeholders containing `<` or `>` are auto-skipped. Refs that can't be verified because the underlying tool isn't installed (e.g. `pylint/X` on a machine without pylint) are reported separately from real errors.

## What vigiles composes with

vigiles owns one thing: compile-time verification of typed specs against real
linter configs, filesystems, and `package.json`, plus testing the harness those
specs describe. Everything else, compose:

- **Architectural linting** — [ast-grep](https://ast-grep.github.io/), [Dependency Cruiser](https://github.com/sverweij/dependency-cruiser), [Steiger](https://github.com/feature-sliced/steiger). Reference their rules via `enforce()`.
- **File sync across agents** — [Ruler](https://github.com/intellectronica/ruler), [rulesync](https://github.com/dyoshikawa/rulesync), [block/ai-rules](https://github.com/block/ai-rules). vigiles compiles the source; sync tools distribute. For non-markdown formats (`.cursorrules`, Copilot), [rule-porter](https://github.com/nichochar/rule-porter) or rulesync convert the compiled output.
- **Markdown linting** — [markdownlint](https://github.com/DavidAnson/markdownlint). vigiles generates markdown; structure is correct by construction.
- **Code-block linting in docs** — [eslint-plugin-markdown](https://github.com/eslint/eslint-plugin-markdown) for syntax, [twoslash](https://shikijs.github.io/twoslash/) for TS type-checking.
- **Prose quality** — [Vale](https://vale.sh). Different concern.
- **Runtime LLM rule checking** — opposite paradigm: those tools send your code to a model on every check (tokens, non-reproducible verdicts); vigiles compiles once and checks deterministically forever after with `eslint`, `ruff`, `tsc`, Cedar evaluation.

Specs compile to `CLAUDE.md` by default; set `target: "AGENTS.md"` or
`target: ["CLAUDE.md", "AGENTS.md"]` for multiple outputs from one spec. See the
[spec format reference](spec-format.md).

## Flow

```
                        DETERMINISTIC                          AGENT-ASSISTED
                  ┌─────────────────────────┐          ┌──────────────────────────┐
                  │                         │          │                          │
  .spec.ts ──────┤  vigiles compile         │          │  /strengthen             │
       │         │    ✓ linter rules exist   │          │    guidance → enforce    │
       │         │    ✓ rules enabled        │          │                          │
       │         │    ✓ file paths valid     │          │  /pr-to-lint-rule        │
       │         │    ✓ commands valid       │          │    rule synthesis skill  │
       │         │    → CLAUDE.md + hash     │          │                          │
       │         └─────────────────────────┘          │  /edit-spec              │
       │                                               │    agent edits .spec.ts  │
       │         ┌─────────────────────────┐          └──────────────────────────┘
       └────────▶│  vigiles lint           │                     │
                 │    ✓ hash integrity      │                     │
                 │    ✓ inline rule checks  │                     ▼
                 │    ✓ duplicate detection │          ┌──────────────────────────┐
                 │    ✓ orphan docs check   │          │  hooks (Claude Code)     │
                 │    ✓ coverage gaps       │          │    auto-compile on edit  │
                 └─────────────────────────┘          │    auto-regen types      │
                                                       │    block direct md edits │
                                                       └──────────────────────────┘
```

## See also

- [Verifying instruction files](verifying-instruction-files.md) — the linting guide + the full per-rule matrix.
- [Harness testing](harness-testing.md) — the `test`/`eval` tiers (the ◷ rows).
- [Compiled hooks](compiled-hooks.md) — authoring a hook so the ✦ "prevented" rows hold.
- [For plugin authors](for-plugin-authors.md) — running `audit` on your own plugin or a whole marketplace.
