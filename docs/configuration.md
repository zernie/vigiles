# Configuration

testbud runs with no configuration at all. `.testbudrc.json` in your repo root is
how you tell it the few things it cannot work out by looking at the repo.

## Do you need one?

Often not. Run `npx testbud audit .` first and read what it says — the report
names the key when a key would help:

| what you run into                                                        | the key           |
| ------------------------------------------------------------------------ | ----------------- |
| It grades files that are not yours — a vendored corpus, a frozen fixture | `exclude`         |
| It found skills in a folder no tool reads                                | `harnesses.roots` |
| It guessed the wrong tool, or your repo targets two                      | `harnesses`       |
| Your instructions are not in `CLAUDE.md`                                 | `files`           |
| You want the structural rules to fail CI, and to follow new ones         | `extends`         |
| A rule is noise for this repo, or should be an error                     | `rules`           |
| Your linter keeps its rule docs somewhere unusual                        | `linters`         |

## Where the file goes

`.testbudrc.json`, in the root of the repo you point testbud at. One file per
repo: no cascading, no per-directory overrides, no `package.json` field.
`npx testbud init` writes one for you.

Add `$schema` and your editor will complete key names and underline typos before
you ever run the CLI:

```json
{
  "$schema": "./node_modules/testbud/dist/testbudrc.schema.json"
}
```

## A config using every key

Nobody needs all of these at once. This is here so you can see the shapes in one
place and copy the two lines you want:

```json
{
  "$schema": "./node_modules/testbud/dist/testbudrc.schema.json",

  "files": ["CLAUDE.md", "docs/AGENT-NOTES.md"],
  "ruleMarkers": ["headings", "checkboxes"],
  "maxRules": 120,
  "maxTokens": 8000,
  "maxSectionLines": 60,

  "harnesses": {
    "claude-code": { "roots": [".ai"] },
    "codex": {}
  },

  "exclude": ["bench", "test/dogfood/**"],
  "sharedDirs": ["scripts", "references"],
  "bundles": "all",

  "extends": "testbud:recommended",
  "rules": {
    "hook-events": "warn",
    "mark-refs": "warn",
    "untested-skill": ["warn", { "include": ["tests/{surface}/*.eval.ts"] }]
  },
  "overrides": [
    { "files": ["notes/**"], "rules": { "require-instructions-spec": "off" } },
    { "files": ["docs/archive/**"], "rules": { "orphan-docs": "off" } }
  ],
  "orphans": { "include": ["docs/**/*.md"] },

  "linters": { "eslint": { "rulesDir": "docs/rules" } },
  "catalogOnly": true,

  "audit": { "measure": false },
  "eval": { "apiVersion": 2 },
  "test": { "runAllOn": ["shared/prompts/**"] },
  "nudge": "dismissed"
}
```

An unknown key is refused, with the closest known key named:

```
✗ .testbudrc.json: unknown key "excludes" in (top level). Did you mean "exclude"?
```

---

## Reference

### `files`

The instruction files to check. Relative to the repo root.

> Default: `["CLAUDE.md"]`

```json
{ "files": ["CLAUDE.md", "AGENTS.md"] }
```

### `harnesses`

Which agent tools this repo is written for, and where each one should look.
Leave it out and testbud works the tool out from what it finds.

> Default: detected from the repo

The names are `claude-code` (`claude` also works) and `codex`. `{}` means "yes,
this repo is written for it, and everything is in the usual place".

Where each tool reads is fixed in its layout descriptor, not in this file:
`testbud:symbol src/adapters/claude-code/layout.ts#claudeCodeLayout` and
`testbud:symbol src/adapters/codex/layout.ts#codexLayout`. Those two are the
source of truth for every path named on this page.

```json
{ "harnesses": { "claude-code": {}, "codex": {} } }
```

A plugin's `plugin.json` can list its surfaces by path instead
(`"agents": ["./reviewer.md"]`). testbud reads them the way Claude Code does:
`agents` and `commands` replace the default folder, `skills` adds to it, and a
path that does not start with `./` or leaves the plugin is reported as not
loaded. A plugin that ships only LSP servers (`lspServers` or `.lsp.json`) has
nothing testbud checks, so it is not scored rather than graded F.

