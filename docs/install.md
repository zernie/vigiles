# Installing testbud

One command, run in your repository:

```bash
npx testbud init
```

Everything it writes lives **in your repository**, and you commit it. Nothing goes into your home directory, and nothing is installed per machine: a teammate, a fresh container or a CI job gets the skills and the hooks as soon as `npm install` (or your package manager's install) has run.

Want to see it first? `npx testbud init --dry-run` prints every file it would create or change and writes nothing.

A repository set up with vigiles, testbud's former name, runs `npx testbud migrate` instead: [what it changes](cli.md#migrate-moving-a-repo-from-vigiles-to-testbud).

## What `init` writes

For every repository:

- **the dependency:** `testbud` in `devDependencies`, added with your own package manager, because the spec and the test import it (`--ci-only` writes neither, so it leaves `package.json` and the lockfile alone);
- **CI:** `.github/workflows/testbud.yml`, the `lint` gate on every pull request;
- **the spec and a test:** a typed `.spec.ts` beside your instruction file, its generated types, and [a starter harness test](#the-starter-test).

Then, for each harness it detects (or you name with `--harness`):

### Claude Code

| What       | Where                                                                               |
| ---------- | ----------------------------------------------------------------------------------- |
| the skills | `.claude/skills/<name>`, a relative symlink to `node_modules/testbud/skills/<name>` |
| the hooks  | three hook rows in `.claude/settings.json`                                          |

| Row             | When                         | What it does                                                                                          |
| --------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| `pre-edit`      | the agent edits a file       | refuses an edit to a compiled instruction file and points at its `.spec.ts`                           |
| `post-edit`     | after an edit                | recompiles a changed spec, regenerates types, nudges on untagged rule mentions and stale test results |
| `session-start` | a session starts or compacts | checks the compiled files. Says so if testbud is not installed                                        |

<details>
<summary>The rows as written in <code>.claude/settings.json</code></summary>

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/node_modules/testbud/dist/hook-entry.js claude-code pre-edit || true"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/node_modules/testbud/dist/hook-entry.js claude-code post-edit || true"
          }
        ]
      }
    ],
    "SessionStart": [
      {
        "matcher": "startup|compact",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/node_modules/testbud/dist/hook-entry.js claude-code session-start || echo '…'"
          }
        ]
      }
    ]
  }
}
```

</details>

### Codex

| What       | Where                                                                               |
| ---------- | ----------------------------------------------------------------------------------- |
| the skills | `.agents/skills/<name>`, a relative symlink to `node_modules/testbud/skills/<name>` |
| the hooks  | one `post-edit` row in `.codex/config.toml`, run after `apply_patch`                |

Codex gets no `pre-edit` row: it edits through `apply_patch`, so there is no edit to refuse beforehand. Its row finds the package from the git root (`"$(git rev-parse --show-toplevel)"`), since Codex has no project-directory variable.

### The skill links

npm puts testbud's skills at
`node_modules/testbud/skills/`, a directory Claude Code never scans. So `init`
links each one into `.claude/skills/`, a relative link,
`.claude/skills/test-harness -> ../../node_modules/testbud/skills/test-harness`,
the layout Claude Code [documents for a symlinked skill folder](https://code.claude.com/docs/en/skills)
("Claude Code reads `SKILL.md` from the target"). Commit the links: a fresh clone
or container has them as soon as `npm install` has run, with no plugin and no
prompt. A session that started before the install may need `/reload-skills` or a
restart.

- **Idempotent.** Re-running `init` keeps every link and adds only missing ones
  ([a re-run is minimal](#re-running-init-on-a-repo-that-already-uses-testbud))
  (for example a skill a newer testbud ships). A link an earlier `init` made
  that now points elsewhere (the shape `node_modules/testbud/skills/<same name>`)
  is rewritten to where the package is now.
- **Workspaces.** In a workspace member, `init` links to wherever the install
  actually put testbud (the member's `node_modules` or the hoisted root). Before
  the install that place is not known yet, so `init` makes no links and says:
  run `npm install`, then `npx testbud init`.
- **Your skills win.** An existing `.claude/skills/<name>` that is not testbud's
  link (your own directory, a file, a link elsewhere) is never replaced. `init`
  names the skill you did not get.
- **Not graded as yours.** A skill linked in from `node_modules` is a
  dependency's, so `lint` never reports it as an untested surface, and the
  Safety ring leaves it to its package (named on one line, never dropped). A
  fresh `init` does not lower your grade.
- **Windows:** creating a symlink needs Developer Mode (or an elevated shell), and
  checking one out needs `git config core.symlinks true`. `init` says which link
  it could not create.

`testbud audit` says out loud when the skills do not reach the agent: links that
dangle (`npm install`), no links at all, or a skill an upgrade added that is not
linked yet,
each with the command that fixes it.

### The starter test

`init` writes a starter harness test, `testbud.harness.ts`. A `.ts` harness gets type errors as you edit
it: a misspelled option or a wrong argument is red in your editor, not a failure
after the run. `init` writes `testbud.harness.ts` whenever this machine can run
it (`tsx` is installed, or Node ≥ 22.6 strips the types itself), and
`testbud.harness.mjs` only where nothing can (an older Node 22 with no `tsx`) and says
so. A package whose `package.json` says `"type": "commonjs"` gets
`testbud.harness.mts` instead: Node reads a `.ts` file there as CommonJS and the
starter's `import` would fail, while `.mts` always runs as ESM. All of them run
under `npx testbud test`. The generated CI workflow uses an LTS Node, so a
TypeScript harness runs there with no extra install.

## Package managers and repository layouts

`init` detects the package manager from the lockfile (npm when there is none) and runs that manager's own add command, so your lockfile stays the one you already use.

| Repository                              | What `init` does                                                                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| npm, pnpm, Yarn (node-modules), Bun     | adds the dependency with that manager. The rows point at `node_modules/testbud`                                                                                                |
| a workspace root (pnpm, Yarn 1)         | adds it at the workspace root, as the manager requires                                                                                                                         |
| a package inside a monorepo             | the rows point at wherever the install landed, up to six folders above (for Codex, relative to the git root)                                                                   |
| no `package.json` (a Python or Go repo) | creates a private `package.json` that declares only testbud                                                                                                                    |
| testbud already declared                | leaves your version pin alone and does not install                                                                                                                             |
| **Yarn Plug'n'Play**                    | **refused**, before anything is written: the hooks run from `node_modules`. Set `nodeLinker: node-modules` in `.yarnrc.yml`, run `yarn install`, then `npx testbud init` again |

If the install itself fails, everything else is still written, and `init` prints the exact command to retry with.
`init` also adds `testbud` to your `devDependencies` when nothing declares it. A declaration you already have is never edited, because a version changed beside the lockfile fails `pnpm install --frozen-lockfile` and `yarn install --frozen-lockfile`. When it is not this CLI's range, `init` prints the upgrade command to run with your package manager.

## Re-running `init` on a repo that already uses testbud

Run `npx testbud init` again to pick up something a newer testbud ships, such as
a new skill. On a repo that **already uses testbud** (it has a `.testbudrc.json`
that sets something up, or a spec next to `CLAUDE.md` / `AGENTS.md`) the re-run
is **minimal**:

- ✅ it links any shipped skill that is not linked yet;
- ✅ it writes the hook rows that are missing (and removes the plugin declaration an earlier version wrote);
- ✅ it adds `testbud` to `devDependencies` only if nothing declares it;
- ❌ it does **not** add a CI workflow, change `.testbudrc.json`, scaffold a
  harness test or schema, write specs for your hand-written files, change an
  existing version pin.

It then lists what a full setup would add in this repo, and the flag that does
it: **`npx testbud init --full`**. A flag that asks for more (`--full`,
`--strict`, `--ci-only`, `--warn-only`, `--force`, `--target=`, `--lint`,
`--test`) runs the full setup as before. A brand-new repo always gets the full
setup, and so does a repo whose `.testbudrc.json` holds only answers `audit`
remembered (`"audit": { "measure": false }`, `"nudge": "dismissed"`): the full
setup keeps those keys.

To see what any of these would write first, add `--dry-run`: it prints the
planned files and writes nothing.

## Upgrading from an earlier install

Earlier versions installed testbud as a Claude Code **plugin** on each machine and added a plugin declaration (`extraKnownMarketplaces` + `enabledPlugins`) to `.claude/settings.json`.

First upgrade the dependency itself with your package manager, because `npx testbud` runs the version already installed in the repository, and `init` leaves an existing version pin alone:

```bash
npm install --save-dev testbud@latest   # pnpm add -D · yarn add -D · bun add -d
npx testbud init
```

Run on the new version, `init`:

- removes that declaration, since the rows now carry the hooks;
- writes the rows;
- if the plugin is still installed on your machine, prints the one command that removes it (`claude plugin uninstall testbud@testbud`), because otherwise every hook would run twice.

## Choosing less

| Flag                          | Effect                                          |
| ----------------------------- | ----------------------------------------------- |
| `--no-plugin`                 | no skill links and no hook rows                 |
| `--ci-only`                   | only the CI gate: nothing is installed          |
| `--harness=claude-code,codex` | which harnesses to set up (detected by default) |
| `--lint` / `--test`           | one layer only (both by default)                |
| `--no-gha`                    | no CI workflow                                  |

## Which agents `init` detects

`init` reads the repository to find the agents you already use, so you rarely need `--harness`:

| Signal                                     | What it means                      |
| ------------------------------------------ | ---------------------------------- |
| `CLAUDE.md` or a `.claude/` directory      | Claude Code                        |
| `AGENTS.md`                                | Codex (or GitHub Copilot)          |
| `.cursorrules`                             | Cursor                             |
| `.github/copilot-instructions.md`          | GitHub Copilot                     |
| `.windsurfrules`                           | Windsurf                           |
| `rule-porter` / `rulesync` in package.json | a sync tool already fans files out |

**Claude Code and Codex together:** one spec can compile to both files, so there is one source of truth:

```typescript
export default instructionFile({
  target: ["CLAUDE.md", "AGENTS.md"],
  rules: { ... },
});
```

**Cursor, Windsurf, Copilot:** testbud compiles to markdown only (`CLAUDE.md`, `AGENTS.md`). A sync tool such as [rule-porter](https://github.com/nichochar/rule-porter) or [rulesync](https://github.com/dyoshikawa/rulesync) converts the compiled markdown into those formats.

## Non-interactive setup (agents & CI)

`init` notices when no one is at a terminal (an agent, CI, piped input) and runs without prompts. A prompt as simple as _"set up testbud in this repo"_ is enough.

```bash
npx testbud init           # full: spec, skills and hooks, CI, the dependency (the default)
npx testbud init --ci-only # only the CI gate: the workflow and .testbudrc.json; package.json untouched
```

**Which one?** Use the bare `init` on a new repo. Use **`--ci-only`** when the repo already has its own harness (its own hooks, skills or eval loop) or is not JavaScript or Python: you get the lint gate in CI and nothing that could conflict: `init` writes the workflow and `.testbudrc.json` and leaves `package.json` and the lockfile as they are, so `npm ci` still passes. The workflow pins no version: the Action runs the testbud your `package.json` declares, or the latest release when nothing does. A non-interactive full run prints a one-line pointer to `--ci-only`, so an agent that did not see the wizard still learns the choice exists.

**A prompt to hand an agent:**

```
Set up testbud for this project:
1. Run `npx testbud init`. If this repo already has its own harness or isn't
   JavaScript/Python, run `npx testbud init --ci-only` instead.
