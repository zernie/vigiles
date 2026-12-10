# `vigiles audit`: the harness report

`audit` is **Lighthouse for your harness**: one command, no setup, and you get an
A-F grade, six category rings, every finding with its fix, and a self-contained
HTML report. A plain run reads files and nothing else, no model, no API key, no
network, so it is safe to point at any repo, including one wired to production. The
checks that do execute (live MCP servers, skill trigger rate) run only after you
answer yes to one prompt at a terminal; CI and `--json` runs never ask and never
run them.

```bash
npx vigiles audit
```

Run it from your repo root (or pass a directory). It prints the report, writes
`.vigiles/report/vigiles-report.html` and, at a terminal, opens it in your
browser.

## When to run it

`audit` is a **local report**, not a CI step. It exits `0` on any grade, so a
bad harness cannot fail a build. CI uses
[`vigiles lint`](cli.md#lint-files): most of the same harness checks, plus the
ones only `lint` runs (`vigiles:` marks, spec references, linter rules), with a
finding at `error` failing the job ([how they overlap](#audit-vs-lint-gate-vs-report)).

|                   | `audit`                                                                                                                             | `lint`                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Where             | your machine                                                                                                                        | CI, every push                             |
| Output            | grade, rings, fixes, HTML report                                                                                                    | one line per finding                       |
| Exit code         | `0` on any grade                                                                                                                    | `2` on an `error` finding                  |
| In a pull request | the [GitHub Action](github-action.md#audit-grade-in-prs) posts `audit --format=md` as a comment that never changes the job's result | the [GitHub Action](github-action.md) gate |

Run `audit` when you first meet a repo, after changing skills, agents or hooks,
or when you want to know what to fix next.

## The six rings

Each ring scores one question from 0 to 100. Four are **graded** and make up the
headline grade. Two are **advisory**: shown, never counted, so a repo with no
tests reads as "unmeasured", not as failing.

| Ring             | Asks                                            | Counts toward the grade? | Fed by                                                                                                                                                                                                                                                                                                |
| ---------------- | ----------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Truthfulness** | Do the references resolve?                      | graded                   | instruction imports naming a missing file, a missing file a compiled hook needs (hand-written hook scripts are not checked). A skill naming a sibling skill that is not there is shown here as advisory and costs nothing. A path in prose needs a `vigiles:` mark and is checked by `lint`, not here |
| **Triggering**   | Can each skill fire, and fire alone?            | graded                   | skills whose description is missing or shorter than 20 characters, near-identical descriptions (the wrong one fires)                                                                                                                                                                                  |
| **Structure**    | Will the harness load what you wrote?           | graded                   | unavailable agent tools, a typo in a skill's `allowed-tools`, MCP servers that cannot start, hooks on an unknown event, matchers that never fire, hooks that look like they block but do not, missing frontmatter, misplaced folders                                                                  |
| **Safety**       | Does any unit hold the "lethal trifecta"?       | graded                   | a static read of each unit's tool set: can it read private data, take in untrusted content **and** send data out, a path for a prompt injection to send secrets out                                                                                                                                   |
| **Tested**       | Does each surface have a vigiles harness test?  | advisory                 | `*.harness.*` files covering your skills, agents and hooks (free, deterministic)                                                                                                                                                                                                                      |
| **Evaluated**    | Has each surface been measured on a real model? | advisory                 | `*.eval.*` files covering your surfaces (real model, on your subscription)                                                                                                                                                                                                                            |

Every ring is computed from files on disk. None of them runs anything. The
Safety ring reads declared tool sets only. Whether your hooks _actually block_ is
a different question, answered by running them, and that lives in the
[testing API](harness-testing.md) (`guardrail-check` / `runGuardrail`), where you
opt in explicitly.

A ring shows one of five states:

| Mark | Meaning                                                                                                                      |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `●`  | 90-100                                                                                                                       |
| `◑`  | 70-89, or a ring holding a dead surface (see the cap below), whatever its number                                             |
| `✗`  | below 70                                                                                                                     |
| `○`  | `n/a`, nothing to assess (no skills for Triggering, no tool-bearing unit for Safety). Left out of the grade, never a false 0 |
| `?`  | `not measured`, Evaluated only: no eval on disk and this run did not ask the firing question                                 |

## How the grade is computed

The headline is **not** an average of the rings. It is:

> **score = 100 − the sum of every graded penalty**, clamped to 0-100.

Averaging would let one broken ring hide behind three clean ones. Summing does
not. The rings are the breakdown of where the points went: each graded ring is
100 minus what its own findings cost, so the points the four rings lost always
add up to the points the grade lost. The line under the grade shows that sum:

```
Harness health: C (72/100)
  = 100 − 10 Triggering − 8 Structure − 10 Safety
```

| Grade | Score  |
| ----- | ------ |
| **A** | 90-100 |
| **B** | 80-89  |
| **C** | 70-79  |
| **D** | 60-69  |
| **F** | 0-59   |

What each graded finding costs:

| Finding                                                                                                                                                                                                                                                                     | Points per finding                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a missing file a compiled hook needs, a hook on an unknown event, a hook that looks like it blocks but does not, a hook matcher that never fires                                                                                                                            | −15                                                                                                                                                                                                                                  |
| a skill whose description is missing or shorter than 20 characters, a surface missing required frontmatter, an invisible skill (no opening `---`), a folder misplaced inside `.claude-plugin/`, folders no harness reads, when nothing else is read (charged once in total) | −10                                                                                                                                                                                                                                  |
| near-identical skill descriptions, an unavailable agent tool name (counted once however many agents list it), an MCP server that cannot start, an incomplete `mcp_tool` hook, an instruction import naming a missing file                                                   | −8                                                                                                                                                                                                                                   |
| a `disallowedTools` typo that blocks nothing, an agent with an invalid `model` or `color`                                                                                                                                                                                   | −5                                                                                                                                                                                                                                   |
| a lethal-trifecta unit (Safety)                                                                                                                                                                                                                                             | −10 per unit, never more than 30 × the share of units exposed. Units that hold the trifecta only through what the session hands them (no tool list, or one that closes none of the three) count once, together; −30 at most in total |

Three rules sit on top of the sum:

- **One kind of finding costs at most 30.** Twenty copies of the same mistake
  are one fact about the repo, so a finding type stops costing once it reaches
  30 points: one repeated cause cannot sink a repo on its own. Two different
  kinds still add up.

- **A dead surface caps the grade at 89.** A missing compiled-hook file, an unknown hook
  event, an unavailable agent tool, an MCP server that cannot start, an invisible skill, missing frontmatter, a hook that looks like
  it blocks but does not, a matcher that never fires or a folder misplaced
  inside `.claude-plugin/` means something will silently not run. One such
  finding among many clean surfaces would otherwise still score an A, so the
  score cannot go above 89 while it stands. The ring holding it keeps its own
  number (so the rings still add up) and shows `◑`; when the cap binds, the line
  under the grade says so: `= 100 − 8 Structure = 92, capped at 89 (a dead
surface in Structure)`. Folders no harness reads never cap: a sync tool's
  source folder is read by nothing on purpose. They cost points only when the
  repo has nothing a harness does read; beside a surface one reads they are
  most likely another agent tool's folders (`.cursor/skills`, `.kiro/agents`),
  which load in that tool, so they are shown as advisory.
- **Advisory findings cost nothing.** An agent with no `tools:` line (it inherits
  every tool), an MCP server an agent uses that the plugin does not declare (the
  user's or the project's config may provide it),
  untested surfaces and anything in the Tested or Evaluated ring are printed as
  nudges and never move the score.

### "N points to B" and "Do these first"

Both numbers come from **re-scoring**, not from a template:

- **N points to B** is the gap from your score to the floor of the next band. At
  82 (a B), the report says `8 points to A`.
- Each fix in **Do these first** shows `+N pts`: the score with that one finding
  removed, minus your score now. The list is sorted by that gain, biggest first.
  Lethal-trifecta findings follow the list without a `+N`: removing a capability
  is a design call, not a typo to fix.
- The **verdict sentence** at the top ("Two fixes away from an A.") counts the
  fewest fixes, applied together, that cross the next band. When the fix list
  cannot close the gap on its own (the trifecta penalty, say), it names the
  biggest blocking finding instead.

## What a plain `audit` never does

A plain `audit` (no `--serve`, no consent given) is a **deterministic read**:
the same result on macOS and Linux, and nothing in your repo executes.

- **No network.** It opens no connection. vigiles has no telemetry and no
  version check. See
  [Does vigiles send my code anywhere?](safety.md#does-vigiles-send-my-code-anywhere)
- **None of your repo's code executes.** It does not run your hooks, start your
  MCP servers, call a model or load your linter config: those checks wait for
  your consent ([below](#the-executing-checks-ask-first)). It only asks your own
  `git`, `npm` and `claude` for their versions.
- **It writes only its own files**, and keeps them out of git without touching
  your `.gitignore`:

| File                                  | When                                                                                          |
| ------------------------------------- | --------------------------------------------------------------------------------------------- |
| `.vigiles/report/vigiles-report.html` | every text run, unless `--no-html` or `--serve` (`--out=<dir>` moves it)                      |
| `.vigiles/report/vigiles-report.json` | every text run, unless `--no-json` (`--out=<dir>` moves it)                                   |
| `.vigiles/.gitignore`                 | whenever `audit` writes into `.vigiles/`, it ignores vigiles's own local files and itself     |
| `.vigiles/last-audit.json`            | an audit of your own project outside CI, `lint --summary` reads it to remind you after 7 days |
| `.vigilesrc.json` (`audit.measure`)   | only when you answer no to the consent prompt                                                 |

With `--json` or `--format=md`, `audit` writes none of these files.

At a terminal it also opens the HTML report in your browser (`--no-open` stops
that). When the audited directory is the root of a checkout whose `origin` is on
GitHub, it prints a `Share this grade →` link. The link carries only
`owner/repo`. Whoever opens it re-runs the audit in their browser, so it works
for public repos only and nothing is uploaded.

Three flags step outside the plain read: `--compare` may `git fetch` the base
commit from your own remote when the checkout lacks it. `--capability-diff`
appends a record to `.vigiles/runs.jsonl`. `--serve` starts a local server
(below).

## The executing checks ask first

Some questions cannot be answered by reading: does a declared MCP tool exist on
the real server? Does a skill actually fire? Those checks **run** something, so
they share **one consent**. At a terminal, `audit` prints its report first, then
asks `Run the executing checks against your harness?` and lists only the lines
that apply:

| Line in the prompt                                              | What runs                                                                                                                                                                                           | Shown when                                                                                    |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| start your MCP servers                                          | **Live MCP resolution**: starts each declared server and checks every `mcp__server__tool` your agents name resolves                                                                                 | your own repo declares MCP servers, a server in a repo you are only auditing is never started |
| measure whether skills fire (and collide)                       | **Skill trigger rate**: auto-generated prompts, one model run each, does the description fire, and stay quiet on unrelated requests? With 2+ skills, also whether one skill takes another's prompts | you have model-invocable skills with a description                                            |
| test whether N enforcement-gate skills hold under pressure      | runs each gate skill in full against attacks                                                                                                                                                        | gate skills are detected                                                                      |
| draft + verify your instruction file's references, in a sandbox | a model drafts the references in your instruction file, in the sandbox. Vigiles checks each one deterministically                                                                                   | an instruction file exists                                                                    |

Each model line ends with its cost, read from the harness you are on: `your
subscription, $0 metered`, `⚠ spends API credits`, or `needs model access, none
detected, will skip`. The prompt closes with
`Asked on every run; a no is remembered in .vigilesrc.json. [y/N]`. The default
is no. A yes is not saved: the next run asks again.

One more step rides the same consent without a line of its own: when an
experimental rule is on (for example with `--preset=experimental`), the rule map
loads your ESLint config to see which rules are enabled.

### When it asks

The first matching row wins:

| Situation                                                                                                             | What happens                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| nothing to run (no MCP server, no skill to measure, no instruction file)                                              | a plain read, no message                                                                |
| headless: `--json`, `--format=md`, `--no-interactive`, `--yes`, or stdin/stdout not a terminal (CI, an agent, a pipe) | a plain read plus one line saying the checks were skipped. It never waits for an answer |
| `.vigilesrc.json` has `"audit": { "measure": false }`                                                                 | a plain read plus one line saying you turned them off                                   |
| `.vigilesrc.json` has `"audit": { "measure": true }`                                                                  | the checks run, no question                                                             |
| a person at a terminal, no saved answer                                                                               | the prompt above, once                                                                  |

`--yes` does **not** mean yes here: like `--no-interactive`, it means "nobody is
here to answer", so the checks are skipped. There is no flag that runs them.
For automation, test the harness through the [testing API](harness-testing.md)
and [evals](evals.md) (`measureTriggerRate`), which exist for exactly that.

### Changing your answer

Your answer is saved in the project's `.vigilesrc.json` (the one at the project
root, even when you audit another directory):

```json
{ "audit": { "measure": true } }
```

Set it to `true` or `false` to change it, or delete the `audit` key to be asked
again next time.

## Audit vs lint: gate vs report

`lint` and `audit` look like they overlap, but they're **different verbs with
different contracts**, the classic gate-vs-report split (think `eslint .` /
`tsc --noEmit` vs `npm audit` / `terraform plan`):

- **`lint` is the gate.** It runs on **your** repo with **your** config, verifies
  references (file paths, scripts, and linter rules across **11 linters**, does
  the rule exist _and_ is it enabled?), checks integrity/hash, coverage
  thresholds, orphan docs, duplicate rules, plus most of the harness checks
  `audit` grades, and exits with **config-driven severities → stable CI codes
  (`0` clean, `2` an `error` finding)**. It blocks bad commits.
- **`audit` is the report** (Lighthouse-style, local, not a CI step). Zero config,
  harness-aware, works on **any** plugin (including third-party ones with no spec).
  It scores the six category rings, ranks a whole marketplace
  (leaderboard), and writes the HTML report, all a safe read. Two **executing**
  checks (live MCP resolution + "do skills fire?") run only on the interactive
  consent (`audit-side-effect-free`). For automation, run those, and the safety
  battery, through the `vigiles` testing API.

The two **overlap. They are not the same set**. Where they check the same thing
they **share one detector**, so they never disagree: hook events and matchers,
hooks that cannot block, files a compiled hook needs, subagent tool contracts and
frontmatter, MCP config, `@` imports, near-identical skill descriptions, the
lethal trifecta, untested surfaces. `lint` reports each as a finding at its
configured severity. `audit` turns the same findings into ring penalties. The
rest is intentional asymmetry: marked references, spec references and
linter-rule checks need inputs only the gate reads (your marks, your linter
configs, your compiled output), so they are `lint`-only. A skill naming a missing
sibling skill is scored by `audit` only. And the **model-gated trigger column
must never become a `lint` rule** (lint stays free + deterministic +
every-commit).

**What each does:**

| Check                                                             |  `lint`  |    `audit`    | `audit` (interactive) |
| ----------------------------------------------------------------- | :------: | :-----------: | :-------------------: |
| Linter-rule cross-ref (11 linters, exists **+ enabled**)          |    ✓     |       -       |           -           |
| Marked file/script/symbol/MCP refs · spec refs                    |    ✓     |       -       |           -           |
| Integrity/hash · duplicate-NCD · coverage · orphan docs           |    ✓     |       -       |           -           |
| Context-size limits                                               |  ✓ gate  |     shown     |           -           |
| Untested surface                                                  |    ✓     | advisory ring |           -           |
| `@` imports · hook events/matchers/blocking · compiled hook files |    ✓     |    ✓ ring     |           -           |
| Subagent tool contract · frontmatter · MCP config                 |    ✓     |    ✓ ring     |           -           |
| Near-identical skill descriptions · lethal trifecta               |    ✓     |    ✓ ring     |           -           |
| A skill naming a missing sibling skill                            |    -     |    ✓ ring     |           -           |
| Category rings + summed health score                              |    -     |       ✓       |           -           |
| HTML report                                                       |    -     |   ✓ default   |       ✓ default       |
| Leaderboard (rank a marketplace)                                  |    -     |       ✓       |           -           |
| MCP tool exists on **live** server                                |    -     |       -       |      ✓ own-repo¹      |
| Trigger recall/precision (does a skill fire?)                     |    -     |       -       |          ✓²           |
| Adoptability preview (broken refs in your instruction file)       |    -     |       -       |          ✓⁴           |
| Safety battery (does a hook block?), `vigiles`                    |    -     |       -       |          -⁵           |
| Config severities + CI exit codes                                 |    ✓     |   read-only   |       read-only       |
| **Cost tier**                                                     | free/det |   free/det    |     **model/sub**     |

The executing checks ([the list](cli.md#the-executing-checks-audit-asks-interactive-only))
share **one consent**: a plain `audit` is a read. At a TTY it **asks on every
run** (a no is remembered in `.vigilesrc.json`). There is no execution flag, for automation use
the `vigiles` testing API, not the report verb.

¹ Live MCP **starts your servers** (connects to real backends), so it's **own-repo
only**. A foreign plugin's servers are never spawned.
² The trigger tier needs model auth. It **degrades** ("unavailable") when
absent and runs on your subscription (or a metered key).
⁴ The adoptability preview uses a model to draft a spec from your instruction file and
then verifies every reference deterministically. The model runs only in the
sandbox, as the skill-firing check does: a throwaway folder and HOME, a scrubbed
environment, only the model hosts, so it cannot write to your repo, and
the prompt says what it costs (your subscription, or a metered key). With no
sandbox on the machine it is skipped and the report says why. On Codex it is
skipped for now: vigiles's sandbox cannot start the Codex agent yet (vigiles#1172).
⁵ The safety battery (run your hooks against the disaster catalog) is **not** an
`audit` check. The confinement it needs now exists on macOS and Linux
([sandboxing](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded)). Making the battery an `audit` check is a separate
decision that has not been taken, so it lives in the `vigiles/hook/testing`
testing API (`runGuardrail` + `guardrail()`).

**Where each runs:**

| Target             |        `lint`        |        `audit`        | `audit` (interactive) |
| ------------------ | :------------------: | :-------------------: | :-------------------: |
| Normal app repo    |   ✓ (marked refs)    | ✓ (instruction file)⁴ |    n/a (no skills)    |
| Claude Code plugin |          ✓           |           ✓           |           ✓           |
| Codex plugin/repo  | ✓ (harness-agnostic) | ✓ (auto-detect, TOML) |  ✓ `--harness=codex`  |
| Marketplace (many) |       per-file       |     ✓ leaderboard     |    per-plugin only    |

⁴ On a plain repo `audit` reports the detected instruction file (`CLAUDE.md` /
`AGENTS.md`, spec-managed vs hand-written) but no plugin surface. Reference
_verification_ of that file is `lint`'s job (and needs marks, inline,
frontmatter, or a spec, and plain prose isn't auto-parsed).

The executing checks are **state-safe by consent**: a plain `audit` runs none of
them (a deterministic read), so it's safe on any repo, even one wired to prod. On
opt-in, live MCP starts servers own-repo only, and the trigger-rate stubs skill
bodies so no procedure runs, except the enforcement-gate check, which runs each
gate skill in full, and the prompt says so. (The safety battery, which executes arbitrary hooks
is not here. It's a `vigiles` testing capability you invoke explicitly.)

Use `audit` to see where you are. Wire `lint` into CI to keep it from regressing. Which `lint` findings are errors, with and without `init`: [the list](cli.md#which-lint-findings-fail-the-build).

## Flags

| Flag                                                                            | Does                                                                                                                                                                                     |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[dir...]`                                                                      | what to audit. Defaults to `.`. Local paths only: a path that does not exist exits `2`                                                                                                   |
| `--format=text\|json\|md`                                                       | what stdout carries: the terminal report (default), the JSON report, or Markdown                                                                                                         |
| `--json`, `--md`                                                                | aliases for `--format=json` and `--format=md`. Asking for two formats exits `2`                                                                                                          |
| `--format=md --compare[=<ref>]`                                                 | the PR-comment section, with each ring's change against a base (bare: your default branch, or the PR base in CI)                                                                         |
| `--no-html`                                                                     | do not write the HTML report                                                                                                                                                             |
| `--no-json`                                                                     | do not write `vigiles-report.json`                                                                                                                                                       |
| `--out=<dir>`                                                                   | write both report files to `<dir>` instead of `.vigiles/report/` (that folder is yours to ignore or commit)                                                                              |
| `--no-open`                                                                     | do not open the HTML report in a browser                                                                                                                                                 |
| `--serve` / `--no-serve`                                                        | start (or never offer) the **live** report: a loopback-only server whose buttons run `vigiles init` for you. Your own repo only. At a terminal with surfaces to adopt, `audit` offers it |
| `--single`                                                                      | audit a root that holds many plugins as **one** harness, instead of ranking its members                                                                                                  |
| `--harness=<name>`                                                              | override harness detection (`claude-code`, `codex`)                                                                                                                                      |
| `--preset=<name>`                                                               | add `recommended` or `experimental` rules for this run. Experimental findings print in a separate, ungraded block                                                                        |
| `--no-interactive`, `--yes`                                                     | never prompt (the executing checks are skipped)                                                                                                                                          |
| `--capability-diff=<before>` (`--fail-on-widen`)                                | did this version widen what your agents can do? See [capability diff](cli.md#capability-diff-audit-after---capability-diffbefore)                                                        |
| `--prompts=<file>`, `--model=`, `--concurrency=`, `--min-prompts=`, `--trials=` | tune the skill trigger-rate check, used only when it runs. `--prompts` is a curated set (skill name → `{ prompts, irrelevant }`). The last three apply only with it                      |

### More than one directory

Two or more directories, or one directory holding a `marketplace.json` with
members on disk, switch `audit` to a **leaderboard**: one health score and grade
per plugin, ranked. `--md` prints it as a Markdown table, `--json` as a
`kind: "leaderboard"` report. A leaderboard writes no report files and runs no
executing checks. `--single` turns it off for one root.

```bash
npx vigiles audit ./plugins/*/          # rank every plugin
npx vigiles audit ./marketplace --single  # one report for the root itself
```

## The JSON contract

`--json` and `vigiles-report.json` carry the same versioned report. The HTML
report and the PR comment render from it, never the other way round.

- **`meta.schemaVersion`** is `6` today. It changes only on a breaking change;
  new fields are added within a version, so gate on it and ignore fields you do
  not know.
- **`meta.kind`** says which shape you got: `audit` (one harness), `leaderboard`
  (several), or `marketplace` (a marketplace with no members on disk).
- An `audit` report holds `score` (the overall, the grade and the six rings),
  `verdict` (the sentence, `pointsToNextGrade`, `fixesToNextGrade` and each fix's
  `pointsIfFixed`), `recommendations` (the fixes) and `inventory` (what the
  harness ships). Optional blocks, such as `contextCost`, `ungraded` and
  `adoptable`, appear only when they have content.
- **`score.grade` and `score.overall` are `null`** when vigiles has nothing to
  check: no loadable surface, or a plugin that ships only LSP servers.
  `score.notScored.kind` says why: `"no-surface"` (nothing loads, and
  `score.empty` is `true`) or `"lsp-only"` (`score.empty` is `false`). A repo with nothing to check is not scored, never graded F.
- A graded ring's `score` is 100 minus its own findings' cost, never capped;
  `deadSurface: true` marks a ring holding a finding that caps the grade, and
  `score.cap` (`summed`, `at`) appears only when that cap lowered the overall.
- **`meta.generatedAt`** is set in the written file only, so the copy embedded
  in the HTML stays byte-identical between runs.

## Exit codes

See [CLI reference → Exit codes](cli.md#exit-codes): `audit` exits `0` on any grade, `1` only with `--fail-on-widen` when the capability diff widened, and `2` when it could not do what you asked.

## See also

- [CLI reference → `audit`](cli.md#audit-dir), the always-loaded context
  block, the rule inventory and the PR-comment summary in detail.
- [Commands & how they relate](cli.md#how-the-commands-relate), `audit` next
  to `lint`, `test`, `eval` and `init`.
- [GitHub Action](github-action.md), `lint` as the CI gate, and the audit grade
  in PR comments.
- [Configuration](configuration.md#audit), the `audit` key.
- [Safety](safety.md), what vigiles runs, where, and what leaves your machine.
