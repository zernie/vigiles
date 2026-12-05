# Harnesses — which one vigiles targets, and how to pick

An agent is **Model + Harness**. The _harness_ is the machine around the model: the CLI, the hook protocol, the plugin layout, the instruction-file dialect. vigiles keeps its **core harness-agnostic** — harness-specific pieces live behind a swappable **adapter**.

> **Claude Code and Codex each have a built-in adapter.** Claude Code covers every surface. Codex support is **experimental**. Reference verification, compile, `runHook` and the deterministic harness tier (text turns and scripted shell calls) work. Of the known gaps, some are refused by name, some do not apply, and **some are silent or wrong**: vigiles hooks do not run on Codex yet: the TOML shape vigiles writes is ignored ([#1040](https://github.com/zernie/vigiles/issues/1040)), and edit hooks get no file path ([#936](https://github.com/zernie/vigiles/issues/936)). Also, a skill's `disallowedTools` and `allowedTools` are ignored, `model` and `tools` are dropped in Codex evals, the safety ring and the mirrored instruction budget give wrong answers, and more. [Every gap, and how each one fails](#what-works-on-codex). Adding a harness never touches the core. **Experimental** means vigiles is built and tested on Claude Code, Codex works for what the gap table marks as working, and everything else is listed in that table.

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
2. **The `harnesses` key in `.vigilesrc.json`**: `{ "codex": {} }`, or `{ "claude-code": {}, "codex": {} }` for a multi-harness repo. Each value may declare that harness's own extra surface `roots` (see `docs/cli.md`). `vigiles init` writes it.
3. **The repo's own files.**

Every run says which one decided: `Harness: codex (from .codex/config.toml)`. `audit --json` carries the same answer as `meta.harnessBasis`.

### Own files decide, shared files never do

An **own file** is one only that harness reads, at the repo root or under its own dot-directory: `.claude-plugin/plugin.json`, `.claude/settings.json`, a skill under `.claude/skills/`, `CLAUDE.md`, `.codex/config.toml`. The strongest one wins: a manifest or harness config, then settings or a marketplace listing, then any other own file. The plugins a marketplace lists are read as that marketplace's harness. A repo with own files of several harnesses is read as the strongest, with a notice naming them all.

A **shared file** never decides:

- `AGENTS.md`: a cross-tool standard that many agents read.
- `.mcp.json`: read by more than one harness vigiles supports.
- generic plugin directories (`skills/`, `hooks/`, `commands/`), which any harness's plugin can have.

**Why:** a repo holding only shared files does not say which harness it targets. Guessing graded such a repo as one harness, and `init` then wrote that guess into its config for good.

### When the files don't say

A repo with only shared files, or none, needs you to name the harness. What each verb does then:

| Verb                        | At a terminal                                                                                            | Headless (`--json`, `--md`, CI, `--no-interactive`)                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `audit`                     | asks once and writes your answer to `.vigilesrc.json`, only when you audit the directory you run it from | exits `2` with one line naming the fix                                             |
| `lint`                      | exits `2` with the fix (`lint --summary` prints it and exits `0`)                                        | same                                                                               |
| `init`                      | asks, pre-selected from the own files it found                                                           | uses the own files, or exits `2` and writes nothing; `--yes` never picks a harness |
| `compile`, `generate types` | never refuse                                                                                             | never refuse                                                                       |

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

Read from the adapter record (`src/adapters/codex/adapter.ts`) and its driver. Codex support is **experimental**. The first table lists what works. The second lists every known gap, and the gaps are tracked in [#781](https://github.com/zernie/vigiles/issues/781).

A gap fails in one of four ways, and the table uses exactly these words:

- **loud**: the run or command refuses by name, or prints a caveat on every run.
- **n/a**: the surface does not exist on Codex, so there is nothing to check.
- **silent**: vigiles does nothing and says nothing.
- **wrong**: vigiles gives a wrong answer, such as a pass that should fail.

You can read "supported" and still have a hole. The **silent** and **wrong** rows are the dangerous ones: 12 silent and 13 wrong, against 9 loud and 2 n/a.

| Surface                                                                    | Codex | What the code shows                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lint` / `compile` / deterministic `audit` on `AGENTS.md`, `SKILL.md`      | works | `lint` verifies the marked references in `AGENTS.md` against the Codex dialect. `audit` reads and grades the Codex surfaces but does not check marked references (no harness does in `audit`). Skills compile to the minimal `name`/`description` form.                                    |
| `init` (skills in `.agents/skills/`, hook rows in `.codex/config.toml`)    | gaps  | Works, with the wrong and silent gaps below for comments and harness detection. The hook rows it writes are never run by Codex ([#1040](https://github.com/zernie/vigiles/issues/1040)).                                                                                                   |
| `runHook` (hook as a shell process, veto by exit 2)                        | works | `shellHooks: true`.                                                                                                                                                                                                                                                                        |
| `runHarnessTest` (text turns and scripted calls against real `codex exec`) | gaps  | Keyless, against the Responses mock. `scriptedToolCalls: true`: a scripted `shell` call really runs, and the run reports it in `toolCalls` with the hooks that fired around it. The gaps, some of them silent or wrong, are below ([what the probes cover](#what-the-codex-probes-cover)). |

### Every known gap on Codex

| Gap                                                                      | How it fails | What happens                                                                                                                                                      | Issue                                                                                                          |
| ------------------------------------------------------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Safety ring (lethal trifecta)                                            | **wrong**    | Reads a clean 100 on a Codex repo with model-invocable skills, because nothing is evaluated yet the skills count as assessable.                                   | [#543](https://github.com/zernie/vigiles/issues/543), [#461](https://github.com/zernie/vigiles/issues/461)     |
| Instruction budget of a mirrored `AGENTS.md`                             | **wrong**    | A 34,814 byte mirror reads "under every limit" because only the Claude Code budget is applied. Codex cuts at 32,768 bytes.                                        | [#324](https://github.com/zernie/vigiles/issues/324), [#329](https://github.com/zernie/vigiles/issues/329)     |
| `project_doc_max_bytes`                                                  | **wrong**    | The value in `.codex/config.toml` is not read, so a repo that raised it is told its instructions are truncated.                                                   | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| `audit --compare`                                                        | **wrong**    | `--harness` and `--single` are not forwarded to the base audit, so head and base can use different harnesses.                                                     | [#484](https://github.com/zernie/vigiles/issues/484)                                                           |
| Capability-diff gate (`--capability-diff --fail-on-widen`)               | **wrong**    | The head picks the harness. A head that resolves to Codex reads nothing, so a real widening exits 0. Not Codex-only, and off by default.                          | [#747](https://github.com/zernie/vigiles/issues/747)                                                           |
| Unknown scripted tool in `runHarnessTest`                                | **wrong**    | Codex answers `unsupported call: <name>` and exits 0, so a misspelled tool in a test script is a green run.                                                       | [#1020](https://github.com/zernie/vigiles/issues/1020)                                                         |
| `codex` binary missing                                                   | **wrong**    | A spawn failure crashes the process, because the spawn has no `error` listener. There is no loud skip and no public availability probe.                           | [#743](https://github.com/zernie/vigiles/issues/743)                                                           |
| `cleanup()` after a run                                                  | **wrong**    | Throws `ENOTEMPTY` while a background plugin clone is still writing, which fails the calling test.                                                                | [#1030](https://github.com/zernie/vigiles/issues/1030)                                                         |
| Skill-read detection (`check.skill`, trigger-rate)                       | **wrong**    | A failed read inside `sh -c 'cat skills/x/SKILL.md'` still counts as the skill firing, which is a pass that should fail.                                          | [#511](https://github.com/zernie/vigiles/issues/511)                                                           |
| Comments in `.codex/config.toml` on `init`                               | **wrong**    | `init --harness=codex` re-serialises the file with a TOML library that keeps no comments, so your comments are deleted.                                           | [#1039](https://github.com/zernie/vigiles/issues/1039)                                                         |
| Harness detection in `init`                                              | **wrong**    | `init` uses a different detector from `lint` and `audit`. A repo with only `.codex/config.toml` and a `CLAUDE.md` is set up as Claude Code and checked as Codex.  | [#919](https://github.com/zernie/vigiles/issues/919)                                                           |
| Prompt and stop gate failure policy                                      | **wrong**    | Wired as `... \|\| exit 2` with a cwd-relative path, so a fresh clone without `node_modules` blocks every prompt or stop. Inferred from the exit-code protocol.   | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Hook matcher advice                                                      | **wrong**    | Lint advises `^shell$`, but Codex hooks match `^Bash$`. A typo in a tool name is caught only as a bare token, not inside the anchored form.                       | [#1021](https://github.com/zernie/vigiles/issues/1021)                                                         |
| Folder `AGENTS.md` chain                                                 | **silent**   | An oversized root-to-folder chain gets no finding. `audit` says "not modelled".                                                                                   | [#561](https://github.com/zernie/vigiles/issues/561), [#572](https://github.com/zernie/vigiles/issues/572)     |
| Codex plugin repo (`.codex-plugin/plugin.json` plus `skills/`)           | **silent**   | Audits as "nothing to audit", and auto-detect picks Claude Code.                                                                                                  | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Path-scoped instructions (`rulesDir`)                                    | **silent**   | The option is shaped like Claude Code, so Codex path-scoped instructions cannot be expressed.                                                                     | [#261](https://github.com/zernie/vigiles/issues/261)                                                           |
| A skill's `disallowedTools` in `compile`                                 | **silent**   | Compiles to a `SKILL.md` with no deny list and no warning.                                                                                                        | [#715](https://github.com/zernie/vigiles/issues/715)                                                           |
| Per-run `allowedTools`                                                   | **silent**   | Ignored, because `codex exec` runs with approvals bypassed. The test claims a limit it never applied.                                                             | [#1037](https://github.com/zernie/vigiles/issues/1037), [#1019](https://github.com/zernie/vigiles/issues/1019) |
| Eval `model` and `tools`                                                 | **silent**   | The runner drops both, so the rate and the lock describe another configuration. `effort` is refused by name.                                                      | [#593](https://github.com/zernie/vigiles/issues/593)                                                           |
| `runEval` (arms, checks, `assertImproves`)                               | **silent**   | `paid_runEval` always drives Claude Code. No Codex runner is exported, so a Codex repo is measured on the wrong harness.                                          | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Same instruction file on both harnesses                                  | **silent**   | No eval mode runs one task set on Claude Code and Codex and diffs the result.                                                                                     | [#883](https://github.com/zernie/vigiles/issues/883)                                                           |
| Authoring skills installed by `init --harness=codex`                     | **silent**   | All six are written for Claude Code and carry no Codex steps.                                                                                                     | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Hook role and event compatibility check                                  | **silent**   | `codexDialect` has no `eventCapabilities`, so a prompt gate on `PreToolUse` compiles and is wired.                                                                | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Hooks vigiles writes (`init` rows, compiled hooks)                       | **silent**   | Written in the flat `[[hooks.X]] command=` TOML shape, which real Codex ignores (measured on codex-cli 0.153.0 and 0.174.0), so no hook vigiles writes ever runs. | [#1040](https://github.com/zernie/vigiles/issues/1040)                                                         |
| Edit hooks (`refs`, `eval-lock-nudge`) and `apply_patch`                 | **silent**   | The payload has no `tool_input.file_path`, so the nudges `init` wires into `.codex/config.toml` see no path and check nothing.                                    | [#936](https://github.com/zernie/vigiles/issues/936)                                                           |
| Skill fence (`access: "read-only"`)                                      | **loud**     | A skill file that Codex also reads is refused, because Codex has no fence port.                                                                                   | [#665](https://github.com/zernie/vigiles/issues/665)                                                           |
| Per-run `tools` list                                                     | **loud**     | Refused before spawn with `tools-not-supported`. Real per-run tool limits are deferred until after the release.                                                   | [#1019](https://github.com/zernie/vigiles/issues/1019)                                                         |
| Per-run plugins (`extensions`)                                           | **loud**     | Refused before spawn with `extension-not-supported`. Deferred until after the release.                                                                            | [#1015](https://github.com/zernie/vigiles/issues/1015)                                                         |
| Confined runs (`sandbox: "auto"` with an extension, or `"strict"`)       | **loud**     | Refused with "confined execution is Claude Code only". Deferred until after the release.                                                                          | [#1014](https://github.com/zernie/vigiles/issues/1014)                                                         |
| `env: { kind: "docker" }` in evals                                       | **loud**     | Refused before trial 1 with "no container image for this harness".                                                                                                | [#652](https://github.com/zernie/vigiles/issues/652)                                                           |
| Skill firing in `runHarnessTest`                                         | **loud**     | Not observable on this tier (`codex exec` runs without `--json`). The run says so instead of reporting a miss.                                                    | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Per-reply checks (`check.output(m, { eachReply: true })`, `check.turns`) | **loud**     | The verdict is `unknown`, with "replies are not observable on codex".                                                                                             | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Trigger-rate (`measureTriggerRate` + `paid_codexEvalDriver`)             | **loud**     | Experimental. Firing is inferred from a `SKILL.md` read, so the number can be wrong in both directions. A caveat is printed on every run.                         | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| `tools("Bash")` in a hook react                                          | **loud**     | Refused with "not in vigiles's codex subagent tool catalog", although a Bash gate compiles. The wording says subagent, not hook.                                  | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Subagent rules, output styles, `if:` prefilter, `continue:false` halt    | **n/a**      | Codex has no such concept in the docs vigiles reads. A Codex `[agents]` table is a concurrency table.                                                             | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |
| Browser demo on the site                                                 | **n/a**      | Grades Claude Code only and says so. Run `npx vigiles audit` for a Codex repo.                                                                                    | [#781](https://github.com/zernie/vigiles/issues/781)                                                           |

Tracked in [#781](https://github.com/zernie/vigiles/issues/781).

### What the Codex probes cover

`vigiles/harness/codex` is **experimental**. Its surfaces marked "works" above and the text and scripted-call tiers of `runHarnessTest` are what it is built and tested for. Each capability the adapter declares absent is proven absent by a capability probe (`experimental_runCapabilityProbe` in `vigiles/harness/kit`), which runs in vigiles's own suite on every registered adapter (where the probe needs a binary, it runs only where that binary is installed). A probe passes only when the runner refuses the feature by name. That covers the three rows below and nothing else. The **silent** rows in [every known gap](#every-known-gap-on-codex) are not covered by a probe:

| You ask a Codex run for                                                        | What you get                                                           |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| a `tools` list                                                                 | refused before spawn: `tools-not-supported`                            |
| an `extensions` entry (a plugin for this run)                                  | refused before spawn: `extension-not-supported`                        |
| a per-reply check (`check.output(m, { eachReply: true })`, `check.turns(...)`) | verdict `unknown`: "cannot tell … replies are not observable on codex" |

**There is no Codex parity for confined runs or for `runEval`.** A confined run (`sandbox: "auto"` with an extension, or `"strict"`) is refused on Codex with "confined execution is Claude Code only", and `paid_runEval` drives Claude Code only. Neither is covered for Codex.

## Adapter capability matrix

Not every harness can reach every tier. Pretending otherwise produces adapters that hang or no-op. Each adapter declares an `AdapterCapabilities` descriptor (`src/core/adapter.ts`). The conformance kit **requires a transport port only for the capability the adapter claims** — so a reference-only harness is a first-class adapter, not a broken one.

| Capability                                  | Descriptor flag                         | Needs ports             | What it unlocks                                                          |
| ------------------------------------------- | --------------------------------------- | ----------------------- | ------------------------------------------------------------------------ |
| **Lint** (layer 1) — reference verification | `referenceVerification` (always `true`) | `dialect`, `layout`     | `compile` / `scan` / `lint` — verify refs, tools, paths                  |
| **Test** (layer 2) — harness testing        | `harnessTesting`                        | `runtime` + `modelMock` | `runHarnessTest` / `runEval` (spawn binary, mock model)                  |
| **Shell-hook tier**                         | `shellHooks`                            | `hookProtocol`          | the `runHook` unit tier (hooks as shell processes)                       |
| **Subagents**                               | `subagents`                             | —                       | the subagent lint rules (`subagent-tool-contract`, …); n/a where `false` |

Where the harnesses land (✅ shipped · 🧪 internal prototype · ⛔ **blocked**, with why):

| Harness                    | Lint | Test (mockable)        | Shell hooks              | Status                                                                               |
| -------------------------- | ---- | ---------------------- | ------------------------ | ------------------------------------------------------------------------------------ |
| **Claude Code**            | ✅   | ✅ Anthropic SSE       | ✅ exit 2 / decision     | ✅ **shipped** — the reference adapter                                               |
| **Codex**                  | ✅¹  | ✅ Responses SSE       | ✅ veto (exit 2)         | **experimental** (`vigiles/harness/codex`) — see [what works](#what-works-on-codex)² |
| **OpenCode**               | ✅   | 🚧 openai-compat³      | ⛔ **code-module hooks** | 🧪 prototype (`src/adapters/opencode/`) — `shellHooks:false`                         |
| **Cursor**                 | ✅   | ⛔ **closed, no BYOM** | ⛔                       | not built — Lint-only at best                                                        |
| **Devin / Amp / Amazon Q** | ✅   | ⛔ **un-mockable**     | varies                   | not built — Lint-only (closed backend)                                               |

¹ **Codex Lint is format-correct for the surfaces that map.** References are verified against the Codex dialect, and `compile` emits Codex-shaped output — `AGENTS.md` (plain markdown) and minimal `SKILL.md` (`name`/`description` only, driven by `dialect.skillFrontmatterKeys`), with Claude Code output byte-identical (the dogfood integrity hash is the guardrail).

**Subagents are a deliberate boundary, not a gap.** A Codex subagent is an `[agents.<name>]` TOML concurrency table (`max_threads`/`max_depth`), not a tool-contract file. vigiles's `agent()` doesn't map onto it, so it isn't compiled to Codex (it is still _verified_). The loader reads Codex's TOML manifest format-aware, so its `[mcp_servers]` table is detected like CC's JSON `mcpServers`.

² **Codex is registered and experimental** ([what the probes cover](#what-the-codex-probes-cover)): registered in the CLI's adapter registry (the CLI picks it for a repo with a `.codex/config.toml`; an `AGENTS.md` alone is shared and does not decide; see [How the CLI picks a harness](#how-the-cli-picks-a-harness)) and exported as `vigiles/harness/codex`. **The deterministic Test tier runs text turns and scripted shell calls through the public API** (see the table above) — `runHarnessTest(codexAdapter, spec)` drives real `codex exec` against the OpenAI Responses mock (`src/adapters/codex/mock-model.ts`), keylessly. The request shape and SSE were captured from live traffic, not guessed. **Trigger-rate IS usable** through the public API — `defineEval({ measureTriggerRate: spec, evalDriver: paid_codexEvalDriver })`, with `paid_codexEvalDriver` exported from `vigiles/harness/codex` — but the number is **experimental** (`CODEX_TRIGGER_RATE_EXPERIMENTAL`, printed as a loud caveat on every run): Codex has no skill-selection event, so firing is inferred from a `SKILL.md` read, which is wrong in both directions (a cached skill is not re-read → false negative; an exploratory read is not a fire → false positive). Treat it as directional, not a measurement. **`paid_runEval` still has no public dispatch**: `paid_runEval(spec)` always drives Claude Code, and neither the Codex runner nor the `runEvalWith(spec, runner)` seam that would take it is exported.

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
