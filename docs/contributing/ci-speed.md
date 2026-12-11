# CI speed

How long a push waits for its verdict, what that time is made of, and the levers that cut it. The goal is the [`test-time-goal`](rules.md#test-time-goal) rule, and this page holds its numbers.

**Keep it current.** A change to `.github/workflows/**`, `eslint.config.mjs`, `vitest.config.ts` or a test's cost (a new spawn of the CLI or a hook, a confined run, a real binary) updates the numbers below in the same pull request, measured, with the date.

## The goal

Every required check of a push finishes in **5 minutes** wall-clock, ideally. It is a goal: below the job ceiling, nothing fails on it. A pull request that moves a job's time says so, with the measured before and after.

Every job also has a hard ceiling, `timeout-minutes: 8`, which kills a run gone slow instead of waiting for it. The target ceiling is 5, once every job finishes in about 3.5 minutes ([#1137](https://github.com/zernie/testbud/issues/1137)).

## Where the time goes

Measured 2026-12-09 on one pull request head (d3511be, #1128), one run per job:

| job                               | workflow       |     wall-clock | against the goal |
| --------------------------------- | -------------- | -------------: | ---------------- |
| `macos-container`                 | `platform.yml` |       18.9 min | over the ceiling |
| `macos-unit`                      | `platform.yml` |       17.5 min | over the ceiling |
| `test`                            | `ci.yml`       |       13.5 min | over the ceiling |
| `check`                           | `ci.yml`       |        6.5 min | over the ideal   |
| `sandbox-scenarios` (×2)          | `platform.yml` |        3.1 min | within           |
| `e2e`, `harness`, `macos-harness` | both           | 2.4 to 2.9 min | within           |

```
macos-container  ███████████████████  18.9
macos-unit       █████████████████▌   17.5
test (linux)     █████████████▌       13.5
check            ██████▌               6.5
goal ceiling     ██████████           10
```

`macos-unit` ran vitest for 900 s over 9,222 tests. `test` was 8 min 49 s on 2026-11-17. The umbrella issue is [#438](https://github.com/zernie/testbud/issues/438).

On 2026-12-10 the `e2e` job set `TESTBUD_EGRESS_E2E_STRICT=1` ([#904](https://github.com/zernie/testbud/issues/904)): the two egress allowlist tests in `src/run-hook.e2e.test.ts`, skipped on every run before, now run or fail. Locally, outside a container, they took 2.5 s together (vitest's `tests` time, one run), so the job stays within the goal.

Added after that run, not yet measured in CI: `src/quickstart.e2e.test.ts`, the README Quick start walked on the packed tarball. Locally (Linux container, 2026-12-10) the file took 58 to 72 s wall-clock: one `npm pack`, one `npm install` of the fixture, then six walks at once, each with its own npx install. It adds that to the `e2e` job, and it is the whole test step of the new `macos-quickstart` job (`platform.yml`), estimated at ~4.5 min with `npm ci` and the build.

Added on 2026-12-11 for [#743](https://github.com/zernie/testbud/issues/743), measured locally (Linux container, vitest's per-test time, one run): the eight fake-agent tests in `src/harness-test.test.ts` (four per harness, each spawning a `/bin/sh` script as the agent) took 1.6 s together, 1.35 s of it the two runs the 500 ms timeout kills. That file stays under its 70 s ceiling in `test/file-budget.json`. The new `src/host/child-run.io.test.ts` took 3.8 s (3.1 s is the two late-close races, where a grandchild holds stdout for 1.5 s), and `src/run-script.spawn-errors.test.ts` 0.15 s. `vitest.config.ts` gained two files on the 100% coverage list, which adds no run time.

## The per-file budget

The `test` job prints every test file that ran longer than the budget in [`test/file-budget.json`](../../test/file-budget.json), as a warning annotation on that file. `scripts/test-file-budget.ts` reads vitest's JSON report. The workflow only passes it the report path.

- **Threshold: 30 s per file**, measured in the full, contended coverage run. With one file per worker at a time, a file over 30 s is a long pole in its worker's lane: 13 files were over it in a full local run on 2026-12-10, and they held a third of the suite's file-seconds.
- **Exceptions** are the files over the threshold when the budget was set. Each names its issue and a ceiling (1.5× its measured time), so an excepted file cannot grow unseen either.
- **The list only shrinks.** An exception whose file now meets the threshold, or that the report no longer lists, is printed as stale: remove it in the pull request that made the file fast. Add an exception only for a file whose cost is the subject of an open issue.
- **It warns and never fails on a duration**, because a file's seconds move with the runner's load and the rule is a goal. It exits 1 only when it cannot read the report or the budget.

## Levers and known issues

### Tests

| lever                                                                                                                                                                                                                                                                                                                                                                               | measured or estimated saving                                                                                                                                                                          | issue                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Run lint, audit and compile in process.** `runCliInProcess` (`src/host/cli-in-process.io.ts`) skips the Node start. Keep one real spawn per verb per file family, to prove argv, the exit code and the output. A case that asserts a warning, or the absence of output, stays a spawn: warn-once flags and the spec host outlive one in-process run.                              | `lint` 684 ms spawned vs 229 ms in process; `audit` 399 ms vs 7 ms (idle, one call). A cold first in-process `lint` in a fresh worker costs ~7 s, so a file with one or two lint calls gains nothing. | [#438](https://github.com/zernie/testbud/issues/438) |
| **Run our own hooks unconfined where the decision is the subject.** `runHook(..., { sandbox: { dangerouslyUnsandboxed: "<why>" } })`, or `unconfinedBattery` for a battery. Keep one confined deny per file (it runs the canary second run) and keep confinement wherever the sandbox, the safety battery, or written files are the subject: `filesWritten` reads empty unconfined. | ~1.1 s confined vs 0.15 s unconfined per call. `src/hook.test.ts` 40.5 s → 20.3 s                                                                                                                     | [#438](https://github.com/zernie/testbud/issues/438) |
| **Compile once per file, copy per test.** A compiled pair's bytes do not depend on the repo they land in.                                                                                                                                                                                                                                                                           | part of `src/lint-contract.test.ts` 39.1 s → 28.0 s                                                                                                                                                   | [#438](https://github.com/zernie/testbud/issues/438) |
| **The e2e floor.** `src/init-install.e2e.test.ts` installs the packed tarball with npm: ~151 s, in the `e2e` job, outside the coverage run.                                                                                                                                                                                                                                         | a cache of the install, not yet built                                                                                                                                                                 | [#440](https://github.com/zernie/testbud/issues/440) |

Before and after the first round of these levers, on the files it changed (idle, one file at a time, 2026-12-10): 17 files went from 371.2 s to 239.8 s in all (−35%). The largest:

| file                                                  | before |  after |
| ----------------------------------------------------- | -----: | -----: |
| `src/hook.test.ts`                                    | 40.5 s | 20.3 s |
| `src/adapters/claude-code/always-loaded-lint.test.ts` | 39.8 s | 20.1 s |
| `src/adapters/codex/config-comments.test.ts`          | 16.6 s |  3.6 s |
| `src/hook-runtime-graph.test.ts`                      | 26.4 s | 12.7 s |
| `src/hook-lazy-providers.test.ts`                     | 21.4 s | 11.3 s |
| `src/guardrail-check.test.ts`                         | 41.7 s | 32.5 s |
| `src/lint-contract.test.ts`                           | 39.1 s | 28.0 s |

What remains slow in `src/guardrail-check.test.ts` is `disasters()` spelling generation and the Python guard spawns, not confinement.

### ESLint (`check` job)

Measured 2026-12-10 on 4 cores, `src/` and `packages/report-view/src`: **254.8 s before, 214 s after** turning the rules below off, one process. **132.7 s** with `--concurrency=auto` and the immutability cache off (below), the setting `npm run lint` uses.

- **sonarjs is most of the rule time.** With `TIMING=all` its rules took 99.5 s of the 152.2 s of rule time reported, about 48% of the whole run. The costliest were `sonarjs/deprecation` 11.2%, `no-redundant-assignments` 8.7%, `aws-restricted-ip-admin-access` 7.9% and `no-dead-store` 7.2%.
- **Off for cost ([#1133](https://github.com/zernie/testbud/issues/1133)):** `sonarjs/deprecation`, every `sonarjs/aws-*` rule and `sonarjs/sql-queries`. With every suppression lifted, `sonarjs/deprecation` reported 23 lines and `@typescript-eslint/no-deprecated` reported the same use sites. The one line only sonarjs reported was the `import` of a deprecated function whose two calls both rules reported. The repo has no AWS infrastructure code and no SQL. `sonarjs/no-dead-store` stays on: a planted dead store still fails `npm run lint`.
- **The immutability cache is off, so verdicts do not depend on file order ([#1143](https://github.com/zernie/testbud/issues/1143)).** `is-immutable-type` caches a type's immutability per process, keyed by the type alone, and `functional/prefer-immutable-types` then reuses a value computed for another call. With the cache on, a file's findings depended on which files the same process linted first. A single-process run missed 6 real findings that the file linted alone reports, and a `--concurrency=auto` run disagreed with it. `eslint.config.mjs` sets `NODE_ENV=test`, the plugin's only switch for its cache. With it, a single-process run (234.9 s) and a `--concurrency=auto` run (151.9 s, 132.7 s with the switch in the config) report the same 9,335 findings, compared finding by finding. A full program per worker (`parserOptions.project`) was tried first and did not remove the difference: the cache, not the program, was the cause. A changed-files local lint (#1140) still has to be compared against a full run the same way before it can replace one.
- **The ESLint 10.16 and typescript-eslint 8.75 bump is not a speed lever.** Measured 2026-12-10 with the settings above, 130.3 s against 132.7 s, and it changes about 100 verdicts (new `@typescript-eslint/no-deprecated` and `no-unnecessary-type-assertion` findings, `max-lines-per-function` reported at another column). It ships on its own, with its findings triaged.
- **`--cache` is unsafe here.** The cache is keyed on one file's content, while typed rules read types from other files: a change in an imported file leaves a stale verdict. No saving until ESLint keys the cache on the type graph.

### GitHub Actions

| lever                                                                                                                                                                                                                                                                 | measured or estimated saving                                   | issue                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| **Shard `test`** (done, [#1132](https://github.com/zernie/testbud/issues/1132)): four `test-shard` jobs and a merge job named `test`. See [Sharding the test job](#sharding-the-test-job).                                                                            | wall-clock only; billed minutes go up                          | [#439](https://github.com/zernie/testbud/issues/439) |
| **macOS container boot.** `macos-container` starts Colima on an Intel runner: ~9.4 min of its 18.9 min before a test runs.                                                                                                                                            | up to ~9 min of the critical path                              | [#438](https://github.com/zernie/testbud/issues/438) |
| **`npm ci` in every job** (done, [#1133](https://github.com/zernie/testbud/issues/1133)): `.github/actions/node-deps` restores `node_modules` from a cache keyed on the OS, CPU architecture, Node version and `package-lock.json`, and runs `npm ci` only on a miss. | `npm ci` took 63 s in `check`; a restore is ~141 MB compressed | [#440](https://github.com/zernie/testbud/issues/440) |
| **`platform.yml` triggers.** It runs when a pull request is opened or marked ready, on dispatch, and nightly, not on every push. Which of its jobs run on each event decides what a push waits for.                                                                   | not measured                                                   | [#438](https://github.com/zernie/testbud/issues/438) |
| **Fewer jobs.** Each job repeats checkout, `npm ci` and build. Merging small jobs removes the repeats.                                                                                                                                                                | one setup per merged job                                       | [#902](https://github.com/zernie/testbud/issues/902) |

### Other

| lever                                                                                                                                       | measured or estimated saving | issue                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------- |
| **vitest import time.** Each test file imports its module graph fresh in its worker. A file that imports the CLI barrel pays for all of it. | not measured per file        | [#634](https://github.com/zernie/testbud/issues/634) |

## Sharding the test job

`ci.yml` runs the vitest suite in four `test-shard` jobs and merges them in one job named `test`, the required check ([#1132](https://github.com/zernie/testbud/issues/1132)). It cuts the wait, not the bill: every shard repeats the ~100 s toolchain setup, so a run bills more minutes than one unsharded job did (an estimated ~14 → 20 to 24 per run). This repo is public, so the minutes are free.

**Why the gate moved to the merge job.** A shard loads only the files its own tests import, so its coverage is partial by construction. A shard runs with coverage collected and the thresholds set to 0, and writes a blob report; `test` downloads the four blobs and runs `vitest --merge-reports --coverage`, where the thresholds in `vitest.config.ts` apply once, to the union. A gate relaxed inside a shard and still printing green would be the failure this repo exists to catch.

**Why it stays honest.** Each was run locally:

- **Faithful** (2026-08-12, three shards): the merged report and an unsharded run had the same 3,509 coverage hit-bits (statements, branches per path, functions), compared one by one, with 0 mismatches. Compare hit bits, not counts: each side sums over a different set of tests.
- **Still bites** (2026-08-12): with `src/share-link.test.ts` removed, every shard exits 0 and the merged report shows `share-link.ts` at 0% and fails. Each shard records the whole include list and zero-fills what it never loaded. Again on 2026-12-10 with two shards: an uncovered function planted in `src/share-link.ts` fails the merged lines, functions and statements thresholds.
- **Fails closed** (2026-12-10): merging one blob of two reports 85.91% of the same 3,734 statements and fails, so a lost or empty artifact turns the gate red rather than shrinking it.

**Details that matter.** `.vitest-reports` is a dotdir, so the upload needs `include-hidden-files: true` or the artifact is silently empty. The merge needs no build: the v8 remap reads the TypeScript sources. `--coverage.reporter=none` on a shard drops only the partial table, not the blob. `test` runs whenever the shards ran (`!cancelled()`) and fails when any shard did not succeed, so a red shard never leaves the required check `skipped`, which a ruleset reads as a pass. vitest shards by a hash of the file path, not by duration, so the slowest shard carries more than a quarter of the time.
