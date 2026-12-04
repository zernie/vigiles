# Skills

<!-- vigiles:ignore-file -->

> ⚠️ **`skill()` is experimental.** It compiles, and every gate it emits is
> verified — but it has not been adopted across a real skill corpus yet, and the
> spec shape may change without a major bump. [Status](#status--pending) lists the
> measured gaps, including one that blocks adoption today. Hand-written `SKILL.md`
> (markdown mode, below) is the stable path.

vigiles treats an agent **skill** (a `SKILL.md` procedure) the way it treats a `CLAUDE.md`: verify the deterministic parts at author time, enforce them at run time, and leave prose as prose.

A skill has two kinds of content:

- **Prose** the model executes — probabilistic, never asserted by vigiles.
- **Gates** — deterministic checks (a command, a file, a linter rule, a project role) that vigiles **verifies exist at compile time** and the harness **runs at run time**. A skill is not "done" until its result gate passes.

This is the same probabilistic-vs-deterministic split vigiles applies to rule references, now applied to a skill's _procedure_.

## Authoring a skill

Two on-ramps. They differ by **who owns the file**, not by power: in markdown mode you own `SKILL.md` and vigiles only checks the markers in it; with `skill()` the compiler owns `SKILL.md` and you own the spec it is generated from.

### 1. Markdown mode (no code) — stable

**Write `SKILL.md` prose and drop deterministic gates in as markers.** No spec, no TypeScript. Best for prose authors and the shallow majority of skills.

```md
## Step: Run the tests

Fix failures until the suite is green.

<!-- vigiles:gate "npm test" retry:3 -->

## Result

<!-- vigiles:result "npm test" -->
```

`vigiles lint` verifies each marker's reference against the project, exactly as in inline/frontmatter mode for `CLAUDE.md`. See `docs/verifying-instruction-files.md`.

### 2. Declarative typed spec — `skill({ … })` — experimental

**For a linear skill**, a `SKILL.md.spec.ts` gives typed inputs, a knowledge body, and gated steps that compile to a verified `SKILL.md`:

```ts
import { experimental_skill, cmd, project, prose } from "vigiles/spec";

export default experimental_skill({
  name: "ship-pr",
  purity: "dangerously-unrestricted",
  description: "Run the checks and open a PR once they pass",
  inputs: [experimental_skill.input("branch", "branch to open the PR from")],
  body: prose`## Reference\n\n…domain knowledge the model reads…`,
  steps: [
    experimental_skill.step("Run the linter and fix issues.", {
      gate: cmd("npm run lint"),
    }),
    experimental_skill.step("Run the tests; fix until green.", {
      gate: project("test"),
      retry: 3,
    }),
  ],
  postcondition: project("test"),
});
```

**Why `skill.input` and `skill.step` instead of two more imports.** Both are used only by skill specs; `cmd`, `file`, `project` and `result` are shared with subagents and stay top-level. Hanging the skill-only pair off the builder makes the experimental marking structural for the whole family — you cannot reach `input()` without naming `experimental_skill` first, which a per-name prefix convention could not guarantee. Aliasing at the import, as above, keeps the prefix on the one line that crosses the package boundary and keeps the body readable.

What each field does:

- **`inputs`** compile to the `argument-hint` frontmatter and an `## Arguments` section (`$1`, `$2`, …).
- **`body`** (knowledge) and **`steps`** (procedure) compose — the body renders as a reference section before the gated steps.
- Each step's **`gate`** + optional **`retry`** renders a `vigiles:gate` marker. **`postcondition`** renders the terminal `vigiles:result` marker. (The field was called `result:` until it collided with `result()`, the subagent output contract; the compiled MARKER keeps its name, because every already-compiled `SKILL.md` on disk carries it.)
- Every gate reference is **verified at compile time** (see below).

## Gates and what is verified

A gate is one of:

