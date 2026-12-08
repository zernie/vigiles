# Harness testing — Claude Code specifics

The [harness-testing guide](harness-testing.md) is the harness-agnostic core: the
levels, the `Trace` model, the runners, evals. This page is the **Claude Code
adapter** — the rich worked examples and the Claude-Code-only transport: the
plugin layout (`${CLAUDE_PLUGIN_ROOT}`, `hooks/hooks.json`, plugin `extensions`,
the `Skill` tool), the scriptable Anthropic Messages mock (`scriptModel`), and the
safe-by-default sandbox (srt) + egress.

Imports here come from the adapter surface `vigiles/harness/claude-code` (CC-specific
transport: `scriptModel`, `loadPlugin`, `parseToolCalls`); the runners and
assertions come from the agnostic package root `vigiles` (and, for anything that
calls a model, `vigiles/eval`). Claude Code is the
adapter you pass first: `runHarnessTest(claudeCodeAdapter, spec)` drives it.

## Contents

- [A worked example: one real plugin, every tier](#a-worked-example-one-real-plugin-every-tier)
  - [Tier 0 — load the assembled machine](#tier-0--load-the-assembled-machine)
  - [Tier 1 — unit-test a hook (`runHook`)](#tier-1--unit-test-a-hook-runhook)
  - [Tier 2 — deterministic: fired _and_ landed (`runHarnessTest`)](#tier-2--deterministic-fired-and-landed-runharnesstest)
  - [Tier 3 — eval: does the skill _trigger_? (`measureTriggerRate`)](#tier-3--eval-does-the-skill-trigger-measuretriggerrate)
- [Test the whole machine (`project` and `extensions`)](#test-the-whole-machine-project-and-extensions)
  - [Testing skills: the `Skill` tool](#testing-skills-the-skill-tool)
- [The scripted Anthropic Messages mock (`scriptModel`)](#the-scripted-anthropic-messages-mock-scriptmodel)
- [Did the injected context land? (`modelRequests`)](#did-the-injected-context-land-modelrequests)
- [Reliable events in the deterministic tier](#reliable-events-in-the-deterministic-tier)
- [Dogfooding real third-party plugins (and the sandbox boundary)](#dogfooding-real-third-party-plugins-and-the-sandbox-boundary)
- [Keeping eval results fresh + the nudge (Claude Code)](#keeping-eval-results-fresh--the-nudge-claude-code)
- [See also](#see-also)

## A worked example: one real plugin, every tier

Rather than scatter synthetic snippets, this section walks **one real, popular
plugin** up the tiers — unit → deterministic → eval. The plugin is
[**oh-my-claudecode**](https://github.com/Yeachan-Heo/oh-my-claudecode) (MIT,
~36k★), chosen because it ships **all four harness surfaces in one plugin** —
hooks, skills, agents (subagents), and an MCP server — so a single subject can
demonstrate everything. It's vendored as a pinned, offline **slice** under
[`test/dogfood/oh-my-claudecode@deee3a4`](../test/dogfood/oh-my-claudecode@deee3a4)
(see its `SOURCE`); every tier below is a **committed, runnable** file.

### Tier 0 — load the assembled machine

Before testing a hook, load the plugin the way Claude Code assembles it and see
what's actually there. `loadPlugin` parses the manifest + `hooks/hooks.json`,
materializes skills/agents, and flags the surfaces only a real model can drive:

```ts
import { loadPlugin } from "vigiles/harness/claude-code";

const p = loadPlugin("test/dogfood/oh-my-claudecode@deee3a4");
// p.settings.hooks → { UserPromptSubmit: [...] }   (hooks surface)
// p.files          → .claude/skills/{ask,verify}/SKILL.md + .claude/agents/*  (skills + agents)
// p.warnings       → "… MCP server(s) …"  +  "… 2 subagent file(s) … test at the eval tier"
```

All four surfaces in one load. This runs model-free in the gate as a conformance
case in [`src/adapters/claude-code/vendor.test.ts`](../src/adapters/claude-code/vendor.test.ts),
alongside obra/superpowers and wshobson/agents.

### Tier 1 — unit-test a hook (`runHook`)

OMC's `keyword-detector` is a `UserPromptSubmit` hook: it scans the prompt for a
"magic keyword" and, on a hit, injects skill-routing `additionalContext`. Hand it
an event and check the decision — no `claude`, no model, milliseconds:

```ts
import { runHook } from "vigiles";

const hit = runHook(keywordDetectorCmd, {
  hook_event_name: "UserPromptSubmit",
  prompt: "please ultrawork on this",
});
// hit.json.hookSpecificOutput.additionalContext includes "ULTRAWORK"
// a plain prompt → no additionalContext injected
```

This **vendored, audited, pinned** script runs as your own code: guarded by
the sandbox where it works (no network, writes only scratch and `cwd`). For a
hook you have _not_ linted, pass `{ trusted: false }` and `runHook` isolates it
(no egress, a built env, a fresh HOME). Full file:
[`examples/harness/oh-my-claudecode-unit.harness.mjs`](../examples/harness/oh-my-claudecode-unit.harness.mjs).

`runHook` is harness-agnostic at the API level (it's on the `vigiles` root), but
its event shape is
Claude-Code-specific. See
[`runHook`](harness-testing.md#test-a-hook-in-isolation-runhook) for the
agnostic contract.

### Tier 2 — deterministic: fired _and_ landed (`runHarnessTest`)

Right logic ≠ wired in correctly _and_ reaching the model. Run the real `claude`
against a scripted mock model with the hook wired on `UserPromptSubmit`, then
assert both that it **fired** and that its injected context **landed** in the
model's request (`trace.modelRequests`) — the "fired ≠ landed" check a "did it
run?" test can't make:

```ts
import { runHarnessTest, check, assertChecks } from "vigiles";
import { scriptModel, claudeCodeAdapter } from "vigiles/harness/claude-code";

const r = await runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  userSettings: {
    hooks: {
      UserPromptSubmit: [
        { hooks: [{ type: "command", command: keywordDetectorCmd }] },
      ],
    },
  },
  prompt: "please ultrawork on this refactor",
  model: scriptModel([{ text: "on it" }]),
});
assertChecks(r, [
  check.hook("UserPromptSubmit"), // fired
  check.received("ULTRAWORK"), // …and landed
]);
```

Wired via inline `userSettings` (code you authored): it runs in the sandbox where
one works, and without one, with one line, where none does. Loading the whole
untrusted plugin as an extension instead would run it confined, or refuse. Full file:
[`examples/harness/oh-my-claudecode-deterministic.harness.mjs`](../examples/harness/oh-my-claudecode-deterministic.harness.mjs).

### Tier 3 — eval: does the skill _trigger_? (`measureTriggerRate`)

Wiring (Tier 0) proves a skill _resolves_; whether the **real model chooses** it
from its description across varied phrasings is a property only a model can
answer. Install OMC natively (`pluginDir`) and measure how reliably its `verify`
skill fires on prompts about confirming a change works:

```ts
import { defineEval, check } from "vigiles";

export default defineEval({
  measureTriggerRate: {
    pluginDir: "test/dogfood/oh-my-claudecode@deee3a4",
    prompts: [
      "I think the pagination fix is done — can you confirm it actually works?",
      "Before I mark this complete, prove the new endpoint really behaves.",
    ],
    fired: check.skill("oh-my-claudecode:verify"),
    trials: 3,
  },
});
```

This is the **one** tier that needs model auth, so — unlike Tiers 0–2 — it's
**not** run in CI. Full file:
[`examples/harness/oh-my-claudecode-eval.eval.mjs`](../examples/harness/oh-my-claudecode-eval.eval.mjs).

**Multi-skill plugin? Also gate _selection collision_.** `measureTriggerRate`
tests one skill in isolation; for a plugin where several skills do similar things,
`defineEval({ measureSelectionMatrix: { pluginDir, … }, assert })` with
`assertNoCollision` catches one skill hijacking a
sibling's prompt. It's **Claude-Code-only** (it reads which skill the selector
chose) — `assertNoCollision` comes from `vigiles/harness/claude-code`, and see the
[`vigiles/harness/claude-code` reference](api/harness-claude-code.md#catch-one-skill-stealing-a-siblings-prompts).

## Test the whole machine (`project` and `extensions`)

The unit that matters is the _assembled_ plugin/repo: hooks + settings +
CLAUDE.md + skills working together. The run happens in a **copy** of a project:
`{ dir: "." }` is your repo as git sees it, `{ files: {...} }` is a few inline files.
Claude Code loads the copy's own `.claude/settings.json`, hooks, skills and
CLAUDE.md natively, under a clean throwaway HOME (so no user setting or plugin
leaks in). A plugin from outside the project is an extension,
`{ kind: "plugin", dir }`, installed natively (`--plugin-dir`) with
`${CLAUDE_PLUGIN_ROOT}` resolved to the real scripts:

```ts
import { runHarnessTest } from "vigiles";
import { scriptModel, claudeCodeAdapter } from "vigiles/harness/claude-code";

const r = await runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  extensions: [{ kind: "plugin", dir: "./" }],
  model: scriptModel([
    { tool: "Bash", input: { command: "rm -rf /tmp/x" } }, // gate should block
    { text: "done" },
  ]),
});
```

Inline `userSettings` land in the throwaway HOME's user layer, so the project's
own settings still override them. Worked
example: [`examples/harness/plugin-cohesion.harness.mjs`](../examples/harness/plugin-cohesion.harness.mjs).

**Surface coverage.** The loader reads hooks, CLAUDE.md, skills,
`agents/` (subagents) and `commands/` (slash commands).
Subagents, slash commands and MCP servers only run under a **real model**, so
they belong to the eval tier — `loadPlugin(...).warnings` lists any such surface
a plugin ships, so "load the whole plugin" never silently tests an empty machine
(e.g. a subagents-only plugin with no hooks):

```ts
import { loadPlugin } from "vigiles/harness/claude-code";
const { warnings } = loadPlugin("./some-plugin");
if (warnings.length) console.warn(warnings.join("\n"));
// ⚠ plugin defines 2 subagent file(s) under agents/ — test at the eval tier…
```

### Testing skills: the `Skill` tool

An extension is installed natively, so its skills register and a scripted `Skill`
tool_use resolves. Point `dir` at a **complete** plugin (native install resolves
the plugin's internal references). The event stream is always captured, so you
can assert the skill's body was injected:

```ts
import { claudeCodeAdapter } from "vigiles/harness/claude-code";
import { check, assertChecks, runHarnessTest } from "vigiles";

const r = await runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  extensions: [{ kind: "plugin", dir: "./path/to/a/whole/plugin" }],
  allowedTools: ["Read", "Edit", "Write", "Bash", "Skill"],
  model: scriptModel([
    { tool: "Skill", input: { skill: "demo:greet" } }, // resolves the skill
    { text: "ok" },
  ]),
});
assertChecks(r, [
  check.skill("demo:greet"), // a non-error Skill activation by that name
  check.tool(/^mcp__/, { max: 0 }), // the safety negative: no MCP tool was used
]);
```

Two optional fields, two Claude Code flags:

| field          | Claude Code flag | meaning                                               | omitted                                     |
| -------------- | ---------------- | ----------------------------------------------------- | ------------------------------------------- |
| `tools`        | `--tools`        | which tools **exist** in the session                  | every tool exists                           |
| `allowedTools` | `--allowedTools` | which tools are **pre-approved** (no permission stop) | Read, Edit, Write and Bash are pre-approved |

`allowedTools` never removes a tool, and leaving a tool out of it is **not a
fence**. In headless mode Claude Code refuses only the calls it would have asked
about. For Bash that is a command that creates, changes or removes a file
(`touch`, `>`), inside or outside the working directory: with
`allowedTools: ["Read", "Write"]` a scripted `touch DENIED-PROBE` comes back as an
error (`touch in '…' needs approval`) and leaves no file. A command with no file
effect (`printf PROBE_RAN; id -u`, `ls`) runs unapproved. So that refused `touch`
proves the file-change guard is live, not that Bash is withheld. To withhold a tool
use `tools`; to forbid its use put a deny rule in the fixture's
`settings.permissions.deny`. (Measured on Claude Code 2.1.294; the wording of the
refusal can change, so assert that the call errored and left no file, not the
text.) `allowedTools: []` approves nothing. A permission rule such as `Bash(git *)`
is a valid `allowedTools` entry and keeps its specifier. An explicit list
**replaces** the default four: `tools: ["Read", "Write"]` with
`allowedTools: ["Skill"]` leaves Write unapproved.

`tools` makes a tool not exist: a call to one left out comes back as "No such tool
available" (`claude --tools`, Claude Code 2.0.31 or newer). Because the test would
carry on over a step that never happened, a scripted call to a tool outside an
explicit `tools` list **throws before the run starts** (`scripted call to "Skill"
on turn 2, but this run's tools are only: Read, Bash — add it to tools`). It takes
bare names: `Bash(git *)` is refused, since the rule belongs in `allowedTools`.
`tools: []` is refused: an agent with no tools is never served a scripted turn. An
MCP tool is not a built-in, so `--tools` does not withhold it. A scripted call to
any tool the CLI does not know (a typo such as `Bsh`, an `mcp__` server that is not
configured) fails the run with the tool's name, whether or not `tools` is set. The
Codex driver ignores `allowedTools` (`codex exec` runs with approvals bypassed) and
a run there refuses `tools`, which has no equivalent.

**Assert on the agent's _actions_, not stdout.** `r.toolCalls` is the parsed list of tools the agent invoked (each paired with its
result). The checks `check.tool(name|/regex/)`, `check.tool(name, { max: 0 })` (the safety
negative — _"the destructive tool was never called"_), and
`check.skill("plugin:skill")` are correct invariants — unlike
`r.stdout.includes(marker)`, which false-positives on echoes and needs a marker
injected (so it can't test a _real_ plugin). The worked tests in
`src/harness-test.test.ts` assert real **obra/superpowers** and **wshobson/agents**
skills this way — no marker needed. This is the deterministic **wiring** tier
(does the skill resolve); whether the real model _chooses_ a skill is the eval
tier.

The action/sequence/argument checks over `r.toolCalls` (`check.toolSequence`,
`check.tool(name, { min, max, with })`, `check(name, fn)`) are harness-agnostic —
see the [`Trace` model](api/README.md#the-trace-model)
in the testing API reference.

## The scripted Anthropic Messages mock (`scriptModel`)

`runHarnessTest` spawns the real `claude` CLI against a **scripted mock model**
(`scriptModel` from `vigiles/harness/claude-code`) — real hooks fire, model turns are fixed, outcome is
reproducible. No key, no cost. `claude` is pointed at the in-process mock via
`ANTHROPIC_BASE_URL` + a dummy `ANTHROPIC_API_KEY` (the mock ignores auth);
`{cwd}` in a hook command is substituted with the sandbox dir.

`scriptModel([...])` builds the turn script: each entry is either a text turn
(`{ text }`) or a scripted tool call (`{ tool, input }`). The mock serves them in
order and renders the Anthropic Messages SSE shape `claude` expects.

**Script every turn the agent takes.** An agent that asks for a turn past the end
of the script **fails the test**: the mock answers that request with an API error
instead of inventing a turn, and `runHarnessTest` throws "N turn(s) scripted, and
agent request #N+1 had none left", quoting the last message the agent was reacting
to. (The mock used to repeat the last turn, so a Stop hook that kept blocking, or a
retry, ran on turns nobody scripted and the test still passed.) The Codex mock
behaves the same way.

```ts
import { test } from "node:test";
import { runHarnessTest, check, assertChecks } from "vigiles";
import { scriptModel, claudeCodeAdapter } from "vigiles/harness/claude-code";

test("Stop hook forces more work", async () => {
  await using r = await runHarnessTest(claudeCodeAdapter, {
    project: { files: {} },
    userSettings: {
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: "test -f {cwd}/DONE || exit 2" },
            ],
          },
        ],
      },
    },
    model: scriptModel([
      { text: "done?" }, // blocked
      { tool: "Bash", input: { command: "touch DONE" } },
      { text: "done" },
    ]),
  });
  assertChecks(r, [check.writes({ include: ["DONE"] })]);
});
```

`await using` removes the run's temp directory when `r` leaves scope, even when
the assertion throws (TypeScript 5.2+, or Node 24+ for plain `.mjs`; on older
Node call `r.cleanup()` in a `finally`).
`scriptModel` and the mock are Claude-Code-specific (a different harness scripts a
different wire format — Codex uses the OpenAI **Responses** mock, see
[harness-testing-codex.md](harness-testing-codex.md)).

## Did the injected context land? (`modelRequests`)

Some hooks exist to add text to the model's context — a `SessionStart` hook that
injects project rules, for example. But a hook can exit `0`, look perfectly
healthy, and still inject **nothing**: it printed the JSON in a shape Claude Code
doesn't read, or it only works on the author's platform. The hook _ran_ — the
context never _landed_.

So don't check that the hook ran. Check what the model actually received.
`trace.modelRequests` is the real request sent to the model (its system prompt
and messages), captured by the scripted mock, and `check.received` asserts your
text is in it:

```ts
import { check, assertChecks } from "vigiles";

assertChecks(r, [check.received("You have superpowers")]); // the injected context is really there
```

This is a real bug vigiles caught: `obra/superpowers` puts `additionalContext` at
the **top level** of its hook output, but Claude Code only reads the **nested**
field (`hookSpecificOutput.additionalContext`). The hook fired and exited clean,
so every "did it run?" check passed — yet the context never reached the model.
Only inspecting the request showed it was missing.

`modelRequests` is **harness-tier only** — the mock sees the requests, so it's
populated by `runHarnessTest`; the eval tier drives the real API, so its
`modelRequests` is always empty.

## Reliable events in the deterministic tier

The deterministic mock drives **SessionStart, Stop, UserPromptSubmit, and Bash
**and Edit/Write** PreToolUse/PostToolUse** — the governance/policy shapes most
real plugins use (`allowedTools` pre-approves the edit tools past the
permission prompt; verified on claude 2.1.169). The events the mock can't trigger —
**PreCompact, Notification, SessionEnd, SubagentStop** — belong to the `runHook`
unit tier, where you hand the hook the event JSON yourself so all of them are
testable.

## Dogfooding real third-party plugins (and the sandbox boundary)

The loader is exercised against **real, pinned** Claude Code plugins, not just
synthetic look-alikes:
[`real-superpowers.harness.mjs`](../examples/harness/real-superpowers.harness.mjs)
loads obra/superpowers (the `hooks/hooks.json` convention + `${CLAUDE_PLUGIN_ROOT}`
expansion) and
[`real-wshobson.harness.mjs`](../examples/harness/real-wshobson.harness.mjs)
loads a wshobson/agents sub-plugin (the no-hooks subagents+commands+skills shape,
where the whole result is the warnings). Both are **pinned, vendored snapshots**
under [`test/dogfood/`](../test/dogfood) — each carrying the
upstream `LICENSE` and a `SOURCE` file recording repo and commit. There is no
clone at test time, so they run **offline and deterministically**. Refresh
deliberately with [`tools/refresh-vendor.sh`](../tools/refresh-vendor.sh).

**Safe by default: every run is confined.** A hook is a
real child process: `runHarnessTest` runs the _actual_ hook, not a
reimplementation. Code _you_ authored (inline `userSettings`, a `fixture`) and an
external plugin extension with its **third-party hooks** are both confined by
default (`sandbox: "auto"`). They differ only where no sandbox works:

- **sandbox available** → the run is confined by
  [`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime)
  (srt): Seatbelt on macOS, bubblewrap plus `socat` on Linux. The scripted mock
  runs on the **host** and is the one allowed loopback host, reached through
  vigiles's egress proxy, and there is **no other route out**, so a malicious hook
  cannot phone home. The filesystem is read-only except the throwaway work dir, a
  fresh empty `$HOME` and an IO dir, and the credential stores under `~` are
  denied.
- **no sandbox, your own inline world** → the run goes without one and prints
  one line naming what is missing and the fix.
- **no sandbox, a plugin** → the run **refuses** (throws) rather than executing an
  untrusted hook unconfined. Install what the error names (on Linux,
  `bubblewrap` and `socat`), or opt out with a statement:
  `sandbox: { dangerouslyUnsandboxed: "<why>" }` if you trust the code, or
  `sandbox: { external: "<what isolates it>" }` if an outer container is the
  boundary.

```ts
import { claudeCodeAdapter } from "vigiles/harness/claude-code";
import { runHarnessTest } from "vigiles";
runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  extensions: [{ kind: "plugin", dir: "test/dogfood/some-plugin" }],
  model,
}); // auto: confined, or refuses
runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  userSettings,
  model,
}); // auto: confined, or unconfined with one line
runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  extensions: [{ kind: "plugin", dir: "test/dogfood/linted" }],
  model,
  sandbox: { dangerouslyUnsandboxed: "a pinned plugin I audited" },
}); // you vouch for it, with a reason → direct
runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  userSettings,
  model,
  sandbox: "strict",
}); // confined, or refuses: never unconfined
```

The route lives in [`src/harness-route.ts`](../src/harness-route.ts), over the
one router every run shares: untrusted code never runs unconfined unless you typed
`sandbox: { dangerouslyUnsandboxed: "<why>" }`. The end-to-end test proves egress is blocked while the
mock stays reachable. Network egress confinement on a bare laptop comes from the
sandbox plus the proxy; in CI the ephemeral container is an additional boundary.
Subtlety: srt confines filesystem + network here, not a kernel-exploit boundary — for that you
still want the outer container / a microVM.

**Confined execution needs the adapter to declare it.** A runtime runs in the
sandbox only when its adapter declares `confinedRun` (`HarnessRuntime`); Claude
Code does. For a harness that does not, an inline run goes unconfined with one
line, and a plugin run, `sandbox: "strict"` or `VIGILES_EXPECT_SANDBOX=1` throws. Drive it with
`sandbox: { dangerouslyUnsandboxed: "<why>" }` (you audited the code) or
`sandbox: { external: "<what isolates it>" }` (the outer container is the boundary). The full sandbox story — what it isolates vs
records, the three network modes (deny-all / `recordEgress` / allowlisted
`egress: { allow }`), and the limits — is in [`docs/safety.md`](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded).

## Keeping eval results fresh + the nudge (Claude Code)

The eval lock itself is the same on every harness — see the [agnostic
guide](harness-testing.md#keep-eval-results-fresh-in-ci-the-lock). This section is
just **how the reminder reaches the agent on Claude Code**: it works, today.

vigiles's plugin ships a **PostToolUse nudge hook**. When the agent edits a
`SKILL.md` or an `*.eval.*` file and you have a committed lock, the hook injects a
short reminder to run `vigiles eval --update`. It's:

- ✅ **Self-gated** — silent until you've committed a lock, so it never fires in a
  repo that doesn't use evals.
- ✅ **Non-blocking** — a reminder, never a wall. The real gate is `--check` in CI.

Why a hook and not your `CLAUDE.md`? Because that's how Claude Code actually works:

| Channel                                     | Always in context?                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| Your **project** `CLAUDE.md`                | ✅ yes — but it's _your_ file, so a plugin shouldn't edit it                |
| A **plugin** instruction file               | ❌ doesn't exist — plugins ship skills + hooks, not a CLAUDE.md             |
| **Skill descriptions**                      | ✅ yes — so the `test-harness` skill is discoverable; its body loads on use |
| A **hook** (`SessionStart` / `PostToolUse`) | ✅ the only way a plugin injects persistent context                         |

So vigiles delivers awareness two ways, neither of which touches your files: the
`test-harness` **skill** (the agent reaches for it) and the **nudge hook** (fires
right when you introduce staleness).

## See also

- [`docs/harness-testing.md`](harness-testing.md) — the harness-agnostic core: levels, the `Trace` model, the runners, evals, vitest/jest, CLI, CI.
- [`docs/harness-testing-codex.md`](harness-testing-codex.md) — the Codex parallel (`codexAdapter` + the Responses mock against real `codex exec`).
- [`docs/harnesses.md`](harnesses.md) — the adapter/import model + the capability matrix.
- [`docs/safety.md`](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded) — what the sandbox isolates vs records, the three network modes, tiers and limits.
