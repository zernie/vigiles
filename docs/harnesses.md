# Harnesses — which one vigiles targets, and how to pick

An agent is **Model + Harness**. The _harness_ is the machine around the model: the CLI, the hook protocol, the plugin layout, the instruction-file dialect. vigiles keeps its **core harness-agnostic** — harness-specific pieces live behind a swappable **adapter**.

> **Claude Code and Codex each have a built-in adapter.** Claude Code covers every surface. Codex support is **partial**. Reference verification, compile, `runHook` and the deterministic harness tier (text turns and scripted shell calls) work. Some gaps are refused by name, some do not apply, and **some are silent**: the edit-hook nudges, a skill's `disallowedTools`, `model` and `tools` in Codex evals, `allowedTools`, and a few more do nothing and say nothing. [Every gap, and how each one fails](#what-works-on-codex). Adding a harness never touches the core.

## You pick the harness by which subpath you import

**Select the adapter at author time, by your import** — not by a config setting. Two surfaces:

```ts
// Core — harness-agnostic. The stable API you write tests/evals against.
import { runHarnessTest, check, assertChecks } from "vigiles";

// Adapter — the Claude Code-specific pieces, named explicitly.
import { loadPlugin, scriptModel } from "vigiles/harness/claude-code";
```

The `vigiles` root (plus `vigiles/eval` for the model-calling half) is the part that never changes when the harness changes. It includes `runHarnessTest`, `runHook`, the `check` vocabulary over a `Trace`, and its assertions.

`vigiles/harness/claude-code` is the adapter. It reads real Claude Code layouts (`.claude-plugin/plugin.json`, `.claude/settings.json`, `${CLAUDE_PLUGIN_ROOT}`, `skills/`, `agents/`) and provides the scriptable Anthropic Messages mock you point `claude` at.

A second harness sits **beside** the first — same core, a different import. Codex already ships this way:

```ts
import { startCodexMock, codexAdapter } from "vigiles/harness/codex";
```

Nothing in `vigiles` or `vigiles/eval` changes, and unused adapters tree-shake out. Importing the adapter (rather than a `harness:` config key) means the bundle carries only what you use, and the choice is type-checked where you write it.

## The CLI auto-detects (or reads project config)

The CLI detects the harness from the repo automatically — a `.claude-plugin/`, an `AGENTS.md`, etc. — and `vigiles compile`, `vigiles audit`, and `vigiles lint` all work with zero config.

The strongest marker wins: a harness's own config or plugin manifest (`.codex/config.toml`, `.claude-plugin/plugin.json`), then repo settings or a plugin-marketplace listing (`.claude/settings.json`, `.claude-plugin/marketplace.json`), then a bare instruction file (`CLAUDE.md`, `AGENTS.md`), which many tools share. The plugins a marketplace lists are read as that marketplace's harness.

When detection is ambiguous, or you want a committed, deterministic choice, override it two ways:

- **`harnesses` key in `.vigilesrc.json`** — `{ "codex": {} }`, or `{ "claude-code": {}, "codex": {} }` for a multi-harness repo. Each value may declare that harness's own extra surface `roots` (see `docs/cli.md`). Written by `vigiles init`.
- **`--harness=<name>` flag** — wins over the config file.

**Precedence:** `--harness=` → config `harnesses` → auto-detect. A multi-harness or ambiguous match prints a loud notice instead of silently guessing. A repo declaring several harnesses also gets a byte-identical `CLAUDE.md`⇄`AGENTS.md` mirror on compile when no sync tool already fans it out.

## What's actually harness-specific (the two axes)

Not everything labelled "Claude Code" is coupled the same way. There are two independent axes, and a new harness might share one but not the other:

| Axis                    | What it covers                                                                                                                               | Example difference for Codex                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Format / dialect**    | the instruction-file format and plugin layout: `CLAUDE.md` vs `AGENTS.md`, `SKILL.md` frontmatter, the `tools:` contract, `${…_PLUGIN_ROOT}` | emits/verifies `AGENTS.md` instead of `CLAUDE.md` |
| **Runtime / transport** | the binary that runs the model, the hook event protocol, the model mock                                                                      | spawns `codex` with a different hook JSON shape   |

