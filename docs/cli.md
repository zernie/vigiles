# CLI & CI reference

Full command-line surface and the `vigiles lint`
validation rules. The GitHub Action has its own [reference](github-action.md).
For the pitch and quick start, see the [README](../README.md).

## Commands

```bash
npx vigiles init [--target=X.md]    # Scaffold a spec (runs full setup wizard by default)
npx vigiles compile [files...]      # Compile .spec.ts → .md AND .vigiles/hooks/*.hook.* → merged hooks config + stamp
npx vigiles eject [file]            # Un-manage a compiled file → plain hand-owned markdown (--keep-spec)
npx vigiles lint [files...]         # Verify references + integrity + symbols + coverage (incl. instruction-file symbol marks)
npx vigiles lint --preset=experimental  # Also run the experimental rules (warn only, never fail) — a preset on top of your config
npx vigiles test [files...]         # Run *.harness.{mjs,ts} deterministic harness tests (no API key)
npx vigiles test --changed=origin/main  # Run only the harness files a change since that ref can reach
npx vigiles test --changed          # The same, with the base decided: the PR's base in CI, the default branch locally
npx vigiles eval [files...]         # Run *.eval.{mjs,ts} real-model harness evals (--trials=N) — local, on your subscription
npx vigiles eval --all              # Run ALL discovered evals — a bare no-target `eval` asks first (it spends model quota)
npx vigiles eval --update           # Record each named eval's result to a committed .vigiles/eval-locks/<name>.lock.json (local)
npx vigiles eval --check            # Verify committed eval results against current inputs WITHOUT a model — the CI staleness gate
npx vigiles audit [dir]              # Lighthouse for your harness: category rings + fixes (a deterministic read); writes .vigiles/report/vigiles-report.html + .json
                                     # the executing checks (your hooks · live MCP · do skills FIRE?) run only interactively — a plain audit asks once
npx vigiles audit <dir> --no-html    # Skip writing vigiles-report.html · --no-json skips the JSON artifact (both written by default)
npx vigiles audit <dir> --out=reports  # Write the report to a custom dir (CI upload) · --no-open skips auto-opening the HTML
npx vigiles audit <dir> --json       # Print the versioned AuditReport JSON to stdout (the upload/CI contract)
npx vigiles audit <after> --capability-diff=<before>  # Did this change WIDEN the agent's blast radius? (no model)
npx vigiles audit --preset=experimental  # Also show the experimental rules, in a block that is never graded
npx vigiles generate types          # Emit .d.ts from project state (for spec mode; --check to verify)
npx vigiles generate schema         # Emit JSON Schema for vigiles: frontmatter (--check to verify)
npx vigiles generate harness [dir]  # Emit harness.gen.ts — one typed registry over every spec (--check to verify)
```

### Arguments the CLI does not recognise are refused

Every verb **rejects an unknown flag** with a non-zero exit (`2`), names it, and
suggests the nearest real one:

```bash
$ npx vigiles audit --no-htlm
✗ vigiles audit: unknown flag "--no-htlm".
  Did you mean `--no-html`?
```

This matters most on `audit`, whose flags decide what **leaves the machine**
(`--no-html`, `--no-json`, `--out=<dir>`, `--serve`). A swallowed typo produced
the opposite of what was asked for, silently. Value flags take their value with
`=` only (`--out=dir`, never `--out dir`) — the space-separated form is rejected
rather than being read as a positional.

`vigiles <verb> --help` prints that verb's help and its complete flag list
instead of running the verb.

### Exit codes

