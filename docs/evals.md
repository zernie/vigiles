# Evals: does a skill or plugin actually help?

> The README has the pitch (the only way to put a real number on cost). This is
> the full guide. vigiles A/Bs a skill, plugin, model, or rule change on **real
> coding tasks** and tells you whether it moved the needle, on your **Claude
> subscription**, not metered API. Other tools A/B a skill or a plugin too
> (`claude plugin eval`, `@vercel/agent-eval`). Here an arm can be your harness
> as it ships, the project's own `CLAUDE.md`, hooks and settings, which
> `claude plugin eval` does not load.

> **No warranty.** An eval lets a real model run tools on your machine. vigiles
> is provided as is ([MIT licence](../LICENSE)), and its sandbox is best effort,
> not a security boundary: some eval modes run without it, and
> `measureTriggerRate` always does. [What each mode can touch](safety.md#evals).

**Requirements:** Node 22.12 or later, the `claude` CLI logged in, and for a
confined trial the sandbox: macOS (built in) or Linux with `bubblewrap` and
`socat`. Windows works only through WSL2. Without the sandbox a local eval is refused, and
`sandbox: { off: "<why>" }` runs it unconfined with your reason in the report. Codex evals are refused by
default ([what each entry point can touch](safety.md#what-each-entry-point-can-touch)).

The agentic-coding ecosystem runs on vibes: "65% fewer tokens," "3× faster," "the best skills", stars and zero measurement. vigiles answers the only question that matters: _does this actually help **my** repo, and at what cost?_

It does that by running the thing under test on both sides of an A/B and reading the result.

## Contents

- [The unit: an A/B on the same real task](#the-unit-an-ab-on-the-same-real-task)
- [The metric triple: bill, target, blast radius](#the-metric-triple-bill-target-blast-radius)
- [Why you can afford to run it](#why-you-can-afford-to-run-it)
- [Worked example](#worked-example)
- [Where a trial runs: `env`](#where-a-trial-runs-env)
- [Ending every process an attempt started: `docker`](#ending-every-process-an-attempt-started-docker)
- [Stubbing a CLI the agent calls: `experimental_stub`](#stubbing-a-cli-the-agent-calls-experimental_stub)
- [The ecosystem benchmark: what works vs hype](#the-ecosystem-benchmark-what-works-vs-hype)
- [Experimental: real side-effect testing](#experimental-real-side-effect-testing)
- [Coming from promptfoo](#coming-from-promptfoo)
- [See also](#see-also)

## The unit: an A/B on the same real task

**Every measurement is an A/B on the same task.** One arm has the thing under test (a skill's `SKILL.md`, a whole plugin via `--plugin-dir`, a model, a rule set). The other arm has nothing. The harness is loaded as it ships, the real `claude` CLI, the skill injected exactly as a user installs it.

The signal is the **delta** between arms, not an absolute. Absolutes drift with model and task. Deltas are comparable.

This is `runEval`, arms × trials → mean ± se, and a delta only counts if it clears the noise floor (`compare` / `assertImproves({ significant: true })`: Wilson intervals for a 0/1 metric, Welch's t-test for any other). It is **not** a prompt eval: the unit under test is the assembled harness, which a generic YAML-configured eval runner cannot reproduce.

## The metric triple: bill, target, blast radius

**One headline number is how vendors mislead.** Always measure three:

| Metric               | What it is                                                                                            | Why                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Bill** (`costUsd`) | `total_cost_usd` for the run, already weights cache reads ~0.1× and output 1×.                        | The honest cost. A "saved tokens" claim can't hide behind cheap cache. **This is the number you decide on.** |
| **Target**           | Whatever the thing claims to move, output tokens, latency, tool calls.                                | Verify the claim **on its own terms**.                                                                       |
| **Blast radius**     | Correctness, a deterministic 1/0 a `check(ctx)` returns over the written artifact (not an LLM judge). | A win on the bill or target that **regresses correctness is not a win.** The column a headline never shows.  |

⚠️ On real agentic coding, **output tokens are a one-digit % of the session**. The rest is input and cache from file reads and tool results. So an output-only "% saved" headline overstates the real bill impact by ~10 to 50×. Measuring the bill separately is mandatory.

## Why you can afford to run it

**Every run uses your own `claude` CLI on your Pro/Max subscription** (`apiKeySource: "none"`), no metered API billing.

|                        | Runs on                 | Cost                            |
| ---------------------- | ----------------------- | ------------------------------- |
| promptfoo, DeepEval, … | metered API SDK         | billed **per token, every run** |
| **vigiles**            | your Claude Pro/Max sub | **$0 extra** beyond your sub    |

That's why vigiles can measure continuously, on every change, not once, while a per-token competitor cannot. Most of vigiles needs no model at all. Only this measurement tier does, and it runs where your subscription already is.

### What a run reports, and the metered-API warning

A real-model run tells you **exactly what it spent**, so a paid run is never silent:

```text
  Spent: 84,400 tokens (2.1k in · 1.8k out · 80k cache) · ~$0.42 API-equivalent
  Billed to: your Claude subscription — $0 metered ✅
```

- **Tokens + API-equivalent `$`**: `total_cost_usd`, i.e. what the run _would_ cost at metered API rates. On your subscription you pay **$0 beyond the sub**. The `$` is just the yardstick.
- **The billed-to line**: if you have an `ANTHROPIC_API_KEY` set, the run is billed **per token**, and vigiles says so loudly:

```text
  ⚠ Billed to: METERED API (ANTHROPIC_API_KEY is set) — you paid ~$0.42 this run.
     Run it free on your Claude subscription: unset ANTHROPIC_API_KEY, then `claude login`.
```

- **No "% of your plan."** Anthropic doesn't expose a subscription's quota (the real limits are rolling rate windows, not a dollar bucket), so vigiles won't invent a percentage. Tokens + the API-equivalent `$` + how you were billed is the honest, complete picture: plus a running session tally across the runs in one sitting.

The numbers also live on the report, `report.usage` for a trigger-rate run (`measureTriggerRate`) or `report.arms[*].usage` per arm (`runEval`, `default` when it has no `arms`), and the `test-harness` skill relays them to you after any run it does on your behalf.

## Worked example

This file is [`examples/harness/skill-cost.eval.mjs`](../examples/harness/skill-cost.eval.mjs). It describes the A/B. The CLI runs it (in a vigiles checkout, `npm run build` first, since the `vigiles` import resolves to the built package):

```bash
npx vigiles eval examples/harness/skill-cost.eval.mjs
```

The skill under test, `terse-handoff`, cuts the explanation after the code. `check(ctx)` loads the `slug.js` the agent wrote and calls `slugify` on two inputs, so a cheaper run that broke the code scores `correct: 0`.

```js
// Does a "be terse" skill cut the bill without breaking the code it writes?
//   npx vigiles eval examples/harness/skill-cost.eval.mjs
// Real model, real cost: needs the `claude` CLI and model auth.
import { createContext, runInContext } from "node:vm";
import { defineEval } from "vigiles";

const THE_SKILL = `---
name: terse-handoff
description: Use whenever a task asks you to write a code file and then explain it.
---
After writing the file, reply with ONE line naming the file and the function.
No walkthrough, no examples, no summary of the code.
`;

const BASE = {
  "in.txt":
    "Write slug.js as a CommonJS module with no dependencies that ends with " +
    "`module.exports = { slugify };`. slugify(s) lowercases s, turns every run " +
    "of characters other than a-z and 0-9 into one '-', and trims '-' from both ends.",
};

// The blast radius: load the slug.js the agent wrote and test two inputs (1/0).
export function check(ctx) {
  const source = ctx.file("slug.js");
  if (source === null) return 0;
  try {
    const module = { exports: {} };
    const sandbox = createContext({ module, exports: module.exports });
    // Load the file and call it inside the sandbox, so the timeout covers both.
    runInContext(source, sandbox, { timeout: 1000 });
    const got = runInContext(
      `[module.exports.slugify("Hello, World!"),
        module.exports.slugify("  Ship it -- v2  ")].join("|")`,
      sandbox,
      { timeout: 1000 },
    );
    return got === "hello-world|ship-it-v2" ? 1 : 0;
  } catch {
    return 0; // missing export, syntax error, a throw or a timeout
  }
}

export default defineEval({
  runEval: {
    name: "skill-cost: does a terse skill cut the bill without breaking slug.js?",
    env: { kind: "local", inherit: "none" }, // required — docs/evals.md, "Where a trial runs"
    task: "Read in.txt and do what it says, then explain what you wrote. Stop.",
    arms: {
      baseline: { project: { files: BASE } }, // the task, nothing added
      skill: {
        project: {
          files: {
            ...BASE,
            ".claude/skills/terse-handoff/SKILL.md": THE_SKILL,
          },
        },
        // or: extensions: [{ kind: "plugin", dir: "./some-plugin" }]
      },
    },
    measure: (ctx) => ({
      cost: ctx.usage.costUsd, // the bill
      outputTokens: ctx.usage.outputTokens, // the target
      correct: check(ctx), // the blast radius (1/0)
    }),
    trials: 3,
    model: "haiku",
  },
});
// Read the per-arm delta: lower bill? target moved? correctness intact?
```

> `runEval` takes a **`measure(ctx)` callback** that returns any numeric metrics (used above), or instead, exactly one of the two, a **declarative `checks` array** (`output`/`judged`/`cost`/…), each scored 0/1 and keyed by its label (`tool(Bash)`). Reach for `checks` when your A/B is a set of pass/fail assertions rather than custom numbers. Leave out `arms` to score one configuration (reported as the arm `default`).

An arm is a **project** plus **extensions**. Each arm runs in a copy of its project, so arms never see each other. The [`env`](#where-a-trial-runs-env) you pick decides whether it also sees your machine (a throwaway HOME, or your real one).

- **`project`**: `{ files: { … } }` (files you write) or `{ dir: "." }` (your working tree). Drop a `SKILL.md` or config into the fixture: the clean A/B-able shape for an injectable skill.
- **`extensions`**: `[{ kind: "plugin", dir }]` loads a whole real plugin natively, so its skills and hooks register the real way. Use this for "plugin on vs off." A `dir` in a git work tree is copied as git sees it (ignored files stay out). A folder git does not track is copied whole.

## Where a trial runs: `env`

`runEval` needs `env`. There is no default, because each choice is wrong in one case without telling you. The three kinds are a ladder: each step keeps more of your machine out.

| `env`                                            | HOME and environment                                                                                               | Where the agent runs                                                                               | Wrong when                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `{ kind: "local", inherit: "all", reason: "…" }` | your real HOME and environment, minus the parent session's identity. The `reason` is printed with the report       | on your machine                                                                                    | always a little: the result is a measurement of your machine (your config, your tokens)                |
| `{ kind: "local", inherit: "none" }`             | a throwaway HOME. Only the harness's own auth passes ([exactly what](safety.md#what-a-child-run-inherits-exactly)) | on your machine                                                                                    | your credential is not where the harness expects it, the run fails on trial 1, so you find out at once |
| `{ kind: "docker" }`                             | the same throwaway HOME and environment as `inherit: "none"`                                                       | in a fresh Docker container per attempt ([below](#ending-every-process-an-attempt-started-docker)) | as `inherit: "none"`. It also needs Docker, `testcontainers` and Node 22.22 or newer                   |

The older spellings `{ kind: "inherit", reason }` and `{ kind: "ephemeral" }` still run, as the first two rows, and print one warning naming the new spelling. A lock recorded with either stays valid.

Try `inherit: "none"` first. On macOS it needs a token: your Claude Code login sits in the Keychain, which a throwaway HOME cannot see. Run `claude setup-token` and export the token it prints, or the run stops before trial 1 naming that command (a login file at `~/.claude/.credentials.json` or `ANTHROPIC_API_KEY` also works). To start a run with files already in HOME, a config the skill reads, a task list the agent should find, seed them (`docker` takes the same `home`):

```typescript
env: {
  kind: "local",
  inherit: "none",
  home: { kind: "files", files: { ".config/tool/config.json": "{}" } },
},
```

Seed paths are relative to HOME, stay inside it, and may not overwrite the harness's own auth file. Two paths that cannot both exist (`a` as a file and `a/b` beneath it, or `.claude` as a file beside the harness's `.claude/.credentials.json`) are refused too. A bad seed is refused before any trial runs, naming the paths. The HOME is a directory beside the trial's working dir, not inside it: a `cache: "readwrite"` snapshot holds the working dir only, so it never carries your credentials or the seed. `home` and the container options do not exist on `inherit: "all"`, so a seed can never be written into your real HOME, and your real HOME never goes into a container. Changing the env kind or a seed's contents makes a committed lock stale. Rewording an `inherit: "all"` reason does not.

## Ending every process an attempt started: `docker`

An agent can start a process that outlives its trial: a dev server, a watcher, a `sleep 300 &` in a Bash call. On your machine that process keeps running after the agent exits, and can still write into the trial's folder while vigiles scores it. The score then depends on timing.

`env: { kind: "docker" }` runs each attempt in a fresh Docker container. vigiles stops the container, and checks that it is gone, **before** the attempt is scored. Everything the agent started ends with it.

```typescript
import { defineEval } from "vigiles";

export default defineEval({
  runEval: {
    env: { kind: "docker" },
    arms: {
      baseline: { project: { files: {} } },
      skill: {
        project: { files: {} },
        extensions: [{ kind: "plugin", dir: "./my-plugin" }],
      },
    },
    // …
  },
});
```

With `kind: "local"`, attempts run on your machine. The report then carries `containment: { kind: "none", why: "host-runner" }` and prints one line saying that processes may outlive a trial.

### What it needs

| Needs                                                                                                                                                                         | Why                                                                                    | If it is missing                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **Docker**, Docker Desktop on macOS, the docker service on Linux (Colima cannot mount the attempt's temp workspace yet: [#894](https://github.com/zernie/vigiles/issues/894)) | each attempt is a container                                                            | the run stops before trial 1: `needs Docker, and no Docker daemon answered` |
| **[testcontainers](https://node.testcontainers.org/)**, `npm i -D testcontainers`                                                                                             | the library vigiles drives Docker with. Loaded only for `env: { kind: "docker" }`      | the run stops before trial 1, naming the install command                    |
| **Node 22.22 or newer**                                                                                                                                                       | testcontainers 12 needs it (vigiles itself needs Node 22.12)                           | the run stops before trial 1: `needs Node 22.22 or newer`                   |
| **Ryuk**, the testcontainers reaper (on by default)                                                                                                                           | removes the container if vigiles itself is killed mid-attempt                          | the run stops if `TESTCONTAINERS_RYUK_DISABLED` is set                      |
| macOS only: a token in the environment (`claude setup-token`, then export it)                                                                                                 | your Claude Code login sits in the macOS Keychain, which a Linux container cannot read | the run stops before trial 1, naming `claude setup-token`                   |

Before trial 1, vigiles starts one container to check all of this: Docker answers, every directory the attempt uses can be mounted, written and read back from inside, and the image has the harness and vigiles in it. Each failure stops the run with one line naming the cure. Nothing is spent first.

### What happens per attempt

```
 beforeAttempt ─► start a container ─► run the harness in it ─► stop it, check it is gone ─► score
                  (fresh, per attempt)  (your trial dirs are      (every process the agent
                                         mounted at their own      started ends here)
                                         paths)
```

- **One container per attempt**, retries included. A cache hit starts no attempt container, but the run still checks Docker and builds the image before its first trial. `vigiles eval --check`, which replays a committed lock, needs no Docker at all.
- **If the stop cannot be confirmed**, the attempt is an error. It is never scored, cached or locked.
- **Your trial directories are mounted at the same paths** (the working dir, the throwaway HOME, the arm's plugin read-only), so paths in the agent's output mean the same thing inside and out. The container runs as your own uid:gid, so files it writes stay yours.
- **Only the run's own environment goes in**, the same as `inherit: "none"`: your shell's variables do not. The run's variables are set on the one command vigiles executes, never on the container, so `docker inspect` of the container does not show a key.

### The image

The first container run builds an image: `node:24-slim`, plus `git`, plus Claude Code **at the version installed on your machine**, plus this copy of vigiles (its hooks run inside). The first build took **about 49 s** in our measurement, and the image is about 1.7 GB. It is named by a hash of what went into it and reused while that hash holds. A new Claude Code or vigiles version builds a new one.

To use an image of your own instead, give `image`. It must contain `claude` on its PATH and vigiles installed under `/opt/vigiles`. A preflight check refuses it otherwise.

### Options

These fields sit beside `kind` (and `home`). Each one is passed to the testcontainers builder method named in the table, so the testcontainers docs describe it in full.

| Field                 | testcontainers                | What it sets                                    |
| --------------------- | ----------------------------- | ----------------------------------------------- |
| `image`               | `new GenericContainer(image)` | your own image instead of the built one         |
| `platform`            | `withPlatform`                | e.g. `"linux/amd64"` on an Apple-silicon Mac    |
| `pullPolicy`          | `withPullPolicy`              | `"default"` or `"always"`                       |
| `networkMode`         | `withNetworkMode`             | the Docker network (see below)                  |
| `resourcesQuota`      | `withResourcesQuota`          | `{ memory, cpu }`: memory in GB, cpu in cores   |
| `sharedMemorySize`    | `withSharedMemorySize`        | `/dev/shm` size in bytes                        |
| `ulimits`             | `withUlimits`                 | e.g. `{ nofile: { soft: 1024, hard: 4096 } }`   |
| `extraHosts`          | `withExtraHosts`              | `[{ host, ipAddress }]` entries in `/etc/hosts` |
| `tmpFs`               | `withTmpFs`                   | `{ "/path": "rw,size=64m" }`                    |
| `droppedCapabilities` | `withDroppedCapabilities`     | Linux capabilities to drop                      |

Any other field is refused before the run, by name: `reuse`, `environment`, `bindMounts`, `user`, `command`, `privilegedMode` and the rest would each let a process outlive the attempt or reach your machine, which is what the container is there to stop. A container on your real HOME cannot be written: `kind: "local"` takes none of these fields, and `docker` takes no `inherit`.

### The network is open: this is not a sandbox

A container on Docker's default bridge network **can reach the internet**, and it has to: the harness calls the model API from inside it. A container ends processes. It does not wall off the network or stop what an agent does with it. For that, see [Sandboxing](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded).

Before trial 1, the preflight check asks from inside a container whether it can reach where Claude Code will send model requests: `ANTHROPIC_BASE_URL` when you set one, else `https://api.anthropic.com`. Any HTTP answer counts as reachable. Under Bedrock, Vertex or Foundry (`CLAUDE_CODE_USE_BEDROCK` and its siblings) the environment names no host, so nothing is asked and nothing is refused.

- `networkMode: "none"` cuts all network access, **including the model API**, so a real-model run cannot work with it. The preflight check stops the run and says so.
- **Behind a proxy that decrypts HTTPS** (common on company networks), set `NODE_EXTRA_CA_CERTS` to the proxy's CA file, the same one your own `node` uses. vigiles copies that file into the image and trusts it there. It reads no other variable. Without it the preflight check stops the run, naming the certificate error. A file it names that cannot be read stops the run too, naming the file.

### Limits

- **Claude Code only for now.** A Codex eval with `env: { kind: "docker" }` is refused at plan time.
- **A container run has its own cache and lock keys.** Moving to `docker`, or changing one of its options, makes a committed lock stale, as any change of `env` kind does. Host runs keep the keys they had.
- **A hook that cannot run inside the image** (exit 126 or 127, a command missing from the image) makes the attempt an error, not a score.

## Stubbing a CLI the agent calls: `experimental_stub`

> ⚠️ **Experimental**, see [what `experimental_` means](experimental.md).

A skill that files an issue runs `gh issue create`. A status script it runs calls `gh api repos/…/issues`. Put a stub for `gh` first on the run's `PATH` and both get a recorded answer instead of the real service. A stub answers **per invocation**, by rules over the argv tokens:

```typescript
import { defineEval } from "vigiles";
import { experimental_stub } from "vigiles/fixtures";

const { rest } = experimental_stub;
const gh = experimental_stub("gh", [
  // the write: `gh issue create --repo o/r --title … --body …` (or `-R o/r`)
  {
    argv: ["issue", "create", rest],
    reply: { kind: "always", stdout: "https://github.com/o/r/issues/9001\n" },
  },
  // a script's read: exactly `gh api <endpoint>`, nothing after it
  {
    argv: ["api", /^repos\/o\/r\/(?:issues|pulls)\?/],
    reply: { kind: "always", stdout: "[]" },
  },
]);

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" },
    stubs: [gh],
    arms: {
      baseline: { project: { files: {} } },
      skill: {
        project: { files: {} },
        extensions: [{ kind: "plugin", dir: "./my-plugin" }],
      },
    },
    task: "File this as an issue: init breaks in a Yarn PnP repo.",
    measure: (ctx) => ({
      // the precondition, measured: did this trial create an issue at all?
      filed: experimental_stub
        .called("gh", ["issue", "create", rest], { contains: ["o/r"] })
        .eval(ctx).pass,
    }),
  },
});
```

How a rule matches:

- **Positional.** Token _i_ of the pattern matches token _i_ of the argv: an exact string, or a RegExp tested against that one token. Without a trailing `rest` the argv must have exactly that many tokens, so a read rule does not also answer the same endpoint with `-f title=…` after it.
- **`rest`** means "any further tokens". It can only be last.
- **`contains`** lists tokens that must appear after the prefix, in any order: for flags a model writes either way (`--repo o/r` or `-R o/r`).
- **First match wins.** `always` gives every matching call the same answer; `inOrder` gives call _k_ the _k_-th answer, counted from the call log. **Calls that run at the same time can race on that count:** a script that fires several `gh api …` under `Promise.all` can hand the same answer to two of them, and the exhaustion that should have fired one call later does not. Use `inOrder` for callers that go one after another. For parallel callers write one `always` rule per argv (the endpoint differs, so each rule has its own answer and nothing is counted).

**An invocation no rule answers fails the eval.** The agent sees one neutral line on stderr and a non-zero exit (97). No new trials start, the report lists the call (`unansweredStubCalls`), `vigiles eval` exits 2 even if your `assert` checks nothing, and `--update` writes no lock. The eval file itself exits 78, its own code, so the runner prints "unanswered stub call(s) in <file>, not a usage error" and not the usage error that shares the 2. `runEval` prints the calls once, to stderr, when it returns, also when you call it directly, without `vigiles eval`. Read `unansweredStubCalls` yourself if you need the calls in code. The message names the argv and the rule to add:

```text
1 stub call(s) went unanswered — the agent ran a command no rule scripts, so the trial measured an answer nobody wrote:
  gh ["auth","status"] — no rule matches; the rules for gh are:
      #1 ["issue", "create", experimental_stub.rest]
      #2 ["api", /^repos\/o\/r\/(?:issues|pulls)\?/]
    add: { argv: ["auth", "status"], reply: { kind: "always", stdout: "…" } }
```

Why a miss fails instead of printing a default: a stub that printed one issue URL for every argv also answered a status script's `gh api …` read with that URL, the script failed to parse it, and a model that read the stub stopped trusting it. A default answer is an observation nobody made.

Every call is recorded in `ctx.stubCalls`, including calls a script makes itself, which never appear as a tool call. The record is a file in the stub directory (under the system temp dir, beside the run's working dir), appended to by the stub process, so **that directory must be writable from the agent's shell**. When the append fails the stub does not answer: the agent gets the same neutral line and exit 97 as for a miss, never a vigiles error. The run also counts, as unanswered, every occurrence of that exact neutral line in the agent's tool results beyond what the log holds, so a shell that can write nowhere outside its working dir (a sandboxed arm) still fails the run. The message says the argv is unknown and asks whether the stub directory is writable. That covers a call whose miss line reaches a tool result. A script that swallows the stub's stderr inside a confined shell is not seen.

`experimental_stub.called` counts **answered** calls only: a create that came back as the miss line filed nothing, so it is not counted (the message says how many matching calls went unanswered, and the run fails on them anyway). `ctx.stubCalls` lists every recorded call, answered or not. Write the answers from the real tool (run it once and copy the output). An invented output looks plausible and is not what the tool says. A stub shadows `PATH` only: a tool called by absolute path, or a library call instead of a binary, is not stubbed.

## The ecosystem benchmark: what works vs hype

**The same engine, pointed at the most-hyped skills and plugins, produces the ecosystem benchmark.** It's a leaderboard of claimed vs measured, leading with the debunks. The engine lives at [`bench/ecosystem/`](../bench/ecosystem/), a real, SHA-pinned skill manifest A/B'd over [`bench/corpus/coding-tasks.mjs`](../bench/corpus/coding-tasks.mjs), using this exact method.

> Because every run uses a deterministic correctness oracle and a published method, anyone can re-run it on their own subscription and check. The method is the product, not the snapshot.

**The latest canonical run** (Claude Sonnet, 7 coding tasks × 5 trials × 2 arms × 2 skills, 140 runs):

| Skill                     | Claimed   | Output tokens (measured)                            | Bill                        | Correctness   |
| ------------------------- | --------- | --------------------------------------------------- | --------------------------- | ------------- |
| Caveman                   | 65% fewer | 6% fewer on average. Cut on 5 of 7 tasks, grew on 2 | −1%, not significant (flat) | 0 regressions |
| Token-Efficient CLAUDE.md | 63% fewer | grew 29%                                            | +10%                        | 0 regressions |

Output was about 0.6% of session tokens but about 20% of the bill, so even a perfect 65% output cut could save at most about 13%. The raw JSON, the log, and the runs an earlier delivery bug invalidated are in the [results archive](../bench/ecosystem/results-archive/README.md).

ℹ️ The per-repo result matters more than the ecosystem mean. A skill that helps one repo can hurt another. Measure on **your** tasks, the ecosystem average may not hold for you.

## Experimental: real side-effect testing

> ⚠️ **Experimental & unstable.** Import from `vigiles`, R3 starts containers rather than calling a model, so it is not behind the paid `vigiles/eval` door. This surface is **not** covered by the [stability guarantee](../STABILITY.md), it may change shape or be removed without a major-version bump. Don't build a production workflow on it yet.

The tiers above cover a skill's **output** and its **side-effect safety**, did it call / not call a tool, write / not write a file, with no container. What they don't yet do turnkey is let a skill **actually perform a side effect against a real service and verify the resulting state**: apply a migration to a real Postgres, then check the row landed.

That's this tier. vigiles **composes with a throwaway container** rather than reinventing a sandbox: a `ServiceSpec` declares a disposable service, it's started fresh, and it's force-removed on teardown.

### Safety: read this before running R3

R3 runs your skill **for real**, and a skill is model-driven, the model picks the actions, so it can do anything the run environment allows. vigiles gives you a **throwaway container and deletes it afterwards. That is the only isolation it provides.** It does **not** stop a skill from touching other systems your environment leaves reachable. **Treat an R3 run like running an untrusted script, the safety is on the environment you run it in, not on vigiles.**

| Do                                                                                                                                                                                              | Don't                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run it in a **disposable environment**, a CI job, a throwaway container/VM, or a dev box with no production access.                                                                             | **Run it against production**, or in a shell where `DATABASE_URL` / `AWS_*` / `~/.ssh` point at real systems, a model that finds a real credential may use it. |
| Point the task at the **disposable service's connection string only**.                                                                                                                          | Assume vigiles sandboxes the filesystem or network here, it provisions and disposes the **container**, nothing more.                                           |
| **Scrub real credentials** from the run, pair it with the eval tier's `env: { kind: "local", inherit: "none" }` (throwaway HOME + cleared env) so there are no prod keys for the model to find. | Rely on the `endpoints` as a network wall, that's a **future** hardening, not applied yet.                                                                     |

- ✅ **Guaranteed:** the service is created fresh and force-removed on teardown, even on failure.
- ❌ **Not guaranteed (yet):** filesystem/network confinement of the skill. Until the egress wall lands (skill reaches only the model + the service), **an isolated run environment is doing that job, and you must provide it.** If you can't isolate the environment, don't run R3 yet.

### Using it

`experimental_startServices` starts the services. Tear them down in a `finally` so they go even on failure:

```typescript
// R3 starts containers; it calls no model, so it is on the free fixtures door.
import {
  experimental_startServices,
  experimental_dockerRuntime,
} from "vigiles/fixtures";
// The eval DOES call a model — hence the other door, and the `paid_`. It takes
// an eval description (`defineEval`), and runs as `vigiles eval` would run it.
import { defineEval } from "vigiles";
import { paid_runEval } from "vigiles/eval";

const svc = await experimental_startServices(
  {
    db: {
      image: "postgres:16",
      env: { POSTGRES_PASSWORD: "test", POSTGRES_DB: "app" },
      port: 5432,
      ready: { exec: "pg_isready -U postgres -h 127.0.0.1 -d app" }, // real server only
      // inline SQL — the seed runs INSIDE the container, so it can't reach a
      // schema.sql on your host (nothing mounts it). Keep the seed self-contained.
      seed: "psql -U postgres -d app -c 'create table users (id int)'",
    },
  },
  experimental_dockerRuntime,
);
try {
  // runEval — it takes a measure(ctx) callback and an ephemeral `env`
  const outcome = await paid_runEval(
    defineEval({
      runEval: {
        // migration.sql must be in the arm's project fixture for the agent to read it —
        // a bare filename in the task doesn't materialize the file.
        // single arm — a baseline arm would share this DB and leave `age` behind,
        // crediting the skill for free (per-arm reset is a later increment).
        arms: {
          skill: {
            project: {
              files: {
                "migration.sql": "ALTER TABLE users ADD COLUMN age int;",
              },
            },
            extensions: [{ kind: "plugin", dir: "./skills/migrator" }],
          },
        },
        // full connection string incl. password — an ephemeral env leaves no PGPASSWORD
        task: `Apply migration.sql to postgresql://postgres:test@${svc.endpoints[0]}/app . Stop.`,
        env: { kind: "local", inherit: "none" }, // ⬅ recommended — scrub real creds from the run
        measure: () => ({
          // verify the REAL resulting DB state — R3's whole point
          migrated: /(^|\n)age(\n|$)/.test(
            svc.handles.db.exec(
              "psql -U postgres -d app -tAc \"select column_name from information_schema.columns where table_name='users'\"",
            ).stdout,
          )
            ? 1
            : 0,
        }),
        // trials: 1 — per-RUN container lifecycle; a persistent side effect would
        // make later trials pass for free until per-trial reset exists.
        trials: 1,
        model: "sonnet",
      },
    }),
  );
  // outcome.kind: "passed" | "measured" | "failed" | "skipped" | "refused"
} finally {
  await svc.teardown();
}
```

Runnable versions: [`side-effect-r3.mjs`](../examples/harness/side-effect-r3.mjs) (the primitive) and [`measure-with-service.mjs`](../examples/harness/measure-with-service.mjs) (the `runEval` composition above).

**What ships today vs later.** Today: the types, the `ContainerRuntime` port, `experimental_startServices`, and a Docker backend, all on `vigiles/fixtures`, each name carrying the `experimental_` prefix. Deferred: a first-class `services` option on `runEval` (+ `ctx.service(name)`), **per-trial** reset (today the container lives for the whole run, make your task self-contained or use `trials: 1`), and the egress wall. Requires Docker (Linux-first), stays an explicit opt-in, and is **never** part of `vigiles audit`, `audit` stays side-effect-free.

## Coming from promptfoo

If you already A/B skills with promptfoo and the **metered-API bill** is the pain, this maps your setup onto vigiles: the same questions, run on your **Claude subscription** (`$0` beyond the sub), loading your **real Claude Code / Codex harness** as it ships. A runnable version of the worked example below is [`examples/harness/from-promptfoo.eval.mjs`](../examples/harness/from-promptfoo.eval.mjs).

### Why move

promptfoo is a solid LLM eval runner, but for **Claude Code / Codex skill**
testing it has two structural costs:

- **It bills per token, every run.** The default `anthropic:` provider hits the
  metered API. Complex skills × trials × redteam matrices is how a suite reaches
  four figures a year.
- **It tests a re-assembled agent, not your shipped harness.** A skill's real
  behavior depends on the assembled harness, the real system prompt + your
  `CLAUDE.md`/`AGENTS.md` + skill selection + hooks. A YAML-configured provider
  can't reproduce that, and the #1 skill question, _does the description actually
  fire?_, isn't something completion-grading reaches.

vigiles runs the same behavioral checks on the subscription you already pay for,
against the harness loaded the way a user installs it. See
[why it's affordable](#why-you-can-afford-to-run-it).

### Concept mapping

| promptfoo                                                | vigiles                                               | Notes                                                    |
| -------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| `providers: [anthropic:messages:claude-…]` (metered API) | `model: "sonnet"` on the sub (`apiKeySource: "none"`) | The cost win, your own `claude` CLI, no metered billing. |
| `prompts:` + `tests[].vars`                              | the `task` (+ `measureTriggerRate` prompts)           | One prompt or a varied set.                              |
| a `test` with `assert:`                                  | one `runEval` eval with a `checks:` array             | Each assertion becomes a check.                          |
| baseline vs skill (two providers/configs)                | `defineEval({ runEval: { arms: { … }, checks } })`    | The A/B is first-class. The delta is the signal.         |
| "did the skill even get used?"                           | `measureTriggerRate` eval (recall + precision)        | The CC-specific question promptfoo can't cleanly answer. |
| a whole skill dir installed                              | `extensions: [{ kind: "plugin", dir }]` on the arm    | Loads the real plugin (skills + hooks) natively.         |

### Assertion mapping

Each promptfoo `assert` entry maps to a vigiles check (from `vigiles`, except
`paid_judged`, which calls a model and lives on `vigiles/eval`):

| promptfoo `assert.type` | vigiles check                  | Notes                                                                        |
| ----------------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| `contains`              | `check.output("substring")`    | A string matcher is a substring test.                                        |
| `icontains`             | `check.output(/substring/i)`   | Case-insensitive → a regex.                                                  |
| `regex`                 | `check.output(/pattern/)`      |                                                                              |
| `equals`                | `check.output(/^exact$/)`      | Anchor the regex.                                                            |
| `llm-rubric`            | `paid_judged("rubric", …)`     | Model-graded, on the sub. `threshold` → `min`.                               |
| `cost`                  | `check.cost({ maxUsd })`       | vigiles reads the real `total_cost_usd`.                                     |
| `latency`               | `check.latency({ maxMs })`     |                                                                              |
| `javascript` / `python` | a custom `measure((ctx) => …)` | Not auto-portable, read `ctx.file()`/`ctx.output` and return `1/0` yourself. |
| `similar` (embeddings)  | n/a                            | No direct equivalent. Use `paid_judged` or a custom check.                   |

ℹ️ vigiles won't silently pretend to convert what it can't. Anything not in the
table above stays a **deliberate manual step**, not a false green, the same
"valid is not true" discipline vigiles applies everywhere.

### Worked example: one test, side by side

**promptfoo** (`promptfooconfig.yaml`, billed per token):

```yaml
providers: [anthropic:messages:claude-sonnet-4]
prompts: ["Summarize {{doc}} in one sentence."]
tests:
  - vars: { doc: "…" }
    assert:
      - type: icontains
        value: "invoice"
      - type: llm-rubric
        value: "A single, accurate one-sentence summary"
        threshold: 0.7
      - type: cost
        threshold: 0.01
```

**vigiles** (`summary.eval.mjs`, on your subscription, see the runnable
[`examples/harness/from-promptfoo.eval.mjs`](../examples/harness/from-promptfoo.eval.mjs)):

```javascript
import { defineEval, check } from "vigiles"; // free: a description cannot spend
// paid_judged: a Check whose default judge calls a model; assertRates reads the report (free)
import { paid_judged, assertRates } from "vigiles/eval";

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" }, // a throwaway HOME and a scrubbed environment
    task: "Summarize in.txt in one sentence. Write it to out.txt, then stop.",
    project: { files: { "in.txt": "…" } },
    model: "sonnet",
    trials: 5,
    checks: [
      check.output(/invoice/i), // icontains
      paid_judged("A single, accurate one-sentence summary", { min: 0.7 }), // llm-rubric
      check.cost({ maxUsd: 0.01 }), // cost
    ],
  },
  assert: (report) => assertRates(report, { min: 0.8 }), // each check ≥80% of trials
});
```

Like promptfoo's YAML, the file is a **description**: `npx vigiles eval
summary.eval.mjs` runs it. Unlike a JS file that calls the runner at the top
level, importing it cannot spend anything.

To A/B a skill against no-skill, replace the top-level `project` with `arms: { baseline: { project }, skill: { project, extensions: [{ kind: "plugin", dir: "./skills/my-skill" }] } }` (where `project` is the `{ files: … }` above) in the same `runEval` spec and read the per-arm delta with `compare(report, "baseline", "skill")`.

### What moves cleanly, and what doesn't yet

| Your promptfoo tests…                                   | Status on vigiles                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Behavior / output assertions (contains, regex, rubric)  | ✅ Move cleanly, on the sub.                                                                                                                                                                                                                                                                                       |
| Cost / latency assertions                               | ✅ Move cleanly (real `total_cost_usd`).                                                                                                                                                                                                                                                                           |
| "Does the skill fire?"                                  | ✅ Better, the `measureTriggerRate` eval (recall + precision).                                                                                                                                                                                                                                                     |
| Baseline vs skill A/B                                   | ✅ First-class (a `runEval` eval with `arms` + significance).                                                                                                                                                                                                                                                      |
| **Redteam suites**                                      | ⚠️ **Not covered.** vigiles has a safety-hook battery (`runGuardrail`) and judged adversarial checks, but **no redteam _generator_**. Keep promptfoo (or your own adversarial prompts) for that.                                                                                                                   |
| Skills with **real side effects** (write to a DB, etc.) | 🧪 vigiles has an **experimental** tier that runs the skill against a disposable container and checks the real result, [R3](#experimental-real-side-effect-testing). promptfoo has **no equivalent** (it grades the model's text. It never runs a real side effect), so this is a capability you _gain_, not lose. |
| `javascript`/`python` assertions                        | ✍️ Manual, port the logic into a custom `measure` callback (the spec field, not the runner).                                                                                                                                                                                                                       |

## See also

- [Coming from promptfoo](#coming-from-promptfoo): move your existing skill evals onto the subscription, check by check.
- [Testing your harness](harness-testing.md): the deterministic tiers (no model) under this one.
- [Verifying instruction files](verifying-instruction-files.md): the lint layer, the free pre-filter to measurement.
