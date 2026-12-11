# Harness testing — Codex specifics

The [harness-testing guide](harness-testing.md) is the harness-agnostic core: the
levels, the `Trace` model, the runners, evals. This page is the **OpenAI Codex
adapter** (`vigiles/harness/codex`) — how you point the deterministic tier at real
`codex exec`, what maps from the agnostic API, and the one thing that doesn't
(subagents, by design).

Codex support is **WIP (work in progress)** ([what works on Codex](harnesses.md#what-works-on-codex)):
the CLI auto-detects a `.codex/config.toml` or `AGENTS.md` repo, and the adapter is
exported as `vigiles/harness/codex`. The layer-2 **deterministic** path —
`runHarnessTest(codexAdapter, spec)` — runs against the real `codex` binary for
**text turns and scripted shell calls**: a `{ tool: "shell", input: { command } }`
turn runs as Codex's own shell command, and the run reports the call and the hooks
that fired around it. Skill firing is not observable on this tier, so a "does my
skill fire" check is not testable here yet. See the capability matrix in
[`docs/harnesses.md`](harnesses.md) for where Codex sits relative to Claude Code.

## Contents

- [Select Codex by the adapter argument](#select-codex-by-the-adapter-argument)
- [A worked deterministic example](#a-worked-deterministic-example)
- [The OpenAI Responses mock (`startCodexMock`)](#the-openai-responses-mock-startcodexmock)
- [What maps, and what doesn't](#what-maps-and-what-doesnt)
- [Authenticating Codex (for the eval tier)](#authenticating-codex-for-the-eval-tier)
- [Keeping eval results fresh + the nudge (Codex)](#keeping-eval-results-fresh--the-nudge-codex)
- [See also](#see-also)

## Select Codex by the adapter argument

`runHarnessTest` has no default harness: its first argument is the adapter, and
it is required. Pass `codexAdapter` to run on Codex — the same surface, a
different transport:

```ts
import { runHarnessTest } from "vigiles";
import { codexAdapter } from "vigiles/harness/codex";

const r = await runHarnessTest(codexAdapter, {
  project: { dir: "." },
  model: [{ text: "done" }],
});
```

`codexAdapter` carries Codex's five ports plus the layer-2 `HarnessTestDriver`
(argv + mock + parse), so `runHarnessTest` dispatches through it without the
agnostic surface importing the adapter — exactly the seam Claude Code rides. The
adapter must declare `harnessTesting: true` and carry a
`harnessTestDriver`; `codexAdapter` does both.

## A worked deterministic example

Codex's non-interactive `codex exec` runs the scripted mock to completion, and the
final assistant text lands in the trace's `output`. The script is text turns
(`{ text }`) and scripted tool calls (`{ tool, input }`) — there's no `scriptModel`
wrapper on the Codex side; you pass the `ModelTurn[]` directly. The example below mirrors the Claude Code "fired and
landed" shape: assert the scripted reply reached the agent's output **and** that
the mock recorded the prompt (so the request actually reached the model):

```ts
import { runHarnessTest } from "vigiles";
import { codexAdapter } from "vigiles/harness/codex";

const r = await runHarnessTest(codexAdapter, {
  project: { files: {} },
  prompt: "say exactly HELLO_CODEX and nothing else",
  model: [{ text: "HELLO_CODEX" }],
  // The codex adapter declares no confined run, so the default "auto" runs
  // an inline spec direct and prints one line saying so (VIGILES_EXPECT_SANDBOX=1
  // refuses it instead). Say it yourself and the line names your reason.
  sandbox: { dangerouslyUnsandboxed: "a scripted reply, no tools" },
  timeoutMs: 60_000,
});

r.output.includes("HELLO_CODEX"); // the scripted reply reached the output
r.termination?.kind === "exited" && r.exitCode === 0; // it finished on its own
r.modelRequests.length >= 1; // …and the mock recorded the request
// the prompt reached the model:
r.modelRequests.flatMap((q) => q.messages.map((m) => m.text)).join("\n");
```

It needs the `codex` CLI on `PATH`, and no key.

### A scripted shell call, and a hook that blocks it

Script the call as `{ tool: "shell", input: { command } }`, the name the Codex
dialect gives its shell. Codex really runs the command, and the run reports it in
`toolCalls` under the name you scripted, with the result Codex sent back to the
model. A Codex hook sees the same call as the tool `Bash`, so a hook on it matches
`^Bash$`:

```ts
const r = await runHarnessTest(codexAdapter, {
  project: { files: {} },
  sandbox: { dangerouslyUnsandboxed: "my own hook, in a VM I throw away" },
  userSettings: {
    hooks: {
      PreToolUse: [
        {
          matcher: "^Bash$",
          hooks: [{ type: "command", command: "echo no >&2; exit 2" }],
        },
      ],
    },
  },
  model: [
    { tool: "shell", input: { command: "touch DENIED" } },
    { text: "done" },
  ],
});

r.toolCalls[0]?.isError; // true: the hook blocked the call
r.toolCalls[0]?.resultText; // "Command blocked by PreToolUse hook: no. …"
r.hooks.observable && r.hooks.fired.map((h) => h.event); // ["PreToolUse"]
```

A call to a name Codex does not offer is still sent: Codex answers it with
`unsupported call: <name>`, and the run records that call with `isError: true`.

**Keyless.** `codex exec` is pointed at the in-process Responses mock via the
keyless `-c model_providers.mock.*` flag recipe (`codexMockArgs` / `codexMockEnv`
in the Codex runtime) — no `OPENAI_API_KEY`, no network. The driver places the
mock-wiring `-c` flags **after** `exec` (before it they're parsed as global flags
and ignored), runs `--ephemeral` +
`--dangerously-bypass-approvals-and-sandbox` so the turn runs unattended,
`--skip-git-repo-check` so it works in a bare temp dir, and `--ignore-user-config`
so the host's `~/.codex` stays out.

## The OpenAI Responses mock (`startCodexMock`)

Where Claude Code scripts the **Anthropic Messages** SSE, Codex speaks the OpenAI
**Responses API**: a turn-consuming request hits `POST /v1/responses` with
`Accept: text/event-stream`, and the mock answers with the proven
`response.created → … → response.completed` SSE sequence that makes `codex` emit
one assistant text message. A scripted tool turn is answered with a
`function_call` item instead, which `codex` executes; a `shell` turn goes out as
the `exec_command` function every Codex model declares, with the command as its
`cmd`. Codex sends each call's result back in its next request, and the mock
joins it to the call it served: that is the run's `toolCalls`. There is no
count-tokens endpoint.

`runHarnessTest` starts and stops the mock for you via the driver. To drive it
directly — or to assert over the captured requests — use `startCodexMock` from
`vigiles/harness/codex`:

```ts
import { startCodexMock } from "vigiles/harness/codex";

const mock = await startCodexMock([{ text: "HELLO_CODEX" }]);
try {
  // point a `codex exec` at mock.url via the keyless -c recipe…
  // mock.requests → each { prompt, model, toolNames } the mock received
} finally {
  await mock.close();
}
```

The wire format is **not guessed** — `renderResponsesSSE` emits the exact 9-event
sequence captured from live `codex` traffic (codex-cli 0.139.0), and a gated test
drives real `codex exec` against it.

## What maps, and what doesn't

| Surface               | Codex                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instructions          | `AGENTS.md` (plain markdown) — Lint compiles + verifies it; CC output byte-identical                                                                                                                                                                                                                                                                                      |
| Skills                | minimal `SKILL.md` (`name`/`description`, via `dialect.skillFrontmatterKeys`)                                                                                                                                                                                                                                                                                             |
| Deterministic harness | ✅ `runHarnessTest(codexAdapter, spec)` against real `codex exec` (keyless)                                                                                                                                                                                                                                                                                               |
| Hook veto             | ✅ same wire level as CC — block via exit 2                                                                                                                                                                                                                                                                                                                               |
| Plugin/MCP manifest   | TOML (`config.toml` + `[mcp_servers]`), read format-aware by the loader                                                                                                                                                                                                                                                                                                   |
| Subagents             | ⛔ **deliberate non-goal** — a Codex subagent is a TOML concurrency table, not a contract                                                                                                                                                                                                                                                                                 |
| `runEval`             | ❌ does not run on Codex: `paid_runEval` always drives Claude Code and no Codex runner is exported.                                                                                                                                                                                                                                                                       |
| Trigger-rate          | 🧪 **EXPERIMENTAL — the number can be wrong** (Codex has no skill-selection event, so "did it fire?" is inferred from a `SKILL.md` read). Wired (`audit --harness=codex`, `measureTriggerRate({ evalDriver: paid_codexEvalDriver })`) and it prints a loud caveat, but do **not** treat the number as a measurement. See [below](#trigger-rate-on-codex-is-experimental). |

**Subagents are a boundary, not a gap.** A Codex subagent is an `[agents.<name>]`
TOML concurrency table (`max_threads` / `max_depth`), not a tool-contract file —
vigiles's `agent()` builder doesn't map onto it, so it isn't compiled to Codex
(references in it are still _verified_). Tool-contract subagent testing
(`agent-runtime`, the railway result contract) is Claude Code only. See
[`docs/harnesses.md`](harnesses.md) footnote ¹.

**Tool calls are read differently by tier.** The deterministic driver
(`(await codexAdapter.harnessTestDriver()).parseRun`) reads `output` and the
hooks from `codex exec`'s plain text, and the tool calls from the mock: plain
output prints a call only as prose, and `codex exec --json` leaves out a call a
hook blocked and prints no hook lines. The **eval** tier has no mock, so it
reads `codex exec --json` and parses tool calls + usage via `parseCodexEvalRun`.

### Trigger-rate on Codex is EXPERIMENTAL

**The deterministic `vigiles audit` runs on Codex** — refs, rings, MCP, hooks —
with the gaps listed in [every known gap on Codex](harnesses.md#every-known-gap-on-codex), some of them silent
(no subagent tool contracts: Codex has no subagent files to check). This section is only about the **behavioral
trigger-rate** tier ("does this skill actually fire?"), which is **experimental on
Codex — and Codex only.** On Claude Code it's a supported measurement.

**Why — the number can be wrong in both directions.** Claude Code emits a discrete
skill-selection event, so "did the skill fire?" is a fact. **Codex emits no such
event.** So the Codex adapter infers firing from whether the model _read_ the
skill's `SKILL.md` (a `command_execution`) and puts that in the trace — which is
what `check.skill(name)` and `codexSkillFired` read, so `fired: check.skill(name)` works on
Codex. The command is read with the compiled-hook shell parser: a `SKILL.md`
printed by `cat`, `sed`, `head` and the like counts; writing it, grepping it,
listing it, or reading a sibling skill whose name ends the same way does not. On
the deterministic tier (`codex exec` without `--json`) no command is captured, so
`check.skill()` fails there saying skill activations are not observable on codex,
rather than reporting a miss. The inference still fails two ways:

- **False negative** — the skill's content is already in context (cached), so the
  model doesn't re-read `SKILL.md` → counted as "didn't fire" when it did → recall
  reads **too low**.
- **False positive** — the model reads `SKILL.md` while just listing/exploring,
  without using the skill → counted as "fired" → recall reads **too high**.

Because the number can be off either way, presenting it as a measurement would
violate vigiles's whole precision premise (_a wrong number is worse than no
number_). So we don't. Concretely:

- `paid_codexEvalDriver.experimental` carries the caveat; `measureTriggerRate` **warns
  on stderr** and stamps `report.experimental`, and `vigiles eval` / `vigiles audit` print a loud `⚠ EXPERIMENTAL` line above the numbers.
  So `vigiles audit --harness=codex`'s behavioral column always says so.
- It is **refused by default**: `codex exec` runs with Codex's own sandbox
  bypassed and outside vigiles's sandbox. On a machine you can throw away, set
  `VIGILES_UNCONFINED_CODEX_EVAL="<why>"` and put `sandbox: { dangerouslyUnsandboxed: "<why>" }`
  in the spec to run it ([Safety](safety.md)).
- Treat any Codex trigger-rate as **directional only**, and pair it with a judged
  check rather than gating on the rate.

**What would promote it to supported:** a **live run that measures the oracle's
own accuracy** — drive real `codex exec --json` over skills with known
ground-truth firing, and compare `codexSkillFired` against it. That result decides:
promote to supported, keep experimental, or drop Codex to deterministic-only. It's
gated on having `codex` on `PATH` + Codex quota (**pin codex 0.139.0** — 0.141
regressed the keyless mock; real eval turns need auth + egress).

(Matches the [`docs/harnesses.md`](harnesses.md) matrix footnote ².)

## Authenticating Codex (for the eval tier)

The **deterministic** tier (`runHarnessTest`) is **keyless** — it points `codex
exec` at the in-process Responses mock, so it needs no login. Only the **eval**
tier (real model) needs Codex auth. Three ways, in order of fit:

1. **Device-code flow — best for a headless / remote / sandbox env** (no browser
   on the box, no `localhost` callback to forward):

   ```bash
   codex login --device-auth
   ```

   It prints a URL (`https://auth.openai.com/codex/device`) and a one-time code.
   Open the URL on **any** device, enter the code, and the CLI — which is polling
   — completes the login; the token is written to `~/.codex` on the box running
   the command. This is the flow to use when an agent/CI sets Codex up for you.
   Verify with `codex login status`.

2. **Browser flow — local dev only:** plain `codex login` opens a browser and
   redirects to `http://localhost:1455`. Fine on your laptop; it does **not** work
   in a remote sandbox (the callback hits the sandbox's loopback, not yours) —
   use `--device-auth` there.

3. **API key (no browser):** pipe a key in —

   ```bash
   printenv OPENAI_API_KEY | codex login --with-api-key
   ```

   Use this when you have a key and want a non-interactive setup, or when the
   ChatGPT plan on the account doesn't include Codex.

The eval tier also needs **network egress** to the Codex/OpenAI backend (the
deterministic tier doesn't — it only talks to the in-process mock). Install the
CLI with `npm i -g @openai/codex` (pin the version — the `codex exec --json`
event schema can shift between releases; validated against `codex-cli` 0.141.0).

## Keeping eval results fresh + the nudge (Codex)

The eval lock works on Codex exactly as on Claude Code — `--check` just hashes your
eval's inputs, so it needs no harness binary. See the [agnostic
guide](harness-testing.md#keep-eval-results-fresh-in-ci-the-lock) for how it works.

What's different on Codex is **how the reminder reaches the agent.** Here's the
honest status of each channel:

| Channel                                       | On Codex?                                                                                                                                                                                                                                             |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eval --check` staleness gate (CI)            | ✅ identical — the hard gate is fully there                                                                                                                                                                                                           |
| `test-harness` **skill** (documents the lock) | ✅ installs via the cross-agent skills CLI                                                                                                                                                                                                            |
| `AGENTS.md` one-line note (opt-in)            | ✅ idiomatic on Codex — it's the normal place for tool guidance (not written for you)                                                                                                                                                                 |
| The PostToolUse **nudge hook**                | ❌ not today: Codex ignores the hook shape vigiles writes, so the nudge never runs ([#1040](https://github.com/zernie/vigiles/issues/1040)). Codex itself honours `additionalContext` on `PostToolUse`, so it will reach the agent once that is fixed |

So on Codex today: the **skill** and the optional **`AGENTS.md` note** work; the
**hook-delivered nudge** does not run yet ([#1040](https://github.com/zernie/vigiles/issues/1040)). The CI gate (`eval --check`) is unaffected — it
works the same everywhere.

## See also

- [`docs/harness-testing.md`](harness-testing.md) — the harness-agnostic core: levels, the `Trace` model, the runners, evals, vitest/jest, CLI, CI.
- [`docs/harness-testing-claude-code.md`](harness-testing-claude-code.md) — the Claude Code parallel (`scriptModel` + the Anthropic mock, `${CLAUDE_PLUGIN_ROOT}`, the srt sandbox).
- [`docs/harnesses.md`](harnesses.md) — the adapter/import model + the capability matrix (where Codex sits, with the subagent + `runEval` footnotes).
