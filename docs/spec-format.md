# Spec Format Reference

vigiles specs are TypeScript files (`*.spec.ts`) that compile to markdown instruction files. The spec is the source of truth; the markdown is a build artifact.

## Why a spec? — what markdown can't do

Be honest about what a spec is **not** for. The reference checks — does this
`file()` exist, is this linter rule enabled, is this `cmd()` a real script — do
**not** need a spec. vigiles runs them on a plain CLAUDE.md via inline
[`<!-- vigiles:enforce -->` comments](verifying-instruction-files.md#markdown-mode-the-zero-setup-floor), on purpose, as the
on-ramp. If verification is all you want, **stay in markdown**.

A spec earns its place when you cross from **declaring** your harness to
**testing it as code** — the things a string format structurally cannot give you:

1. **A typed _contract with structure_, not a string.** A subagent's
   `result(okShape, errShape)` is a discriminated union of typed fields. It
   compiles to a `vigiles:ok`/`err` block the runtime emits and a test parses with
   **`experimental_assertAgentOk`** — a real assertion, **no LLM judge** (see
   [railway-subagents.md](railway-subagents.md)). A frontmatter `description:` is a
   flat string; it can't carry a multi-field outcome, and a test has nothing
   deterministic to parse. **This is the differentiator** — the substrate the
   [Test](harness-testing.md) and [Eval](evals.md) tiers build on.
2. **Checked by a compiler you already run.** Tool names and rule IDs get a red
   squiggle at edit time via the generated `.d.ts`, before any vigiles command.
   (The JSON-Schema generator gives frontmatter LSP autocomplete too, so this part
   is _partially_ replicable in YAML — but only for flat name fields, not a
   structured contract.)
3. **It compiles and composes.** One spec → CLAUDE.md _and_ AGENTS.md
   byte-identical; `railway()`/`delegate()` resolve targets across sibling specs at
   compile time. Markdown is inert per-file text — it can't fan out or compose.

So: **markdown declares; a spec is testable as code.** Reach for a spec exactly
when you want `result()` → `experimental_assertAgentOk`. The rest is the field reference.

### Enforce vs. verify

A spec gives you a `tools` allowlist and a `purity` floor. It's tempting to read
those as "the same thing the tests check, twice." They are **not** — they answer
different questions:

| Layer              | What it is                                                                              | When it runs            | What it guarantees                                                            |
| ------------------ | --------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| **Enforce** (gate) | the `purity` floor / `tools` allowlist → a `PreToolUse` rail that **denies** a bad call | **runtime**, every call | the disallowed action is **impossible in the loop** — deterministic, no model |
| **Verify** (test)  | `experimental_assertAgentOk`, `check.writes`, `check.tool(…, { max: 0 })`               | **author-time / CI**    | the harness **does its job** and **stays in its lane** — a different property |

The gate **prevents**; the test **proves behaviour**. A test is not re-checking
the gate — you use `check.tool(…, { max: 0 })` / `check.writes({ none })` to verify a _prose_ instruction that
has no runtime enforcement (can the agent be talked out of it?), or to assert the
wiring fires, never to second-guess `decidePurityGate`. Where you have a floor,
trust it: it's a structural guarantee, not a probabilistic one. Where you only
have prose, the test is how you find out it leaks — and that's the signal to add a
floor. See [harness-testing.md](harness-testing.md).

## CLAUDE.md Specs

Use `claude()` to define a CLAUDE.md spec. Export it as the default export.

```ts
import { instructionFile, enforce, guidance, file, cmd, ref, prose } from "vigiles/spec";

export default instructionFile({
  target: "CLAUDE.md",          // or "AGENTS.md", or ["CLAUDE.md", "AGENTS.md"]
  sections: { ... },
  commands: { ... },
  rules: { ... },
  maxSectionLines: 30,          // optional: cap per-section line count
  layout: "headed",             // optional: "verbatim" keeps each section exactly as written
});
```

### `target`

`string | string[]` -- Output filename(s). Defaults to `"CLAUDE.md"`. Also used as the `# Heading` in compiled output. Pass an array to compile one spec to multiple targets:

```ts
target: ["CLAUDE.md", "AGENTS.md"],  // emits both from one spec
```

### `sections`

`Record<string, string | InstructionFragment[]>` -- Named prose sections. Each key becomes a `## Heading` in the compiled output (first letter uppercased). Values are either plain strings or tagged templates via `prose` with embedded `file()`, `cmd()`, and `ref()` references.

### `layout`

Type: `"headed" | "verbatim"`. It sets how `sections` become the file. It defaults to `"headed"`, which writes `# <target>` and then each section under its `## Heading`. `"verbatim"` writes each section exactly as you gave it, its own heading included, one newline apart, and adds no heading of its own. The key then only names the section.

`init` adopts a hand-written file with `layout: "verbatim"`, so `vigiles compile` writes it back byte for byte, plus the integrity header. A verbatim section may hold its own `#` or `##` heading. The length guard below still applies. `layout` is only valid together with `sections`.

Each section (and each subagent section) is length-guarded at compile time: a single section over a **generous 200-line default** is rejected as a likely content dump (TypeScript types can't bound a string's length, so the cap lives in the compiler — the ESLint `max-len` precedent). Override per spec with `maxSectionLines` (tighter to enforce your own limit, larger for an intentionally long section); `maxTokens` caps the whole compiled file.

### Budget warnings: what the line guard cannot see

Two checks run beside the line guard and, by default, print as **warnings** — they never fail a compile, because a budget that blocks adoption of a file you already have is a budget people turn off. The rule that owns them is [`compile-budget`](rules/compile-budget.md): at `"error"` (set by `"extends": "vigiles:recommended"`) they fail the compile, and so does a budget on the whole Rules section.

| check                   | default               | why                                                                                                                                                                                                                   |
| ----------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| per-entry, `commands`   | **200 characters**    | An entry is a _pointer_ — what the command does, so a reader knows when to run it. The explanation belongs in the script's own header or `--help`, where it is read when someone runs it instead of on every request. |
| per-section, characters | **15 000 characters** | Lines do not measure cost. One real section here was **24 lines and 20 416 characters** — it passed a 200-_line_ gate with two orders of magnitude to spare.                                                          |

Both are tunable (`0` disables) as options of the `compile-budget` rule: `"compile-budget": ["warn", { "maxEntryChars": 300 }]`.

Why these two shapes and not a total: an instruction file grows one unremarkable entry at a time, and nobody removes one. A total tells you "too big" long after you could act, and names no offender; a per-entry budget names the row at the moment it is added. For the whole-file number — everything the harness loads _without being asked_, which is the figure that actually bills you — run `vigiles audit` and read `Always-loaded instructions`; the rule [`context-creep`](rules/context-creep.md) checks it against the harness's own limit, and above the limit stops it growing past the baseline `vigiles lint --update-baseline` records; to cap it outright set `max`.

<!-- vigiles:ignore -->

```ts
sections: {
  architecture: `Three rule types: enforce(), guard(), and guidance().`,
  setup: prose`See ${file("docs/setup.md")} and run ${cmd("npm install")}.`,
}
```

### `keyFiles` (deprecated)

**Deprecated — removed in the next major. Move each entry where it belongs, then remove `keyFiles` from your spec.** `Record<string, string>` mapping file paths to descriptions, compiled to a `## Key Files` list in the instruction file that loads on every request. It still compiles (each path verified via `existsSync`), and [`deprecated-key-files`](rules/deprecated-key-files.md) warns on every spec that uses it. For each entry, the first that fits: delete it if the file's header, the docs or the path already say it; move a fact about one file into that file's header comment; move a rule for one folder into that folder's nested `CLAUDE.md` (its own `<folder>/CLAUDE.md.spec.ts`); keep a one-line `file()` pointer in a `prose` section (verified the same way) only if nothing else would lead an agent to the file. [Migration guide →](rules/deprecated-key-files.md)

### `commands`

`Record<string, string>` -- Commands mapped to descriptions. `npm run <script>` and `npm <lifecycle>` commands are verified against `package.json` scripts at compile time. Compiles to a bullet list under `## Commands`.

```ts
commands: {
  "npm run build": "Compile TypeScript to dist/",
  "npm test": "Build and run all tests",
}
```

### `rules`

`Record<string, Rule>` -- Rule ID mapped to an `enforce()`, `guard()`, or `guidance()` rule. The ID is kebab-cased by convention and is converted to a Title Case `### Heading` in compiled output. See [Rule Types](#rule-types) below.

## SKILL.md Specs

Use `experimental_skill()` to define a SKILL.md spec. Compiles to markdown with YAML frontmatter.

```ts
import { experimental_skill, file, cmd, ref, prose } from "vigiles/spec";

export default experimental_skill({
  name: "example-skill",
  purity: "dangerously-unrestricted",
  description: "Example skill for illustration",
  argumentHint: "<some argument>",
  disableModelInvocation: true,
  body: prose`
    Check ${file("eslint.config.ts")} for existing rules.
    Run ${cmd("npm test")} to verify.
    See ${ref("skills/other/SKILL.md")} for format.
  `,
});
```

| Field                    | Type                                                | Required | Description                                                                                                        |
| ------------------------ | --------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `name`                   | `string`                                            | yes      | Skill name (used in YAML frontmatter)                                                                              |
| `description`            | `string`                                            | yes      | Short description (frontmatter) -- the trigger surface, keep it short                                              |
| `argumentHint`           | `string`                                            | no       | Hint for the argument (frontmatter)                                                                                |
| `inputs`                 | `SkillInput[]`                                      | no       | Typed inputs via `input(name, hint)` -- compile to argument-hint + an `## Arguments` section                       |
| `disableModelInvocation` | `boolean`                                           | no       | Disable model invocation flag (frontmatter)                                                                        |
| `tools`                  | `string[]`                                          | no       | Allowed-tools contract (built-in or `mcp__server__tool`); omit = inherit all                                       |
| `purity`                 | `"pure" \| "bounded" \| "dangerously-unrestricted"` | no       | Side-effect floor; required when the spec compiles to a file (see [Purity & effects](#purity--effects))            |
| `steps`                  | `SkillStep[]`                                       | no       | Gated pipeline via `step(do, { gate, retry })` -- compiles to `## Steps`. Use this OR `body`                       |
| `result`                 | `Gate`                                              | no       | Terminal postcondition gate (`cmd()`/`file()`/`project()`); compiles to `## Result`                                |
| `context`                | `"fork"`                                            | no       | Run as a forked subagent -- the prerequisite for `output`                                                          |
| `agent`                  | `string`                                            | no       | Subagent type a fork starts (`general-purpose` when omitted) -- **requires `context:"fork"`**                      |
| `model`                  | `string`                                            | no       | Model alias, full model id or `inherit`; on a fork it is the subagent's model, inline it is the turn's model       |
| `output`                 | `OutputContract`                                    | no       | A `result(okShape, errShape)` typed outcome -- **requires `context:"fork"`** (see [Railway](railway-subagents.md)) |
| `body`                   | `string \| InstructionFragment[]`                   | yes\*    | Instruction body -- plain string or tagged template (\*or use `steps`)                                             |
| `maxInlineCodeLines`     | `number`                                            | no       | Warn (non-blocking) when an inline fenced code block is longer than this, nudging it into a `file()` (default 20)  |

## Subagent (agent) Specs

Use `agent()` to define a subagent (`agents/<name>.md`) — a delegated worker with a
verified **tool contract** and, optionally, a typed **railway outcome**. The full
guide (typed outcomes, composing flat workers with `railway()`/`delegate()`,
asserting deterministically) is **[railway-subagents.md](railway-subagents.md)**;
this is the field reference.

<!-- vigiles:ignore -->

```ts
import { experimental_agent } from "vigiles/spec";
const { result } = experimental_agent;

export default experimental_agent({
  name: "code-reviewer",
  description: "Review a diff for correctness defects.",
  model: "opus",
  color: "pink",
  tools: ["Read", "Grep"], // allowlist — already excludes Write/Edit
  purity: "pure", // read-only floor, checked at compile
  output: result(
    { defects: "string[]", summary: "string" },
    { reason: "string" },
  ),
  body: "You are a careful code reviewer…",
});
```

> **`tools` vs `disallowedTools` — use ONE.** `tools` is an _allowlist_ (only these);
> `disallowedTools` is a _denylist_. Under a `tools` allowlist a tool not listed is
> already unavailable, so `disallowedTools` would be **redundant**. Reach for
> `disallowedTools` only when there's **no** allowlist (the agent inherits all tools)
> and you want to subtract a few — e.g. `experimental_agent({ name, description, disallowedTools: ["Bash"] })`.

| Field             | Type                                                | Required | Description                                                                                                 |
| ----------------- | --------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `name`            | `string`                                            | yes      | Subagent name (frontmatter; the dispatch handle)                                                            |
| `description`     | `string`                                            | yes      | What it does — read by the orchestrator to decide when to delegate                                          |
| `model`           | `string`                                            | no       | Model alias (`"sonnet"`/`"opus"`/`"haiku"`/`"inherit"`)                                                     |
| `color`           | `string`                                            | no       | Subagent UI colour (frontmatter)                                                                            |
| `tools`           | `string[]`                                          | no       | Allowed-tools contract — **verified** (typo/never-available flagged). Omit = inherit all                    |
| `disallowedTools` | `string[]`                                          | no       | Deny-side contract — verified close-typo (a typo'd entry blocks nothing)                                    |
| `purity`          | `"pure" \| "bounded" \| "dangerously-unrestricted"` | no       | Side-effect floor; required when the spec compiles to a file (see [Purity & effects](#purity--effects))     |
| `output`          | `OutputContract`                                    | no       | `result(okShape, errShape)` typed outcome → `## Output contract`; testable via `experimental_assertAgentOk` |
| `sections`        | `Record<string, string \| InstructionFragment[]>`   | no       | Named `##` system-prompt sections (same verified-ref rules as a CLAUDE.md)                                  |
| `rules`           | `Record<string, Rule>`                              | no       | Rules the worker must follow → `## Rules`                                                                   |
| `body`            | `string \| InstructionFragment[]`                   | no       | The lead "You are…" prose before any sections                                                               |

## Purity & effects

`purity` declares a unit's **side-effect floor**, enforced at compile (the tool
contract can't be looser than the floor), and at runtime where you wire the
PreToolUse gate:

| Level                        | Allows                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| `"pure"`                     | read-only tools only (no Write/Edit/Bash side effects)                                                    |
| `"bounded"`                  | + tools whose name bounds the effect (Write/Edit…); bars shells, agent starters, MCP/unknown, inherit-all |
| `"dangerously-unrestricted"` | no enforcement (the loud-at-the-declaration escape hatch)                                                 |

`"pure"`/`"bounded"` require an explicit `tools` list — an absent list inherits ALL
tools and is a violation. A wildcard entry (`tools: ["*"]`) is refused at every
level: write the tools out, or omit the list to inherit them. An agent's
`tools: []` compiles to an explicit empty `tools:` line, so the agent has no
tools; it is not dropped and read as "inherit all".

### Required on a compiled file

A skill or subagent spec that compiles to a file must declare `purity`. Without
it, `vigiles compile` exits `1`, writes nothing, and prints the choices, the
narrowest first:

```
A skill compiled to a file must declare `purity`; vigiles never chooses it for you.
Its declared tools fit this level, the narrowest that compiles:
  purity: "pure",
Keeping how it runs today is an attestation only the skill's owner makes (an agent asks them first):
  purity: "dangerously-unrestricted",
```

The narrowest level is a suggestion only: the level the declared `tools` would
compile at, shown when one exists. When none fits, the message says to narrow
the `tools` or keep the file hand-written instead.

**Why.** An undeclared level used to mean "no promise, and nothing says so". A
compiled file now ends in one of three states: it lints and audits clean, it
carries its author's stamped `dangerously-unrestricted` opt-out, or it does not
compile. Writing the opt-out is the author accepting what the unit can reach;
`vigiles lint` and `vigiles audit` then stop reporting the trifecta the session
hands it (see [lethal-trifecta](rules/lethal-trifecta.md#the-authors-opt-out)).

The requirement follows the harness, not the spec: it applies where the selected
harness reads that kind of file. Codex reads no subagent files, so a subagent
spec compiled for Codex is not held to it. Agents declared inline in a pipeline
compile to no file of their own and are not held to it either.
`vigiles init` writes no spec for a hand-written skill or subagent, neither on a
bare run nor with `--target=`: the spec would need a `purity`, and the
`dangerously-unrestricted` opt-out is the author's to write, never vigiles's.
The file stays hand-written, and `lint` and `audit` keep reporting the trifecta
it holds. To manage it as a spec, write the spec yourself with the `purity` you
choose.

### A level the trifecta defeats

`pure` and `bounded` promise a side-effect surface. Compile also refuses a
declared level that still leaves all three
[lethal-trifecta](rules/lethal-trifecta.md) legs standing, with the same reading
`vigiles lint` uses:

| Refused                                                                                                        | Why                                                                                                                             | Cures                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| a `pure`/`bounded` skill that runs inline, or forks with no `agent`, and whose `disallowedTools` closes no leg | it runs with the session's tools, whatever its own `tools` list says; a fork that names no agent starts one that holds them all | [fence it](skills.md#pure-skills--purity--experimental) with `harnesses`, deny a whole leg in `disallowedTools`, or declare the opt-out |
| a `pure`/`bounded` skill that forks into an agent compile does not write (`agent: "Explore"`)                  | compile cannot bound that agent's tools, and lint flags a fence it cannot read                                                  | fence it with `harnesses`, or declare the opt-out                                                                                       |
| a `bounded` subagent whose explicit `tools` hold all three legs                                                | the contract itself declares the exfiltration path                                                                              | drop a leg from `tools`, or declare the opt-out                                                                                         |

A user-invoked skill (`disableModelInvocation: true`) is not refused: only a
person starts it, so attacker content cannot select it. On a harness with no
skill fence (Codex), no skill is refused for the trifecta, forked or not,
because lint reports none there.

### Three layers of enforcement

The same floor is enforced at three points, weakest-author-effort first:

| Layer                | When                         | How                                                                                                                       |
| -------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Type** (authoring) | your spec's own `tsc`        | A typed `agent`/`skill` rejects a bad `purity`×`tools` combination at **edit time**, before any vigiles command runs.     |
| **Compile**          | `vigiles compile`            | `purityViolations` re-checks the declared `tools` against the floor and fails the compile.                                |
| **Runtime** (gate)   | every tool call, in the loop | the `PreToolUse` purity gate (`decidePurityGate`) denies a bad **live** call, once you wire `vigiles hook-runtime agent`. |

**The type layer is opt-in by import** and a strict ADDITION — it never replaces
the compile check, which stays the universal backstop. Import `agent` /
`skill` from **`vigiles/harness/claude-code`** to get the compile-time type error against
the Claude Code tool catalog:

```ts
import { experimental_agent } from "vigiles/harness/claude-code";

experimental_agent({
  name: "r",
  description: "…",
  purity: "pure",
  tools: ["Read", "Bash"],
});
//                                                              ^^^^^^ tsc error — Bash is side-effecting
experimental_agent({
  name: "f",
  description: "…",
  purity: "bounded",
  tools: ["Read", "Write", "Edit"],
}); // OK — bounded admits file edits
experimental_agent({
  name: "s",
  description: "…",
  purity: "bounded",
  tools: ["Read", "Bash"],
});
//                                                              ^^^^^^ tsc error — no name bounds what Bash runs
experimental_agent({
  name: "x",
  description: "…",
  purity: "bounded",
  tools: ["mcp__s__t"],
});
//                                                              ^^^^^^^^^^^ tsc error — MCP is unknown-effect
```

The **core** `agent` / `skill` (from `vigiles/spec`, the default import) stay
**harness-agnostic and unconstrained** — they accept any `tools` at any purity,
and rely on the compile check. That check is what changed: compile now refuses a
`bounded` unit that lists a shell or an agent starter (`Bash`, `PowerShell`,
`Monitor`, `Agent`, `Task`, `Skill` on Claude Code; `shell` on Codex; `bash` and
`task` on OpenCode), and it reads an entry such as `"Write(a), Bash"` as the two
tools the harness runs. Move such a unit to `dangerously-unrestricted`, or drop the tool.

> **Why `bounded` refuses a shell.** `bounded` promises a side-effect surface you
> can list from the tool names. `Write` and `Edit` touch files. `Bash`,
> `PowerShell` and `Monitor` run any command, and `Agent`, `Task` and `Skill` start
> work with tools of their own, so no name bounds what they do. The runtime gate
> can still tell a read-only command from a mutating one, but nothing installs it
> by default, so the floor does not count on it. A unit that needs a shell
> declares `purity: "dangerously-unrestricted"`. On Codex the same holds for
> `shell`. The list is each harness's `unboundedTools` (see
> [authoring an adapter](authoring-an-adapter.md)); on Claude Code its type is
> `ClaudeCodeUnboundedTool` ([reference](api/harness-claude-code.md#typed-spec-builders)).

## Reference Helpers

Reference helpers create branded types that the compiler validates at compile time.

### `file(path)`

Returns a `FileRef` containing a `VerifiedPath`. The path is verified to exist via `existsSync` at compile time. Compiles to a backtick path in markdown: `` `path/to/file.ts` ``.

### `cmd(command)`

Returns a `CmdRef` containing a `VerifiedCmd`. For npm commands, the script is verified against `package.json` at compile time. Compiles to a backtick command: `` `npm run build` ``.

### `ref(path)`

Returns a `SkillRef` containing a `VerifiedRef`. The path is verified to exist at compile time. Compiles to a markdown link: `[dirname](path)`.

### `dir(path)`

Returns a `DirRef` containing a `VerifiedDir`. The path is verified at compile time to exist **and be a directory** (a `dir()` pointing at a file is an error). Compiles to a backtick path: `` `src/core` ``. Use it so a spec that names a directory proves it's really there — the "architecture floats free" fix, where a plain string in prose rots silently.

### `glob(pattern)`

Returns a `GlobRef` containing a `VerifiedGlob`. The pattern is verified at compile time to match **at least one path** (`*` / `**` syntax, dotfiles included). Compiles to a backtick pattern: `` `src/**/*.test.ts` ``. Use it to prove a class of files exists where the instructions claim (e.g. tests, configs).

### `prose`

Tagged template literal that interleaves strings and refs. Use it for `sections` values in `claude()` or the `body` of `skill()`. A single prose section over a generous default (200 lines) is rejected as a likely dump — override with `maxSectionLines`, or split / move detail into a `file()`.

### Outcome & pipeline builders

- `result(okShape, errShape)` — a subagent's (or forked skill's) typed `Result<ok, err>` outcome. Field types: `"string" | "number" | "boolean" | "string[]"`. Full guide: **[railway-subagents.md](railway-subagents.md)**.
- `railway({ name, steps, recover, onError })` + `delegate(agent, task?)` — compose flat subagents into a success track with bounded recovery. See [railway-subagents.md](railway-subagents.md).
- `input(name, hint)` / `step(do, { gate, retry })` / `project(role)` — a skill's typed inputs, gated pipeline steps, and portable command gates.

```ts
prose`Check ${file("tsconfig.json")} then run ${cmd("npm test")}.`;
// Returns InstructionFragment[] -- the compiler renders and validates each ref.
```

## Rule Types

Three builders cover three kinds of constraints. The split mirrors a useful mental model for what a rule actually _is_:

- **Process rules** (build commands, env, package managers) — covered by `guard()` (reactive) and runtime hook policies elsewhere.
- **Source rules** (code patterns, style, API conventions) — covered by `enforce()` delegating to ESLint / Ruff / Clippy / etc.
- **Architectural rules** (boundaries, layering, file pairing) — covered by `enforce()` delegating to ast-grep / Dependency Cruiser / Steiger via the same `enforce()` API.
- **Prose-only intent** (anything semantic that can't be checked mechanically) — covered by `guidance()`. Lives in the spec for humans and agents to read; no compile-time verdict.

When you're writing a new rule, ask first which category it falls into. If the answer is "I'm not sure how to mechanically check it," that's a `guidance()` rule. If the answer is "some external tool already does this," that's an `enforce()` rule. If it's "vigiles itself should check this at compile or lint time," that's `enforce("vigiles/<name>", ...)` against the built-in catalog (currently `vigiles/orphan-docs`).

### `enforce(ref, why, options?)`

Declares a rule delegated to an external linter or to a vigiles-internal check. The `ref` accepts template literal types:

- `${BuiltinLinter}/${string}` where BuiltinLinter is `eslint`, `stylelint`, `ruff`, `clippy`, `pylint`, `rubocop`, `cedar`, `detekt`, `ktlint`, `checkstyle`, or `golangci-lint`
- `@${scope}/${rule}` for scoped ESLint plugins (e.g., `@typescript-eslint/no-explicit-any`)
- `vigiles/${string}` for vigiles-internal assertions (e.g., `vigiles/orphan-docs`)

At compile time, vigiles verifies the rule exists and — for external linters — is enabled in the project's config. For Cedar, presence in a `.cedar` file counts as enabled. For `vigiles/<id>`, existence is checked against a built-in catalog and the actual check runs at lint time. For ESLint, plugins are read from the config ESLint resolves (so a plugin declared inline in a flat config is found), and the enabled state is read across every `files` block, not one file.

A rule compile **verified** renders as `**Enforced by:** ` followed by the rule reference in backticks. Every other `enforce()` renders as `**Claimed (unverified):** ` with the same reference, is left out of the "linter-verified" count, and gets one warning line saying why. That covers `{ verify: false }`, `verifyLinters: false`, a per-linter `false`, catalog-only mode, a rule that exists but that no config block sets, and a linter whose config state vigiles cannot read. A rule that does not exist, or that the config turns off, is still a compile error.

```ts
rules: {
  "no-console-log": enforce("eslint/no-console", "Use structured logger."),
  "no-print": enforce("ruff/T201", "Use logging module."),
  "shell-allowlist": enforce("cedar/shell-allowlist", "Only npm test / npm build via shell."),
  "no-orphan-docs": enforce("vigiles/orphan-docs", "Every doc must be referenced."),
}
```

**How much of the rule the compiled file carries** — `render`:

| `render`         | compiled output                                    |
| ---------------- | -------------------------------------------------- |
| `"full"` default | `**Enforced by:**` and the whole `why`             |
| `"line"`         | `**Enforced by:**` and the first sentence of `why` |
| `"id"`           | `**Enforced by:**` only                            |

A rule a linter already enforces does not need its reasoning in every request: the linter holds the rule, and the prose is a second copy that costs tokens and can drift. A short form keeps the rule whole in the spec, so `lint`, coverage, the `audit` rule map and the `**Enforced by:**` marker all still work. The integrity hash is taken over the compiled file, so it covers what the model actually sees.

`details` (a `file()`) and an optional `anchor` link to where the long text lives, rendered as `[Details](path#anchor)`. `compile` fails if the file does not exist, or if the anchor is neither a heading in it (GitHub's slug) nor an explicit `<a id="…">`.

```ts
rules: {
  "no-console": enforce("eslint/no-console", "Use the structured logger. Console output is lost in CI.", {
    render: "line",
    details: file("docs/rules/logging.md"),
    anchor: "why-not-console",
  }),
}
```

### `guidance(text, options?)`

Declares a prose-only rule with no mechanical enforcement. Guidance rules still participate in the monotonicity proof system: once a rule exists, it can be strengthened ( `guidance` → `enforce` ) but never weakened or removed without an explicit allowlist.

```ts
rules: {
  "prefer-composition": guidance("Prefer composition over inheritance."),
}
```

Compiles to: `**Guidance only** -- <text>`.

With `details` (and optionally `anchor`), the long text lives in a file and the compiled rule is the statement plus a verified link — `**Guidance only** -- <text> [Details](path#anchor)`. Same verification as for `enforce()`:

```ts
rules: {
  "small-prs": guidance("Keep pull requests small.", {
    details: file("docs/rules/small-prs.md"),
  }),
}
```

### `guard(options, description)`

Declares a reactive rule that runs a command when watched files change. Used to wire spec-driven automation into agent hook engines (Claude Code PostToolUse, etc.) — the spec is the single source of truth for "what file changes trigger which command."

```ts
rules: {
  "recompile-on-spec-change": guard(
    { watch: "*.spec.ts", run: "npx vigiles compile" },
    "Recompile instruction files when any spec changes.",
  ),
  "regen-types-on-config-change": guard(
    {
      watch: ["eslint.config.*", "package.json", "pyproject.toml"],
      run: "npx vigiles generate types",
    },
    "Regenerate types when linter configs or package.json change.",
  ),
}
```

`watch` is a single glob pattern or an array. `run` is a shell command. Compiles to `**Guard:** ` followed by the watch pattern(s) and the command, plus the rationale on the next line.

## Branded Types

`VerifiedPath`, `VerifiedCmd`, and `VerifiedRef` are branded string types (`string & { readonly [__brand]: "..." }`). They distinguish compiler-verified references from raw strings.

- `file()` produces `FileRef` containing `VerifiedPath`
- `cmd()` produces `CmdRef` containing `VerifiedCmd`
- `ref()` produces `SkillRef` containing `VerifiedRef`
- `dir()` produces `DirRef` containing `VerifiedDir`
- `glob()` produces `GlobRef` containing `VerifiedGlob`

The compiler only accepts these branded types in path-sensitive positions. This prevents passing unverified strings where a verified reference is expected -- the TypeScript compiler catches the error at authoring time.

## Configuration

Configuration is JSON, in `.vigilesrc.json` at the repository root; every key is
in the [configuration reference](configuration.md). (Earlier docs described a
`vigiles.config.ts` with `defineConfig()`; nothing ever loaded that file, and
`defineConfig` is no longer exported.)

### Orphan-docs configuration

The orphan-docs check flags markdown files that no other markdown references. It is **opt-in**: it runs only when your `.vigilesrc.json` declares an `orphans` block, because "unreferenced" only signals rot in a hand-cross-linked corpus — not in a nav-managed doc site (Docusaurus/MkDocs), where the page graph lives in config. Its `include` defaults to `docs/`; add your own dirs (e.g. an internal `research/` notes tree) explicitly:

```json
{
  "orphans": {
    "include": ["docs/**/*.md", "wiki/**/*.md", "handbook/**/*.md"]
  },
  "overrides": [
    {
      "files": ["docs/legacy/**", "**/draft-*.md"],
      "rules": { "orphan-docs": "off" }
    }
  ]
}
```

- `include` — glob patterns of `.md` files to scan. Defaults to `["docs/**/*.md"]`. Set to `[]` to opt in but scan nothing.
- To skip some docs, turn `orphan-docs` off for their paths with an [`overrides`](configuration.md#overrides) entry.

`node_modules/**`, `dist/**`, `.vigiles/**`, and `.git/**` are always excluded.

## Hash Verification

Every file vigiles compiles carries a SHA-256 hash that vigiles wrote when it generated the file: an instruction file (CLAUDE.md, AGENTS.md) on its first line, a skill (`SKILL.md`) or a subagent file right after its frontmatter:

```html
<!-- vigiles:sha256:c92312d638af04cf compiled from CLAUDE.md.spec.ts -->
```

The hash covers the full compiled content (excluding the hash line itself), truncated to 16 hex characters.

### `vigiles lint`

`vigiles lint` recomputes the hash from the current file contents and compares it to the stored value. If they don't match, **someone (or something) edited the compiled file directly** instead of editing the `.spec.ts` source, and `lint` reports the file as modified. This ensures the spec remains the source of truth. `lint` also reports linter rule coverage gaps and suggests guidance rules that could be upgraded to `enforce()`.

### It is not a rule

Integrity is a fixed check, like a parse error in a linter: it always runs, it cannot be turned off or lowered to a warning, and a mismatch always makes `lint` exit `2`. A stamp that no longer matches means the file no longer says what its spec says, so nothing `lint` reports about that file can be trusted until the two agree again.

A mismatch is not a finding: it is counted apart, as `fatal`, in the summary line and in `--json`.

Compiled skills and subagents are checked wherever the harness reads them, `.claude/skills/` and `.claude/agents/` included. `vigiles audit` reads the same verdict and lists a hand-edited skill or subagent on its Structure ring, as advisory.

A file with no stamp is hand-written: it has nothing to check, and `lint` counts it on one `ℹ` line instead of listing it.

### What you'll see

```
Integrity check:

  ✓ CLAUDE.md (from CLAUDE.md.spec.ts)
  ✗ AGENTS.md was edited after it was compiled from AGENTS.md.spec.ts: make the change in the spec and run `vigiles compile AGENTS.md.spec.ts`, or keep the edit and run `vigiles eject AGENTS.md` to make the file hand-written
```

### The two cures

- **Keep the spec.** Make the change in the `.spec.ts` and run `vigiles compile <spec>`; the compiled file is regenerated with a fresh stamp.
- **Keep the edit.** Run `vigiles eject <file>`: the stamp is removed and the file becomes hand-written markdown that you own.

### A config that still sets `integrity`

Earlier releases had an `integrity` rule. A `.vigilesrc.json` that still sets it keeps loading: the key is ignored and `lint` prints one warning line asking you to remove it.

### What about stale specs?

Integrity catches hand-edits, not staleness. For "did the spec change but compile wasn't re-run?", the answer is:

- **Use `guard()`**: declare a guard rule that runs `vigiles compile` whenever any `.spec.ts` changes. The compile step runs at edit time (Claude Code hook) or commit time (husky), so committed markdown is always fresh.
- **Use CI**: run `vigiles compile` then `git diff --exit-code`. If the diff isn't empty, someone forgot to recompile.
- **Use `enforce()` / `file()` / `cmd()`**: these already catch disabled rules, missing files, and removed scripts at compile time.