Name two and both are graded in one report: Claude Code's `CLAUDE.md` and
`.claude/skills`, Codex's `AGENTS.md` and `.agents/skills`. A file that both
tools read is counted once, not twice.

#### `harnesses.<name>.roots`

Extra folders to look in, for skills that live somewhere the tool does not read
by default.

> Default: none

testbud looks for `skills/`, `agents/` and `commands/` folders in two places: the
repo root, and one level down inside **any** folder whose name starts with a dot.
When it finds one that no tool reads, it says so rather than skipping it quietly:

```
Surfaces no harness reads (1):
  ✗ .ai/skills/ holds 37 skills that no harness testbud knows about reads, so none of
    it is in this grade.
```

It costs points only when nothing else in the repo is read. Beside skills a
tool does read, such a folder is most likely another agent tool's, and it is
shown without a charge.

If that folder is yours and you want it graded where it is, name it under the
tool that should read it:

```json
{ "harnesses": { "claude-code": { "roots": [".ai"] } } }
```

Name the **parent** folder, not the skills folder: `".ai"`, not `".ai/skills"`.
Under `claude-code` that one line covers `.ai/skills`, `.ai/agents` and
`.ai/commands`.

It only adds — nothing that was read before stops being read. Name a folder under
a tool that reads nothing there and you get an error rather than a silent no-op,
because Codex keeps its skills in `.agents/skills`:

```
✗ .testbudrc.json: harnesses["codex"].roots names ".ai", but codex reads no surface
  there — nothing would be graded and nothing would be said.
  Looked for: .ai/.agents/skills/, .ai/prompts/
```

Absolute paths, `"."`, and anything containing `..` are ignored.

### `exclude`

Files in the repo that are not the repo's own: a vendored plugin corpus, a
third-party `CLAUDE.md` kept as benchmark data, a frozen reproduction.

> Default: none. `node_modules`, `dist`, `.git` and `.testbud` are always excluded.

```json
{ "exclude": ["bench", "test/dogfood/**", "research/frozen-2025"] }
```

A bare folder name excludes its whole subtree — `"bench"`, `"bench/"` and
`"bench/**"` mean the same thing. It applies to every command but one:

| command         | what it drops                                                     |
| --------------- | ----------------------------------------------------------------- |
| `compile`       | an excluded `*.spec.ts` is not loaded                             |
| `lint`          | instruction files, nested bundles, docs, skills, subagents, hooks |
| `audit`         | the instruction file, discovery, and any declared `roots`         |
| `test` / `eval` | an excluded `*.harness.*` / `*.eval.*` is not discovered          |

One exception: `audit --capability-diff` drops nothing. It counts the tools each
subagent can reach, and the harness loads an excluded subagent all the same, so
an exclude added in a pull request cannot hide a subagent's gained tool. Declared `roots`
are left out of the diff on both sides, because the harness does not load them.

It filters discovery only. A path you name on the command line is still
processed, and one line says why:

```
note: bench/old/SKILL.md.spec.ts matches exclude "bench" — compiling because you named it
```

