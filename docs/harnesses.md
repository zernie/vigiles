# Harnesses — which one vigiles targets, and how to pick

An agent is **Model + Harness**. The _harness_ is the machine around the model: the CLI, the hook protocol, the plugin layout, the instruction-file dialect. vigiles keeps its **core harness-agnostic** — harness-specific pieces live behind a swappable **adapter**.

> **Claude Code is the primary target; `vigiles/harness/codex` is stable for what its probes prove.** vigiles is built and tested on Claude Code. On Codex, [reference verification and compile work, the deterministic harness tier runs text turns and scripted shell calls, and the rest is refused by name or does not apply](#what-works-on-codex). Adding a harness never touches the core.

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

## How the CLI picks a harness

The CLI reads the harness from three places, first match wins:

1. **`--harness=<name>`** on the command line.
2. **The `harnesses` key in `.vigilesrc.json`** — `{ "codex": {} }`, or `{ "claude-code": {}, "codex": {} }` for a multi-harness repo. Each value may declare that harness's own extra surface `roots` (see `docs/cli.md`). `vigiles init` writes it.
3. **The repo's own files.**

Every run says which one decided: `Harness: codex (from .codex/config.toml)`. `audit --json` carries the same answer as `meta.harnessBasis`.

### Own files decide, shared files never do

An **own file** is one only that harness reads, at the repo root or under its own dot-directory: `.claude-plugin/plugin.json`, `.claude/settings.json`, a skill under `.claude/skills/`, `CLAUDE.md`, `.codex/config.toml`. The strongest one wins: a manifest or harness config, then settings or a marketplace listing, then any other own file. The plugins a marketplace lists are read as that marketplace's harness. A repo with own files of several harnesses is read as the strongest, with a notice naming them all.

A **shared file** never decides:

- `AGENTS.md` — a cross-tool standard that many agents read;
- `.mcp.json` — read by more than one harness vigiles supports;
- generic plugin directories — `skills/`, `hooks/`, `commands/` — which any harness's plugin can have.

**Why:** a repo holding only shared files does not say which harness it targets. Guessing graded such a repo as one harness, and `init` then wrote that guess into its config for good.

### When the files don't say

A repo with only shared files, or none, needs you to name the harness. What each verb does then:

| Verb                        | At a terminal                                                                                             | Headless (`--json`, `--md`, CI, `--no-interactive`)                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `audit`                     | asks once and writes your answer to `.vigilesrc.json` — only when you audit the directory you run it from | exits `2` with one line naming the fix                                             |
| `lint`                      | exits `2` with the fix (`lint --summary` prints it and exits `0`)                                         | same                                                                               |
| `init`                      | asks, pre-selected from the own files it found                                                            | uses the own files, or exits `2` and writes nothing; `--yes` never picks a harness |
| `compile`, `generate types` | never refuse                                                                                              | never refuse                                                                       |

`compile` stops only where it would write harness-specific files: a hook's wiring, or an opted-in `harness.gen.ts`. The compiled hook runtime never asks and never refuses, so it cannot lock a session.

Auditing another directory (`vigiles audit ../other`) never asks: an answer written to your current directory's config would not be read when you run vigiles there. The fix line says to run vigiles from that directory, or to pass `--harness=`.

A repo declaring several harnesses gets a byte-identical `CLAUDE.md`⇄`AGENTS.md` mirror on compile when no sync tool already fans it out.

## What's actually harness-specific (the two axes)

Not everything labelled "Claude Code" is coupled the same way. There are two independent axes, and a new harness might share one but not the other:

| Axis                    | What it covers                                                                                                                               | Example difference for Codex                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Format / dialect**    | the instruction-file format and plugin layout: `CLAUDE.md` vs `AGENTS.md`, `SKILL.md` frontmatter, the `tools:` contract, `${…_PLUGIN_ROOT}` | emits/verifies `AGENTS.md` instead of `CLAUDE.md` |
| **Runtime / transport** | the binary that runs the model, the hook event protocol, the model mock                                                                      | spawns `codex` with a different hook JSON shape   |

The reference-verification engine — does this linter rule exist and is it enabled, does this path/script/symbol resolve — is **the same across harnesses**. Only the format it reads/writes and the runtime it drives differ.

## What works on Codex

Read from the adapter record (`src/adapters/codex/adapter.ts`) and its driver. ✅ works · partial · ❌ does not work on Codex. The known gaps are itemised in [#781](https://github.com/zernie/vigiles/issues/781).

| Surface                                                                    | Codex   | What the code shows                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lint` / `compile` / deterministic `audit` on `AGENTS.md`, `SKILL.md`      | ✅      | `lint` verifies the marked references in `AGENTS.md` against the Codex dialect; `audit` reads and grades the Codex surfaces but does not check marked references (no harness does in `audit`); skills compile to the minimal `name`/`description` form.                                                                                  |
| `init` (skills in `.agents/skills/`, hook rows in `.codex/config.toml`)    | partial | Works, but `.codex/config.toml` is re-serialised by a TOML library that keeps no comments, so comments in an existing file are not preserved.                                                                                                                                                                                            |
| Subagent lint rules, subagent tool contracts                               | ❌      | `subagents: false`: a Codex `[agents]` table is a concurrency table, so those rules report n/a.                                                                                                                                                                                                                                          |
| `runHook` (hook as a shell process, veto by exit 2)                        | ✅      | `shellHooks: true`.                                                                                                                                                                                                                                                                                                                      |
| Hook lint (`hook-events`, `hook-matcher`)                                  | partial | An unknown event name is caught. A matcher is a regex on Codex, so a tool-name typo is caught only as a bare token (`shel` → `shell`), not inside the anchored `^shel$` form Codex configs use.                                                                                                                                          |
| `runHarnessTest` (text turns and scripted calls against real `codex exec`) | partial | Keyless, against the Responses mock. `scriptedToolCalls: true`: a scripted `shell` call really runs, and the run reports it in `toolCalls` with the hooks that fired around it. `toolSelection: false` (a `tools` list throws) and `extensionKinds: []` (no per-run plugin) are refused by name ([below](#what-stable-covers-on-codex)). |
| Skill firing in `runHarnessTest`                                           | ❌      | Not observable on this tier (`codex exec` runs without `--json`); the run says so instead of reporting a miss.                                                                                                                                                                                                                           |
| Trigger-rate (`measureTriggerRate` + `paid_codexEvalDriver`)               | partial | Experimental: firing is inferred from a `SKILL.md` read, so the number can be wrong in both directions. A loud caveat is printed on every run.                                                                                                                                                                                           |
| `runEval` (arms, checks, `assertImproves`)                                 | ❌      | `paid_runEval` always drives Claude Code; no Codex runner is exported.                                                                                                                                                                                                                                                                   |
| Browser demo on the site                                                   | ❌      | Grades Claude Code only; run `npx vigiles audit` for a Codex repo.                                                                                                                                                                                                                                                                       |

### What "stable" covers on Codex

`vigiles/harness/codex` is stable for the surfaces marked ✅ above and for the text and scripted-call tiers of `runHarnessTest`. Each capability the adapter declares absent is proven absent by a capability probe (`experimental_runCapabilityProbe` in `vigiles/harness/kit`), which runs in vigiles's own suite on every registered adapter (where the probe needs a binary, it runs only where that binary is installed). A probe passes only when the runner refuses the feature by name, so a Codex run never silently drops what you asked for:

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

² **Codex is registered, stable for what its probes prove** ([what "stable" covers](#what-stable-covers-on-codex)): registered in the CLI's adapter registry (the CLI picks it for a repo with a `.codex/config.toml`; an `AGENTS.md` alone is shared and does not decide — see [How the CLI picks a harness](#how-the-cli-picks-a-harness)) and exported as `vigiles/harness/codex`. **The deterministic Test tier runs text turns and scripted shell calls through the public API** (see the table above) — `runHarnessTest(codexAdapter, spec)` drives real `codex exec` against the OpenAI Responses mock (`src/adapters/codex/mock-model.ts`), keylessly. The request shape and SSE were captured from live traffic, not guessed. **Trigger-rate IS usable** through the public API — `defineEval({ measureTriggerRate: spec, evalDriver: paid_codexEvalDriver })`, with `paid_codexEvalDriver` exported from `vigiles/harness/codex` — but the number is **experimental** (`CODEX_TRIGGER_RATE_EXPERIMENTAL`, printed as a loud caveat on every run): Codex has no skill-selection event, so firing is inferred from a `SKILL.md` read, which is wrong in both directions (a cached skill is not re-read → false negative; an exploratory read is not a fire → false positive). Treat it as directional, not a measurement. **`paid_runEval` still has no public dispatch**: `paid_runEval(spec)` always drives Claude Code, and neither the Codex runner nor the `runEvalWith(spec, runner)` seam that would take it is exported.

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
