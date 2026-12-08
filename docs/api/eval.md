# `vigiles/eval`

The moment you **measure**. This entry holds the runners that drive a real model
(every one is named `paid_`, because a call can spend money) and the free readers
that turn their reports into pass or fail.

**For:** people who gate a skill, hook or plugin on a measured number, in CI or
on a laptop. Eval files are run with `npx vigiles eval`, not with `node`.

vigiles is an ES module package: `import { assertRates } from "vigiles/eval"`.
Every entry also has a CommonJS copy, so `require("vigiles/eval")` works too,
including inside Jest. It needs Node 20.19+ or 22.12+.

Signatures are in the [generated API reference](https://zernie.github.io/vigiles/api/).
The guides: [evals](../evals.md),
[the testing API overview](README.md#picking-a-runner) and
[harness testing](../harness-testing.md).

## Typical tasks

### Gate that a skill fires

`assertRates` on a trigger-rate report. The eval file only describes the
measurement; `vigiles eval` runs it.

<!-- vigiles:check -->

```ts
import { defineEval, check, type TriggerRateReport } from "vigiles";
import { assertRates } from "vigiles/eval";

export default defineEval({
  measureTriggerRate: {
    skillsDir: ".claude/skills",
    stubSkillBodies: true,
    prompts: ["...tasks the skill should handle..."],
    irrelevantPrompts: ["...unrelated tasks it should ignore..."],
    // Loose skills are packaged under the namespace `vigiles-loose-skills`.
    fired: check.skill("vigiles-loose-skills:greet"),
    trials: 2,
  },
  // Annotate `report`: an unannotated callback is typed from the first
  // `defineEval` overload and becomes an `EvalReport`.
  assert: (report: TriggerRateReport) =>
    assertRates(report, { min: 0.8, maxFalsePositive: 0.1 }),
});
```

`assert` is what makes it a gate. An eval with no `assert` still runs and
prints its rates, but nothing can fail it: `vigiles eval` lists it as
`◦ measured, not gated` with its lowest rate, counts it apart from the passed
files, and exits 0. `report` needs no annotation: its type follows the
measurement key you declared.

### Prove a change beats the baseline

An A/B on the same task, then `assertImproves` with `significant: true`. A
`no-signal` verdict means raise `trials`. Name the `baseline` arm and
`vigiles eval` prints the verdict of every other arm under the report, whatever
`assert` gates.

```ts
import { defineEval } from "vigiles";
import { assertImproves } from "vigiles/eval";

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" },
    arms: {
      off: { project: { dir: "." } },
      on: {
        project: { dir: "." },
        extensions: [{ kind: "plugin", dir: "./" }],
      },
    },
    baseline: "off", // prints `verdict    on vs off on ok: …`
    task: "...a task the change should affect...",
    measure: (ctx) => ({ ok: ctx.output.length > 0 }),
    trials: 6,
  },
  assert: (report) =>
    assertImproves(report, {
      baseline: "off",
      arm: "on",
      metric: "ok",
      significant: true,
    }),
});
```

### Fail CI on a regression against a committed baseline

Record once with `update: true`, commit the file, then gate.

```ts
import { assertNoRegression } from "vigiles/eval";

const baseline = ".vigiles/eval-baseline.json";
assertNoRegression(report, { baseline, update: true }); // record
assertNoRegression(report, { baseline, lowerIsBetter: ["cost"] }); // gate
```

### Grade free text with a model

`paid_judged` is a check, for a `runEval` scored by `checks`; `paid_judge`
is the synchronous call for inside a `measure(ctx)` callback. Both run only
inside a runner (`vigiles eval`); a standalone call refuses.

```ts
import { check, defineEval } from "vigiles";
import { paid_judged, assertRates } from "vigiles/eval";

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" },
    task: "Summarize in.txt in one sentence.",
    project: { files: { "in.txt": "..." } },
    model: "sonnet",
    checks: [
      check.output(/invoice/i),
      paid_judged("A single, accurate one-sentence summary", { min: 0.7 }),
    ],
    trials: 5,
  },
  assert: (report) => assertRates(report, { min: 0.8 }), // each check, in the one arm `default`
});
```

### Gate a cost, a turn count, a latency

A metric where a decrease is the improvement needs `lowerIsBetter`, or the gate
reads a cheaper arm as a loss:

```ts
assertImproves(report, {
  baseline: "off",
  arm: "on",
  metric: "cost",
  lowerIsBetter: true, // `on` must cost LESS; `by` is then `baseline − arm`
});
compare(report, "off", "on", { lowerIsBetter: ["cost", "turns"] }); // verdicts flip
```

### Test an output style

`experimental_outputStyleArms` builds the with and without arms from the style
file. See [checking output styles](../checking/output-styles.md).

## Reference

### `measureTriggerRate` options

```ts
defineEval({
  measureTriggerRate: {
  skillsDir: ".claude/skills", // loose skills — auto-packaged. XOR pluginDir.
  pluginDir: "./my-plugin", //    already-packaged plugin. XOR skillsDir.
  prompts: [...], //              recall set (≥ minPrompts, NCD-diverse)
  irrelevantPrompts: [...], //    precision set (→ falsePositiveRate / precision)
  fired: check.skill("my-plugin:greet"), // with skillsDir: "vigiles-loose-skills:greet"
  stubSkillBodies: true, //       stop at SELECTION (frontmatter decides firing)
  fixture: { "path": "contents" }, // seed repo STATE a skill triggers on
  installSet: [otherPluginsOrDirs], // co-install the rest of the harness (release gate)
  trials: 2,
  concurrency: 4, //              parallelize the prompts × trials grid
  minModel: "sonnet", //          fail before spending a token if pointed below
  effort: "low", //               reasoning budget — pin it to reproduce a number
  minPrompts: 10, //              diversity-gate floor
  env: { kind: "local", inherit: "none" }, // the default: a throwaway HOME, scrubbed env
  sandbox: "auto", //             the default: in the sandbox, refused without one
  },
  assert: (report) =>
    assertRates(report, { min: 0.8, maxFalsePositive: 0.1 }), // recall, precision side
});
```

- **`skillsDir` vs `pluginDir`** — exactly one. `skillsDir` packages a loose
  `.claude/skills` into a throwaway plugin for you.
- **`fired`** — a check or a predicate over the run's trace.
  `check.skill("my-plugin:greet")` asks the harness's adapter, so it works on
  every harness. The id is exact: a `pluginDir` skill is `<plugin name>:<skill>`
  (the name in the plugin's manifest), a `skillsDir` skill is
  `vigiles-loose-skills:<skill>` (the report's `namespace` says which); a function `(t) => boolean` still works. Switching between the
  two does not make a recorded lock stale: the lock pins what the model sees, not
  how the script reads the run.
- **`stubSkillBodies`** — triggering is decided by frontmatter _before_ the body
  loads, so stubbing the body (descriptions kept) lets a run stop at selection
  instead of executing a multi-step procedure. Don't combine with judged/quality
  checks — the body is gone.
- **`env` and `sandbox`**: where each run's agent runs, as in a local
  `runEval`: by default a throwaway HOME and a scrubbed environment, in the
  sandbox, and refused where there is none. `inherit: "all"` (with its reason)
  or `sandbox: { dangerouslyUnsandboxed: "<why>" }` runs it on your machine, and is the only way
  to run an `evalDriver` whose runner vigiles does not start. Neither is a lock
  input. [Safety](../safety.md#evals) says what each can reach.
- **Diversity gate** — `minPrompts` (default 10) + an NCD near-duplicate check
  rejects a too-small / copy-pasted prompt set before spending a token.
- **Model** — defaults to `"sonnet"` (the realistic selector; a weaker model
  under-selects — dogfooded 0.50 on haiku vs 0.90 on sonnet). The `minModel` floor
  fails a too-weak run up front. Model lives in the spec, not an env override.
- **`effort`** — the reasoning budget the run is pinned to (`"low"`, `"high"`, an
  integer — whatever your harness build accepts). Set it when you are reproducing
  or publishing a number: a result measured at one budget is not a result at
  another, so effort is hashed into both the eval lock and the local cache, and a
  recorded report is **stale** for a run at a different budget. It is also an arm
  in its own right — `arms: { cheap: { effort: "low" }, rich: { effort: "high" } }`
  answers "does my harness still hold on the cheaper budget?" through the same
  significance machinery, exactly as model-as-an-arm does.

  Three things worth knowing before you rely on it:

  |                                               |                                                                                                                                                                                                                                                                        |
  | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | **It is pinned, not merely passed**           | The harness also reads `CLAUDE_CODE_EFFORT_LEVEL`, and that env var outranks the flag. vigiles sets it for the run — and **deletes an inherited one when you omit `effort`** — so an exported value in your shell can never silently become the budget a lock records. |
  | **A value the harness rejects fails the run** | It does not fail on a bad level; it warns and quietly uses its default. vigiles turns that warning into an error, because a number produced by a configuration nobody asked for is the problem this field exists to avoid.                                             |
  | **Omitting it means the harness default**     | Not a fixed level: the default is per-model and can move between builds. An effort-less lock is reproducible only modulo that — the same kind of caveat as the harness version.                                                                                        |

  Not supported on Codex: no mapping has been measured, so a spec declaring
  `effort` there **fails loudly** rather than recording a budget the run did not use.

- **`fixture`** — each run defaults to an empty cwd (faithful for opening-move
  skills); pass `fixture` to seed the repo state a skill claims to fire on.
- **`installSet`** — by default the skill competes against the other skills in the
  plugin you point at (honest — selection is competitive); `installSet` co-installs
  the rest of the user's harness for a release-gate measurement. `report.competitors`
  is the pool size (`0` = isolated, an upper bound on recall).
- **Comparing models** is a harness A/B — set a per-arm `model` in `runEval`, no
  separate matrix runner.

### `runEval`: one runner, two choices

`runEval` drives the real model N trials × arm and aggregates: **mean** for
numbers, **fraction-true** for booleans, with **std / se** and **pass^k** (did the
metric succeed on _every_ trial? — the reliability question "worked every time" ≠
"worked on average"). A spec makes two choices, each exactly one of two — a type
error in TypeScript, and refused before the first trial in a `.mjs` file:

| choice             | one                                                                                                                                     | or the other                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **configurations** | `arms: { off: {…}, on: {…} }` — compared against each other                                                                             | no `arms` — one arm, named `"default"`, set up by the top-level `project` / `extensions` / `settings` / `interceptTools` |
| **scoring**        | `checks: [check.tool("Bash"), …]` — each a 0/1 metric keyed by its label (`tool(Bash)`, a repeat gets ` #2`), listed in `report.checks` | `measure: (ctx) => ({ … })` — your own numbers or booleans                                                               |

A third, experimental way to score replaces `task` and both of these: `experimental_regressionCases`, where each trial is scored by the tests of a fix from your own history ([below](#measure-the-agent-on-your-own-fixes-experimental_regressioncases)).

The four top-level arm fields beside `arms` are refused: set them on each arm.
Either way the report is one `EvalReport`, so every reader below takes it. An
arm's skills install under the namespace in `report.arms[a].namespace` — the
`<plugin>` of the `<plugin>:<skill>` id a `check.skill()` matches; when every
`skill()` check of an arm scores 0%, the printed report says to check that id
first.

An arm is a **project** plus `extensions`:

- **`project`** — `{ files: { "path": "contents" } }` (a handful of files you
  write) or `{ dir: "." }` (your own working tree). Omitted, the arm gets an
  empty `{ files: {} }`. Loose skills are files of the project, e.g.
  `".claude/skills/greet/SKILL.md"`.
- **`extensions`** — `[{ kind: "plugin", dir: "./my-plugin" }]` loads a packaged
  plugin beside the project (a `dir` in a git work tree is copied as git sees it; a folder git does not track, whole).
- **`settings`**, **`interceptTools`**, **`model`**, **`effort`** — as before.

**Each arm runs in a copy of its project, with a clean throwaway HOME.** The
copy and each extension are snapshotted per trial; your checkout is never
touched and your real HOME never loaded.

The retired keys `files`, `plugin`, `pluginDir` and `skillsDir` (on an arm) and
a spec-level `fixture` are refused with a line naming their replacement.
`runEval` refuses a field its spec does not
declare — a typo, or another runner's option — before it spends a token, rather
than dropping it and measuring a setup you did not ask for. Its default `model`
is `"haiku"`; set the model your users run.

`runEval` also takes two fields `measureTriggerRate` does not. **`env`** is required, one of three kinds:
`{ kind: "local", inherit: "all", reason }` (your real HOME; the reason is printed with the
report), `{ kind: "local", inherit: "none", home? }` (a throwaway HOME, optionally seeded
with files), or `{ kind: "docker", home?, …options }` (the same throwaway
HOME, with each attempt in a fresh Docker container that is stopped, and
confirmed gone, before the attempt is scored; it needs Docker and the
`testcontainers` package) — [what each passes into the run](../evals.md#where-a-trial-runs-env),
and [what a container needs and the options it takes](../evals.md#ending-every-process-an-attempt-started-docker).
**`stubs`** takes per-invocation rules for CLIs the agent calls, built with
`experimental_stub`; a call no rule answers is printed to stderr when `runEval`
returns, makes `vigiles eval` exit `2` (the file itself exits `78`) and refuses to write a lock — see
[Stubbing a CLI](../evals.md#stubbing-a-cli-the-agent-calls-experimental_stub).

**Every trial checks that its instruction files reached the model.** A file
sitting in the trial's directory is not proof it loaded: a settings flag, an
env var or a `CLAUDE.md` beside an unimported `AGENTS.md` can drop it, and the
run still exits 0. So each trial reads the model's first request and looks
for the files the harness should load from that trial's world — `CLAUDE.md`,
a lone `AGENTS.md`, each `@`-import. You declare nothing; the harness's own
loading rules decide what is expected. One line per arm says what was found:

```
  skill      ✓ context: CLAUDE.md delivered in 5 of 5 trials
  skill      ✗ context: AGENTS.md missing from the model's request in 2 of 5 trials — not scored
  skill      ⚠ context not checked: this harness has no request-body channel in 5 of 5 trials
```

A trial with a missing file is **not scored**: it is left out of `runs`,
`metrics` and `stats` (its cost stays in `usage`), the lock is not written and
the eval fails. "Not checked" is never a pass. Per-trial results are in
`report.arms[a].context`. The request bodies are written to a temporary
directory with every telemetry exporter off, read once and deleted; only file
names reach the report and the cache. Codex trials say "not checked" — no
request channel is read there yet. `experimental_contextCheck: false` turns the
check off.

### Run the trials in your own repository: `experimental_workspace`

A `{ files }` project is a handful of files you write by hand, and `{ dir: "." }`
copies your working tree. To measure your harness on a commit of your own
repository instead, give a `runEval` a `RepoWorkspace`:

```ts
import { defineEval } from "vigiles";

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" },
    experimental_workspace: {
      kind: "repo",
      dir: ".",
      ref: "HEAD",
      deps: { kind: "node-modules" },
    },
    task: "Fix the failing test in src/parse.test.ts",
    measure: (ctx) => ({ edited: ctx.experimental_workspace !== undefined }),
  },
});
```

What each trial gets, and why:

- **A sealed copy, not your checkout.** `git archive` of `ref`, plus `patch`
  when you give one, committed once as `baseline`: no history, no remote, and
  no untracked or ignored file — a `.env` in your checkout never reaches it.
- **Its own installs.** With `deps: { kind: "node-modules" }` every
  `node_modules` of your checkout whose folder exists at `ref` is copied byte for
  byte into each trial. Never linked: a test runner writes into `node_modules`
  in place, and a shared file would be a write into yours.
- **A base to diff against.** `ctx.experimental_workspace` (a
  `TrialWorkspaceView`) holds the trial's tree from just before the agent
  started — after the arm's project and `settings.json` were written — in a git
  directory beside the trial. A scorer diffs the agent's edits against it; the
  agent's own `git commit --amend`, `reset` or `gc` in the trial cannot move it.

It is refused before the first trial, with a line saying what to change, when
a `project` that is not `{ files }` is set beside it, when `cache` is not `"off"`, when the repo's
`.vigilesrc.json` declares harnesses and none of them is the one `runEval`
drives, when a link in the copy (one the repo tracks, one the patch adds, or one
inside `node_modules`) is absolute, climbs out of the repo, or has a `..` after a name
(`dir/up/..`, which climbs from wherever `dir/up` leads; links are checked on one
trial built like the others, where they really sit), when the temp
directory is inside the repo, and when the temp disk cannot hold two copies per
trial in flight.

What it does **not** do: confine the agent. It runs with your user's rights and
your network, exactly as every `runEval` trial does — pass only a
repository you would run the agent in anyway. The copy uses `cp --reflink=auto`
on Linux and `cp -c` on macOS; only Linux has been measured.

### Measure the agent on your own fixes: `experimental_regressionCases`

A regression case is a bug you already fixed. vigiles rebuilds your repository
as it was just before the fix, gives the agent the symptom, and scores each
trial with the tests the fix added: solved, or not. Several cases make one
eval, so the score is "how many of my own bugs does this harness fix", not a
benchmark someone else picked. Each entry is a `RegressionCaseEntry`: a
`RegressionCaseSpec` plus the `id` that names it in the report and in refusals.

```ts
import { defineEval } from "vigiles";

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" },
    experimental_regressionCases: [
      {
        id: "parse-empty-line",
        repo: ".",
        commit: "<the fix, a full 40-hex SHA>",
        head: "<the commit the world is built at>",
        tests: { run: ["src/**/*.test.ts"], data: [] },
        testCommand: ["npx", "vitest", "run"],
        build: { kind: "none", reason: "vitest runs the sources" },
        deps: { kind: "node-modules" },
        symptom: { kind: "file", path: "issues/parse-empty-line.md" },
      },
    ],
    trials: 5,
  },
});
```

What the agent gets, and what scores it:

- **The world.** `head`, with the fix's own change to every file outside the
  test territory reversed, and the `symptom` file (plus `hide`) removed. The
  task is the symptom file's text: commit it at `head`, written as the bug
  report you would hand a colleague.
- **The oracle.** The test files the fix added or changed, run one by one with
  `testCommand` on the tree the agent left. A trial that edits a test file
  fails, whatever its tests say.
- **The metrics.** `case.solved`, `case.editedTests`, `case.droppedEdits`,
  `case.ignoredNewFiles` and `case.scoringTimedOut`, per arm over every case.
  `report.experimental_regressionCases` keeps one `CaseResult` per case: its
  commits, the resolved paths, the three controls and each arm's
  `CaseArmResult` (`{ solved, scored, unscored }`). The printed report gives each case one line:

```
  case parse-empty-line @ 1a2b3c4  default 3/5 solved
```

**Every case qualifies before the first trial**, so a broken case costs no
model quota. Each case runs three controls through the same scorer the trials
use: the world as the agent gets it must FAIL its oracle (or the case is
solved for free), the world with the fix must PASS (or no agent can solve it),
and the fix plus a test edit must be caught as a test edit. Red and gold run
`runs` times (default 2) and must agree with themselves. One case refused
refuses the whole run, naming the case's `id` and what to change. The run is
also refused when no agent binary is found, and when the temp disk cannot hold
`concurrency + 1` copies of the largest case's world and installs.

A trial whose tree cannot be scored as the agent left it (a nested git
repository inside the source, say) is counted **unscored**: left out of both
the solved count and the denominator, printed apart, and it **fails the run**.
An agent cannot drop out of the denominator and lift the rate of the trials
that remain.

**The lock.** One lock per eval, keyed by every entry, by the lockfile blob at
`head` for each install root, by a fingerprint of the vigiles eval engine, and
by the Node major. Changing one case re-measures all of them. `--check`
refuses without qualifying anything when the installed vigiles has no engine
fingerprint; `--update` still runs, and writes no lock. Not detected on
replay: a change in a vigiles dependency with no vigiles code change, a
hand-patched `node_modules` behind an unchanged lockfile, and a tool an `npx`
downloads unpinned.

It is refused beside `task`, `checks`, `measure`, `experimental_workspace` or
a `project`, and when `cache` is not `"off"`. Like every `runEval` trial, the
agent runs with your user's rights and your network.

The `measure` ctx — and every check — reads a full `Trace`, so a metric reads the agent's **actions**
(`ctx.toolCalls`), its **final answer** (`ctx.output`), and the **filesystem**
(`ctx.file`, `ctx.sh`) — reuse the bare predicates to compute them.

**Two questions, two oracles** — don't default to A/B for both:

- **Absolute — "is this exact skill / output any good?"** Testing _one_ skill with
  no on/off variant: score it directly with `runEval({ checks: [judged(rubric)] })`
  and `assertRates({ min })`. The oracle promptfoo/DeepEval lead with.
- **Relative — "does this change _move_ behaviour vs off?"** The lift a change buys
  (regression gating, proving a gap isn't noise): `runEval` with `off`/`on` arms +
  `assertImproves({ significant: true })`.

**Cost / caching / concurrency:**

- `concurrency: N` — run N trials at once (default 1). Rate-limit responses back
  off and retry automatically (`rateLimitRetries`, `retryBackoffMs`).
- `maxCostUsd: N` — stop launching once the charged cost crosses the cap; in-flight
  trials finish and `report.aborted` is set. Each run is started with the budget not
  yet charged as its own cap (`claude --max-budget-usd`), so a run that would cross
  the ceiling ends itself and still reports its cost.
- **A run killed by `timeoutMs`** reports no cost (the harness never wrote its final
  `result`). It is charged its cap toward `maxCostUsd`, since nothing proves it spent
  less; `ctx.timedOut` is `true` and `ctx.exitCode` is `-1`, not `0`. Its metrics are
  still computed from what the agent did before the kill, and its `usage` is a floor
  read from the stream: input and cache tokens are exact, output tokens are not.
- `cache: "readwrite"` — **record/replay**. Each trial's output _and_ post-run
  filesystem are recorded; a matching re-run replays without calling the model. The
  key excludes `measure` and `checks`, so **editing your metric or your checks and
  re-running re-scores for free** — the model is re-called only when a
  model-affecting input changes. (The eval LOCK is the other way round for
  `checks`: they are hashed into it, because a replayed lock IS their scores.)

`report.arms[a].usage` aggregates per arm; `report.totalCostUsd` sums the reported
cost of the run. `report.chargedUsd` is what counted against `maxCostUsd` (the reported
cost plus each killed run's cap), and `report.unknownCostRuns` counts the runs that
reported no cost. A killed run's cap is the most it could have spent, not what it
spent, so the printed report names it as a charge to the budget — never as `$0`, and
never as a floor on spend.

**LLM-as-judge** — grade with a model inside `measure` (synchronous, shells out via
the harness CLI):

<!-- vigiles:ignore -->

```ts
import { paid_judge } from "vigiles/eval";

measure: (ctx) => {
  const v = paid_judge({
    output: ctx.file("PLAN.md") ?? "",
    rubric: "1 if the plan lists concrete, ordered steps; else 0.",
  });
  return { quality: v.score, ok: v.pass };
};
```

Deliberately thin — for datasets, tracing, and dashboards use a dedicated eval
platform (Braintrust, DeepEval). vigiles owns the harness A/B, not the judging
platform.

### Significance &amp; regression gating

The report readers live on `vigiles/eval`, beside the runners that produce the
report. None of them calls a model, so none is named `paid_`.

**Significance.** `se` gives the spread; `compare` says, metric by metric, how far
apart two arms are and whether the gap clears a noise floor the trials can
actually show — the floor is **computed**, not hand-fed. The test depends on the
metric:

- **A 0/1 metric** (pass/fail, `true`/`false`): each arm gets a 95% Wilson
  interval, and the gap is significant only when the two intervals do not
  overlap. A metric counts as 0/1 when every trial reported 0 or 1; the report
  records the tally as `stats[metric].successes`. A report saved before that
  field existed has no tally, so it is judged by Welch's test.
- **Any other metric**: Welch's t-test at `alpha` (default 0.05).

```ts
import { compare, assertImproves } from "vigiles/eval";

const c = compare(report, "vanilla", "gated"); // one entry per metric both arms report
c.marked; // → { gap, significant, verdict }
// verdict: { kind: "better" | "worse" | "no-signal", test: "wilson", arm, baseline }
//       or { kind, test: "welch", delta, pValue } · { kind: "unmeasured", why }

assertImproves(report, {
  baseline: "vanilla",
  arm: "gated",
  metric: "marked",
  significant: true, // the verdict must be `better`, not just a positive gap
});
```

A significant LOSS is `significant` with a negative `gap`. An arm name the report
does not have throws (a typo is not an arm that scored nothing).

**Direction.** Both tests decide on `arm − baseline > 0`, so for a cost, a turn
count or a latency a cheaper arm reads as `worse`. Say which way the metric
points: `compare(report, base, arm, { lowerIsBetter: ["cost"] })` flips the
verdict of the listed metrics (`gap` stays `arm − baseline`), and
`assertImproves({ …, metric: "cost", lowerIsBetter: true })` flips the verdict and
the `by` margin. `assertNoRegression` takes the same list.

Hand `compare` two **trigger-rate** reports instead and it diffs them prompt by
prompt — which prompts a description edit (or a different model) gained and lost:

```ts
const { gained, lost, both, neither } = compare(before, after);
```

A prompt only one run measured is left out. Where firing is inferred rather than
observed (Codex), a `gained`/`lost` entry can be inference noise; see
[Is a cheaper model a valid floor?](../harness-testing.md#is-a-cheaper-model-a-valid-floor-comparebefore-after).

**Why 0/1 metrics are not t-tested.** When every trial agrees — 3 of 3 against
0 of 3 — both arms have zero spread, and a t-test has nothing to divide by. Read
literally that says "no noise, so any gap is real", and one trial per arm came out
significant. Fisher's exact test puts 3/3 against 0/3 at p = 0.10. A Wilson
interval never shrinks to a point at 0 or 1, so 3/3 still admits a true rate near
0.44 and the verdict is `no-signal`; it takes about 10/10 against 0/10 to separate.
`no-signal` means **raise `trials`**, not "no effect". Requiring disjoint
intervals is stricter than a two-proportion test at the same level: a cautious
verdict costs a re-run, an eager one costs a shipped regression.

`vigiles eval` prints the same verdict, one line per other arm and metric, when
the `runEval` spec names its `baseline` arm (`baseline: "vanilla"` beside
`arms`); without one it prints none, because which arm is the reference is
yours to say. A `baseline` that is not a key of `arms`, or one on a spec with no
`arms`, is refused before any trial.
`assertImproves` throws when an arm never reported the metric, instead of reading
it as 0. `assertRates(report, { arm, metric, passK: 1 })` is the stricter bar: the
metric succeeded on **every** trial (pass^k = 1). Leave out `metric` on a report
scored by `checks` and it gates every check of the arm (`per: { skill: 1 }`
overrides `min` by check kind); leave out `arm` when the report has one arm.

**Regression gating** compares one run against a **committed baseline** — "jest
snapshots for agent behaviour, with a real noise floor":

```ts
import { assertNoRegression } from "vigiles/eval";

const baseline = ".vigiles/eval-baseline.json";

// Record once (then commit the file): `update: true` writes instead of gating.
assertNoRegression(report, { baseline, update: true });

// In CI thereafter — throws on a significant regression:
assertNoRegression(report, { baseline, lowerIsBetter: ["cost"] });
```

A path with no file there (and no `update`) **fails**, naming the `update: true`
call — a gate with nothing to compare against would pass every run.
`baseline` also takes an already-parsed `BaselineFile`. Higher is better by default; list `lowerIsBetter` metrics (cost/latency) to flip
them.

What the gate compares, and what fails it besides a regression:

| Case                                                                   | Result                           |
| ---------------------------------------------------------------------- | -------------------------------- |
| A new arm or metric this run added                                     | skipped: nothing to regress from |
| A baseline report this run did not produce (another eval file's entry) | skipped: the file is shared      |
| A baseline arm or metric of a report this run DID produce              | **fails**, naming it: renamed?   |
| No report of this run has a baseline entry: nothing was compared       | **fails**, naming both sides     |

Several eval files can share one baseline file: `update: true` replaces the
entries of this run's reports and keeps every other report in the file.

**How much the gate can see.** A 0/1 metric is judged by Wilson intervals, and
with few trials they overlap whatever happened: one trial a side (the
`measureTriggerRate` default) cannot flag even 100% → 0%, and five trials
flag only a drop to zero. A regression message prints the intervals that
decided it. A pair whose trials cannot detect any drop prints a loud
`⚠ underpowered:` line and the gate stays green. To make that red, declare the
drop the gate must be able to catch:

```ts
// fail unless a fall of 0.3 (e.g. 90% → 60%) on every 0/1 metric can fail this gate
assertNoRegression(report, { baseline, minDetectableDrop: 0.3 });
```

The same caution applies to `assertRates({ min })`: by default it compares the
point estimate, so 3/3 clears an 80% floor, and its failure message says so with
the Wilson interval beside it. `bound: "lower"` compares the interval's lower
bound instead (`assertRates(report, { min: 0.8, bound: "lower" })`), which
needs enough trials to support the floor.

## Exports

### Runners (can spend money)

- `paid_runEval`: the programmatic door to an eval. Takes an eval description (the value `defineEval` returns, e.g. `defineEval({ runEval: spec, assert })`), runs it exactly as `vigiles eval` runs a file, and returns an `EvalOutcome`: `{ kind: "passed" | "measured" | "failed" | "skipped" | "refused" }` (`passed`, `measured` and `failed` carry `report`). `measured` is an eval that declares no `assert`: it ran and printed its rates, but nothing could fail it, so `vigiles eval` lists it as "measured but not gated", not as passed, and still exits 0. Never throws on a failed run; sets `process.exitCode` as `vigiles eval` would.
- `paid_judge`: grade one output against a rubric with a model, synchronously.
- `paid_judged`: a check that grades the output against a rubric; takes an injectable judge that costs nothing.
- `paid_claudeEvalDriver`: the Claude Code transport the runners use by default, for passing explicitly.
- `experimental_outputStyleArms`: build the with and without arms of an output-style eval from the style file.

### Readers (free, never call a model)

- `compare`: per metric, how far apart two arms are and whether the gap clears the noise floor; given two trigger-rate reports, which prompts were gained and lost.
- `assertImproves`: throw unless an arm beats the baseline on a metric, optionally by a margin and with significance; `lowerIsBetter` for a cost.
- `assertNoRegression`: throw when an arm or metric moves significantly the wrong way against a committed baseline, names the statistic that decided (Wilson intervals on a 0/1 metric, Welch's test on any other), and warns when a pair's trials cannot detect any drop.
- `assertRates`: throw when an arm's checks, an arm and metric, or a trigger-rate report is below a rate; `passK: 1` demands every trial; `bound: "lower"` compares the Wilson lower bound instead of the point estimate.

### Types

- `AnyReport`: the report a passed, measured or failed `EvalOutcome` carries: an `EvalReport`, a `TriggerRateReport` or a `SelectionReport`.
- `JudgeOptions`: what `paid_judge` grades: the text, the rubric and the pass threshold.
- `JudgeResult`: what `paid_judge` returns: a score in [0, 1], `pass` and the model's one-line `reason`.
- `ArmComparison`: one metric's comparison result: `gap`, `significant` and the `Verdict`.
- `Verdict`: `better`, `worse`, `no-signal` or `unmeasured`, with the test (Wilson or Welch) behind it.
- `Interval`: a Wilson interval (`lo`, `hi`, `k`, `n`) for a 0/1 metric.
- `TriggerDiff`: the prompts gained, lost, kept or never fired between two trigger-rate runs.
- `DiffOptions`: `alpha` and `lowerIsBetter`, shared by the comparison options.
- `ImprovesGate`: options of `assertImproves`.
- `RegressionGate`: options of `assertNoRegression`; the baseline is a path or a parsed file.
- `PowerGate`: `minDetectableDrop`, the opt-in power floor of `assertNoRegression`.
- `BaselineFile`: the committed baseline format (`version`, `recordedAt`, `reports`).
- `RateGate`: the `min` or `passK: 1` threshold shared by the rate gates, and the `bound` that `min` compares.
- `RateBound`: `"point"` (the default, `k/n`) or `"lower"` (the 95% Wilson lower bound).
- `ArmRateGate`: `RateGate` for one arm of an eval report — one `metric`, or every check with per-kind minimums (`per`).
- `TriggerRateGate`: thresholds for a trigger-rate report (`min`, `minPrecision`, `maxFalsePositive`, and `bound` for `min`). `minPrecision` and `maxFalsePositive` fail when no irrelevant prompt was measured (none declared, or every run errored), instead of reading the missing rate as 0%.
- `OutputStyleArms`: the `with` and `without` arms that `experimental_outputStyleArms` returns.
