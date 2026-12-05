# Authoring a harness adapter

vigiles ships an adapter for **Claude Code**. Teaching it a new harness — Codex,
Gemini CLI, OpenCode, or your own in-house agent runner — is **writing one
object** against five small port interfaces, then registering it. The core never
changes; the architecture boundary (`core ⊄ adapter`) guarantees it.

Everything you need is one import:

<!-- vigiles:check -->

```ts
import {
  type HarnessAdapter,
  type HarnessDialect,
  type PluginLayout,
  type HarnessRuntime,
  type HookProtocol,
  type ModelMock,
  conformance,
} from "vigiles/harness/kit";
```

The built-in adapters are held to the same import: vigiles's own lint lets an
adapter in its tree reach vigiles only through this kit. So the kit is the
whole API. If you need something it lacks, so did we, and it belongs in the kit.

## The five ports

A harness differs from Claude Code along two axes — **format** (what it reads and
writes) and **transport** (how it runs) — captured by five descriptors:

| Port             | Axis      | What it describes                                                                                                                |
| ---------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `HarnessDialect` | format    | built-in tool catalog, never-available tools, MCP tool shape, hook event names, instruction-file targets, SKILL.md keys it reads |
| `PluginLayout`   | format    | where the instruction file / skills / agents / commands / hooks / settings live on disk, and which instruction files it loads    |
| `HarnessRuntime` | transport | the agent binary to spawn, how to point it at a no-key mock model, and which binary versions can run a test                      |
| `HookProtocol`   | transport | how a hook signals block/deny (exit code, decision values) and the shape of one hook entry in the settings file                  |
| `ModelMock`      | transport | the mock model's wire format (`anthropic-messages` / `openai-responses`) + endpoints                                             |

Each port is a value object with a few methods. `dialect` and `layout` are
always required. The other three depend on what your harness can do, and the
adapter's capability flags decide which: the type refuses an adapter that
declares a capability without its ports, and the conformance kit says which
one is missing.

## Write the adapter

A `HarnessAdapter` bundles the ports plus three methods: `detect(exists)`,
which the CLI uses to recognize a repo; `claims(path)`, which labels a surface
the audit found on its own; and `advisories(read)`, which reports problems with
your harness's install on this machine.

CI type-checks this adapter against the current kit on every change. It has
shell hooks and no test tier yet, the smallest shape that still runs your
users' hooks:

<!-- vigiles:check -->