The reference-verification engine — does this linter rule exist and is it enabled, does this path/script/symbol resolve — is **the same across harnesses**. Only the format it reads/writes and the runtime it drives differ.

## What works on Codex

Read from the adapter record (`src/adapters/codex/adapter.ts`) and its driver. Codex support is **partial**. The first table lists what works. The second lists every known gap, and the gaps are tracked in [#781](https://github.com/zernie/vigiles/issues/781).

A gap fails in one of three ways, and the table uses exactly these words:

- **loud**: the run or command refuses by name, or prints a caveat on every run.
- **n/a**: the surface does not exist on Codex, so there is nothing to check.
- **silent**: vigiles does nothing and says nothing. You can read "supported" and still have a hole. These rows are the dangerous ones.

| Surface                                                                    | Codex   | What the code shows                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lint` / `compile` / deterministic `audit` on `AGENTS.md`, `SKILL.md`      | works   | `lint` verifies the marked references in `AGENTS.md` against the Codex dialect. `audit` reads and grades the Codex surfaces but does not check marked references (no harness does in `audit`). Skills compile to the minimal `name`/`description` form.    |
| `init` (skills in `.agents/skills/`, hook rows in `.codex/config.toml`)    | partial | Works, with the silent gaps below for comments and edit hooks.                                                                                                                                                                                             |
| `runHook` (hook as a shell process, veto by exit 2)                        | works   | `shellHooks: true`.                                                                                                                                                                                                                                        |
| `runHarnessTest` (text turns and scripted calls against real `codex exec`) | partial | Keyless, against the Responses mock. `scriptedToolCalls: true`: a scripted `shell` call really runs, and the run reports it in `toolCalls` with the hooks that fired around it. The gaps are below ([what "stable" covers](#what-stable-covers-on-codex)). |

### Every known gap on Codex

| Gap                                                                                      | How it fails | What happens                                                                                                                                                                               | Issue                                                  |
| ---------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Edit-hook nudges (`refs`, `eval-lock-nudge`) that `init` wires into `.codex/config.toml` | **silent**   | Codex edits through `apply_patch`, which has no `file_path`. The nudges read only `file_path`, so they see no path and check nothing.                                                      | [#936](https://github.com/zernie/vigiles/issues/936)   |
| A skill's `disallowedTools` in `compile`                                                 | **silent**   | The Codex dialect keeps only `name` and `description`. The deny list is dropped from `SKILL.md` and `compile` prints no warning.                                                           | [#715](https://github.com/zernie/vigiles/issues/715)   |
| `model` and `tools` in a Codex eval or trigger-rate run                                  | **silent**   | The driver forwards only the task, the directory and the timeout. The run uses Codex's default model and tools, and the lock records the model you asked for. `effort` is refused by name. | [#593](https://github.com/zernie/vigiles/issues/593)   |
| `allowedTools` in `runHarnessTest`                                                       | **silent**   | `codex exec` runs with approvals bypassed, so the limit is ignored and the test can pass with every tool available. Refusing it by name is in progress.                                    | [#1037](https://github.com/zernie/vigiles/issues/1037) |
| Skill-read detection (`check.skill`, trigger-rate)                                       | **silent**   | A failed read inside `sh -c 'cat skills/x/SKILL.md'` counts as fired. The error is in the pass direction.                                                                                  | [#511](https://github.com/zernie/vigiles/issues/511)   |
| Capability-diff gate (`audit --capability-diff --fail-on-widen`)                         | **silent**   | A head that swaps to Codex reads as `unchanged` and exits 0, so a widening passes. This is not Codex-only, and the gate is off by default.                                                 | [#747](https://github.com/zernie/vigiles/issues/747)   |
| Hook-matcher lint                                                                        | **silent**   | A matcher is a regex on Codex. A tool-name typo is caught only as a bare token (`shel` to `shell`), not inside the anchored `^shel$` form that Codex configs use.                          | [#781](https://github.com/zernie/vigiles/issues/781)   |
| Comments in `.codex/config.toml` on `init`                                               | **silent**   | The file is re-serialised by a TOML library that keeps no comments, so existing comments are deleted.                                                                                      | [#781](https://github.com/zernie/vigiles/issues/781)   |
| `project_doc_max_bytes` in `.codex/config.toml`                                          | **silent**   | The size check assumes the 32 KiB default and does not read your value, so a repo that raised it is told its instructions are truncated.                                                   | [#781](https://github.com/zernie/vigiles/issues/781)   |
| `runEval` (arms, checks, `assertImproves`)                                               | **silent**   | `paid_runEval` always drives Claude Code. No Codex runner is exported, so a Codex repo is measured on the wrong harness and nothing refuses it.                                            | [#781](https://github.com/zernie/vigiles/issues/781)   |
| Confined runs (`sandbox: "auto"` with an extension, or `"strict"`)                       | **loud**     | Refused with "confined execution is Claude Code only". Deferred until after the release.                                                                                                   | [#1014](https://github.com/zernie/vigiles/issues/1014) |
| Per-run plugins (`extensions`)                                                           | **loud**     | Refused before spawn with `extension-not-supported`. Deferred until after the release.                                                                                                     | [#1015](https://github.com/zernie/vigiles/issues/1015) |
| Per-run `tools` list                                                                     | **loud**     | Refused before spawn with `tools-not-supported`. Real per-run tool limits are deferred until after the release.                                                                            | [#1019](https://github.com/zernie/vigiles/issues/1019) |
| `env: { kind: "docker" }` in evals                                                       | **loud**     | Refused before trial 1 with "no container image for this harness".                                                                                                                         | [#652](https://github.com/zernie/vigiles/issues/652)   |
| Skill firing in `runHarnessTest`                                                         | **loud**     | Not observable on this tier (`codex exec` runs without `--json`). The run says so instead of reporting a miss.                                                                             | [#781](https://github.com/zernie/vigiles/issues/781)   |
| Per-reply checks (`check.output(m, { eachReply: true })`, `check.turns`)                 | **loud**     | The verdict is `unknown`, with "replies are not observable on codex".                                                                                                                      | [#781](https://github.com/zernie/vigiles/issues/781)   |
| Trigger-rate (`measureTriggerRate` + `paid_codexEvalDriver`)                             | **loud**     | Experimental. Firing is inferred from a `SKILL.md` read, so the number can be wrong in both directions. A caveat is printed on every run.                                                  | [#781](https://github.com/zernie/vigiles/issues/781)   |
| Subagent lint rules and tool contracts                                                   | **n/a**      | `subagents: false`. A Codex `[agents]` table is a concurrency table, so those rules report n/a.                                                                                            | [#781](https://github.com/zernie/vigiles/issues/781)   |
| Browser demo on the site                                                                 | **n/a**      | Grades Claude Code only and says so. Run `npx vigiles audit` for a Codex repo.                                                                                                             | [#781](https://github.com/zernie/vigiles/issues/781)   |

### What "stable" covers on Codex

`vigiles/harness/codex` is stable for the surfaces marked "works" above and for the text and scripted-call tiers of `runHarnessTest`. Each capability the adapter declares absent is proven absent by a capability probe (`experimental_runCapabilityProbe` in `vigiles/harness/kit`), which runs in vigiles's own suite on every registered adapter (where the probe needs a binary, it runs only where that binary is installed). A probe passes only when the runner refuses the feature by name. That covers the three rows below and nothing else. The **silent** rows in [every known gap](#every-known-gap-on-codex) are not covered by a probe:

| You ask a Codex run for                                                        | What you get                                                           |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| a `tools` list                                                                 | refused before spawn: `tools-not-supported`                            |
| an `extensions` entry (a plugin for this run)                                  | refused before spawn: `extension-not-supported`                        |
| a per-reply check (`check.output(m, { eachReply: true })`, `check.turns(...)`) | verdict `unknown`: "cannot tell … replies are not observable on codex" |

**There is no Codex parity for confined runs or for `runEval`.** A confined run (`sandbox: "auto"` with an extension, or `"strict"`) is refused on Codex with "confined execution is Claude Code only", and `paid_runEval` drives Claude Code only. Neither is part of what "stable" means for Codex.

## Adapter capability matrix

Not every harness can reach every tier. Pretending otherwise produces adapters that hang or no-op. Each adapter declares an `AdapterCapabilities` descriptor (`src/core/adapter.ts`). The conformance kit **requires a transport port only for the capability the adapter claims** — so a reference-only harness is a first-class adapter, not a broken one.

| Capability                                  | Descriptor flag                         | Needs ports             | What it unlocks                                                          |
| ------------------------------------------- | --------------------------------------- | ----------------------- | ------------------------------------------------------------------------ |
| **Lint** (layer 1) — reference verification | `referenceVerification` (always `true`) | `dialect`, `layout`     | `compile` / `scan` / `lint` — verify refs, tools, paths                  |
| **Test** (layer 2) — harness testing        | `harnessTesting`                        | `runtime` + `modelMock` | `runHarnessTest` / `runEval` (spawn binary, mock model)                  |
| **Shell-hook tier**                         | `shellHooks`                            | `hookProtocol`          | the `runHook` unit tier (hooks as shell processes)                       |
| **Subagents**                               | `subagents`                             | —                       | the subagent lint rules (`subagent-tool-contract`, …); n/a where `false` |

Where the harnesses land (✅ shipped · 🧪 internal prototype · ⛔ **blocked**, with why):

| Harness                    | Lint | Test (mockable)        | Shell hooks              | Status                                                                                 |
| -------------------------- | ---- | ---------------------- | ------------------------ | -------------------------------------------------------------------------------------- |
| **Claude Code**            | ✅   | ✅ Anthropic SSE       | ✅ exit 2 / decision     | ✅ **shipped** — the reference adapter                                                 |
| **Codex**                  | ✅¹  | ✅ Responses SSE       | ✅ veto (exit 2)         | **stable, scoped** (`vigiles/harness/codex`) — see [what works](#what-works-on-codex)² |
| **OpenCode**               | ✅   | 🚧 openai-compat³      | ⛔ **code-module hooks** | 🧪 prototype (`src/adapters/opencode/`) — `shellHooks:false`                           |
| **Cursor**                 | ✅   | ⛔ **closed, no BYOM** | ⛔                       | not built — Lint-only at best                                                          |
| **Devin / Amp / Amazon Q** | ✅   | ⛔ **un-mockable**     | varies                   | not built — Lint-only (closed backend)                                                 |

¹ **Codex Lint is format-correct for the surfaces that map.** References are verified against the Codex dialect, and `compile` emits Codex-shaped output — `AGENTS.md` (plain markdown) and minimal `SKILL.md` (`name`/`description` only, driven by `dialect.skillFrontmatterKeys`), with Claude Code output byte-identical (the dogfood integrity hash is the guardrail).

**Subagents are a deliberate boundary, not a gap.** A Codex subagent is an `[agents.<name>]` TOML concurrency table (`max_threads`/`max_depth`), not a tool-contract file. vigiles's `agent()` doesn't map onto it, so it isn't compiled to Codex (it is still _verified_). The loader reads Codex's TOML manifest format-aware, so its `[mcp_servers]` table is detected like CC's JSON `mcpServers`.

² **Codex is registered, stable for what its probes prove** ([what "stable" covers](#what-stable-covers-on-codex)): registered in the CLI's adapter registry (the CLI auto-detects a `.codex/config.toml` or `AGENTS.md` repo) and exported as `vigiles/harness/codex`. **The deterministic Test tier runs text turns and scripted shell calls through the public API** (see the table above) — `runHarnessTest(codexAdapter, spec)` drives real `codex exec` against the OpenAI Responses mock (`src/adapters/codex/mock-model.ts`), keylessly. The request shape and SSE were captured from live traffic, not guessed. **Trigger-rate IS usable** through the public API — `defineEval({ measureTriggerRate: spec, evalDriver: paid_codexEvalDriver })`, with `paid_codexEvalDriver` exported from `vigiles/harness/codex` — but the number is **experimental** (`CODEX_TRIGGER_RATE_EXPERIMENTAL`, printed as a loud caveat on every run): Codex has no skill-selection event, so firing is inferred from a `SKILL.md` read, which is wrong in both directions (a cached skill is not re-read → false negative; an exploratory read is not a fire → false positive). Treat it as directional, not a measurement. **`paid_runEval` still has no public dispatch**: `paid_runEval(spec)` always drives Claude Code, and neither the Codex runner nor the `runEvalWith(spec, runner)` seam that would take it is exported.

³ OpenCode's mockable tier is **declared but not yet built**: it needs the openai-compat (Chat Completions) SSE renderer, and the `opencode` binary isn't wired here yet. The Codex path proves the same work generalizes.

**The key discriminator is Test, not Lint.** Everyone converges on Lint (AGENTS.md is becoming universal). The gate is _mockability_. OpenCode is the case that splits the matrix mid-row: mockable (Test is reachable) but with in-process plugin hooks instead of shell processes (`shellHooks:false`, no `hookProtocol`).

## How this is kept honest

The core staying harness-agnostic isn't a convention you have to remember — it's enforced, in `eslint.config.mjs`:

```text
src/cli.ts, src/cli-main.ts   composition root   may import anything, wires an adapter in
src/*.ts                      app                 → core
src/adapters/<harness>/       one adapter each    → core, never another adapter
src/core/                     domain              → nothing outside itself
```

- `boundaries/dependencies` (eslint-plugin-boundaries) allows imports only in the direction of the arrows. Every file must belong to one of these layers, so a new file cannot sit outside the rule.
- `local/no-harness-names` forbids every file outside an adapter, tests included, to spell a harness: its name (`"claude-code"`), its directory (`.claude/`) or its environment variables (`ANTHROPIC_`). Inside `src/adapters/codex/`, only Claude Code and OpenCode are forbidden.

Code written before these rules is listed in `eslint-suppressions.json` as a count per file and rule. A count may only go down, so a file cannot gain a violation without losing one of the same rule. (ESLint counts; it does not track lines, so a swap inside one file passes.)

vigiles also **dogfoods** that rule: `CLAUDE.md.spec.ts` carries `enforce("boundaries/dependencies")`, so `vigiles compile` checks the boundary rule is present and enabled. The architecture invariant is a verified reference, not a comment.

What an adapter **declares** it can run is held the same way. Each key of its `harnessTest` record (`scriptedToolCalls`, `toolSelection`, `extensionKinds`, `replies`) has a capability probe, and the contract suite runs every probe on every registered adapter: a capability declared present must show up in a real run, and one declared absent must be refused by name. A declaration that drifts from the binary fails the suite. A probe that needs a binary is skipped, by name, where that binary is not installed.

## See also

- [`docs/harness-testing.md`](harness-testing.md) — the harness-agnostic test tiers that ride on `vigiles` / `vigiles/eval`. Per-harness specifics: [`harness-testing-claude-code.md`](harness-testing-claude-code.md) · [`harness-testing-codex.md`](harness-testing-codex.md).
- [`docs/install.md`](install.md#on-a-repo-that-is-not-javascript-kotlin-go-java-rust-python) — using vigiles on a Kotlin/Go/Java repo with no `package.json` or Node toolchain (which checks work with zero setup, JVM/Go linter cross-referencing).