2. Read the generated .spec.ts and fill in the project's actual conventions.
3. Run `npx testbud compile` to verify.
4. Commit the .spec.ts, the compiled .md, .testbud/generated.d.ts and package.json.
```

The CI workflow `init` writes runs the composite Action: [GitHub Action](github-action.md).

**What the agent gets wrong, and what catches it:**

- **Editing the compiled `CLAUDE.md` by hand:** the `pre-edit` hook row refuses it, and `lint` fails on the changed hash.
- **A wrong rule name** (`enforce("no-console")` instead of `enforce("eslint/no-console")`): `compile` refuses it.
- **Forgetting to compile:** the `post-edit` hook row recompiles after a spec edit. Without the rows (`--no-plugin`), run `npx testbud compile` yourself. CI still catches a stale file.

## Adopting in a skills monorepo (no `plugin.json`)

For a repo that is **not** a published `.claude-plugin/` marketplace: a CI-tested skill library, or a plain Claude Code repo where your skills live under `.claude/`. If `audit` reported `not scored — no loadable plugin surface`, this section is for you.

### The three repo shapes testbud recognizes

You do **not** need a `plugin.json` or a marketplace layout. testbud loads any of
these as first-class:

| Shape                      | Where skills live                                                                           | Typical repo                     |
| -------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------- |
| **Published plugin**       | `skills/<name>/SKILL.md` + `.claude-plugin/plugin.json`                                     | a marketplace plugin             |
| **Skills library**         | `skills/<name>/SKILL.md` at the repo root, no manifest                                      | a CI-tested skill monorepo       |
| **Plain Claude Code repo** | `.claude/skills/<name>/SKILL.md` (+ `.claude/agents`, `.claude/settings.json`, `CLAUDE.md`) | a normal user repo, not a plugin |

Point `audit`/`lint` at the repo root and testbud reads every shape it finds.
You can also point it at a **skill directory** (the dir holding one
`SKILL.md`) and it scans just that skill.

```bash
npx testbud audit .                      # the whole repo
npx testbud audit skills/rca-investigation   # one skill dir
```

ℹ️ **A repo with BOTH `skills/` and `.claude/skills/` is audited as both**, because
Claude Code loads both:

> Plugin skills use a `plugin-name:skill-name` namespace, so they can't conflict
> with other levels. For example, `my-plugin/skills/deploy/SKILL.md` becomes
> `/my-plugin:deploy` and loads alongside a `deploy` skill in your project's
> `.claude/skills/`.
> Source: [Claude Code docs, "Where skills live"](https://code.claude.com/docs/en/skills)

So the same NAME in both places is **two skills**, not one, and testbud reports two
surfaces at their two real paths plus a warning that the repo carries two discovery
levels. (Until 2026-08, testbud read one location and reported it under the other
one's path, measured on a real plugin, 50 skill names existed in both trees and
all 50 pairs differed, so fifty audited "skills" named files that were never opened.)

The deterministic sandbox is a project directory, so it registers the **project**
scope only. Exercise a plugin scope through a plugin extension (`extensions: [{ kind: "plugin", dir }]`, a real `--plugin-dir`
install), which is what a session does with an installed plugin anyway.

⚠️ testbud reads your **project** `.claude/` only. It never scans the machine-global
`~/.claude/` install, CI results stay reproducible and independent of the runner's
home dir.

### Shared `scripts/` / `references/` trees: `sharedDirs`

Many skill libraries keep **one** top-level `scripts/` (or `references/`) tree that
several skills point at, instead of a copy beside every `SKILL.md`:

```
repo/
  skills/eval-generator/SKILL.md   # body references `scripts/promptfoo/leak_scan.py`
  scripts/promptfoo/leak_scan.py   # ...which lives HERE, at the repo root