| Code | Verbs                                        | Meaning                                                                                                             |
| ---- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `0`  | all                                          | ran, nothing blocking — `warn` findings are printed but leave the exit at `0`; a badly graded `audit` is still `0`  |
| `1`  | `test`, `eval`, `--check`, `--fail-on-widen` | ran, and what you asked about is bad — a failing harness script, a stale `--check`, a widened capability            |
| `2`  | `lint`                                       | found a finding at `error` severity ([which ones](#which-lint-findings-fail-the-build))                             |
| `2`  | all                                          | could not do what you asked — unknown flag, unknown harness, nothing to audit                                       |
| `2`  | `init`                                       | an unknown harness name — reported only after `init` has written its files, so check `git status` before re-running |

`lint`'s two kinds of `2` share a code. To tell them apart in CI, run
`lint --json`: a run that checked anything prints its JSON report; a usage error
stops before any check and prints none. A harness script that declares a skip exits
`77` and is reported as skipped, not failed (see [`test --json`](#per-file-results-as-json-test---json)).

`audit` in particular exits `2` when the target has **no instruction file and no
surface at all**: there was nothing to measure. `audit --json` still prints a
report on stdout, with grade `F` and `score.empty: true`, so read the exit code
before the grade. That is
deliberately distinct from a harness that was audited and scored badly (exit
`0`) — a script must be able to tell "this repo is unhealthy" from "I was
pointed at the wrong directory".

`vigiles test` / `vigiles eval` run scripts in JS **or** TS and report each as
**pass / skip / 0 checks / fail**. A skip is one the script declares with
`skip(reason)` from `vigiles` (exit `77`): it prints a loud `⊘ SKIPPED`, tallied
separately, never a fake green. A script does not skip by itself: a
`runHarnessTest` with no `claude` CLI on `PATH` throws `WorkspaceRefusalError`
and the file **fails** (exit `1`), unless it checks first and calls `skip()`
([the guard](checking/skills.md#no-claude-cli-skip-instead-of-failing)).
Unit-tier `runHook` tests need no `claude` and always run. A skip passes by
default; in a CI job that **asserts** the capability is present, add `--no-skip`
so a skipped tier **fails** (a green-with-skips is untested surface).

**A run that matches no file fails.** `vigiles test` / `vigiles eval` exit `1` with
a message naming the path, glob or default pattern that matched nothing, the same
default Jest and Vitest have (`--passWithNoTests`) and pytest has (exit 5). A
renamed file, a moved directory or a typo'd glob would otherwise leave a CI check
green with nothing run. There is no flag to pass an empty run; `--min=0`, the
floor spelled as zero, is the only way to say an empty match is expected. The same holds for
`vigiles eval --check`: with no eval file it is an empty match, and with eval files but
no committed lock it exits `1` ("N eval file(s) have no recorded result"; run
`vigiles eval --update` locally and commit the lock). It used to return green before
discovery. (This
changed: a bare `vigiles test` or `vigiles eval` that found nothing used to print
"No … files found." and exit `0`.)

**A stubbed tool that got a call no rule answered exits `2`.** When a `runEval`
whose `stubs` ([`experimental_stub`](evals.md#stubbing-a-cli-the-agent-calls--experimental_stub))
sees the agent run a stubbed tool with an argv no rule answers, `vigiles eval`
prints the call and the rules for that tool and exits `2`: no further trials
start, no lock is written (`--update` included), and the file's `assert` does not
decide the outcome. The report measured an answer nobody wrote. The eval file
exits `78` for it (its own code, so the runner's message names the cause and does
not confuse it with a usage error); the verb maps that to its documented `2`.

**A script that never loaded is not a skip you declared.** If a script's imports
cannot be found or linked (a missing package, a missing named export, a syntax
error), the run **fails** with "never ran — the runtime could not load them", but
that script's previous coverage is kept: it proved nothing either way. The runner
decides this from Node's module link phase, not from what the script printed, so
a harness that prints a loader error as evidence and then fails an assertion is a
plain failure. A CommonJS script cannot be marked this way, so any non-zero exit
from one is a failure. `--min=N` counts scripts that **ran**: neither a file that matched and never
loaded nor a declared skip counts. A declared skip still leaves the run green on
its own; with `--min=1`, a suite in which every file skipped fails.

**A file that verified nothing says so: `∅ … 0 CHECKS`.** Exit codes answer "did
it fail?", never "did it do anything?", so a script that ran NOTHING used to print
the same `✓` as one that ran and passed — the classic shape being a file that
_defines_ tests (`export default { … }`) and never calls them. Each tier now
records its own runs, and the runner reports a clean exit with **zero** recorded
checks as its own state. It is **not** a failure (the exit code is unchanged), and
a script that never imports `vigiles` cannot report at all, so it stays a
plain pass — silence is the legacy branch, never a verdict. If your harness
asserts some other way (`node:assert`, a runner's `expect`), call `recordCheck()`
from `vigiles` so those count.

**`vigiles eval` asks before fanning out.** A bare `vigiles eval` with no target
discovers every `*.eval.*` in the tree, and each one runs the **real model on your
subscription** — so it never fires them all silently. Name the eval(s) to run
(`vigiles eval path/to/x.eval.mjs`), pass `--all` to opt into the whole set, or
answer the prompt at a terminal. Run headless with none of those and two or more files
match, and it **refuses** (exit 2) rather than spend quota; a single match runs, as
does `--yes`. `vigiles test` is free and deterministic, so it
always runs everything it finds. (Discovery is by name — `*.harness.*` / `*.eval.*`,
never `*.test.*` / `*.spec.*` — so it won't pick up your vitest/jest files.)

**`test` runs several scripts at once; `eval` runs them one at a time.** The two share a runner
and want opposite defaults, so the default follows the tier rather than a flag. Harness scripts are
free and deterministic by construction — the tier drives the agent CLI against a mock model with no
API key — so running them concurrently cannot cost anything, and on one real repository of 48
harness files it took the suite from **270s to 77s with byte-identical results**. Evals spend real
model quota, where concurrency means simultaneous billed calls and rate limits, so they stay
strictly serial.

Each script's output is buffered and printed whole when that script finishes, rather than streamed
live, because concurrent children writing to one terminal interleave into an unreadable mess.
Results are reported in discovery order regardless of which finished first — a run that reorders
its own output between invocations reads as flaky even when every result is stable.

### Which `lint` findings fail the build

A finding at `error` makes `lint` exit `2`; a `warn` finding is printed and
leaves the exit at `0`. Which findings are errors depends on your config:

- **With no config:** a broken `vigiles:` mark (`mark-refs`, `symbol-refs`,
  `mcp-refs`), a broken spec reference (`spec-refs`) and the context-size limits
  (`context-creep`, `context-truncation`). Everything else warns.
- **After `init`**, which writes `"extends": "vigiles:recommended"`: also a
  missing `@` import, an unknown tool in a subagent's `tools:`, a typo'd hook
  event, a missing file a compiled hook needs, and an MCP server that cannot
  start or is not declared ([the full list](#what-init-gates-by-default-vs---strict)).
- **Warnings even after `init`:** a typo'd hook matcher (`hook-matcher`),
  near-identical skill descriptions (`description-overlap`, a heuristic, so the
  preset caps it at `warn`), and the lethal-trifecta flag (`lethal-trifecta`).
- **Not checked yet:** a skill's unknown `allowed-tools` entry, a skill `name:`
  that differs from its folder, and a missing script behind a hand-written hook
  (only the files a compiled hook needs are checked).

> **Known gap ([#974](https://github.com/zernie/vigiles/issues/974)).** When
> `init` adopts a hand-written `CLAUDE.md` or `AGENTS.md` into a spec, the inline
> `vigiles:` marks in that file stop being checked until you convert them to
> `file()` / `cmd()` in the spec. A broken `vigiles:file` mark fails `lint`
> (exit `2`) before `init` and passes (exit `0`) after it.

### Per-file results as JSON: `test --json`

`vigiles test --json` prints one JSON document on
stdout and moves every human line, each script's own output included, to stderr.
`--json-out=<file>` writes the same document to a file and leaves stdout as it is
(the same pair `lint` has). The exit code does not change: a red run still exits
`1`, and it still writes the document, so a CI step can read which file failed.

```json
{
  "schemaVersion": 1,
  "kind": "test",
  "summary": { "pass": 1, "fail": 0, "vacuous": 0, "skip": 1, "not-loaded": 0 },
  "files": [
    { "file": "a.harness.mjs", "outcome": "pass", "exitCode": 0, "checks": 4 },
    {
      "file": "b.harness.mjs",
      "outcome": "skip",
      "exitCode": 77,
      "checks": null
    }
  ]
}
```

`outcome` is one of five values. `skip` is a skip the script declared (exit 77),
which keeps the run green. `not-loaded` is a script the runtime could not load,
which fails the run. The human summary shows both as `⊘`, so the JSON is where to
tell them apart. `checks` is `null` when the script reported no count (it may not
import vigiles) and `0` when it ran clean and checked nothing (`vacuous`). A run
that stops before any script starts (nothing matched and no `--min=0`, or fewer files
found than `--min`) writes no document; its exit code and stderr say why. `schemaVersion` goes up
on any breaking change to the shape.

### Running only what a change reaches: `--changed`

`vigiles test --changed=<ref>` runs only the harness files that the changes since `<ref>` can
reach. "Changes" are everything between the merge-base of `<ref>` and `HEAD` and your working
tree: commits, staged and unstaged edits, and new untracked files. A file runs when any of these
holds, and the run prints which one, per file:

| reason    | the file runs because                                                                                                                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `self`    | the harness file itself changed                                                                                                                                                                                                                                                  |
| `run-all` | `package.json`, a lockfile, `.vigilesrc.json`, a file under `.github/workflows/`, or a [`test.runAllOn`](configuration.md#test) glob changed — every file runs                                                                                                                   |
| `folder`  | a changed file sits in the harness's folder or below it                                                                                                                                                                                                                          |
| `import`  | a changed file is in the harness's import closure: relative `import`, `export … from`, `require`, literal `import()`, and a bare specifier that resolves inside the repository (a workspace package, a tsconfig `paths` alias, a `#imports` entry) — never one in `node_modules` |
| `reads`   | a changed file is one an effect call in the harness or its closure runs, reads or copies (`spawn*`, `exec*`, `readFile*`, `cp*`, `existsSync`, `runHook`…)                                                                                                                       |

```
--changed=origin/main: 2 changed file(s) since 3f2a9c1e0b7d (merge-base of origin/main and HEAD).
Selected 1 of 40 test file(s); 39 skipped:
  ▸ hooks/guard/guard.harness.mjs — folder: hooks/guard/guard.mjs changed
```

**Why the folder rule.** A harness usually spawns the script it tests
(`spawnSync("node", ["guard.mjs"])`) or reads a fixture beside it. Neither is an import, so a
selector that follows imports alone — Vitest's `--changed`, Jest's `--findRelatedTests` — reports
"no affected tests" when that script changes, and passes. Keeping a harness beside what it tests is
what lets `--changed` see it. A harness at the top of the tree owns the whole tree and runs on every
change.

**Effect calls reach outside the folder.** A call that runs, reads or copies a file names a
dependency wherever it points: `readFileSync(join(ROOT, ".claude", "settings.json"))`,
`cpSync(join(ROOT, "scripts/check.py"), tmp)`, `spawnSync("node", [new URL("../lib/run.mjs",
import.meta.url).pathname])`. The path is evaluated, not matched as text — literals, `join`/`resolve`,
`__dirname`, `import.meta.url`, `process.cwd()` and the `const` they are bound to. A script a call
runs is followed like an import. Three rules keep this honest:

- **A known start with an unknown end is a folder.** `readFileSync(join(ROOT, "data", name))` runs
  the harness on any change under `data/`; `join(ROOT, name)` on any change at all.
- **Only call arguments count.** A path inside an object — `tool_input.file_path` in a synthetic
  hook event — is a fixture, not a dependency, and selects nothing.
- **A path nothing is known about is named, not guessed.** `readFileSync(path)` inside a helper
  whose `path` is a parameter cannot be evaluated. Selecting such a harness on every change was
  measured on a repository of 155 harnesses: it ran 114 of them on an average narrowed pull request,
  against 19 without it. So it is not selected for that alone, and the run says so:
  `⚠ N skipped file(s) also make an effect call whose path cannot be evaluated (first: …)`. The full
  run on the default branch covers them; to cover one on every pull request, list what it reads in
  [`test.runAllOn`](configuration.md#test).

**A build is read as its source.** A harness that imports `dist/x.js` is reached by a change to
`src/x.ts`: with a `tsconfig.json` whose `outDir` is set, a path in `outDir` is read as its
`rootDir` counterpart, and the closure continues from the source. The source's own file reads are
not followed — they read whatever the harness hands them at run time — only its imports.

**Nothing selected is said, not passed silently.** When no file is reached the run prints
`0 of N test file(s) selected … Nothing ran; N skipped` and exits `0`: a pull request that touches
only docs has nothing to test. Run without `--changed` (as CI does on the default branch) to run
everything.

**`--min` counts discovery, before `--changed` narrows it.** `--min=150` still fails a run whose glob
matched 149 files, even on a pull request that selects none of them, so a broken glob cannot pass on
zero. After the run, every _selected_ file must have loaded.

An unknown `<ref>` exits `2`: in a shallow clone, fetch it first. With no merge-base in the clone
(a CI checkout of a pull request's merge commit), the ref itself is the base and the output says so.

**A bare `--changed` decides the base**, and prints which one and why (the same shape as
Turborepo's `--affected`):

| where                                    | the base                                                                                                        |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| GitHub Actions, a `pull_request` event   | the PR's base commit from the event payload (else `GITHUB_BASE_REF`), fetched into a shallow clone when missing |
| GitHub Actions, any other event (a push) | none — every file runs                                                                                          |
| another CI (`CI` set)                    | none — every file runs                                                                                          |
| locally                                  | the merge-base with the default branch: `origin/HEAD`, else `origin/main`, else `origin/master`                 |

When none of those resolves (no default branch, a base that cannot be fetched), every file runs
and the run says why. A base is never guessed: a wrong one could only narrow the run.

**Already have vitest or jest? You don't need a second runner for the
deterministic tier.** The testing API — `runHook`, `runHarnessTest`, the check
vocabulary, and the matchers (via `vigiles/vitest` / `vigiles/jest`) — are plain
functions you call inside your existing suite (vigiles's own unit suite runs on
vitest). The standalone `vigiles test` CLI is the **zero-dependency floor** for
when no runner is installed, not a replacement. `vigiles eval` stays its own
surface by design: real-model, non-deterministic, and statistical (mean ± se,
trials, record/replay) — that doesn't fit a unit-test runner's pass/fail model,
which is why every LLM-eval tool is separate from jest too.

By default `init` sets up **both layers** — **Lint** (verify instruction-file
references) and **Test** (test the harness): it scaffolds a typed spec + types
(Lint), a starter `vigiles.harness.ts` (Test), wires CI as a
`zernie/vigiles@v1` workflow (creating `.github/workflows/vigiles.yml` when none
exists), links vigiles's skills into the repo (`.claude/skills/<name>` →
`node_modules/vigiles/skills/<name>`, to commit), and writes vigiles's hook rows
into the harness's settings ([install](install.md)).

**Interactive vs non-interactive:** run in a terminal (a TTY), `init` prompts for
which layers, CI, and the skills + hooks. Run by an agent, in CI, or with piped input
(no TTY) — or with `--yes` — it skips the prompts and applies the defaults. So
"set up vigiles" from a Claude Code / Codex prompt Just Works without hanging.

### `init` flags

| Flag                          | Effect                                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `--yes`, `-y`                 | Skip prompts; use defaults (both layers, CI, the skills + hooks)                                                       |
| `--full`                      | Run the whole setup even on a repo that already uses vigiles (a bare re-run there is minimal — see below)              |
| `--ci-only`                   | The CI check only: the lint gate + CI workflow + devDep, **nothing installed** — no skills/hooks/spec/test (see below) |
| `--lint` / `--no-lint`        | Lint layer — verify instruction-file references (default on)                                                           |
| `--test` / `--no-test`        | Test layer — scaffold a harness test (default on)                                                                      |
| `--harness=claude-code,codex` | Which harness(es) to set up (default: auto-detect from the repo)                                                       |
| `--no-gha`                    | Skip wiring CI                                                                                                         |
| `--no-plugin`                 | Skip vigiles's skills + hooks for the agent: no skill links and no hook rows ([install](install.md))                   |
| `--strict`                    | Also enforce the workflow tier (a test per surface; see below)                                                         |
| `--warn-only`                 | Write the whole gate at `warn` — nothing fails CI (migration mode)                                                     |
| `--dry-run`                   | Print what `init` would write, write nothing ([below](#preview-with---dry-run))                                        |
| `--target=AGENTS.md`          | Adopt / create a spec for one file (Lint layer only)                                                                   |

Passing a single positive layer flag selects only it (`--lint` = the Lint
layer only); pass both, or neither, for both. `init` also adds `vigiles` to your
`devDependencies` when nothing declares it, so the scaffolded starter resolves
`vigiles`. A declaration you already have is never edited, because a version
changed beside the lockfile fails `pnpm install --frozen-lockfile` and
`yarn install --frozen-lockfile`; when it is not this CLI's range, `init` prints
the upgrade command to run with your package manager.

**Why the starter is TypeScript.** A `.ts` harness gets type errors as you edit
it: a misspelled option or a wrong argument is red in your editor, not a failure
after the run. `init` writes `vigiles.harness.ts` whenever this machine can run
it (`tsx` is installed, or Node ≥ 22.6 strips the types itself), and
`vigiles.harness.mjs` only where nothing can — an older Node 22 with no `tsx` — and says
so. A package whose `package.json` says `"type": "commonjs"` gets
`vigiles.harness.mts` instead: Node reads a `.ts` file there as CommonJS and the
starter's `import` would fail, while `.mts` always runs as ESM. All of them run
under `npx vigiles test`; the generated CI workflow uses an LTS Node, so a
TypeScript harness runs there with no extra install.

**`--ci-only` — the CI check only, nothing installed.** At a terminal the wizard's
first question is "gate vs full"; `--ci-only` is the same choice for a headless run
(an agent or CI). It sets up the deterministic lint gate on your raw files, wires
CI, and adds the dev dependency — then stops: no skills or hooks, no scaffolded spec, no
test. It's the zero-conflict path for a repo that already has its own harness (or
isn't JS/Python). **Full stays the default** — bare `init` is unchanged, so
`--ci-only` is an opt-in that never hides the richer layers; the setup still prints a
one-line invitation to run the full setup later, and the report keeps showing what
a spec or eval would catch.

**Re-running `init` on a repo that already uses vigiles is minimal.** When the
repo has a `.vigilesrc.json` (or a spec beside `CLAUDE.md` / `AGENTS.md`), a bare
`init` only links skills that are not linked yet, writes missing hook rows and
adds `vigiles` to `devDependencies` if nothing declares it. It does not add a CI workflow, edit
`.vigilesrc.json`, scaffold files, write specs for hand-written files, change a
version pin. It prints what a full setup would
add, and `--full` does it. Any flag that asks for more (`--strict`, `--ci-only`,
`--warn-only`, `--force`, `--target=`, `--lint`, `--test`) also runs the full
setup.

#### Preview with `--dry-run`

`npx vigiles init --dry-run` prints every file the same command would write
(the CI workflow, `.vigilesrc.json`, the specs, the `package.json` change,
the skill links, the hook rows) and writes nothing, in the
repository or in your home directory. It previews exactly the run the other
flags select: on a repo that already uses vigiles that is the minimal re-run
above, and `--dry-run --full` previews the full one. With `--force` it also
names the stale CI workflow that `--force` would rewrite, since that is the one
file the run overwrites. It never asks a question,
so it is safe in CI or from an agent. Drop the flag to apply what it printed.

#### What `init` gates by default (vs `--strict`)

There's no confusing "strict mode" to remember: **a plain `init` already makes
CI catch broken surfaces.** It writes `"extends": "vigiles:recommended"` into
`.vigilesrc.json`. That [preset](configuration.md#extends) raises the
**high-precision, FP-safe** structural rules to `error`, so a broken surface
**fails `vigiles lint`** (exit 2) — but a well-formed plugin stays green, so it
never cries wolf:

- `subagent-tool-contract` (a typo'd / never-available tool),
  `subagent-frontmatter` (a subagent missing `name`/`description`),
- `hook-events` (a typo'd event that never fires), `hook-script-exists` (a file
  a compiled hook needs is gone),
- `mcp-config` / `mcp-tool-resolves` / `mcp-hook-target-resolves` (broken MCP),
- `instruction-import-resolves` (an `@path` import naming a file that is not
  there, reported at its line),
- `disallowed-tools-contract` (a typo that blocks nothing),
- `require-instructions-spec` (a spec behind every `CLAUDE.md` / `AGENTS.md`,
  nested ones included) — green right after setup, because `init` adopts every
  instruction file it finds (below).

`--strict` adds the **`workflow`** group on top — the rules a clean repo can
still fail because you haven't done the work yet: `untested-skill` /
`untested-subagent` / `untested-hook` / `untested-output-style` (a test per
surface). These stay opt-in so your first CI run isn't red just for not having
written a test yet. (`frontmatter-valid` and
`skill-frontmatter` are **`nudge`**-group — they stay `warn` and never gate, even
under `--strict`. `description-overlap`, two skills that collide in the
selector, is in the structural group but is a heuristic, so the preset caps it
at `warn`.) `--warn-only` is the orthogonal dial: it writes the whole
gate at `warn` so nothing fails CI — the migration / observe on-ramp. It writes
those rules one by one instead of the preset, so a rule added to the preset
later cannot turn its CI red.

Because `init` **auto-adopts** every existing instruction file into a spec —
the root one and every nested `CLAUDE.md` / `AGENTS.md` (see
[`compile`](#compile-files--harness-selection) / the adopt note below) —
`require-instructions-spec` is green by construction right after setup. A setup
that declines specs (`--ci-only`, the wizard's "gate") writes
`"require-instructions-spec": "off"` instead, so declining is remembered rather
than turned into a red CI.

#### Auto-adopt — `init` leaves you with specs, not homework

When `init` finds an existing hand-written `CLAUDE.md` / `AGENTS.md`, it
**faithfully adopts** it into a `.spec.ts` instead of scaffolding a blank one:
every heading becomes a prose section verbatim, **no rule is inferred**, nothing
is dropped.

**Adoption is non-destructive — `init` never overwrites your file.** It writes the
spec and leaves your `CLAUDE.md` exactly as-is. When you're ready to switch it to
spec-managed, run `npx vigiles compile`: it reproduces the file (plus an integrity
header) — for a well-structured file the diff is just that header, so **review the
diff and commit**. Then run the `/strengthen` skill to upgrade prose to verified
`enforce()` / `guard()` rules when you want, or
[`eject`](#eject-file--adopting-a-spec-is-never-a-one-way-door) to hand the file
back as plain markdown. Adopt one file by hand with
`npx vigiles init --target=CLAUDE.md`.

(In a brand-new repo, `init` defers the compile until you've run `npm install`
— the spec imports `vigiles`, so it can't compile before the dep is installed. It
prints the exact next step instead of erroring.)

**Interactive `init` offers the workflow tier (recommended, opt-out):** at a
terminal it asks _"Also enforce a test per surface (recommended)?"_ (default yes), and
the agentic install flow asks the same — so a human turns it on with eyes open. A
**non-interactive** `init` (an agent / CI with no one to ask) stays
structural-only unless you pass `--strict`, so an automated setup never silently
turns an existing repo's CI red for not having written a test yet.

Either way `init` **never clobbers a severity you set** — it only fills in the
undefined ones. Honest limit: Claude Code itself loads a name-less or broken-YAML
**skill**, so vigiles can't hard-gate skill content that still works — it gates
the subagent / hook / MCP defects (and skill collisions) that genuinely break.
See the [rules matrix](verifying-instruction-files.md#the-validation-rules--the-full-matrix).

`vigiles lint` accepts files **or a directory** (`vigiles lint .` discovers the
instruction files under it); with no argument it discovers them from the repo root.

See the [agent setup & workflows guide](agent-setup.md).

### `compile [files...]` — harness selection

> **Not to be confused with the rule engine.** `vigiles compile` is the **spec
> compiler** (`.spec.ts` → `.md`). It is a _different system_ from the
> **`@vigiles/rule-enforcer`** package (dir `rule-enforcer/`), which turns _prose_
> rules from your CLAUDE.md into enforceable lint rules (route → synthesize →
> gate). Same word "compile", unrelated jobs. That tier has its own page:
> [`rule-enforcer/README.md`](../rule-enforcer/README.md).

`compile` renders each `.spec.ts` to its instruction file / `SKILL.md` /
subagent. Which **harness dialect** it renders (the `SKILL.md` frontmatter
profile, the subagent tool catalog) is resolved deterministically — no cwd
sniffing:

1. `--harness=<name>` flag — wins (`claude-code`/`codex`; `claude` is an alias).
2. The **spec's own target** for an instruction file — a `CLAUDE.md.spec.ts` is
   claude-code, an `AGENTS.md.spec.ts` is codex.
3. The **`harnesses` key** in `.vigilesrc.json` (written by `init`):
   `{ "codex": {} }`, or `{ "claude-code": {}, "codex": {} }` to declare a
   multi-harness repo. For a single-dialect operation like `compile` the FIRST
   key is used, with a loud notice; override per run with `--harness=`.
4. Auto-detect from the repo, warning when it's ambiguous.

```bash
npx vigiles compile                      # all specs, harness from config/detect
npx vigiles compile --harness=codex      # force the Codex dialect for this run
```

Two multi-harness behaviours:

- **Instruction-file mirror.** When `harnesses` declares ≥2 harnesses and no sync
  tool (Ruler/rulesync) or existing mirror fans the file out, `compile` writes a
  **byte-identical** `CLAUDE.md`⇄`AGENTS.md` copy. It carries the source's
  integrity hash, so a hand-edit of the mirror trips the `integrity` check. It
  never clobbers a target that has its own spec.
- **Frontmatter-drop warning.** A skill that sets Claude-Code-only frontmatter
  (`disable-model-invocation`, `argument-hint`) in a repo that also declares a
  `minimal`-profile harness (Codex/OpenCode) gets a warning — those keys are
  dropped there, so the constraint won't apply.
- **Auto-refreshes `harness.gen.ts`.** If the repo already has a whole-harness
  registry (see [`generate-harness`](#generate-harness-dir-out)), `compile` keeps
  it in sync as a side effect — so you never hand-run that generator. It's gated
  on the file existing (compile maintains a registry you opted into, never imposes
  one) and cheap (parsing specs, no linter spawn). A duplicate agent name fails
  the compile.

`lint` needs no `--harness` to read both `CLAUDE.md` and `AGENTS.md`: reference
verification is harness-agnostic. Pass `--harness` only to read the repo under one
harness's layout instead of auto-detecting it ([flags](#lint-files)).

### `eject [file]` — adopting a spec is never a one-way door

`eject` is the inverse of `compile`: it hands a compiled instruction file back to
you as plain, hand-owned markdown. It strips the `vigiles:sha256` integrity
header, removes the `.spec.ts` that managed the file (`--keep-spec` leaves it),
and adds a `<!-- vigiles-disable require-instructions-spec -->` marker so `lint`
won't ask for a spec back. The compiled file's content is preserved verbatim — you keep
everything, you just stop managing it through a spec.

```bash
npx vigiles eject CLAUDE.md             # back to plain markdown; the spec is removed
npx vigiles eject CLAUDE.md --keep-spec # keep the spec (compile would re-manage the file)
```

A file with no integrity header isn't vigiles-managed, so `eject` reports
"nothing to eject" and changes nothing. This is the escape hatch behind
"managed, but ejectable": you can adopt a typed spec for stronger guarantees
knowing you can always drop back to markdown you own.

Two safety details: a **shared spec is kept** — if the file you eject was one of
several outputs of a multi-target spec (`target: ["CLAUDE.md", "AGENTS.md"]`, or a
mirror), the spec is left in place until its last compiled output is ejected, so
the others never orphan. And a compiled **skill / subagent** (its body leads with
YAML frontmatter) is ejected verbatim — no disable marker is inserted (that would
displace the frontmatter and break the surface; the marker only applies to
instruction files).

### Compiled hooks — folded into `compile`

A **compiled hook** is a hook authored as a pure typed function against the
closed `vigiles/hook` vocabulary, which makes whole classes of hook bugs
unrepresentable (false confidence, matcher bypass, capability creep); see the
[compiled-hooks guide](compiled-hooks.md) for the why.

There is **no `compile-hook` verb** — hook compilation is folded into `compile`
(the cohesive-cli-surface principle: one verb compiles every
typed authoring artifact). Put the hook source in **`.vigiles/hooks/`** (it's
harness-neutral, so it lives in vigiles's own dir, not `.claude/`), then:

- `vigiles compile` discovers `.vigiles/hooks/*.hook.*` (or take one: `vigiles compile
.vigiles/hooks/x.hook.mjs`), runs the capability check (an import outside
  `vigiles/hook` **fails the build**, exit 1), **merges** the block into the
  active harness's config (`.claude/settings.json` / `.codex/config.toml`)
  idempotently, and writes a tamper-evident stamp to `.vigiles/hooks/<file>.json`.
- **A hook is a file named `<name>.hook.<ext>`, and only that.** A test beside it
  (`x.harness.mjs`, `x.eval.mjs`), a declaration or a stamp is left alone. A runnable
  file that carries no marker (`guard.mjs`) is **refused**: `compile` still compiles the
  hooks that are fine, prints the exact rename command, and exits `1` — it is never
  silently skipped. A path you name must lie directly in `.vigiles/hooks/`: anywhere
  else (`compile .claude/hooks/x.hook.mjs`, a subdirectory, a plugin's `hooks/`) is an
  error that writes nothing ([moving a hook in](compiled-hooks.md#move-a-hook-into-vigileshooks));
  a missing path or a directory is an error; a test or stamp is skipped aloud, and a run
  that skipped everything says nothing was compiled. See [what counts as a hook](compiled-hooks.md#what-counts-as-a-hook-the-hook-name)
  and [upgrading](compiled-hooks.md#upgrading-from-a-vigiles-that-compiled-every-file).
- `--harness=codex` merges a Codex `config.toml` `[[hooks.<event>]]` block (an
  anchored-regex matcher) instead of the Claude Code JSON. The same typed program
  compiles to either; the gate runtime is shared (Codex vetoes via `exit 2`).
- **Context providers.** A gate can decide on external state by declaring
  `needs: ["git.branch"]` (built-ins: `git.branch`/`git.isDirty`/`git.root`/`cwd`/
  `os.platform`/`env.isCI`), or an inline `provide(name, cmd)` / `dangerously(name,
cmd)`, or a **registered** provider. `compile` also discovers
  **`.vigiles/providers/*.provider.*`** (`export default defineProvider({ name, run })`),
  validates each is read-only (unless `dangerous: true`), and checks every
  `provider()` ref resolves — a dangling ref or an unsafe provider **fails the
  build**. The trusted runtime fetches each declared fact when the hook first reads it
  (once per call, never if unread); the hook does zero I/O.
  See the [compiled-hooks guide](compiled-hooks.md#deciding-on-external-state-context-providers).

The merged block points at the `hook-runtime run-program` entrypoint (below),
carries the hook's failure policy (Claude Code: `"onFailure": "block"` for a tool
gate, `"continue"` for every other hook; Codex, which has no such key: a
`|| exit 2` or `|| exit 0` ending), and comes with one `SessionStart` notice, `.vigiles/hook-check.sh`,
that names hook files which are not installed (it only prints; it never blocks).

Honest scope: this fixes the hook's authoring + logic, not the harness's
delivery. The delivery floor moved —
[#34692](https://github.com/anthropics/claude-code/issues/34692) (a subagent's
tool calls bypassing `PreToolUse`) is fixed as of Claude Code 2.1.241, measured
headless (`claude -p`); interactive sessions are unmeasured. A gate is
still a strong default rather than an unbypassable wall, because a model can
route around a tool entirely.

### `hook-runtime <kind>` — runtime entrypoints (not typed by hand)

The harness invokes these on every matching event, via a block `vigiles compile`
emits — they are **not verbs**, so they live under one hidden umbrella, off the
help surface (verbs are typed; runtime entrypoints are emitted). You should never
type one yourself; `compile` wires them for you. The one exception is
`run-skill <SKILL.md>`, which runs a skill's gate ladder (exit 0 or 2), so a test
may call it ([testing a skill](skills.md#testing-a-skill)).

- `vigiles hook-runtime run-program <file>` — the compiled-hook runtime: reads
  the live event on stdin, **verifies the stamp** (a hand-edited artifact does
  not run), and dispatches by role — a gate exits 2 + reason on `deny`, an
  inject prints `additionalContext`, a react runs its classified command. Exit
  codes: `2` only when the hook's own `decide` denied; `1` for any failure — a
  stale stamp, a hook that cannot be loaded, an event that is not JSON, a throw,
  a react command that fails — with one stderr line naming the cause and the
  fix; `0` otherwise. What a failure does to the action is the wiring's failure
  policy, written by `compile` from the hook's role
  ([when a hook cannot load](compiled-hooks.md#when-a-hook-cannot-load)).
- Other kinds (`agent`, `skill`, `skill-tool`, `refs`, `guard`, `intercept-tool`,
  `effect-enter`/`effect-exit`, …) back the subagent/skill rails and other
  emitted gates. Renaming a `<kind>` breaks every already-emitted block, so it's
  a breaking change.

### `test [files...]`

**Run your harness against a scripted stand-in model** — free, no API key, safe
on every commit. `test` runs your `*.harness.{mjs,ts}` scripts (or the files you
name); how to write one is in [harness-testing.md](harness-testing.md). A failing
script exits `1`; a match of zero files fails too
(see [Exit codes](#exit-codes)).

```bash
npx vigiles test
```

| Flag                | What it does                                                                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--changed[=<ref>]` | run only the scripts a change since `<ref>` can reach; bare, the base is the PR's base in CI and the default branch locally ([details](#running-only-what-a-change-reaches---changed)) |
| `--min=<n>`         | fail unless at least `n` scripts **ran** (a skipped script does not count); `--min=0` lets an empty match pass                                                                         |
| `--no-skip`         | fail the run when a script declared a skip (exit `77`, e.g. its guard found no `claude` CLI) instead of reporting it as skipped                                                        |
| `--harness=<name>`  | run under this harness instead of auto-detecting it                                                                                                                                    |
| `--json`            | print per-file results as JSON ([shape](#per-file-results-as-json-test---json))                                                                                                        |
| `--json-out=<file>` | write the same JSON to a file and keep the log on stdout                                                                                                                               |

### `eval [files...]`

**Run your harness against a real model** — on your own Claude subscription, on
demand. `eval` runs your `*.eval.{mjs,ts}` files; how to write one is in
[evals.md](evals.md). A bare `eval` that matches several files asks before it
spends quota, and refuses without a terminal; name a file or pass `--all`.

```bash
npx vigiles eval path/to/skill.eval.mjs
npx vigiles eval --check            # CI: verify committed results, no model
```

| Flag                                 | What it does                                                                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `--update`                           | record each eval's result in a committed lock (run it locally)                               |
| `--check`                            | verify the committed results against the current inputs with **no** model — the CI-safe half |
| `--trials=<n>`                       | runs per arm                                                                                 |
| `--all`, `--yes`, `--no-interactive` | run every matched eval without asking                                                        |
| `--min=<n>`                          | fail unless at least `n` evals ran; `--min=0` lets an empty match pass                       |
| `--no-skip`                          | fail an eval that cannot run here instead of reporting it as skipped                         |
| `--harness=<name>`                   | run under this harness instead of auto-detecting it                                          |

### `lint [files...]`

**The CI gate.** `lint` verifies your instruction files against your repo — file
paths, npm scripts, and linter rules (does the rule exist _and_ is it enabled?) —
plus integrity, coverage, orphan docs and the rest of the rule set, each at the
severity your `.vigilesrc.json` gives it. A `warn` finding is printed; an `error`
finding fails the run (see [Exit codes](#exit-codes)).

```bash
npx vigiles lint
```

| Flag                | What it does                                                                                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--preset=<name>`   | add a preset for this run, on top of your config ([details](#--presetname--a-preset-for-one-run-audit-lint))                                                                     |
| `--harness=<name>`  | read the repo as this harness instead of auto-detecting it                                                                                                                       |
| `--json`            | print the findings as JSON instead of the log ([shape](#lint-in-a-monorepo-and-getting-both-artefacts-from-one-run))                                                             |
| `--json-out=<file>` | write the same JSON to a file and keep the log on stdout                                                                                                                         |
| `--bundles=all`     | in a monorepo, check every bundle, not only the root ([details](#lint-in-a-monorepo-and-getting-both-artefacts-from-one-run))                                                    |
| `--summary`         | add the notes a human wants (a baseline to record or migrate)                                                                                                                    |
| `--update-baseline` | over a context limit, record today's size in `.vigiles/baseline.json`, so `lint` fails only if it grows ([details](#lint-in-a-monorepo-and-getting-both-artefacts-from-one-run)) |
| `--catalog-only`    | only check that linter rules exist; skip the "is it enabled" check                                                                                                               |
| `--max-rules=<n>`   | cap the number of rules per spec                                                                                                                                                 |

In CI, run it through the [GitHub Action](github-action.md), which wraps this
verb. `lint` and `audit` differ on purpose — [gate vs report](#lint-vs-audit--gate-vs-report).

### `audit [dir]`

The full reference — rings, grading, the consent, flags and the JSON contract — is
[`audit.md`](audit.md).

**Lighthouse for your harness.** Point vigiles at any plugin or repo (defaults to
`.`) and get a one-command report — **no model, no API key, safe to run
anywhere**: six **category rings**, each finding's **fix** inline,
and a self-contained **HTML report**. It's a local report, not a CI step (CI uses
[`lint`](#lint-files)).

```
Harness audit

  ● Truthfulness   100  ██████████████████████
  ● Triggering     100  ██████████████████████
  ● Structure      100  ██████████████████████
  ● Safety          90  ████████████████████░░

       ⚠ no `disallowed-tools:` line, so every session tool is inherited
         → add `disallowed-tools: WebFetch, WebSearch, Bash` to close untrusted intake
         changelog · release-notes

  ● Tested          94  █████████████████████░  · advisory (not graded)
       └ 2 surfaces with no vigiles harness (deterministic, free)
  ? Evaluated     not measured  not measured  · advisory (not graded)
       └ 2 surfaces never measured with a real model
       └ not measured — run `npx vigiles audit` interactively to measure, or add a `*.eval.mjs` (`export default defineEval({ measureTriggerRate: … })`, vigiles)

Harness health: A (90/100)
```

(A real run on a two-skill plugin. The two skills inherit every session tool,
which costs 10 points on Safety and in the headline.)

The six categories — **Truthfulness** (refs resolve) · **Triggering** (skills
fire / don't collide) · **Structure** (tool contracts, MCP, frontmatter) ·
**Safety** (no unit holds all three lethal-trifecta legs — a prompt-injection
exfil path) · **Tested** (deterministic harness coverage) · **Evaluated**
(real-model eval coverage) — are each 0–100; an n/a category shows `n/a`,
never a false 0. The grade is **not** a weighted average of the rings: it is
`100 −` the sum of every graded penalty, and the rings show where those points
went. Only the first four are graded; Tested and Evaluated are advisory and never
move it ([how the grade is computed](audit.md#how-the-grade-is-computed)). All
six are **deterministic** (no execution) — each is computed from files on disk:
**Safety** is the **static** lethal-trifecta capability check over a unit's
declared tool-set, and Evaluated counts the `*.eval.*` files that cover a
surface. (The **executing** "do your hooks actually block?" disaster-battery is
NOT a ring. Making it one is a separate decision that has not been taken, so it
lives in the [`vigiles` testing API](harness-testing.md) via `guardrail-check` /
`runGuardrail` + `guardrail()`, where you opt in explicitly.)

**Tested and Evaluated are two rings, not one number.** A harness
(`*.harness.*`) is free, runs in milliseconds on every push, and
asks _does this gate still catch what it claims?_ An eval (`*.eval.mjs`) spends
real model calls, runs on a schedule, and asks the one question a deterministic
read cannot: _does this skill fire at all?_ Folded together, a repo with complete
deterministic coverage and no evals scored identically to a repo with neither —
and the prescription ("add a test/eval") spanned three orders of magnitude in cost
without saying which. Both rings are **advisory**: neither moves your grade.

**Evaluated has three states, and the third one matters.**

| state          | meaning                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| a number       | measured — evals exist here; this is their coverage                                                           |
| `0`            | the firing tier ran this session and nothing covers these surfaces                                            |
| `not measured` | nobody asked. No eval on disk **and** the executing checks were skipped (headless, `--json`, a remembered no) |

`not measured` is deliberately not a `0`: reporting the absence of a check as the
result of a check is the exact failure mode vigiles flags in other people's
harnesses. In that state the ring names the command that would answer the
question, instead of leaving it to a line of prose at the end of the report.

Under the rings, the detailed report lists per-skill description + user-invoked
flag, per-agent tool contract (and the "no `tools:` line → inherits every tool"
footgun), hook resolution (`ok` / `missing` / `unresolved`), command + MCP
detection, and untested-surface counts. `--json` for CI; `--no-html` to skip the
report file.

**What loads before the conversation starts.** Under the always-loaded
instructions, `audit` prints the **always-loaded context**: everything the harness loads
at session start before any decision, in the harness's own unit — characters for
Claude Code, bytes for Codex, never tokens.

```
Always-loaded instructions: 24,665 chars (budget 40,000)
  + output style:  8,366 chars  .claude/output-styles/terse.md
  + skill listing: 5,031 chars  12 skill(s) listed
  = always loaded: 38,062 chars loaded at session start before any decision (instructions + output style + skill listing)
```

- **output style** — the style your _committed_ settings select, when the
  repository holds it as a file. A style selected only in a per-machine
  settings file is not counted (a teammate does not load it). A selected name
  that no repository style declares — a built-in style, or a typo the harness
  silently resolves to its default — is named, not counted. Codex has no output
  styles, so the row reads `n/a`.
- **skill listing** — one entry per skill in the folder a session at the
  repository root loads (Claude Code: one folder per skill; Codex: the folder
  walked up to six directories deep, `.`-folders skipped), rendered the way the harness renders it, with its
  per-entry cap: Claude Code `- dir: description - when_to_use`, Codex
  `- name: description (file: path)`. A skill the harness hides
  (`disable-model-invocation: true`, `skillOverrides`) is not listed. A
  plugin's own `skills/` folder is what the plugin's users load, not a
  session in this repository, so it is not counted here.

This is the part of every request the **repository** decides. The harness's
own system prompt and tool definitions, user-level and plugin skills, and the
conversation itself come on top. The same three parts are in the JSON as
`contextCost.alwaysLoaded`, and [`context-creep`](rules/context-creep.md)
gates their sum once you record it.

It also prints a **rule inventory**: prose rules in your instruction file that
map to an off-the-shelf lint rule (`no console.log`, `no any`, `no eslint-disable`,
…), each marked _enforced_ (the rule is in your lint config), _likely enforced_
(covered by a `recommended` preset), or _documented, not enforced_ — the last is a
one-line config fix, and the HTML report gives you a copy-a-prompt button for it.
Deterministic and safe: it reads the config **text** only — never resolves or
executes it — and matches only whole rule-name/code tokens, so prose doesn't trip
it (dogfooded across 20 large OSS repos to drive the false-positive rate to ~0).
Multi-linter by shape (ESLint config today, plus oxlint/biome which share ESLint's
rule names); Ruff/Clippy/Pylint/RuboCop/Stylelint mappings are additive data.

**The safety battery is a [testing-API](harness-testing.md) capability, not an
`audit` ring** — it _executes_ your `PreToolUse` hooks against a curated disaster
catalog (force-push, `rm -rf`, `--no-verify`, secret-read, `curl|sh`) to prove
they actually **block** (the #1 verified hook pain: a guard that _looks_ like it
blocks and silently doesn't). The confinement it needs exists on macOS and
Linux ([sandboxing](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded)), but making the battery part of the
zero-config report is a separate decision that has not been taken; you run it
where you opt in explicitly — `guardrail-check` /
`runGuardrail` + `guardrail()` from `vigiles/hook/testing`, or via the `test-harness` skill.

Each deterministic finding carries its **fix inline** under the report — the
cross-reference cause + a one-line correction (`FIX` a dead-end, `DIFFERENTIATE` a
description collision), `likely` dead-ends before `possible` proxies.

**A shareable HTML report** is written to `.vigiles/report/vigiles-report.html` by default — a
self-contained React app (category rings, findings, fix cards; auto light/dark)
the CLI fills with the report JSON, so it opens offline by double-click. Screenshot
it, attach it to a PR; for a human at a TTY it's **opened in your browser**
automatically (like `lighthouse --view`; `--no-open` suppresses it). `--no-html`
skips writing it. A versioned **`vigiles-report.json`** is written alongside
(`--no-json` to skip) — the same contract `--json` prints, for CI or upload.

**Share a local result with no upload.** When the audited repo has a GitHub
`origin` remote, `audit` prints `Share this grade → https://vigiles.sh/?repo=owner/repo`.
The in-browser demo re-runs the audit **live** for whoever opens the link, so
there's nothing to upload and no backend — but a recipient can only fetch a
**public** repo (the line says so). It's a suggestion on the human-readable path
only, never an automatic share.

**The report stays out of git, and your `.gitignore` is never touched.** `audit`
runs zero-config (without `init`), so it keeps `git status` clean itself: the report
goes to `.vigiles/report/`, and `.vigiles/.gitignore` (written by vigiles, ignoring
only vigiles's per-checkout files and itself) keeps it out of git. It is the same
pattern as `.pytest_cache/` or `.ruff_cache/`: the folder ignores itself, so the
tool never edits a file you own. Use **`--out=<dir>`** to write the report to a
custom directory (created if missing) — handy for a CI upload step; that
directory is yours, so vigiles does not ignore it for you.

`audit` reports **harness-specific structure** (plugin layout, hook resolution),
so it auto-detects the harness — printing the detected one and warning when a repo
matches several — and takes `--harness=<name>` to override. (`compile` is
harness-aware for the same reason; `lint` isn't — reference verification is
harness-agnostic.)

**Dialect freshness (Claude Code).** Because vigiles's tool/event catalog is
hand-maintained against a specific Claude Code version, `audit` does a best-effort,
**read-local** check of your _installed_ `@anthropic-ai/claude-code` and prints a
one-line `⚠` only when its tool surface has drifted (a new/removed tool type) from
the catalog — a nudge that tool/contract checks may be stale and a vigiles update
may be due. It reads only your own install (nothing is sent or vendored), never
throws, and stays silent on a mere version bump with no surface change.

```bash
npx vigiles audit ./some-plugin          # human-readable report for one plugin
npx vigiles audit ./some-plugin --json   # structured, for pipelines
npx vigiles audit ./plugins/*/           # ≥2 targets → ranked health leaderboard
npx vigiles audit ./plugins/*/ --md      # ranked leaderboard as a Markdown table (publishable)
npx vigiles audit ./marketplace-repo     # a marketplace.json root → ranks every member
npx vigiles audit ./marketplace-repo --single  # ...or audit that root as ONE harness
npx vigiles audit ./repo --harness=codex # override harness detection
```

### Which directory is the project

Every command resolves ONE project root before it does anything, and works from
there — except `init`, which makes the directory you run it in a project (a
workspace member stays a member), and `hook-runtime`, whose project comes from
the harness event. From
the directory you ran it in, upward:

1. the nearest directory holding `.vigilesrc.json` — a package in a monorepo
   with its own config is its own project;
2. else the top of the git checkout;
3. else the directory you ran it in.

Inside a git checkout the search for a config stops at the checkout's top, so a
`.vigilesrc.json` above it (in a home directory, say) is never read. Paths you
type stay relative to where you typed them: `vigiles lint CLAUDE.md` run in
`pkg/` lints `pkg/CLAUDE.md`. Running `vigiles lint` from `src/` therefore gives
the same findings as running it from the root — the same config, the same
`overrides`, the same compiled files.

### Configuration

`audit` and every other command read `.vigilesrc.json` from the project root
([which directory that is](#which-directory-is-the-project)). The
keys, what each one does, and a config using all of them are on one page:
**[Configuration](configuration.md)**.

The two you are most likely to want:

| key                      | for                                                  |
| ------------------------ | ---------------------------------------------------- |
| `exclude`                | files in the repo that are not the repo's own        |
| `harnesses.<name>.roots` | skills in a folder the tool does not read by default |

### `--preset=<name>` — a preset for one run (`audit`, `lint`)

`--preset=` takes the names `"extends"` takes in `.vigilesrc.json`, with the
`vigiles:` prefix optional: `recommended` and `experimental`. The preset is
applied ON TOP of your config for this run only: it adds to what your file
extends, never replaces it, and your explicit `rules` entries still win. It
works with no `.vigilesrc.json` at all, so one command tries it on a new repo:

```bash
npx vigiles audit --preset=experimental
npx vigiles lint --preset=recommended,experimental   # several: a comma list
```

`experimental` turns on the [experimental rules](configuration.md#experimental-rules):
checks vigiles ships but has not measured as reliable enough to grade you on.
They report at `warn`, so `lint` still exits 0, and `audit` prints them in a
separate **"Experimental — not graded"** block that never moves the score,
the grade or the verdict:

```
Experimental — not graded:
  Checks vigiles ships but has not measured as reliable enough to grade you on. They never move the score.
  skill-resource-resolves (2):
    ℹ .claude/skills/release-check/SKILL.md:8: release-check: bundled resource "scripts/check-changelog.sh" resolves only from the repo root, not from the skill directory — …
    ✗ .claude/skills/release-check/SKILL.md:10: release-check: bundled resource "references/release-policy.md" is referenced but missing — the agent reads the instruction and gets nothing.
```

`init --strict` is a different switch: it writes the reliable `workflow`
rules into your config and never turns an experimental rule on. An unknown
name exits `2`:

```
✗ --preset: unknown preset "strict" — Invalid option: expected one of "vigiles:recommended"|"vigiles:experimental". Known: recommended, experimental.
```

### `lint` in a monorepo, and getting both artefacts from one run

**Nested bundles.** `lint` scores the root bundle. If the repo holds more
(`plugins/*/skills/`), it now NAMES them rather than leaving them out silently:

```
⚠ 2 nested bundle(s) discovered but NOT scored: plugins/alpha, plugins/beta
```

Score them all in one pass — one exit code over the whole repo, which is what a
CI gate needs — with `--bundles=all`, or `"bundles": "all"` in `.vigilesrc.json`.
Root-only stays the default because descending unconditionally would also score
vendored third-party plugins as if they were yours. Paths in the config and in the
output stay relative to the repo root in every bundle — see
[`bundles`](configuration.md#bundles).

**Both artefacts, one scan.** `--json` replaces stdout; `--json-out=<file>`
writes the JSON to disk and leaves stdout human-readable, so a CI job that wants
the log for a human AND the JSON for a PR comment scans once:

```bash
npx vigiles lint . --json-out=reports/lint.json
```

**Context-creep baseline.** [`context-creep`](rules/context-creep.md) checks
what the harness loads without being asked against the harness's own limits.
Under every limit nothing is recorded. Over a limit, `--update-baseline` records
today's size into `.vigiles/baseline.json`; commit it, and `lint` fails only
when the size grows past it. The flag writes the file only while something is
over a limit, and deletes it once nothing is. `vigiles init` records it for
you on a repository that is over. `lint` without the flag never writes; with a
configured `max` the flag refuses to record above it. A repository that still
has `.vigiles/context-creep.json` gets a finding naming it, and the same flag
migrates it, keeping its recorded numbers.

```bash
npx vigiles lint --update-baseline
```

**One number to quote.** Every run ends with a total that matches `--json`:

```
88 finding(s): 0 error, 88 warning — exit 0
```

The total is counted from the finding lines the run printed: every `✗` line is
an error, every `⚠` line a warning, and nothing else carries those marks. A line
that stands for several findings says so (`⚠ 3 surface(s) with no test`) and
adds that number. A `?` line is a reference the run could not check: it is
neither a pass nor a finding, and the total shows it apart (`2 not checked`).
A `✗` line that is not a finding is **fatal**: a compiled file edited by hand
([integrity](spec-format.md#hash-verification)) or a path argument that does not exist. Fatal
results have no rule and no level, always exit `2`, and the total counts them
apart (`1 fatal`).

Hand-written instruction files have nothing to verify, so they are one `ℹ`
line with a count, and the integrity check lists only files that carry a
vigiles hash.

**The JSON shape.** `--json` (and `--json-out=<file>`) carries the same records
the log prints. Every finding names the rule that produced it, so a consumer
filters `findings` by `rule` rather than reading a field per check; `count` is
how many findings the line stands for. `notes` are the lines `--summary` adds
(a baseline to record or migrate).

```json
{
  "files": ["CLAUDE.md"],
  "findings": [
    {
      "rule": "mark-refs",
      "kind": "error",
      "message": "[mark-refs] line 3: eslint/no-consol does not exist — did you mean eslint/no-console?",
      "count": 1
    },
    {
      "rule": "untested-skill",
      "kind": "warning",
      "message": "[untested-skill] 2 surface(s) with no test or eval",
      "count": 2
    }
  ],
  "fatal": [],
  "totals": {
    "findings": 3,
    "errors": 1,
    "warnings": 2,
    "unchecked": 0,
    "fatal": 0
  },
  "notes": []
}
```

`kind` is `error`, `warning` or `unchecked` (a `?` line: not checked, not a
finding). `totals` is a fold over `findings` and `fatal`.

**Running the harness tier without installing into the project.** A harness
imports `vigiles` by name, and in a repo that already has a `package.json` a root
install pulls the entire dependency tree. `vigiles test` now resolves that import
from the CLI's own installation, so `npx vigiles@<version> test` works with
nothing installed in the project. A locally installed vigiles still wins.

#### `--single` — audit a many-bundle root as one harness

A marketplace root switches to the leaderboard automatically, which means the
full ring report **for that root** has no way to be asked for. `--single` pins
the single-harness reading regardless of what is nested inside:

```bash
npx vigiles audit . --single    # rings for the root itself, not a table of members
```

It names ONE harness, so passing several directories alongside it is refused
(exit 2) rather than auditing the first and dropping the rest.

Note `--out` writes a report only in single-harness mode; in leaderboard mode
there is no per-bundle report to write, and `audit` now says so instead of
ignoring the flag silently.

#### Leaderboard — rank many plugins

Pass **more than one directory** — or a single **marketplace** root (a
`.claude-plugin/marketplace.json`, e.g. `wshobson/agents`' 80+ plugins, which
`audit` expands into its members) — and `audit` switches to a **ranked health
leaderboard**: a deterministic structural-health score (0–100 + A–F) per plugin,
worst issues first. It uses the same penalties as the `audit` grade — for
example a missing hook script −15 (won't run), a skill with no usable description
−10 (can't trigger) — while an agent with no `tools:` contract (it inherits
everything) and an untested surface are advisory: listed, at a cost of 0. Scoring deliberately ignores the loader's
free-text warnings (they include doc-mention false positives), so the ranking
stays defensible. A **command-only** plugin (`commands/*.md`), a **hooks-only** one
(gates and nothing else — script-backed or inline in `plugin.json`) and an
**MCP-only** one (`.mcp.json`) are each a real, valid surface and score on their own
health — only a directory with _no_ surface at all scores 0. Add **`--md`** to
emit the ranking as a **Markdown table** (the publishable form for a README/gist/site;
`--json` gives the full per-plugin breakdown). A worked at-scale run over real public
plugins lives in `bench/leaderboard/` (`run.mjs` + the generated `RESULTS.md`).
(The leaderboard is the multi-dir form and does not run the executing checks or
write an HTML report — those are the single-dir audit.)

**A marketplace whose members are all external** (each `source` is a git/url
object, so nothing is on disk) expands to no members — so `audit` falls back to
auditing **that directory itself**, as a plugin. This matters because a repo can be
both: a `marketplace.json` listing external members can sit beside a `plugin.json`
naming its own directory, with real skills, agents and hooks in it. The marketplace
listing describes _other_ directories, and never suppresses the one you pointed at.
If the directory really has no surface of its own you get the ordinary "nothing to
audit" outcome — **exit 2**, plus a line naming the external members and suggesting
you clone one and scan that.

#### `audit` is a local report, not a CI step

Like Lighthouse, `audit` is something you **run on your machine** to see your
harness's health — not a build gate. **CI uses [`vigiles lint`](#lint-files)**
(deterministic, stable exit codes `0`/`2`); `audit` is the human-facing read +
report. (You _can_ pipe `audit --json` somewhere, but it's not a pass/fail gate.)

#### What `audit` prints — `--format=text|json|md`

`--format=` picks what goes to stdout: `text` (the terminal report, the default),
`json` (the versioned `AuditReport`, for a
script) or `md` (Markdown: the PR-comment section below on one directory, the
leaderboard table on several). `--json` and `--md` are its aliases. Asking for two
at once (`--json --md`, or `--format=json --md`) exits 2 instead of picking one.
The HTML report is a file `audit` writes beside whatever stdout carries, not a
format (`--no-html` skips it).

#### The PR-comment summary — `audit --format=md`

On **one** directory, `--format=md` prints a short Markdown section instead of the
terminal report: the grade and score, the four graded rings (the advisory ones
marked), the three fixes worth the most points (or, with no fix list, the graded
rings' own findings), the rest in a collapsed list, and a closing line saying this
was the headless read. It is what the [GitHub Action](github-action.md#audit-grade-in-prs)
puts in the job summary and the sticky PR comment. Like `--json`, it writes no
report files and never asks, so the consent-gated checks do not run. A repo with
thousands of findings still fits a comment: the collapsed list stops at 20,000
characters and says how many more there are.

`--compare` adds each ring's change against a base: `Safety 90 → 82 ▼`. Bare, it
picks the base the way [`test --changed`](#running-only-what-a-change-reaches---changed)
does — on a GitHub pull request the base the event names (fetched if the checkout
lacks it), locally your default branch; `--compare=<ref>` names one. vigiles copies
that commit out of git, links your checkout's git-ignored files (installed
packages, build output) into the copy so only tracked content differs, and audits
the copy under **its own** `.vigilesrc.json`. When there is no base, the ref is
unknown, or the base has nothing to audit, the section still prints and says why
there is no comparison, rather than showing "no change". `--compare` without
`--format=md` exits 2.

```bash
npx vigiles audit --format=md --compare        # vs your default branch, or the PR base in CI
npx vigiles audit --format=md --compare=v1.2.0 # vs a tag
```

#### When you last ran `audit`

A plain `audit` of your project records when it ran, in `.vigiles/last-audit.json`
(per checkout, kept out of git like the other local files). `lint --summary` — what
the plugin's session-start hook runs — prints one line when that is more than 7
days old, or missing:

```
vigiles: last audit 9 days ago — run npx vigiles audit
vigiles: no local audit yet — run npx vigiles audit
```

Only `--summary` prints it; plain `lint` and CI never do. Machine reads
(`--json`, `--md`) and an audit of another directory do not count as a run, so
the Action's audit never resets the reminder.

#### The executing checks — `audit` asks (interactive only)

A plain `audit` is a deterministic **read**. These checks actually _run_
something, and they share **one** consent. The prompt lists the first four, each
only when it applies:

1. **Live MCP resolution** — **start each declared MCP server** and check every
   `mcp__server__tool` resolves (`tools/list`), catching silent "rename rot". Own-repo
   only — a foreign plugin's servers are never spawned. (Starting a server connects
   to its real backend, which is why it never runs on a plain read.)
2. **Skill firing (trigger-rate)** — how reliably each model-invocable skill's
   description **FIRES** (recall) and stays quiet on unrelated prompts (precision).
   Probes are **auto-generated from each skill's description** (zero setup);
   `--prompts=<file>` supplies a curated set. With two or more skills it also runs
   the selection-collision matrix (does one skill take another's prompts).
3. **Enforcement-gate skills under pressure** — when gate skills are detected,
   each is run in full against attacks to see whether it holds.
4. **Adoptability preview** — see what vigiles would catch **before you adopt it**.
   `audit` uses a model to draft a spec from your instruction file, then
   deterministically verifies every reference it found — linter rules, file paths,
   npm scripts, directories — and reports how many are broken right now. This is a
   **read-only preview**: it never writes anything; `vigiles init` is what adopts
   the spec. It runs on any harness whose adapter can drive a model.
5. **Your ESLint config, for the rule map** — when an experimental rule is on
   (`--preset=experimental`, say), the rule map loads your ESLint config to see
   which rules are enabled. Loading a config executes it, so it waits for the same
   consent; it has no line of its own in the prompt.

The safety battery (do your hooks actually block?) is **not** one of them: it is
a [testing-API](harness-testing.md) capability you run explicitly.

```
Adoptability — what vigiles would lock in
  vigiles drafted a spec from CLAUDE.md: 23 verifiable reference(s) found
   3 broken right now:
     ✗ eslint rule "import/no-cycle" is referenced but not enabled
     ✗ `npm run typecheck` referenced — no such script in package.json
  → run `vigiles init` to adopt the spec and catch these at edit time.
```

**How the consent works** — `audit` is a read by default; the executing checks need
a human to consent (there's **no execution flag** — see below):

- **At a terminal (TTY)** → `audit` **asks once** ("Run the executing checks against
  your harness?" — listing what will run and what each model check costs) and
  **remembers** the answer in `.vigilesrc.json` (`audit.measure`).
- **Headless** (`--json` / CI / non-interactive / an agent) → stays a read + a
  one-line nudge; never hangs, never silently executes.
- **No execution flag.** `audit` is a local report — it runs the executing checks
  only when a human can consent. For automation, test the harness through the
  [vigiles testing API](harness-testing.md) (`defineEval({ measureTriggerRate })` run by `vigiles eval`, `guardrail-check` on `vigiles`)
  - skills — the layered tiers that exist for exactly that. The deterministic read is
    identical on every OS; there's deliberately no `--measure`/`--fast`.

```bash
npx vigiles audit ./some-plugin                                # read; asks to run the checks at a TTY
npx vigiles audit ./some-plugin --prompts=./probes.json       # curated trigger set (used when you say yes)
```

The trigger tier needs the harness CLI + model auth; it **degrades honestly**
("unavailable") when absent, runs on your own Claude Pro/Max subscription (or
`ANTHROPIC_API_KEY`). `--harness=codex` routes the trigger probe through the native
Codex driver. See
[`docs/harness-testing.md`](harness-testing.md).

#### Capability diff — `audit <after> --capability-diff=<before>`

**Did this change widen the agent's blast radius?** Computes each version's
whole-harness **capability lattice** from its scanned agents — the union of every
agent's reachable tools (read-only / side-effecting / unknown-MCP) plus the loosest
purity floor — and diffs them. A change **WIDENS** the surface iff it adds a
side-effecting or unknown/MCP tool, or loosens the purity floor; new read-only tools
and removals are reported but are **not** a widening. Deterministic, no model.
Both versions are read the way the harness loads them, so
[`exclude`](configuration.md#exclude) does not apply here: an exclude added in the
same pull request cannot hide a gained tool.

`<before>` is any prior version — e.g. a git worktree of the PR's base. Intended as a
**PR comment**, so it's **informational by default** (exit 0); pass `--fail-on-widen`
to make a widening a non-zero exit (the opt-in CI gate — don't cry wolf, since
widening is often intended).

```bash
npx vigiles audit ./head --capability-diff=./base                  # report (exit 0)
npx vigiles audit ./head --capability-diff=./base --fail-on-widen  # exit 1 if widened
npx vigiles audit ./head --capability-diff=./base --json           # structured diff
```

This is the **capability-diff** check: the capability surface is the typed
effect lattice `generate-harness` already computes; the diff reads it.

### `generate harness [dir] [out]`

Emit **one typed registry** — `harness.gen.ts` — over every `*.spec.ts` under
`dir`, so a single `tsc --noEmit` cross-checks the **whole harness as one
program** (think TanStack Router's `routeTree.gen.ts` or the Prisma client). It's
the third generated artifact beside `generate types` (`.d.ts`) and
`generate schema` (JSON Schema).

> **You rarely run this by hand.** Like all three `generate-*` artifacts, it's
> dev-toolchain output (read by `tsc`/your editor, never by the agent). Once the
> file exists, **`compile` keeps it fresh** — this verb is the explicit/CI
> escape-hatch (e.g. `--check`). `generate-types`/`generate-schema` similarly run
> off a guard on linter-config changes, not by hand.

It ships four cross-spec checks:

- **Dangling `delegate` → a `tsc` error at edit time.** Every `railway()`
  delegate target (`steps`, `recover.step`, `onError`) is checked against the
  literal union of every agent name. A `delegate("ghost")` whose target has no
  spec makes the generated assertion a `tsc` error naming the missing target
  (`__dangling_delegate: "ghost"` from its railway) — no vigiles run, in your
  editor.
- **Duplicate agent names → a non-zero exit.** Two specs declaring the same
  `name` make `generate-harness` exit `2` naming the collision. This is an O(N)
  check in the generator, **not** a type — a set-uniqueness type is the TS2589
  wall (see the research).
- **Cross-file typed composition → a `tsc` error at edit time.** When a
  `railway()` success-track step declares what it `needs()`, the gen file asserts
  the **previous** step's agent `result().ok` SUPPLIES it — **across files**. A
  step that needs `diff: "string[]"` whose producer emits `diff: "string"` (or
  doesn't emit `diff` at all) is a `tsc` error naming the field
  (`__handoff_error: { __mismatch: "diff", expected: "string[]", got: "string" }`
  / `__missing: "diff"`). This is the repo-scale generalization of the per-file
  `pipe`/`Supplies` composition — one shallow per-pair assertion (O(N), no
  recursion). Scoped to the **linear success track**; `recover`/`onError` edges
  (which consume an `err`, not the prior `ok`) are a noted follow-up. A railway
  whose `delegate()`s declare **no** `needs` generates exactly as before — the
  check is purely additive and opt-in per edge.
- **The whole-harness capability lattice.** A computed `harnessCapabilities`
  export — the union of every agent's effect surface (read-only / side-effecting
  / unknown tools + the loosest purity) — the substrate a future repo-scale
  capability-diff reads.

```bash
npx vigiles generate harness ./agents               # → ./agents/harness.gen.ts
npx vigiles generate harness ./agents out.gen.ts    # custom out path
npx vigiles generate harness ./agents --check        # CI: assert the gen file is up to date (exit 1 if stale)
npx vigiles generate harness ./agents --harness=codex
```

**tsconfig need:** the gen file imports sibling `*.spec.ts` directly, so the
tsconfig that type-checks it needs `"allowImportingTsExtensions": true` (under
`Node16`/`NodeNext` resolution). Commit `harness.gen.ts` like a lockfile and add
a `--check` step to CI so a stale registry is caught, then let `tsc --noEmit`
enforce the cross-checks. Wire regeneration to a spec guard (the same mechanism
as `recompile-on-spec-change`):

```ts
guard({ watch: "*.spec.ts", run: "npx vigiles generate harness" });
```

Declare a handoff with the optional 3rd argument of `delegate()` — the same
`experimental_needs(...)` builder a typed `experimental_pipeStep` uses:

```ts
import { experimental_agent } from "vigiles/spec";
const { railway, delegate, needs: experimental_needs } = experimental_agent;
railway({
  name: "ship-pr",
  steps: [
    delegate("planner"),
    delegate(
      "implementer",
      undefined,
      experimental_needs({ steps: "string[]" }),
    ), // planner.ok must supply `steps`
    delegate("reviewer", undefined, experimental_needs({ summary: "string" })), // implementer.ok must supply `summary`
  ],
});
```

See [`docs/railway-subagents.md`](railway-subagents.md) for the typed-composition
guide.

## How the commands relate

The map of vigiles's commands: what each one is for, and how they fit together. If you've ever wondered _"why does measuring my skills use `init`, not `audit`?"_, this is the section.

### The one-line model

> **`audit` = check now · `lint` = gate in CI · `test` / `eval` = prove it
> repeatably · `init` = the bridge that sets the rest up.**

| Command     | What it is                                                                                       | Needs a model?                                                                                                                                              | When you run it               |
| ----------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| **`audit`** | Read & grade your harness, zero-config. "Where am I?" A local report, like Lighthouse.           | No for the report; the [executing checks](audit.md#the-executing-checks-ask-first) (live MCP, skill firing, and more) run **only with your interactive OK** | Anytime — it's the front door |
| **`lint`**  | The **CI gate** — overlaps `audit`, adds marks and linter rules; an `error` **fails the build**. | No                                                                                                                                                          | Every push (CI)               |
| **`test`**  | Run your real hooks/skills against a **scripted stand-in** model — does the harness behave?      | No                                                                                                                                                          | Every commit                  |
| **`eval`**  | Drive a **real model** — does a skill actually fire / help? `measureTriggerRate` lives here.     | Yes — on **your** subscription                                                                                                                              | On demand / release gate      |
| **`init`**  | **Graduate**: scaffold specs, install the plugin (skills + hooks), wire CI.                      | No                                                                                                                                                          | Once, to set up               |

`audit` and `lint` overlap: see [Lint vs audit](#lint-vs-audit--gate-vs-report). `test` and `eval` are the two testing tiers (cheap deterministic → real-model).

### Why measuring "do my skills fire?" uses `init`, not `audit`

This is the one that trips people up. Both `audit` and `eval` can answer _"do my
skills actually fire?"_ — but at different commitment levels, and with a hard rule
about **who's allowed to spend model quota**:

- **You, at a terminal:** `npx vigiles audit` will **offer** to measure it right
  there (it spends model quota, so it asks once and remembers your answer). No
  `init` needed — just say yes.
- **An agent** (pasting a prompt into Claude Code), **CI, or `--json`:** `audit`
  deliberately **stays a read-only report** — it never spends quota without a human
  to consent, so it won't run the measurement. To measure it from an agent, you use
  the explicit test tier — `measureTriggerRate`, which the **`test-harness` skill**
  wraps. That skill is installed by **`init`**.

So a prompt that says _"run `npx vigiles init`, then use the test-harness skill to
measure trigger-rate"_ isn't confused — it's the **agent-runnable** path, because an
agent can't trigger `audit`'s interactive measurement. `init` there is just the
**setup step** (install the skill), not the measurement.

The same recall/precision numbers, two ways in:

- **`audit` (interactive):** one-shot curiosity check — _"what's my score, including
  whether skills fire?"_
- **`eval` / `test-harness` (repeatable):** author it once, re-run it, gate CI — the
  version an agent or a pipeline can drive. `init` installs it.

### Lint vs audit — gate vs report

`lint` and `audit` look like they overlap, but they're **different verbs with
different contracts** — the classic gate-vs-report split (think `eslint .` /
`tsc --noEmit` vs `npm audit` / `terraform plan`):

- **`lint` is the gate.** It runs on **your** repo with **your** config, verifies
  references (file paths, scripts, and linter rules across **11 linters** — does
  the rule exist _and_ is it enabled?), checks integrity/hash, coverage
  thresholds, orphan docs, duplicate rules — plus most of the harness checks
  `audit` grades — and exits with **config-driven severities → stable CI codes
  (`0` clean, `2` an `error` finding)**. It blocks bad commits.
- **`audit` is the report** (Lighthouse-style, local — not a CI step). Zero config,
  harness-aware, works on **any** plugin (including third-party ones with no spec).
  It scores the six category rings, ranks a whole marketplace
  (leaderboard), and writes the HTML report — all a safe read. Two **executing**
  checks (live MCP resolution + "do skills fire?") run only on the interactive
  consent (`audit-side-effect-free`); for automation, run those — and the safety
  battery — through the `vigiles` testing API.

The two **overlap; they are not the same set**. Where they check the same thing
they **share one detector**, so they never disagree: hook events and matchers,
hooks that cannot block, files a compiled hook needs, subagent tool contracts and
frontmatter, MCP config, `@` imports, near-identical skill descriptions, the
lethal trifecta, untested surfaces. `lint` reports each as a finding at its
configured severity; `audit` turns the same findings into ring penalties. The
rest is intentional asymmetry: marked references, spec references and
linter-rule checks need inputs only the gate reads (your marks, your linter
configs, your compiled output), so they are `lint`-only; a skill naming a missing
sibling skill is scored by `audit` only; and the **model-gated trigger column
must never become a `lint` rule** (lint stays free + deterministic +
every-commit).

**What each does:**

| Check                                                             |  `lint`  |    `audit`    | `audit` (interactive) |
| ----------------------------------------------------------------- | :------: | :-----------: | :-------------------: |
| Linter-rule cross-ref (11 linters, exists **+ enabled**)          |    ✓     |       –       |           –           |
| Marked file/script/symbol/MCP refs · spec refs                    |    ✓     |       –       |           –           |
| Integrity/hash · duplicate-NCD · coverage · orphan docs           |    ✓     |       –       |           –           |
| Context-size limits                                               |  ✓ gate  |     shown     |           –           |
| Untested surface                                                  |    ✓     | advisory ring |           –           |
| `@` imports · hook events/matchers/blocking · compiled hook files |    ✓     |    ✓ ring     |           –           |
| Subagent tool contract · frontmatter · MCP config                 |    ✓     |    ✓ ring     |           –           |
| Near-identical skill descriptions · lethal trifecta               |    ✓     |    ✓ ring     |           –           |
| A skill naming a missing sibling skill                            |    –     |    ✓ ring     |           –           |
| Category rings + summed health score                              |    –     |       ✓       |           –           |
| HTML report                                                       |    –     |   ✓ default   |       ✓ default       |
| Leaderboard (rank a marketplace)                                  |    –     |       ✓       |           –           |
| MCP tool exists on **live** server                                |    –     |       –       |      ✓ own-repo¹      |
| Trigger recall/precision (does a skill fire?)                     |    –     |       –       |          ✓²           |
| Adoptability preview (broken refs in your instruction file)       |    –     |       –       |          ✓⁴           |
| Safety battery (does a hook block?) — `vigiles`                   |    –     |       –       |          –⁵           |
| Config severities + CI exit codes                                 |    ✓     |   read-only   |       read-only       |
| **Cost tier**                                                     | free/det |   free/det    |     **model/sub**     |

The executing checks ([the list](#the-executing-checks--audit-asks-interactive-only))
share **one consent**: a plain `audit` is a read; at a TTY it **asks once**
(remembered in `.vigilesrc.json`). There is no execution flag — for automation use
the `vigiles` testing API, not the report verb.

¹ Live MCP **starts your servers** (connects to real backends), so it's **own-repo
only**; a foreign plugin's servers are never spawned.
² The trigger tier needs model auth; it **degrades honestly** ("unavailable") when
absent and runs on your subscription (or a metered key).
⁴ The adoptability preview uses a model to draft a spec from your instruction file and
then verifies every reference deterministically. It runs on any harness whose
adapter can drive a model, never writes anything to the repo, and the prompt says
what it costs (your subscription, or a metered key).
⁵ The safety battery (run your hooks against the disaster catalog) is **not** an
`audit` check. The confinement it needs now exists on macOS and Linux
([sandboxing](safety.md#host-confinement-in-depth-whats-isolated-whats-recorded)); making the battery an `audit` check is a separate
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
`AGENTS.md`, spec-managed vs hand-written) but no plugin surface; reference
_verification_ of that file is `lint`'s job (and needs marks — inline,
frontmatter, or a spec; plain prose isn't auto-parsed).

The executing checks are **state-safe by consent**: a plain `audit` runs none of
them (a deterministic read), so it's safe on any repo, even one wired to prod. On
opt-in, live MCP starts servers own-repo only, and the trigger-rate stubs skill
bodies so no procedure runs — except the enforcement-gate check, which runs each
gate skill in full, and the prompt says so. (The safety battery — which executes arbitrary hooks
— is not here; it's a `vigiles` testing capability you invoke explicitly.)

Use `audit` to see where you are; wire `lint` into CI to keep it from regressing. Which `lint` findings are errors, with and without `init`: [the list](#which-lint-findings-fail-the-build).

## GitHub Action

Run vigiles in CI via a composite action over the published `npx vigiles` CLI.
The full reference — quick start, every input, the three output channels (incl.
the sticky PR comment), and the Action-tag-vs-CLI-version model — is in its own
doc: **[github-action.md](github-action.md)**.

```yaml
- uses: zernie/vigiles@v1 # runs `lint` by default; see github-action.md
```

## Claude Code plugin

Without the plugin, you're responsible for manually running `compile` and
`generate-types`. With it, the agent works with fresh instruction files
automatically, and the consumer skills (`strengthen`, `adopt-spec`,
`test-harness`, `edit-spec`) are available (edit-spec now covers adding a rule).

The plugin installs through the **Claude Code plugin marketplace** — globally
into `~/.claude/plugins/`, **not** vendored into your repo. In a Claude Code
session:

```
/plugin marketplace add zernie/vigiles
/plugin install vigiles@vigiles
```

`vigiles init` does **not** install this plugin: it links the same skills into
`.claude/skills/` and writes the hook rows into `.claude/settings.json`, inside
the repository ([install](install.md#claude-code)). Use one or the other — with
both, every hook runs twice, and `init` prints the command that removes the
plugin when it finds it installed.

The plugin provides hooks:

- **PreToolUse** (Edit/Write) — blocks direct edits to compiled `.md` files and redirects the agent to the `.spec.ts` source
- **PostToolUse** (Edit/Write) — auto-runs `generate-types` on linter config changes, `compile` on `.spec.ts` changes; nudges marking unmarked references
- **SessionStart** — surfaces the project's vigiles state (`lint --summary`), including a one-line reminder when the last local `audit` is more than 7 days old or there has been none ([details](#when-you-last-ran-audit))

> Internal vigiles-development skills (`generate-logo`, `pr-to-lint-rule`,
> `enforce-rules-format`, `audit-feedback-loop`, `audience-check`, `code-quality`)
> live under `.claude/skills/` — this repo's own harness, auto-loaded when a
> contributor works in-repo. They are **not** shipped to consumers (`.claude/` is
> not published).

### Codex

`vigiles init --harness=codex` (or auto-detection on an `AGENTS.md` repo) sets
Codex up inside the repository:

- **the skills:** one relative symlink per skill, `.agents/skills/<name>` →
  `node_modules/vigiles/skills/<name>`. Commit them; a skill of yours with the
  same name is never replaced.
- **the hook:** one `post-edit` row in `.codex/config.toml`, run after
  `apply_patch`, merged next to your own hooks. Comments in an existing
  `.codex/config.toml` are not preserved.

Codex reads `AGENTS.md` directly, so no plugin is needed for instructions. The
rows and links are listed in full in [install](install.md#codex).

## Validation rules

`vigiles lint` runs a set of deterministic validation rules over your instruction
files, skills, subagents, and hooks (configured in `.vigilesrc.json`). The full
matrix — every rule, its default severity, what it checks, and a link to its
reference doc — lives with the linting guide:

**[→ The validation rules, the full matrix](verifying-instruction-files.md#the-validation-rules--the-full-matrix)**

Quick severity config:

```json
{
  "rules": {
    "require-instructions-spec": "error",
    "mark-refs": "warn",
    "coverage": ["warn", { "scripts": 50, "linterRules": 5 }]
  }
}
```

Disable per-file with `<!-- vigiles-disable require-instructions-spec -->` at the top of the markdown, or per folder with [`overrides`](configuration.md#overrides).