```ts
import {
  layouts,
  settingsCodecs,
  type HarnessAdapter,
  type HarnessDialect,
  type HookProtocol,
  type InstructionChain,
  type PluginLayout,
} from "vigiles/harness/kit";

const dialect: HarnessDialect = {
  name: "my-harness",
  builtinAgentTools: ["Run", "Edit", "Search"],
  neverAvailableTools: [],
  // The effect classes `purity` reads (see "Optional: effect classes" below).
  sideEffectingTools: ["Run", "Edit"],
  unboundedTools: ["Run"],
  mcpToolPattern: /^mcp__[a-z0-9_-]+__[a-z0-9_-]+$/i,
  hookEvents: ["PreToolUse", "PostToolUse", "Stop"],
  instructionTargets: ["AGENTS.md"],
  pluginRootToken: "${MY_PLUGIN_ROOT}",
  // The SKILL.md frontmatter keys your harness reads. `compile` writes only
  // these, so a skill compiled for your harness carries no inert keys.
  skillFrontmatterKeys: ["name", "description"],
};

const layout: PluginLayout = {
  name: "my-harness",
  manifestPath: ".myagent/config.json",
  settingsPath: ".myagent/settings.json",
  // The ENCODING, as a codec. Two ship in the kit (`settingsCodecs.json`,
  // `settingsCodecs.toml`); a harness with a third encoding supplies its own
  // `{ label, parse, render }`. The entry SHAPE lives on
  // `HookProtocol.registration`.
  settings: settingsCodecs.json,
  instructionFile: "AGENTS.md",
  // Repo-relative and complete. Omit a kind your harness does not have.
  surfaces: {
    skill: ".myagent/skills", // <dir>/<name>/SKILL.md
    agent: ".myagent/agents",
    command: ".myagent/commands", // <dir>/<name>.md
  },
  // Which of the instruction files vigiles found your harness loads, in load
  // order. `files` maps each repo-relative path to its text. A harness that
  // reads only its root AGENTS.md answers like this; the API reference covers
  // the `unloaded`, `imports` and `patterns` lists.
  instructionChain(files): InstructionChain {
    const root = files["AGENTS.md"] === undefined ? [] : ["AGENTS.md"];
    return {
      loaded: root.map((path) => ({ path, role: "root", scope: "repo" })),
      unloaded: [],
      imports: [],
      patterns: [],
      redirects: [],
    };
  },
  pluginRootToken: "${MY_PLUGIN_ROOT}",
  mcpConfigFile: ".mcp.json",
  mcpManifestKey: "mcpServers",
  // Executable hook SCRIPTS, distinct from where hooks are REGISTERED. Omit it
  // when the harness has no scripts dir (in-process code-module hooks).
  hookScriptsDir: ".myagent/hooks",
};

const hookProtocol: HookProtocol = {
  name: "my-harness",
  blockExitCode: 2,
  denyDecisionValues: ["block", "deny"],
  eventEnvVars: [],
  // Events that honor `additionalContext` injection; a shell-hook adapter must
  // declare at least one. Deprecated in favour of `dialect.eventCapabilities`,
  // but still required until the next major (the two must agree).
  injectableEvents: ["PostToolUse"],
  // One command on one event, in your settings file's entry shape. This one
  // nests commands under a matcher, as Claude Code does.
  registration(on, matcher, command) {
    const handler = { type: "command", command };
    const entry =
      matcher === undefined
        ? { hooks: [handler] }
        : { matcher, hooks: [handler] };
    return { hooks: { [on]: [entry] } };
  },
  // Merge a compiled hook file's entries into parsed settings: replace the
  // entries that mention `managedBy` (that hook file), keep everything else.
  mergeRegistrations(existing, compiled, managedBy) {
    const hooks = { ...(existing.hooks as Record<string, unknown[]>) };
    for (const [event, entries] of Object.entries(compiled)) {
      const theirs = (hooks[event] ?? []).filter(
        (entry) => !JSON.stringify(entry).includes(managedBy),
      );
      hooks[event] = [...theirs, ...entries];
    }
    return { ...existing, hooks };
  },
};

// `satisfies`, not a `: HarnessAdapter` annotation: the annotation widens
// `name` to `string`, and a registry of widened names cannot say which
// harnesses exist.
export const myHarnessAdapter = {
  name: "my-harness",
  // What this harness can drive. These are DISCRIMINANTS: declaring a
  // capability makes its ports required and denying one makes them forbidden,
  // both at compile time.
  harnessTesting: false, // true requires runtime, modelMock and the drivers (below)
  shellHooks: true, // requires hookProtocol
  subagents: true, // false makes the subagent rules report n/a
  dialect,
  layout,
  hookProtocol,
  // detect gets an `exists` predicate, never a root: it may only ask about
  // paths, so registering your adapter cannot widen what vigiles reads. It
  // returns a *specificity score* (0 = not this harness; higher wins) and
  // which kind of marker matched. A strong signal (your own config file)
  // should outscore a weak one (a shared AGENTS.md).
  detect(exists) {
    if (exists(".myagent/config.json")) {
      return { specificity: 3, via: "manifest" };
    }
    if (exists("AGENTS.md")) {
      return { specificity: 1, via: "instruction-file" };
    }
    return { specificity: 0, via: "instruction-file" };
  },
  // claims answers "is this repo-relative path one my harness reads?" — a PATH,
  // never a root. The audit discovers surfaces by shape on its own and asks
  // every registered adapter to label what it found. A surface NO adapter
  // claims is reported as a finding rather than silently graded around.
  // `layouts.claims` derives the answer from your layout, so a layout that moves
  // takes its claim with it. `detect` may only ask about paths `claims` accepts.
  claims: (path) => layouts.claims(layout, path),
  // Problems with your harness's install that bear on how far the report can
  // be trusted, one line each. `[]` when there is nothing to say.
  advisories: () => [],
} satisfies HarnessAdapter;
```

### Optional: the test tier