```

By default a bundled reference resolves against the skill's **own** directory.
The ref above misses there but exists at the repo root, so testbud reports it as a
note ("resolves only from the repo root") rather than as a missing resource
([why](rules/skill-resource-resolves.md#resolves-only-from-the-repo-root--a-note-not-a-miss)).
Declare your shared dirs in `.testbudrc.json` and testbud resolves those refs
against the repo root outright, with no note:

```json
{
  "sharedDirs": ["scripts", "references"]
}
```

- ✅ **Opt-in.** A repo that omits `sharedDirs` resolves only against the skill
  directory. A ref found at the repo root instead is a note, never a pass.
- ✅ **Scoped.** Only a ref whose **first path segment** is a declared shared dir
  is resolved from the repo root. Each entry is one top-level directory name
  (`"scripts"`), not a path. A ref outside those dirs is never resolved by a
  same-named file at the repo root: if one exists there it is a note, and if
  none does it is still a missing resource.

### What resolves and what's skipped in a `SKILL.md` body

The bundled-resource check is deliberately high-precision (it won't cry wolf on a
legitimate authoring style):

| In the body                                                | Treated as                                |
| ---------------------------------------------------------- | ----------------------------------------- |
| `scripts/run.sh`, `[api](references/api.md)`               | a concrete ref, checked                   |
| `references/*.md`, `scripts/tests/test_<target>_*.py`      | a glob / placeholder, **skipped**         |
| `references/linter-cards/{trivial,contextual}/<linter>.md` | a template placeholder, **skipped**       |
| `Read ~/.claude/docs/x.md`                                 | an external home/global path, **skipped** |
| `${CLAUDE_PLUGIN_ROOT}/x`, `https://…`, `/abs/path`        | var / URL / absolute, **skipped**         |

### Centralized tests: `{surface}` in `include`

A skills monorepo usually keeps its suites in one tree
(`tests/<skill>/evals/…`) rather than beside each skill. Say so with the
`{surface}` placeholder, which is replaced with each skill's own name before
matching:

```json
{
  "rules": {
    "untested-skill": [
      "warn",
      { "include": ["tests/{surface}/evals/promptfooconfig*.yaml"] }
    ]
  }
}
```

Without the placeholder a custom glob widens what counts as a test file but
never says which skill a file covers, so it credits nothing.
[Full rules and the trade-off →](rules/untested-skill.md)

### Which surfaces gate CI

`audit` is a **local report** (like Lighthouse). For CI, use `testbud lint`, the
deterministic gate. The lethal-trifecta findings are summarized with a count (one
line per subagent). Skills that declare no `disallowed-tools:` fence collapse into an
aggregate line, since that is the default state of nearly every skill (see
[lethal-trifecta](rules/lethal-trifecta.md#skills-the-fence-is-disallowed-tools)).
Gate on "no NEW trifecta" via the `lethal-trifecta` lint rule rather than eyeballing
the list.

**Scoping.** `testbud lint` (no path) lints the whole repo, the normal CI call.
Pass a directory (`testbud lint packages/foo`) to scope every surface rule
to just that subtree. A file, several paths, or none falls back to the whole repo.
A surface outside the path you pass (and the machine-global `~/.claude`) never
enters the report.

## On a repo that is not JavaScript (Kotlin, Go, Java, Rust, Python)

For a harness whose repo has no Node toolchain. testbud's reference and structural layer works on **any** harness with **zero toolchain**: you only need `npx`. The linter cross-referencing ("your rules → enforced") reaches the JVM and Go ecosystems too. Only the JS-specific setup (`npm install`) is skipped, and you run everything through `npx testbud`.

### What works with no toolchain

Everything below runs with **only `npx`** (Node is fetched on demand), identical output on every OS:

| Command               | Works? | What it checks                                                                                                                                                                                              |
| --------------------- | :----: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx testbud audit`   |   ✅   | The four graded rings plus the two advisory ones ([the six rings](audit.md#the-six-rings)). A local report, like Lighthouse.                                                                                |
| `npx testbud lint`    |   ✅   | The CI gate, reference integrity, subagent tool contracts, hook events/scripts, MCP resolution, skill triggers, lethal-trifecta. Exits `0`, or `2` on an `error` finding ([exit codes](cli.md#exit-codes)). |
| `npx testbud compile` |   ✅   | The typed-spec path. A spec's `import … from "testbud/spec"` is resolved from the CLI's own install, so it needs no `node_modules/testbud` in your repo.                                                    |
| `npx testbud test`    |   ✅   | The deterministic harness tier (`*.harness.mjs`), same resolution, so `import { runHook } from "testbud"` works uninstalled. You still author the test file in JS (see below).                              |

None of these read your repo's source language: they read the **harness** (`CLAUDE.md`/`AGENTS.md`, `skills/`, `agents/`, hooks, MCP config), which is markdown + shell regardless of what your app is written in.

### CI on a non-JS repo

`npx testbud` needs only Node for the CLI itself, so the CI job is a checkout + `setup-node` + the Action:

```yaml
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - uses: zernie/testbud@v1
```

On a repo with no `package.json`, `init` creates the private `package.json` described in the table above (so the install step has somewhere to land). The workflow's `harness` job, which runs `*.harness.*` files that `import "testbud"`, is written only when a `package.json` existed at that point. A non-JS repo that wants the JS test tier in CI adds one and re-runs `init`.

### Linter cross-referencing for JVM / Go

The "rules → enforced" feature verifies that a rule your instructions name (e.g. "always use `eqeqeq`") exists **and** is enabled in your linter config. It supports native JVM and Go linters, not just the JS/Python ones:

| Ecosystem | Linters        | Rule prefix            |
| --------- | -------------- | ---------------------- |
| Kotlin    | detekt, ktlint | `detekt/…`, `ktlint/…` |
| Java      | Checkstyle     | `checkstyle/…`         |
| Go        | golangci-lint  | `golangci-lint/…`      |

testbud detects the linter from its config file (`detekt.yml`, `.editorconfig`, `checkstyle.xml`, `.golangci.yml`) and cross-references your rules against it.

**Know the limits before you rely on it.** These tools expose less than ESLint, so a couple of checks are intentionally weaker (they never cry wolf, but they verify less):

- **ktlint** ships no rule catalog, so the existence check is _format-only_: a reference must be a qualified `ktlint/<ruleset>:<rule-id>` (e.g. `ktlint/standard:no-wildcard-imports`). The enabled-state read (from `.editorconfig`) is real.
- **Checkstyle** has no rule-listing command, so a module absent from your `checkstyle.xml` is reported _disabled_ (a config is a whitelist).
- **detekt** falls back to the generated default catalog and fails _open_ (never flags every rule) when it can't enumerate.

See [`linter-support.md`](linter-support.md) for the full linter list and each tool's config conventions.

### The Tested / Evaluated metrics for a native test loop

`audit`/`lint` count testbud-native files for two advisory metrics, split by what they cost and what they answer: `*.harness.mjs` feeds **Tested** (free, deterministic, every push) and `*.eval.mjs` feeds **Evaluated**, the paid real-model tier that is the only thing that can say whether a skill fires. A file matched by a custom `include` counts toward **Tested**.

> ⚠️ **Changed in 15.x:** `*.test.*` / `*.spec.*` no longer count. If you have a `foo.test.mjs` beside a skill, **rename it `foo.harness.mjs`**, see [the migration note](rules/untested-skill.md#migrating-a-test-named-footestmjs-changed-in-15x). If you test your skills through a native loop instead (a Kotlin test suite, a Go benchmark, a promptfoo config), point `include` at it so those files count, see [the external-suite section in the untested-skill rule](rules/untested-skill.md#counting-an-external-test-suite-promptfoo-a-home-grown-eval-loop).

### What still assumes JS

The harness-**testing** API (`runHook` / `runHarnessTest` / `runEval` from `testbud` / `testbud/eval`) is authored in JS/TS: you `import` it. It tests the **harness** (hooks, skills, subagents), which is language-agnostic, so it applies to a Kotlin/Go repo's Claude Code harness too. You just write the test file in JS (or run the zero-setup `*.harness.mjs` CLI fallback via `npx testbud test`). The deterministic `audit`/`lint` layer above needs none of this.

## FAQ

**Can a hook row lock me out of my session?** No. A block is the harness's JSON decision, printed at exit code 0, so the trailing `|| true` cannot erase it. Anything else that goes wrong (testbud not installed yet, an older testbud, a crash) ends in `|| true`, and the session goes on. The `session-start` row prints one line naming the install command instead, so a missing install is visible rather than silent.

**Will `init` touch my own hooks?** No. It merges its rows into the file and recognises its own lines by exact match, so your hooks, including ones that look similar, stay as they are.

**What if I run `init` twice?** On a repo that already uses testbud the re-run is minimal: [see above](#re-running-init-on-a-repo-that-already-uses-testbud).

**What if my settings file is broken?** If it is not valid JSON (or TOML for Codex), `init` leaves it untouched, writes no rows and says which file to fix.

**How do I remove testbud?** Delete the skill links, the hook rows from your settings file, and `testbud` from `devDependencies`. `eject` is not involved: it hands one compiled file back to you, and the install is not a property of one file.

See also: [Evals](evals.md) (A/B a skill on your subscription) and [Verifying instruction files](verifying-instruction-files.md) (the lint rules). All flags: [CLI reference](cli.md). The no-spec on-ramp: [markdown mode](verifying-instruction-files.md#markdown-mode-the-zero-setup-floor).