| Gate                               | Author-time check                   | Run-time                                                                           |
| ---------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------- |
| `cmd("npm test")`                  | npm script exists in `package.json` | run, exit 0 = pass                                                                 |
| `cmd("python scripts/x.py")`       | the script **file** exists          | run, exit 0 = pass                                                                 |
| `file("scripts/validate.py")`      | the path exists                     | exists = pass                                                                      |
| `project("test"\|"build"\|"lint")` | always valid (portable)             | resolves to the **host** project's command (npm / pytest / cargo / go) and runs it |

ℹ️ **`project()` gates are portable.** A skill that runs in many repos should prefer `project("test")` over a hard-coded `npm test`. Missing scripts and files are caught at compile time — the exact "skill silently references a script that doesn't exist" rot that breaks real skills.

**`maxInlineCodeLines`** (default 20): an inline fenced code block longer than this raises a non-blocking **warning** nudging you to move the script into a file referenced by `file()`. This keeps big scripts out of the body for token budget and progressive disclosure. It's advisory, not an error — so adopting a code-heavy skill always compiles.

## Pure skills — `purity` — experimental

A skill's own frontmatter cannot take a tool away. `allowed-tools` pre-approves tools; it does not remove the rest. So a skill that should only read, such as a reviewer or an audit, can still run `Bash` or `Write` when the model decides to. Prose saying "do not edit anything" asks; it does not enforce.

Declare the promise in the spec, and the compiler writes a configuration in which the harness enforces it. `purity: "pure"` is the same promise an agent's [`purity`](spec-format.md#purity--effects) makes: read-only tools only.

```ts
// .claude/skills/review/SKILL.md.spec.ts
import { experimental_skill } from "vigiles/spec";
import { claudeCodeAdapter } from "vigiles/harness/claude-code";

export default experimental_skill({
  name: "review",
  description: "Review the current diff and report problems. Changes nothing.",
  body: "Read the changed files and list the problems you find.",
  purity: "pure",
  harnesses: [
    claudeCodeAdapter.experimental_skillTarget({
      context: "fork",
      agent: { tools: ["Read", "Grep", "Glob"] },
      model: "haiku", // optional: the model the fork runs on
    }),
  ],
});
```

The harness entry takes Claude Code's own words (`context`, `agent`, `model`), so what you write is what Claude Code reads. Compile checks that they keep the promise.

`npx vigiles compile` writes two files, the agent first:

```
.claude/
├── agents/
│   └── review-fence.md      tools: Read, Grep, Glob   (new, stamped)
└── skills/review/
    ├── SKILL.md             context: fork + agent: review-fence + model: haiku
    └── SKILL.md.spec.ts     (yours)
```

**Why two files.** In Claude Code, a skill with `context: fork` runs in a subagent, and that subagent has the tools of the agent its `agent:` line names. Without that line, the fork runs as the general-purpose agent with every tool. The pair is the boundary, so compile writes both, and `lint` fails when either half is missing or no longer matches the spec, and when the spec stops compiling while the pair is still on disk. This is pinned on the real `claude` binary by a test with a control: the same pair with `Bash` added does run `Bash`.