Set `harnessTesting: true` once vigiles can spawn your binary against a mock
model. The type then requires five more fields on the adapter: `runtime` and
`modelMock` (below), the `harnessTest` record of what one run can be asked for
(see [Prove what your `harnessTest` record declares](#prove-what-your-harnesstest-record-declares)),
and two async thunks, `harnessTestDriver` and `liveDriver`, returning a
`HarnessTestDriver` and a `HarnessLiveDriver`. The drivers are documented in
[the kit reference](api/harness-kit.md#drivers).

<!-- vigiles:check -->

```ts
import type { HarnessRuntime, ModelMock } from "vigiles/harness/kit";

export const runtime: HarnessRuntime = {
  name: "my-harness",
  agentBinary: "myagent",
  modelBaseUrlEnv: "MYAGENT_BASE_URL",
  modelApiKeyEnv: "MYAGENT_API_KEY",
  mockApiKey: "sk-mock",
  // How to point the binary at a mock served at `baseUrl`: extra argv, extra env.
  wireMock: (baseUrl) => ({
    args: [],
    env: { MYAGENT_BASE_URL: baseUrl, MYAGENT_API_KEY: "sk-mock" },
  }),
  // The part of `myagent --version` that changes agent behaviour, so a cached
  // replay goes stale on a real upgrade. `""` opts out.
  versionKey: (raw) => /\d+\.\d+/.exec(raw)?.[0] ?? "",
  // Can this binary run a test? `supported`, `too-old` (with a cure) or
  // `unparsable`.
  versionCheck(raw) {
    const version = /\d+\.\d+\.\d+/.exec(raw)?.[0];
    return version === undefined
      ? { kind: "unparsable", raw }
      : { kind: "supported", version };
  },
  // Optional. What a child run may inherit: the auth a scrubbed run keeps, and
  // the variables that mark YOUR harness's live session (never passed to a child).
  runEnv: {
    keep: ["MYAGENT_API_KEY"],
    keepHomeFiles: [".myagent/auth.json"],
    sessionIdentity: ["MYAGENT_SESSION_ID"],
  },
};

export const modelMock: ModelMock = {
  name: "my-harness",
  wireApi: "openai-responses",
  modelEndpoint: "/v1/responses",
};
```

### Optional: the always-loaded context

If your harness lists skills to the model at session start, give the dialect a
`skillListing` — `entry(skill, settings)` returns one listed skill exactly as
the harness renders it (or `null` when it hides that skill) — and if it has
output styles, give `layout.outputStyles` a `selected(settings)` that reads
which style a settings object switches on. `vigiles audit` then prints both
under the instruction weight, and the `context-creep` rule counts them. If
your harness drops descriptions past a size for the whole listing, give
`skillListing` a `budget` too — `limit(settings)` returns that size in your
unit for one commit (and `setBy`, the committed setting that moved it) — and
`context-creep` checks the listing against it. Leave any of them out and the
report says that part is not modelled for your harness, rather than counting
it as zero or inventing a limit. See
[the adapter API reference](api/harness-kit.md#the-always-loaded-context-dialectskilllisting-and-outputstylesselected).

### Optional: effect classes

`purity` (on agents and skills) reads two lists off your dialect. Leave them
out and every tool in `builtinAgentTools` counts as read-only, so a `pure` unit
could hold your shell.

| Field                | Holds                                                               | What `purity` does with it |
| -------------------- | ------------------------------------------------------------------- | -------------------------- |
| `sideEffectingTools` | every tool that changes something: writes, runs, fetches, delegates | `pure` refuses them        |
| `unboundedTools`     | the side-effecting tools whose name does not bound what they do     | `bounded` refuses them too |

A shell belongs in both, and so does a tool that starts an agent or a skill with
tools of its own. A file edit belongs only in the first: its name says what it
touches. Every `unboundedTools` entry must also be in `sideEffectingTools`; the
conformance kit fails the adapter otherwise.
Leave `unboundedTools` out only when your harness has no such tool: without it,
vigiles reads every side-effecting tool as bounded, a shell included.

### Optional: pure skills

If your harness can run a skill with a restricted tool set, give the adapter a
`skillFence` port (`SkillFencePort`): `lower(request)` takes a `SkillFenceRequest` and returns a `SkillFenceLowering`: the skill fields and the companion agent that make the restriction hold, or a refusal saying why it cannot hold
for that skill. A spec opts in with `purity: "pure"` plus an entry in
`harnesses` built by your adapter. Your `lower` gets the options exactly as the
author wrote them, untyped, so parse them (a strict Zod schema) and refuse
anything that would not keep the promise. Without the port, compile refuses any such
skill your harness reads. See [pure skills](skills.md#pure-skills--purity--experimental)
and `SkillFencePort` in [the kit reference](api/harness-kit.md#pure-skills).

## Validate it

Drop the conformance checks in your test suite. `conformance.assert`
verifies every port is populated, the cross-port invariants hold (names agree,
`instructionFile` is a declared target, the plugin-root tokens match), **and**
that your dialect drives the compiler. `conformance.assertLoadsHooks` is the
behavioural one — it round-trips a real settings file through your `layout`, so
a layout that points at the right file in the wrong format (the JSON-vs-TOML
trap) fails loudly instead of silently running zero hooks:

```ts
import { test } from "vitest";
import { conformance } from "vigiles/harness/kit";
import { myHarnessAdapter } from "./my-harness-adapter.js";

test("my adapter conforms", () => {
  conformance.assert(myHarnessAdapter); // ports + invariants + compiler
  conformance.assertLoadsHooks(myHarnessAdapter); // settings-format round-trip
});
```

### Prove what your `harnessTest` record declares

If your adapter declares `harnessTesting: true`, its `harnessTest` record makes
five promises. Run a **capability probe** for each one:

| Key                 | The question                                                    | Declared absent: the refusal                                    |
| ------------------- | --------------------------------------------------------------- | --------------------------------------------------------------- |
| `scriptedToolCalls` | Does the scripted mock serve tool-call turns, or only text?     | `tool-turn-not-supported`                                       |
| `toolSelection`     | Can a run restrict which tools exist (`tools`)?                 | `tools-not-supported`                                           |
| `toolApproval`      | Can a run choose which tools are pre-approved (`allowedTools`)? | `tool-approval-not-supported`                                   |
| `extensionKinds`    | Which extension kinds can one run load beside the project?      | `extension-not-supported`                                       |
| `replies`           | Can a run tell the agent's replies apart, one per turn?         | none: the reply check answers "cannot tell … on <your harness>" |

A key declared present is driven through your real binary and must show up in
the run; a key declared absent must be refused by the runner by name, before
anything is spawned. Leave `replies` undeclared and its probe fails: say which it
is. `toolApproval` is optional so an adapter written before it existed still
compiles, and undeclared counts as `false`: `allowedTools` is refused, never
silently dropped. Its probe checks that `allowedTools: [T]` still offers the
other built-ins (an approval, not a selection). It cannot check that an
unapproved call is refused, because that needs a valid input for your tool, so
prove that in your own tests.

```ts
import { test, expect } from "vitest";
import { runHarnessTest } from "vigiles";
import { experimental_runCapabilityProbe } from "vigiles/harness/kit";
import { myHarnessAdapter } from "./my-harness-adapter.js";

for (const key of [
  "scriptedToolCalls",
  "toolSelection",
  "toolApproval",
  "extensionKinds",
  "replies",
] as const) {
  test(`my adapter: ${key} holds as declared`, async () => {
    const r = await experimental_runCapabilityProbe(
      myHarnessAdapter,
      key,
      runHarnessTest,
    );
    expect(r.kind, r.kind === "failed" ? r.why : "").not.toBe("failed");
  }, 150_000);
}
```

A probe proves the declaration is not an over-claim. It does not catch an
under-claim (a capability your harness has but you declared absent): that only
costs your users a feature, never a silent wrong result.

### How the registry tests your adapter automatically

You don't have to remember to write the calls above for an adapter you _ship_.
Once it's in the registry (`ADAPTERS`), the **contract suite**
(`src/adapter-contract.test.ts`) runs the whole conformance kit over **every**
registered adapter in a loop — so registering a harness auto-subjects it to every
contract, and you cannot leave a new harness untested. The suite is
**capability-gated**: a contract for a capability your adapter declares it lacks
(`shellHooks: false`, `harnessTesting: false`) becomes a **visible `it.skip(… n/a
…)`**, never a silent pass. A companion meta-test asserts every
`src/adapters/<dir>/` is either registered **or** a declared prototype — so an
adapter directory that exists but was never wired in **fails the build**. This is
the structural half of the [test-both-harnesses](harnesses.md) discipline: the
gap is caught by the registry, not by reviewer memory.

(Genuinely harness-_specific_ behaviour — your wire-format SSE renderer, a
real-binary integration test — still lives in your `src/adapters/<harness>/`
suite, gated/skipped loudly when the binary isn't on PATH.)

## Wire it up

- **Library use:** validate it with `conformance.assert(myHarnessAdapter)`
  and pass its layout to the loader — `loadPlugin(path, myHarnessAdapter.layout)`
  from `vigiles/harness/claude-code`, whose second argument takes any layout.
  Compiling specs goes through the CLI (`vigiles compile`), not a library call.
- **CLI auto-detection:** add it to the registry (`src/adapter-registry.ts`
  `ADAPTERS`) so `vigiles compile|scan|lint` detect it from a repo's layout
  (highest `detect` specificity wins). Claude Code stays the default, so nothing
  existing breaks. Users force a harness with `--harness <name>` when a repo
  matches more than one.

## What's not a descriptor (yet)

Three seams still carry harness-specific _behaviour_, not just facts, and are
extracted opportunistically as a second real implementation lands: the instruction-file/skill **renderers**
in the compiler, the hook **decision-decode** beyond exit-code/values, and the
model-mock **HTTP server** (the `ModelMock` descriptor names the wire format; the
SSE renderer is per-harness). For a harness whose model can't be pointed at a
custom endpoint (a closed, hosted agent), the mock-backed test tiers don't apply
— you still get the full **reference-verification** layer.

## See also

- [`docs/api/harness-kit.md`](api/harness-kit.md) — the full **API reference**: every port field (with Claude Code + Codex example values), the conformance functions, and the registry API.
- [`docs/harnesses.md`](harnesses.md) — how a consumer _selects_ a harness.