`exclude` beats everything: a folder both excluded and named in `roots` stays
excluded, with no finding either. To keep a folder read but stop one rule
reporting there, use [`overrides`](#overrides) instead.

### `extends`

Start from a named set of rule severities, then adjust it with `rules`. There
are two presets, and `extends` takes one name or a list:

- `testbud:recommended` gates the structural rules. `npx testbud init` writes it
  for you.
- `testbud:experimental` turns on the [experimental rules](#experimental-rules)
  at `warn` — checks not yet measured reliable enough to grade you on.

> Default: none — every rule at its built-in severity

```json
{ "extends": "testbud:recommended" }
```

```json
{ "extends": ["testbud:recommended", "testbud:experimental"] }
```

In a list, a later preset wins over an earlier one where they set the same rule
(today they set none in common).

`testbud:recommended` raises the **structural** rules to `error`. These rules
fire only on a real defect, so a well-formed harness stays green:
`spec-refs`, `mark-refs`, `symbol-refs`, `mcp-refs`,
`subagent-tool-contract`, `subagent-frontmatter`, `hook-events`,
`hook-script-exists`, `mcp-config`,
`mcp-hook-target-resolves`, `disallowed-tools-contract`,
`instruction-import-resolves`, `context-creep` and `context-truncation`.
[`description-overlap`](rules/description-overlap.md) is in the same group but
stays a warning: it is a heuristic, and a preset never raises a heuristic rule
to `error`. [`hand-written-hook`](rules/hand-written-hook.md) is not
in the preset: its cure is a compiled hook, still an
[experimental](experimental.md) API. It also gates [`compile-budget`](rules/compile-budget.md):
a compiled instruction file whose Rules section is over 20,000 characters, or
with a section over 15,000 or a `commands` entry over 200, fails `compile` and
`lint`. And it gates
[`require-instructions-spec`](rules/require-instructions-spec.md): a
hand-written `CLAUDE.md` or `AGENTS.md`, nested ones included, fails `lint`
until it has a spec, its folder is excluded, or an [`overrides`](#overrides)
entry turns the rule off there. Every other rule keeps its built-in severity.

**Your `rules` win.** An entry in `rules` overrides the preset, in either
direction:

```json
{
  "extends": "testbud:recommended",
  "rules": { "description-overlap": "warn" }
}
```

**Why a preset and not the rule list.** The preset is read every time testbud
runs. When a newer testbud adds a rule to it, your repo gets that rule on
upgrade — no edit, no re-run of `init`. A list of rules copied into your config
would stay the list from the day you copied it.

⚠️ **Adding a rule to `testbud:recommended` is a breaking change**, released as
a new major version, because it can turn your CI red with no change on your
side. ESLint treats `eslint:recommended` the same way. Removing a rule from the
preset is not breaking. To control exactly when new rules start failing CI, pin
the testbud version in `package.json` (the GitHub Action runs that version) or
list the rules yourself in `rules` instead of extending the preset.

An unknown preset name is refused:

```
✗ .testbudrc.json: extends is not one of the accepted values ("testbud:recommended", "testbud:experimental", array).
```

**For one run, from the command line.** `testbud audit` and `testbud lint` take
`--preset=<name>` with the same names, the `testbud:` prefix optional:
`--preset=experimental` is `"extends": "testbud:experimental"` for that run. It
is added ON TOP of what your file extends — it never replaces your config, and
your explicit `rules` entries still win. Several presets: `--preset=recommended,experimental`.
An unknown name exits `2` and lists the valid ones:

```
✗ --preset: unknown preset "strict" — Invalid option: expected one of "testbud:recommended"|"testbud:experimental". Known: recommended, experimental.
```

### Experimental rules

Some checks ship before they have earned a grade: we ran them over real
public repositories and too many of their findings were false alarms. Those
are the **experimental** rules — checks testbud ships but has not measured as
reliable enough to grade you on.

- They are **off by default**.
- Turned on, they report at **`warn`**, so `lint` still exits 0. Nothing testbud
  writes raises one to `error`: not `init`, and not `init --strict`, which is
  for the reliable `workflow` rules.
- They **never count toward the `audit` score**. Their findings print in a
  separate **"Experimental — not graded"** block (terminal, `audit --json`'s
  `ungraded` field, and the HTML report), and leave every category, the
  overall score, the grade and the verdict exactly as they would be without
  them.
- The **rule map** (how each prose rule in your instruction file could be
  enforced; `audit --json`'s `ruleRouting`) shows only when they are on. It is
  absent from a default `audit` on every surface.

Turn them on for one run (`--preset=experimental` on `audit` or `lint`, or the
GitHub Action's `preset` input), for the repository (`"extends":
"testbud:experimental"`), or one rule at a time in `rules`. An explicit `rules`
entry wins over the preset either way.

| Rule                                                                        | Measured precision | Why not graded yet                                                                                                                                                      |
| --------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`skill-resource-resolves`](rules/skill-resource-resolves.md)               | 44% (7 of 16)      | 9 of its 16 findings in the measurement were false alarms; [#388](https://github.com/zernie/vigiles/issues/388) tracks raising it                                       |
| [`instruction-reference-resolves`](rules/instruction-reference-resolves.md) | 56% (67 of 119)    | measured on 119 held-out findings from public repositories it was not written against; whether a code span is a path is a judgment, and the bar for graded rules is 90% |

### `rules`

Turn an individual check off, or change its severity. Names and what each one
catches are in [what testbud catches](what-testbud-catches.md).

> Default: every rule at its built-in severity

```json
{ "rules": { "mark-refs": "warn", "description-overlap": "off" } }
```

Some rules take options as a second element:

```json
{ "rules": { "coverage": ["warn", { "scripts": 50, "linterRules": 5 }] } }
```

#### `context-creep` limits

[`context-creep`](rules/context-creep.md) checks what the harness loads at
session start against the harness's own limit for each part: 40,000
characters of instructions and 6,000 of skill listing on Claude Code, 32,768
bytes of instructions and 8,000 of skill listing on Codex. Override either
part for this repository:

```json
{
  "rules": {
    "context-creep": [
      "error",
      { "limits": { "instructions": 60000, "skill-listing": 9000 } }
    ]
  }
}
```

- Each value is a **positive integer in the harness's own unit**: characters
  for Claude Code, bytes for Codex. A part you leave out keeps the harness's
  number.
- The keys are `instructions` (the selected output style counts with them)
  and `skill-listing`. Anything else, `0`, a fraction or a string is refused
  by the strict schema, and `lint` stops with the config error.
- The override applies to `lint`, `compile` and `init`. `testbud audit`
  reports against the harness's own limits.
- A committed `skillListingBudgetFraction` (Claude Code) or `[skills]
max_context_tokens` (Codex) already moves the listing limit without an
  override. Per-machine environment variables are not read.
- `max` is a separate option: a ceiling on the instructions that no baseline
  lifts. See the [rule doc](rules/context-creep.md#max-an-opt-in-absolute-ceiling).

The size a repository accepted over a limit lives in `.testbud/baseline.json`,
written by `testbud init` or `testbud lint --update-baseline`, never by plain
`lint`.

#### `context-truncation` limit

[`context-truncation`](rules/context-truncation.md) checks each file the
harness loads after launch (a folder's own `CLAUDE.md`, a path-scoped or
folder rule) against the per-file cut: 150,000 characters on Claude Code, the
cut every default model applies. If your sessions run on a 200K window, set
that window's cut:

```json
{ "rules": { "context-truncation": ["error", { "limit": 40000 }] } }
```

`limit` is a positive integer in the harness's unit; anything else is a config
error. The [rule doc](rules/context-truncation.md#limit-if-your-team-runs-a-200k-window)
says why it is an option and not a second rule.

### `overrides`

Change a rule's severity for some paths only — the folders of a notes repo that
stay hand-written, a docs archive nothing links to, an old plugin you have not
written tests for. One list for every rule, in the shape ESLint, Biome and
Stylelint use: `files` are globs, `rules` are severities.

> Default: none

```json
{
  "extends": "testbud:recommended",
  "overrides": [
    {
      "files": ["notes/**", "health/**"],
      "rules": { "require-instructions-spec": "off" }
    },
    { "files": ["skills/legacy"], "rules": { "untested-skill": "off" } }
  ]
}
```

**Which setting wins**, from weakest to strongest: the `extends` preset, then
`rules`, then each `overrides` entry whose `files` match the finding's path, in
order — a later entry wins over an earlier one. It is ESLint's cascade.

**Globs** work exactly as in top-level [`exclude`](#exclude): relative to the
repository root, a bare folder name covers its whole subtree, dotfiles match.

**An override sets a severity only** — `"error"`, `"warn"` or `"off"` (and the
other spellings `rules` accepts). A rule's options stay in `rules`; an override
that sets `compile-budget` to `"warn"` keeps the thresholds `rules` gave it.
Options inside an override are refused, as is an unknown rule name (with the
nearest name suggested) and an entry with no `files`.

**An override cannot bring back what `exclude` removed.** `exclude` means
testbud does not read the path at all, so there is no finding for an override
to change. Use `exclude` for files that are not yours; use an override for
your own files where one rule does not apply.

**Which rules it affects.** An override applies to a finding tied to one file,
at that file's path:

`require-instructions-spec`, `require-skill-spec`, `spec-refs`, `mark-refs`,
`symbol-refs`, `mcp-refs`,
`compile-budget`, `duplicate-rules`, `deprecated-key-files`, `orphan-docs`,
`doc-refs`, `unmarked-refs`, `untested-skill`, `untested-subagent`,
`untested-hook`, `untested-output-style`, `subagent-tool-contract`,
`subagent-frontmatter`, `skill-frontmatter`, `disallowed-tools-contract`,
`frontmatter-valid`, `mcp-tool-resolves`, `lethal-trifecta`,
`delegation-trifecta`, `skill-resource-resolves`, `skill-missing-fence`,
`instruction-reference-resolves`, `skill-allowed-tools-typo`, `plugin-dir-layout`.

These rules report about the repository or a settings entry rather than one
file, so an override does not change them — set them in `rules`:

`coverage`, `context-creep`, `hook-events`,
`hook-script-exists`, `hook-block-ineffective`, `hook-matcher`, `mcp-config`,
`mcp-hook-target-resolves`, `description-overlap`, `skill-description-budget`.

### `ruleMarkers`

Which markdown constructs count as a rule when testbud reads an instruction
file — headings, checkbox lines, or both.

> Default: `["headings", "checkboxes"]`

```json
{ "ruleMarkers": ["headings"] }
```

### `maxRules`, `maxTokens`, `maxSectionLines`

Budgets for an instruction file: how many rules it may hold, how many tokens it
may cost on every turn, and how long one section may run.

> Default: unset — no budget is enforced

```json
{ "maxRules": 120, "maxTokens": 8000, "maxSectionLines": 60 }
```

See [spec format](spec-format.md) for what counts toward each.

### `linters`

Where a linter keeps its rule documentation, when it is not where testbud would
look. See [linter support](linter-support.md).

> Default: detected per linter

```json
{ "linters": { "eslint": { "rulesDir": "docs/rules" } } }
```

### `catalogOnly`

Check rule names against the linter's catalog only, without loading the linter
itself. See [linter support](linter-support.md).

> Default: `false`

### `orphans`

Turns on the orphan-docs check — documentation nothing links to — and says
which files count as docs.

> Default: none (the check is off). `include` defaults to `["docs/**/*.md"]`.

```json
{ "orphans": { "include": ["docs/**/*.md", "research/**/*.md"] } }
```

To stop it reporting a folder, turn `orphan-docs` off there with an
[`overrides`](#overrides) entry; a doc in that folder still counts as a link
that keeps others alive.

### `sharedDirs`

Top-level directories that several skills share, such as one `scripts/` tree at
the repo root. A `SKILL.md` ref whose first path segment is one of them
(`scripts/check.sh`) resolves against the repo root as well as the skill's own
directory. Each entry is a single directory name, not a path. Without it, such a
ref is reported as a note — "resolves only from the repo root" — not as a pass.
See [skills in a monorepo](install.md#shared-scripts--references-trees-shareddirs).

> Default: none

```json
{ "sharedDirs": ["scripts", "references"] }
```

### `bundles`

In a repo that holds several plugin bundles: grade only the root (`"root"`), or
every bundle under it (`"all"`).

> Default: `"root"`

```json
{ "bundles": "all" }
```

Every path in this file — `include`, `exclude`, `sharedDirs` — is relative to the
folder that holds `.testbudrc.json`, for every bundle, the way ESLint and Ruff
resolve theirs. A nested bundle's findings print that way too
(`plugins/p/skills/x/SKILL.md`, not `skills/x/SKILL.md`), and a finding that names
no file starts with its bundle, e.g. `[plugins/p] MCP server "db" …`.

### `audit`

`audit.measure` is your saved no to `audit`'s consent prompt.
`{ "measure": false }` stops every executing check — live MCP servers included,
not only the ones that call a model. A yes is never saved, so `audit` asks again
on every run; `{ "measure": true }`, which older versions wrote, is ignored with
a one-line warning. Delete the key to be asked again. See
[the executing checks](audit.md#the-executing-checks-ask-first).

> Default: offered when the terminal is interactive

### `eval`

`{ "apiVersion": 2 }` pins the eval API your harness files are written against.
See [testing API](api/README.md#picking-a-runner).

> Default: the current version

### `test`

`{ "runAllOn": ["shared/prompts/**"] }` — globs whose change makes
[`testbud test --changed`](cli.md#running-only-what-a-change-reaches---changed)
run **every** harness file. Use it for an input no rule can see: one a harness
reads through a path that cannot be evaluated (the run lists those files). Added to the built-in triggers: `package.json`, the lockfiles,
`.testbudrc.json` and `.github/workflows/**`.

> Default: only the built-in triggers

### `nudge`

`"dismissed"` silences the one-time setup suggestion testbud prints on a repo it
has not seen before.

> Default: unset — the nudge is shown once

### `$schema`

A pointer to the published JSON Schema, for editor completion. Accepted and
never read by the CLI.

> Default: unset

```json
{ "$schema": "./node_modules/testbud/dist/testbudrc.schema.json" }
```

---

## Upgrading: `require-instructions-spec`, `overrides`, and hook lines

Three changes, released together as a major version.

**`testbud:recommended` now gates `require-instructions-spec`.** A repo that
extends the preset fails `lint` on every hand-written `CLAUDE.md` or
`AGENTS.md`, nested ones included. The finding says what to do, in order: adopt
the file into a spec (the `adopt-spec` skill, or `npx testbud init
--target=<path>`); exclude its folder if the file is not yours; or turn the rule
off for the folders that stay hand-written, with an `overrides` entry. A repo
that does not extend the preset is not asked for specs at all (the rule is off
by default), and `"rules": { "require-instructions-spec": "warn" }` turns it on
as a warning instead. A bare `npx testbud init` adopts nested
instruction files too, and the gate-only setup (`--ci-only`) writes the rule as
`"off"`.

**The per-rule `exclude` options moved to `overrides`.** `exclude` inside an
`untested-*` rule's options and `orphans.exclude` are refused, with the
`overrides` entry that does the same thing built from your own globs:

```
✗ .testbudrc.json: "exclude" inside "orphans" moved to "overrides" — skipping paths is not a rule option any more; an override turns the rule off for them.
  Write:  "overrides": [{ "files": ["docs/archive/**"], "rules": { "orphan-docs": "off" } }]
  and remove "exclude" from "orphans". Paths top-level "exclude" removes are not read at all; an override only changes what a rule reports.
```

The `untested-*` rules shared one set of options, so an `exclude` on any of them
skipped those paths for all four; the suggested entry turns all four off there.
`include` stays a rule option in both places: it says where tests live, and
which files are docs.

**Hook lines are read by identity; `prefer-compiled-hooks` became
`hand-written-hook`.** testbud no longer parses a hook command line it did not
write. A line is _compiled_ only when it is exactly the line `testbud compile`
writes for one of your hook sources; [`hook-script-exists`](rules/hook-script-exists.md)
checks the files such a line needs (runtime, program, stamp). Every other line
can be one [`hand-written-hook`](rules/hand-written-hook.md) finding that names
it. That rule is OFF by default and not in `testbud:recommended`: its only cure
is a compiled hook, written with an [experimental](experimental.md) API, so it is
opt-in until compiled hooks leave experimental. A config that still names
`prefer-compiled-hooks` is refused with a message naming `hand-written-hook`.

The loss, stated plainly: **a hand-written hook whose script is missing is no
longer detected statically.** Compile the hook (`testbud/hook`) and the files it
needs are checked exactly; until then `testbud test` (`runHook`) checks a
hand-written hook by running it.

**Recompile once after upgrading.** `compile` now records each hook's role in
its stamp, and a compiled line whose stamp has no role cannot be matched to its
planned line. Such a line is reported by `hook-script-exists` as "edited or
stale — recompile", an **error** under `testbud:recommended`, until you run
`testbud compile`: a compiled hook is never silently left unchecked.

## Upgrading from `harness` / `surfaceRoots`

Both keys are gone, with no alias and no fallback. A config still using them is
refused, and the message writes out the replacement:

```
✗ .testbudrc.json: "harness" and "surfaceRoots" were replaced by one nested key, "harnesses".
  Write:  { "harnesses": { "claude-code": { "roots": [".ai"] }, "codex": {} } }
  - "harness": ["claude-code", "codex"]  →  a KEY per harness
  - "surfaceRoots": [".ai"]              →  "roots" INSIDE the harness that reads them
```

The old pair read one global folder list under whichever tool happened to be
listed first, so a repo naming both got either its skills or its instruction
file, depending on array order. One nested key has no order to get wrong.