The types are `SkillTarget` and `FencedSkillSpecInput` in [`vigiles/spec`](api/spec.md#types-skills); the Claude Code entry takes `ClaudeCodeSkillOptions` ([`vigiles/harness/claude-code`](api/harness-claude-code.md#typed-spec-builders)); a harness adds its own entry through `SkillFencePort` ([kit](api/harness-kit.md#pure-skills)).

**What compile refuses, writing nothing:**

| Refused                                                                                       | Why                                                                                                                               |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| a tool that writes, runs, fetches, or that vigiles cannot classify                            | `pure` would be false                                                                                                             |
| an entry that is not exactly a tool name (`Read(x)`, `read`)                                  | the agent's `tools:` is one comma-separated line; a pattern could smuggle in a second tool                                        |
| an entry without `context: "fork"`                                                            | an inline skill runs in the main session with all of its tools                                                                    |
| `context: "fork"` without `agent`                                                             | the fork runs as the general-purpose agent, with every tool                                                                       |
| a key the entry or the spec does not have (`purty`)                                           | the spec reaches compile untyped; a misspelt key is an error, not silence                                                         |
| `context`, `agent`, `model`, `tools` or `disallowedTools` at the top level beside `harnesses` | they go in the harness entry, where compile checks them                                                                           |
| `harnesses` without `purity`, or with `purity: "bounded"`                                     | a fence keeps `pure` only, for now                                                                                                |
| the old `access: "read-only"`                                                                 | the message names the new shape                                                                                                   |
| a skill outside `.claude/skills/<name>/SKILL.md`                                              | a plugin's agents need a `plugin:` prefix; elsewhere, no agent lookup is known to apply                                           |
| a skill file another harness also reads (Codex reads `.agents/skills/`)                       | that harness would run it without the boundary; a Codex fence is [#665](https://github.com/zernie/vigiles/issues/665)             |
| a hand-written agent at, or named like, `<name>-fence`                                        | compile never overwrites a file it did not write — even in a directory `exclude` hides, since Claude Code does not read `exclude` |

**What it does not stop.** An agent with the same name from managed settings or the `--agents` flag outranks a project agent; those belong to whoever runs the session. A model can also route around a tool (see [compiled hooks](compiled-hooks.md)), so treat this as a strong default, not a wall. A hand-written `SKILL.md` gets no boundary; the audit's lethal-trifecta check still reads its tool set, and grades a fenced skill by its agent's `tools:` ([how](rules/lethal-trifecta.md#a-skill-that-runs-in-its-own-agent)).

## The emit channel: a skill returns a typed result by calling a tool — experimental

⚠️ **`experimental_emitTool`: the shape is not settled.** The prefix is on every
call site, so no one has to have read this page to know that. What this page adds
is _why_: the measurements behind the channel, and the conditions that would
retire the prefix.

Import it from the package root:

```ts
import { experimental_emitTool, experimental_assertEmittedOk } from "vigiles";
```

It sits beside `parseAgentResult` / `experimental_assertAgentOk`, which are its twins on the
other delivery shape — a comparison the [choosing a channel](#choosing-a-channel)
section below makes directly.

### The problem it addresses

A typed result (`output:` + `result()`) is valid **only on a forked skill**. `vigiles compile` hard-errors `output-without-fork` on every other one, and that is deliberate: an inline skill is spliced into the conversation, so it has no call→return boundary and therefore no return value to type.

A **tool call needs no return boundary**. The skill does not _return_ the structure — it _emits_ it, mid-conversation, and the call lands in `Trace.toolCalls`. The objection that grounds the exclusion does not apply to this delivery. It is the same `OutputContract`, reached a different way.

<!-- vigiles:check -->

```ts
import { experimental_emitTool } from "vigiles";
// `result()` builds the contract and lives on the authoring surface, not the
// testing one — two doors on purpose, and the reason this line is easy to forget.
import { experimental_agent } from "vigiles/spec";
const { result } = experimental_agent;

const CONTRACT = result(
  // `["CUT", "MERGE", "KEEP"]` is an ENUM — the permitted values travel with the tool
  // definition, so the model sees them even if it skimmed the prose around them.
  { verdict: ["CUT", "MERGE", "KEEP"], count: "number", report: "string" },
  { reason: "string" },
);

const emit = experimental_emitTool(CONTRACT);
//  emit.instruction — paste into the skill body, in place of a prose "report your verdict"
//  emit.tool        — the JSON-Schema tool definition, served from your own MCP server
```

In a test the emission is read back off the trace, not off stdout:

```ts
const v = experimental_assertEmittedOk(trace.toolCalls, CONTRACT);
assert.equal(v.verdict.startsWith("BLOCKED"), true);
assert.ok(v.count > 0); // `count` is a number because the contract said so
```

### How a wrong emission is caught

The reader is **total**: every way an emission can fail to satisfy the contract has its own
branch with its own reason. There is no "it happened to look fine" path.

| what the model did                             | what you get back                                                                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| never called the tool                          | `malformed` — `no \`emit_result\` tool call in the run`                                                                                    |
| called it twice                                | `malformed` — `called 2 times; the contract is exactly once`                                                                               |
| called it with no object argument              | `malformed` — `carried no object argument`                                                                                                 |
| omitted `track` (or sent something else)       | `malformed` — `has no \`track\` of "ok" or "err"`                                                                                          |
| declared a track, sent no payload for it       | `malformed` — `declared track "ok" but carried no \`ok\` object`                                                                           |
| sent a payload that misses or mistypes a field | `malformed` — `ok payload: field "verdict" should be "CUT" \| "MERGE" \| "KEEP"`                                                           |
| **the call itself was denied or errored**      | `malformed` — `errored or was denied; nothing reached the server. Check the tool's permissions and the exact spelling in \`allowedTools\`` |

The last row is worth dwelling on, because until 2026-08-19 it was a **silent success**: the
reader filtered calls by name and never looked at `ToolCall.isError`, so a permission-denied
call carrying a valid payload returned `ok` for an emission the server never received. A
wrong `allowedTools` spelling is the likely cause, not an exotic one — MCP names are
host-mangled (`mcp__plugin_<plugin>_<server>__emit_result` on Claude Code, two segments on
Codex), so getting it wrong is easy.

Two neighbouring collapses are avoided on purpose: a denied call is **not** reported as "no
call" (that sends you to the skill's instructions when the fault is in permissions), and a
retried denial is **not** reported as "called twice" (a true signal under a false name). A
successful call alongside a denied one is one successful emission — the contract was met.

**What none of this catches: whether the emitted result is TRUE.** The channel checks form.
A skill that emits `verdict: "KEEP"` about work it never did is well-formed and wrong, and
no schema can say otherwise. Gating on an emitted verdict was measured and rejected —
self-report disagreed with a judged check in 45–75.8% of runs.

### Choosing a channel

Both channels deliver **exactly one** result. That is easy to miss, because
"emit" sounds like a stream: it is not, and the reader treats a second call as a
defect (`called 2 times; the contract is exactly once`). So the choice between
them is **not** about how many results you have.

It is about whether the skill has a place to return to.

|                            | `output:` + `result()`                                                                    | `experimental_emitTool`                                     |
| -------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **How the result travels** | the skill's return value, as a fenced block                                               | a tool call, mid-conversation, landing in `Trace.toolCalls` |
| **Where it is valid**      | **forked skills only** — `vigiles compile` hard-errors `output-without-fork` on any other | anywhere, including an inline skill                         |
| **What you have to run**   | nothing                                                                                   | your own MCP server, serving `emit.tool`                    |
| **What you have to write** | the `output:` field                                                                       | paste `emit.instruction` into the skill body by hand        |
| **Covered by semver**      | yes                                                                                       | no                                                          |

**Pick `output:` whenever the skill can afford to fork.** It is stable, it costs
no infrastructure, and the compiler emits it for you.

**Reach for emit when the skill must stay inline.** An inline skill is spliced
into the conversation rather than called, so it has no call→return boundary and
no return value to type — which is exactly what `output-without-fork` is saying.
A tool call needs no such boundary, so the objection that grounds the exclusion
does not apply to this delivery. It is the same `OutputContract`, reached a
different way.

**Why there are two rather than one.** The obvious consolidation — let emit
absorb `output:` — is measured and currently rejected on cost: emit requires the
caller to stand up an MCP server and hand-paste the instruction, because neither
`compileSkill` nor `compileAgent` emits it (`src/experimental-emit.ts:26-29`).
Where the boundary already exists, `output:` is strictly cheaper. Should the
compile-time path in gap 2 below land, this trade changes and the question is
worth reopening.

### What is measured, and what is not

**2026-08-13, one skill, sonnet:** 8 runs, 8 emits, all on `ok`, all parsing, none repeated.

**2026-08-14, breadth — five real skills, two models:** on sonnet **15 emissions from 15
runs**, across bodies of 97 and 354 lines, two insertion modes, and two natural languages.
On haiku a **zero appears**: `cold-read-diff` emitted on 1 run of 3 — and not because the
channel dropped anything. The skill stopped on its third turn without reaching its own first
step, so there was nothing to emit. That distinction is why **the pooled number is not
printed**: across both models it would read as 19/21 ≈ 90% while containing a skill at 33%.

**2026-08-19, serving:** a plugin-bundled MCP server registers (`√ Connected`), the model
called it, and the payload reached the server — confirmed by the server's own log, not only
by the transcript. So question 3 below is answered.

**Still not measured, and each could reshape the surface:**

1. **The rate.** 15-of-15 on one model is not a reliability claim; the design calls for ≥30
   runs and ≥2 models before the number means anything.
2. **Nothing depends on it yet.** Neither `compileSkill` nor `compileAgent` emits the
   instruction — you paste `.instruction` and serve `.tool` by hand.
3. **Triggering** — whether adding the instruction changes how often the skill fires at all.
   Deliberately skipped, with the reasoning written down rather than the number guessed.
4. **A compiled `SKILL.md` has one loading datapoint, not a clean install.** It was listed
   as an available skill once, but it existed before it was compiled, and it was never shown
   to fire on a prompt. The header no longer pushes the frontmatter off line 1. Details:
   [Status / pending](#status--pending).

### What it does NOT buy — stated because it is the obvious thing to assume

- **It does not enforce the schema.** The runtime does **not** enforce a tool's declared `required` fields — measured, with the raw call captured in the examples directory. A call with missing required fields reaches the server. Validation therefore lands in **your** receiving code, exactly as it would with a fenced block. What the contract buys is a _typed reader_, not a guaranteed writer.
- **It does not remove `Bash` from a skill.** `allowed-tools` is **pre-approval, not restriction**. Dropping `Bash` from the list removes a permission prompt, not the capability.

### To drop the `experimental_` prefix

Three conditions, one of them now met:

- ~~an answer to whether a plugin can serve the tool without a separate process~~ — **answered
  2026-08-19**. It can serve the tool; "without a process" turns out not to exist for anything
  in the shipped CLI (hooks are processes too), so the question was retired rather than passed.
- **Breadth** — partly: five skills, two models, but on a subset. Needs ≥30 runs.
- **A compile-time path** so the instruction is not hand-pasted. Not started; the design is
  locked and its first gate is the end-to-end run in point 4 above.

### The non-experimental alternative

A **forked** skill (`context: "fork"`) with an `output:` contract, parsed by `parseAgentResult`. It is stable, it is covered by semver, and it is the right answer whenever the skill can afford to run as a subagent.

Related: [`spec-format.md`](spec-format.md) for `result()` and the `output:` contract on a forked skill; [`api/README.md`](api/README.md#picking-a-runner) for `Trace`, `toolCalls` and the check vocabulary the assertion composes with.

## Running and enforcing a skill

- **`vigiles hook-runtime run-skill <SKILL.md>`** parses the `vigiles:gate`/`vigiles:result` markers and **runs the gate ladder**: each gate in order, short-circuiting on the first failure (Railway), then the result gate. Exit 0 = all passed, exit 2 = blocked. (`src/adapters/claude-code/skill-runtime.ts`)
- **Stop-hook enforcement** makes the result gate enforce in a live session: `vigiles hook-runtime skill-start <SKILL.md>` marks a skill active; the `Stop` hook (`vigiles hook-runtime skill`) runs its result gate and **blocks completion until it passes** (exit 2 feeds the reason back to the model); `vigiles hook-runtime skill-done` clears it. Proven end-to-end against real Claude Code in `examples/harness/agent-loop.harness.mjs`.
- **Edit protection**: the hook rows `vigiles init` writes into `.claude/settings.json` ([install](install.md)) include a `PreToolUse` hook that blocks edits to any vigiles-compiled file (one carrying a `vigiles:sha256:` header — including a compiled `SKILL.md`) and redirects to its spec, and a `PostToolUse` hook that recompiles on `*.spec.ts` edits. Hand-written markdown is untouched.

## Testing a skill

A skill's **firing** and its **gates** are testable without a spec, from the public testing API — see [`docs/harness-testing.md`](harness-testing.md) and [`docs/api/README.md`](api/README.md#picking-a-runner):

- **Does the description actually fire?** The `measureTriggerRate` eval (`defineEval`, run by `npx vigiles eval`) reports recall and precision against prompts that should and should not reach the skill.
- **Does the gate ladder behave?** `vigiles hook-runtime run-skill <SKILL.md>` runs the markers directly, so a test can assert the exit code.
- **Live loop** (`examples/harness/agent-loop.harness.mjs`, `npm run test:harness`): drives the _real_ `claude` CLI against the scripted mock model, asserting the tool-use loop and Stop-hook enforcement with no real model.

## Companion files — `references/`, `scripts/`, `assets/`

A skill is a **directory**, not a file. The Agent Skills specification says so, and it
recommends splitting: _"Keep your main `SKILL.md` under 500 lines. Move detailed reference
material to separate files."_ Progressive disclosure is the intended shape, so companions
are the normal case, not an edge one.

| directory     | holds                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `references/` | documentation the agent reads on demand — a fallback procedure, a long table, a format reference |
| `scripts/`    | executable code the skill runs                                                                   |
| `assets/`     | everything else the skill ships                                                                  |

### How to write one

- **Point at it from `SKILL.md` with a relative markdown link**, and write the line as a
  plain instruction to use the file. `skill-resource-resolves` reports the link when its
  target is missing.

  🔴 **Do not infer the exact rule from this page.** The detector is deliberately
  conservative: it skips several target shapes and several surrounding phrasings, by design
  rather than by oversight. [`rules/skill-resource-resolves.md`](rules/skill-resource-resolves.md)
  describes them — and is itself explicit that its lists lag the constants in
  `src/core/skill-resources.ts`, which are the authority. Read the page before relying on a
  particular link being checked, and read the constants before concluding that it is.

- **Link back** from a **documentation** companion to its `SKILL.md` — `../SKILL.md` from a
  one-level file, and a path computed from the actual depth when it sits deeper (a
  `references/api/errors.md` needs `../../SKILL.md`). A prose companion that reads as a
  standalone procedure is one someone will follow without the gates its parent declares.

  Two exemptions, both because the backlink would end up somewhere it does not belong: a
  script says it in a comment or not at all, and a binary asset cannot say it; and **anything
  under `assets/` that the skill copies out** — a template's `README.md` is the user's file
  once it lands, and a backlink there points at a `SKILL.md` that did not travel with it.

- **Keep reference documents one level deep**, linked directly from `SKILL.md` — that is
  what the skill-authoring guidance asks for, and it keeps the reference resolvable by
  inspection. It is a rule for reference docs, not for every bundled resource: `scripts/` may
  be a package with helper modules and `assets/` may hold nested multi-file templates, whose
  layout and relative paths are part of how they work.
- **Do not reach for `file()` to verify a companion.** It looks like the higher rung — it is
  verified to exist at compile time — but `renderFragment` emits a `FileRef` as a **visible
  backticked path**, and that path is **repo-root-relative**. In a skill that is packaged and
  installed elsewhere the emitted path resolves nowhere, so the document ends up carrying a
  working link and a broken pointer side by side, and the agent may follow the second one.
  Nothing rebases it during packaging.

  The markdown link is already checked — that is what `skill-resource-resolves` is for. Use
  the link, and let the linter do the verifying.

  _(`file()` remains right for an instruction file that never leaves its own repository,
  where the emitted repo-root path is exactly what a reader should see. What does not exist
  today is a compile-verified reference that stays **skill-relative** and emits nothing —
  that is the gap, not something an author can work around.)_

- **Documentation companions under `references/` stay plain markdown even when the skill has a `.spec.ts`.** (`scripts/` stays executable source — `.py`, `.sh`; `assets/` stays whatever it is. The point below is about ownership, not file type: every companion is an author-owned source, not a generated artifact.) They carry no
  frontmatter and no tool contract, so there is nothing for a spec to declare, and the
  compiler's integrity mark is for _generated_ files — a companion is a **source**. Hashing
  it would report `manually edited after compilation` on every legitimate edit.

### What is verified, and what is not

Measured 2026-08-31 by planting each defect and checking whether it was reported:

| property                                 | checked                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a link from `SKILL.md` to a companion    | **yes, for the ordinary case** — `skill-resource-resolves`. Its reported line names a line of the `SKILL.md` itself, frontmatter included. It deliberately skips a number of target shapes and surrounding phrasings; [`rules/skill-resource-resolves.md`](rules/skill-resource-resolves.md) describes them, and names the source constants as the authority over its own prose |
| a link _inside_ a companion resolves     | **no** — resolution is not transitive                                                                                                                                                                                                                                                                                                                                           |
| a companion no link reaches              | **no** by default — `orphans` is opt-in and scans `docs/`                                                                                                                                                                                                                                                                                                                       |
| companion prose, tool mentions, trifecta | **no** — these read `SKILL.md`                                                                                                                                                                                                                                                                                                                                                  |

The first row is the one that matters most, and it works for the ordinary shape; the rest is
why a companion is not
a place to move something _because_ it is awkward. The gap is tracked as a roadmap item —
the fix is to scope by directory and follow the reference closure, not to add a manifest
field listing companions.

## Status / pending

`experimental_skill` carries the prefix, and these are the measured reasons — the
roadmap for a feature lives with the feature, not on a separate stability page:

- **A compiled `SKILL.md` now has one datapoint as an installed skill — and the header worry is stale.** Measured 2026-08-31 in a private consumer repository: `outbound-email` was converted to a spec, compiled, and the harness listed it as an available skill with its compiled description. Read the strength honestly — the skill was already present before the conversion, so this shows the compiled form does not _break_ loading; it is not a from-scratch install.

  The specific fear in the previous wording is measurably gone: the `vigiles:sha256:` header no longer precedes the frontmatter. In that compiled file the frontmatter opens on **line 1** and the header sits on **line 10**, after the closing `---`. A reader anchored at `^---` finds the frontmatter exactly where it expects it.

  Independent supporting evidence, unchanged: in `examples/harness/dogfood/reviewer-ab.eval.mjs`, real Claude Code loaded a compiled `agents/code-reviewer.md` through `--plugin-dir`, dispatched to it, and the subagent read the file — 100% of trials against real sonnet (2026-06-20).

  ⚠️ Still missing for a clean close: a compiled skill installed somewhere it never existed before, and one shown to _fire_ on a prompt rather than merely appear in a listing.

- **Adoption is all-or-nothing.** `renderSkillSections` composes the whole document in a fixed order, so converting an existing skill rewrites its structure rather than adding a gate to it. There is no "keep my prose, add one verified gate" path.
- **`inputs` costs more than it looks.** One `input()` adds both the `argument-hint` frontmatter key and a generated `## Arguments` section.
- The generator authoring mode (`genSkill` / `act` / `checkpoint` / `finish`) is **parked** and undocumented. It compiles, but it is reachable from no package subpath, so it is not part of the public API.

**What would have to be true to drop the prefix:** a real skill corpus converted to it (today: two example specs), and a compiled `SKILL.md` shown to load and run as an installed skill. The first bullet above moves that second condition **partway** and no further — it shows a converted skill still being listed, not a fresh install, and firing was never measured. Treat the milestone as unmet.

**Why the helpers hang off the builder.** `experimental_skill.input()` and `experimental_skill.step()` are exported through the builder rather than beside it, and that placement is the point: both are used **only** by skill specs, so making them reachable only through the prefixed name makes the marking structural for the whole family. `cmd`, `file`, `project` and `result` are shared with subagents and stay top-level. Honest limit: `const { input } = experimental_skill` strips the marker inside one file — what the shape guarantees is narrower, that an unmarked name never crosses the package boundary.

**Stable alternative:** a hand-written `SKILL.md` with markdown-mode gate markers. Same enforcement, no spec.
