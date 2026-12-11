# `testbud/harness/codex`

The OpenAI Codex harness: the adapter object, the OpenAI Responses mock, the
parser of `codex exec` output, and the eval and live drivers.

**For:** test authors targeting Codex. It sits beside
[`testbud/harness/claude-code`](harness-claude-code.md): the same runners and
checks from `testbud`, a different transport (the `codex` binary and the Responses
mock). Subagent contracts are Claude Code only.

Trigger-rate on Codex is experimental. Codex emits no skill-selection event, so
testbud infers "fired" from a `SKILL.md` read and the number can be wrong either
way; treat it as directional. See
[Codex harness testing](../harness-testing-codex.md#trigger-rate-on-codex-is-experimental).

Signatures are in the [generated API reference](https://zernie.github.io/testbud/api/).

## Typical tasks

### Run a deterministic test against real `codex exec`

Pass the adapter. The scripted model is text turns and scripted shell calls
(`{ tool: "shell", input: { command } }`), with no key and no network.

```ts
import { runHarnessTest } from "testbud";
import { codexAdapter } from "testbud/harness/codex";

const r = await runHarnessTest(codexAdapter, {
  project: { files: {} },
  prompt: "say exactly HELLO_CODEX and nothing else",
  model: [{ text: "HELLO_CODEX" }],
  sandbox: { dangerouslyUnsandboxed: "a scripted reply, no tools" },
  timeoutMs: 60_000,
});
console.log(r.output.includes("HELLO_CODEX"), r.modelRequests.length);
```

### Measure a skill's trigger rate on Codex

Pass the eval driver. The report is stamped experimental and a warning is printed.

It is **refused by default**: `codex exec` runs with Codex's own sandbox bypassed, and testbud has no
sandbox for it yet, so every command the model chooses would run with your rights. On a machine you
can throw away, it takes two opt-ins: `TESTBUD_UNCONFINED_CODEX_EVAL="<why>"` in the environment, and
`sandbox: { dangerouslyUnsandboxed: "<why>" }` in the spec, because testbud does not start `codex` itself.
`TESTBUD_EXPECT_SANDBOX=1` still refuses. See [Safety](../safety.md).

<!-- testbud:check -->

```ts
import { defineEval, check, type TriggerRateReport } from "testbud";
import { assertRates } from "testbud/eval";
import { paid_codexEvalDriver } from "testbud/harness/codex";

export default defineEval({
  measureTriggerRate: {
    skillsDir: ".agents/skills",
    prompts: ["...tasks the skill should handle..."],
    irrelevantPrompts: ["...unrelated tasks..."],
    fired: check.skill("greet"),
    trials: 2,
    sandbox: { dangerouslyUnsandboxed: "a VM I throw away" },
  },
  evalDriver: paid_codexEvalDriver,
  assert: (report: TriggerRateReport) => assertRates(report, { min: 0.5 }),
});
```

### Drive the Responses mock directly

```ts
import { startCodexMock } from "testbud/harness/codex";

const mock = await startCodexMock([{ text: "HELLO_CODEX" }]);
try {
  // point a `codex exec` at mock.url, then read mock.requests
} finally {
  await mock.close();
}
```

## Exports

- `codexAdapter`: the Codex adapter and its five ports plus drivers. Pass it to the runners as `{ adapter }`.
- `CodexAdapter`: the type of `codexAdapter`, a `HarnessAdapter` with literal capability flags. Type a wrapper's parameter with it, and an extension or a `tools` list still fails to compile.
- `startCodexMock`: start the OpenAI Responses mock with a script of text turns and tool calls.
- `CodexTurn`: one scripted turn: its `text`, or a `tool` and its `input`.
- `CodexRequest`: one request the mock received: `prompt`, `model` and `toolNames`.
- `CodexMockHandle`: the running mock: `url`, `port`, `requests` and `close`. The scripted calls Codex answered, with their results, are the run's `toolCalls`.
- `paid_codexEvalDriver`: the eval-tier driver; it drives a real `codex exec --json` turn (a model call, hence `paid_`) and carries the experimental caveat. Pass it as `evalDriver`.
