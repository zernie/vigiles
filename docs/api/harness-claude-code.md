# `testbud/harness/claude-code`

The Claude Code pieces of a harness test: the adapter object, the plugin loader,
the scripted Anthropic Messages mock, the parsers of Claude Code's output, the
skill-selection matrix, and the typed spec builders checked against Claude Code's
tool catalog.

**For:** test authors targeting Claude Code. The harness-agnostic runners and
checks (`runHarnessTest`, `runHook`, `check`) live on the `testbud` root; this
entry is what you pass them when the harness is Claude Code. Codex has its own
entry, [`testbud/harness/codex`](harness-codex.md).

Signatures are in the [generated API reference](https://zernie.github.io/vigiles/api/).
Guides: [Claude Code harness testing](../harness-testing-claude-code.md) and the
[testing API](README.md#picking-a-runner).

## Typical tasks

### Script a model and run the real `claude` against it

No key, no cost: `claude` talks to an in-process mock that plays your turns in
order. A run that asks for a turn past the end of the script fails.

```ts
import { runHarnessTest, check, assertChecks } from "testbud";
import { scriptModel, claudeCodeAdapter } from "testbud/harness/claude-code";

await using r = await runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  userSettings: {
    hooks: {
      Stop: [
        {
          hooks: [{ type: "command", command: "test -f {cwd}/DONE || exit 2" }],
        },
      ],
    },
  },
  model: scriptModel([
    { text: "done?" },
    { tool: "Bash", input: { command: "touch DONE" } },
    { text: "done" },
  ]),
});
assertChecks(r, [check.writes({ include: ["DONE"] })]);
```

### Load a plugin the way Claude Code assembles it

`loadPlugin` reads the manifest and hooks, materializes skills and agents, and
lists the surfaces only a real model can drive in `warnings`.

```ts
import { loadPlugin } from "testbud/harness/claude-code";

const plugin = loadPlugin("./my-plugin");
console.log(plugin.settings.hooks, Object.keys(plugin.files), plugin.warnings);
```

### Unit-test a file hook with both path spellings

Claude Code sends an absolute `file_path`; hand-written relative events hide bugs.
`fileToolEvents` returns both.

```ts
import { runHook } from "testbud";
import { fileToolEvents } from "testbud/harness/claude-code";

for (const event of fileToolEvents("src/index.ts")) {
  const result = runHook("node .claude/hooks/guard.mjs", event);
  console.log(result.verdict); // "blocked", "allowed", "timed-out" or "inconclusive"
}
```

### Catch one skill stealing a sibling's prompts

Per-skill trigger rate asks each skill in isolation, so it cannot catch one skill
taking a **sibling's** prompt. The `measureSelectionMatrix` eval runs each skill's own
prompts against the whole installed set and records which skill fired: an N×N
matrix whose diagonal is recall and whose off-diagonal mass is collision. It is
Claude Code only, because only Claude Code reports which skill the selector chose;
on another harness the report says `available: false` rather than passing.

<!-- testbud:check -->

```ts
import { defineEval } from "testbud";
import {
  assertNoCollision,
  type SelectionReport,
} from "testbud/harness/claude-code";

export default defineEval({
  measureSelectionMatrix: { pluginDir: "./my-plugin", trials: 1 },
  // `report` is annotated: an unannotated callback is typed from the first
  // `defineEval` overload and becomes an `EvalReport`.
  assert: (report: SelectionReport) =>
    assertNoCollision(report, { maxOffDiagonal: 0.2 }), // per-skill collision ceiling
  // or the plugin-wide rate: assertNoCollision(report, { maxPluginCollision: 0.1 })
});
```

This calls a real model, so it runs only inside `npx testbud eval <file>`. Prompts are derived from each skill's description
unless you pass `prompts` (a `{ skill: { prompts: [...] } }` map).

- **Zero-setup** — omit `prompts` and they're derived from descriptions (the same
  generator the `audit` trigger tier uses). Body-stubbed, so it measures
  _selection_ cheaply (the skill's procedure never runs).
- **`assertNoCollision`** — with no options it demands **zero** collision;
  `maxOffDiagonal` caps each skill's collision rate, `maxPluginCollision` caps the
  plugin-wide rate. It **throws on a green that tested nothing** (unavailable
  harness / zero runs), never a silent pass.
- It's the behavioral confirmation of the deterministic
  [`description-overlap`](../rules/description-overlap.md) lint rule: the rule says
  "these two look confusable," the matrix says "they collide X% of the time."

### Get a compile-time error for a bad tool and purity pair

```ts
import { experimental_agent } from "testbud/harness/claude-code";

experimental_agent({
  name: "reader",
  description: "Read-only reviewer.",
  purity: "pure",
  tools: ["Read", "Bash"], // tsc error: Bash is side-effecting
});
```

## Exports

### Adapter

- `claudeCodeAdapter`: the Claude Code adapter; its ports (`layout`, `dialect`, `runtime`, `hookProtocol`, `modelMock`, `harnessTestDriver()`) and its tool catalog (`builtinAgentTools`, `sideEffectingTools`, `unboundedTools`) are fields of it. Pass it to the runners as `{ adapter }`.
- `ClaudeCodeAdapter`: the type of `claudeCodeAdapter`, a `HarnessAdapter` with literal capability flags plus the tool catalog. Type a wrapper's parameter with it, and `runHarnessTest` keeps checking the spec against Claude Code's capabilities.

### Plugin loader

- `loadPlugin`: read a plugin or repository directory into hooks settings, materialized files, and warnings.
- `LoadedPlugin`: what `loadPlugin` returns.
- `ReadFailure`, `ListFailure`: why a file or a directory in `LoadedPlugin.notLoaded` was not read.
- `ManifestPathProblem`: why a path `plugin.json` lists was refused: it does not start with `./`, or it resolves outside the plugin.

### Scripted model

- `scriptModel`: build a turn script from text turns and scripted tool calls.
- `startMock`: start the Anthropic Messages mock on a free port, for driving it directly.
- `MockHandle`: the running mock: `url`, `requests`, `count`, `sideChannelCount` and `close`.
- `TurnInfo`: what the `onTurn` callback of `startMock` receives for each turn.

### Reading a run

- `claudeAvailable`: whether the `claude` binary can be run here; use it to skip or fail loudly.
- `parseToolCalls`: the tool calls of a `stream-json` transcript.
- `fileToolEvents`: both spellings of a file-tool hook event, for `runHook`.
- `FileToolEventOptions`: options of `fileToolEvents`: `tool`, `event`, `input`, `extra` and `root`.

### Skill selection

- `assertNoCollision`: throw when a skill's prompts are taken by a sibling above a ceiling, or when nothing was measured.
- `SelectionMatrixOptions`: options of the `measureSelectionMatrix` eval (with `pluginDir`), including curated `prompts`.
- `TriggerPromptSet`: the curated `prompts`: bare skill name to its `SkillPrompts`.
- `SkillPrompts`: one skill's `prompts` that should fire it and `irrelevant` prompts that should not.
- `SelectionOptions`: model, trials, concurrency and effort, shared with the audit's trigger tier.
- `SelectionReport`: the matrix, the collision rate and the per-skill stats.
- `SkillSelectionStat`: one skill's recall, collision rate and the skills it collides with.

### Typed spec builders

- `experimental_agent`: the same builder as in [`testbud/spec`](spec.md), typed `AgentBuilder<ClaudeCodeToolVocabulary>`, so `tools` are checked against Claude Code's tool catalog at each purity level.
- `experimental_skill`: the same skill builder, typed `SkillBuilder<ClaudeCodeToolVocabulary>`, with the same check.
- `claudeCodeAdapter.experimental_skillTarget({ context: "fork", agent: { tools }, model? })`: the Claude Code entry for a skill's `harnesses`, which makes `purity: "pure"` compile to a forked skill plus an agent with only those tools; see [pure skills](../skills.md#pure-skills--purity--experimental).
- `ClaudeCodeSkillOptions`: what `experimental_skillTarget` takes: `context: "fork"`, `agent.tools` (a non-empty list of read-only built-in tools) and an optional `model` for the fork.
- `ClaudeCodeToolVocabulary`: the tool vocabulary behind that check.
- `ClaudeCodeBuiltinTool`: every built-in Claude Code tool name.
- `ClaudeCodeSideEffectingTool`: the built-in tools that change something.
- `ClaudeCodeReadOnlyTool`: the built-in tools that only read.
- `ClaudeCodeUnboundedTool`: the built-in tools whose name does not bound what they do (`Bash`, `PowerShell`, `Monitor`, `Agent`, `Task`, `Skill`): a shell runs any command, and an agent or skill starter brings tools of its own. `bounded` refuses them; see [why `bounded` refuses a shell](../spec-format.md#three-layers-of-enforcement).
- `ClaudeCodeBoundedTool`: the tools a `bounded` unit may declare: every built-in tool except the `ClaudeCodeUnboundedTool` ones.
