# instruction-reference-resolves

Flag a **path named in prose** — in an instruction file, a skill, a subagent or a
command — that exists **nowhere** the reader could look. An instruction file says
"see `[the release guide](docs/release.md)`" or "the entry point is
`` `src/main.ts` ``"; the file was renamed a month ago; the agent follows the
pointer, gets nothing, and carries on guessing. Same detector in `testbud lint`
and `testbud audit` (`deadReferences` in `src/core/instruction-references.ts`).

## Experimental: off by default, never graded

This rule is in the **`experimental`** group: checks testbud ships but has not
measured as reliable enough to grade you on. That means:

- it is **off** unless you turn it on;
- turned on, it reports at **`warn`** — `testbud lint` still exits 0;
- it **never counts toward the `audit` score**. Its findings appear in the
  **"Experimental — not graded"** block, after the grade.

**Why it is experimental.** Whether a file exists is a fact; whether a code span
**is a path** is a judgment. Its first version reported 26 references on this
repository, and one was a real missing file: the rest named a _kind_ of file
(`` `.spec.ts` ``, `` `biome.json` `` in a list of what a target repository may
carry), an RPC method (`` `tools/list` ``) or a local-only file. The shapes below
are what that reading removed.

**Measured precision: 56%.** On 223 public repositories it was not written
against, it reported 174 findings. The cues and skips below were tuned on a
random 100 findings of an earlier version, and 55 of the 174 are from that
sample; the other 119 were held out, and two blind raters labelled every one:
67 of the 119 were real dead references by both (95% Wilson interval 47–65%,
Cohen's kappa 0.86). Findings in folder instruction
files were the most precise (66%). The rest were mostly paths the text tells the
agent to create, example names, paths in another repository, and files a build
or the agent writes at run time. The bar for leaving the experimental group is
90%, so it stays opt-in: use it to find candidates you then check by hand, not
as a gate.

**Turn it on for one run:**

```bash
npx testbud audit --preset=experimental
npx testbud lint --preset=experimental
```

**Turn it on for the repository**, the whole experimental group or this rule
alone:

```json
{ "extends": ["testbud:recommended", "testbud:experimental"] }
```

```json
{ "rules": { "instruction-reference-resolves": "warn" } }
```

## What it flags

```
✗ CLAUDE.md:12: docs/release.md: names docs/release.md, which exists nowhere in the repository — the agent follows it and gets nothing.
✗ CLAUDE.md:14: docs/Setup.md: names docs/Setup.md, but it is docs/setup.md — it opens on a case-insensitive file system (macOS) and not on Linux or in CI.
```

When exactly one file in the repository has the same name, the message names it
as a hint (`a file of that name is at guides/release.md — moved?`). It is a hint,
not a claim that it moved.

## What it covers

**Which files.** The files the harness adapter returns: the instruction files
the harness loads at a session's start (this checkout's and a teammate's view),
each folder's own instruction file it loads later (a nested `CLAUDE.md` or
`AGENTS.md`, a folder's rules), and every skill, subagent and command its layout
recognises. A folder file under `vendor/`, `third_party/`, `third-party/`,
`bower_components/`, `Pods/`, `.yarn/`, `fixtures/`, `__fixtures__/`,
`testdata/` or a build directory belongs to another tree and is not read;
neither is one under `node_modules/` or a dot-directory the layout does not
name. A folder's rules directory that is a link to another directory of the
repository is read as that folder's rules; one that links out of the repository
is not read or listed. Under `"bundles": "all"`, a folder file inside a nested bundle is read by
that bundle only, so it is reported once. A skill linked into the layout from
elsewhere (`.claude/skills/x` → `skills/x`) is read once, at the file it points
to. The frontmatter of every file read is not prose and is not read.

**Which references.** The markdown parser decides, never a pattern over the line:

- a **link** or **image** destination: `[guide](docs/guide.md)`, `![](img/a.png)`,
  `[notes](<docs/my notes.md>)` (a destination with a space);
- a **code span** with a directory part and either a known file extension or a
  trailing slash: `` `src/core/rule.ts` ``, `` `docs/rules/` ``.

A code span is checked only when **its directory exists**: a missing file in a
directory the repository has is a broken pointer, while `` `repro/tools/x.py` ``
in a repository with no `repro/tools/` names a file of _another_ repository — the
one a shipped skill is used in, or the one an example was copied from. A link is
the author's explicit pointer and is always checked.

**How it resolves.** A path in prose has no declared base, so every plausible one
is tried, and the reference is dead only when **none** resolves it:

1. the directory of the file that names it;
2. the repository root;
3. the nearest package root (a directory holding `package.json`, `Cargo.toml`,
   `pyproject.toml` or `go.mod`);
4. the skill's own directory, for a reference in a skill;
5. any path in the repository that **ends with** it (`web/README.md` matches
   `packages/web/README.md`). This walk never enters a symbolic link (a link
   inside the repository is listed, so the link itself still matches), a build directory, a vendored or
   fixture tree (the folder names above), a path `.testbudrc.json#exclude` names,
   or a literal `.gitignore` entry.

A directory counts as resolved. A `#heading`, a link's `?query` and a `:12` line
suffix are stripped first. A file reports each path once, at its first mention:
`[a](./docs/gone.md)` and `` `docs/gone.md` `` are one finding.

**Cost.** Nothing of this runs while the rule is off. When it is on, the parse
and the walk run once per scan, the first time the rule's findings are read.

## What it does not report

| Shape                                                  | Example                                                                                   | Why                                                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Code, raw HTML, a blockquote                           | a fenced block, an indented block, `<div>`, `<!-- -->`, `> quoted`                        | a drawing or a quotation, not a pointer                                                         |
| A code span in a link's text, or inside a double quote | ``[`a.ts`](b.ts)`` (only `b.ts` is read), `"`` `x/y.sh` `` fails on Y"`                   | display text, an example sentence                                                               |
| A URL or any `scheme:`                                 | `https://…`, `mailto:`, `node:fs`                                                         | not a repository path                                                                           |
| A bare anchor                                          | `#install`                                                                                | same file                                                                                       |
| A symbol reference in a code span                      | `` `src/a.ts#parse` ``                                                                    | the symbol-reference check reads that shape, file and symbol together                           |
| Absolute, home, variables                              | `/etc/x`, `~/x`, `$HOME/x`, `${X}/y`, `%APPDATA%\x`                                       | not relative to the repository                                                                  |
| Patterns and placeholders                              | `*.ts`, `{a,b}`, `<name>.md`, `path/to/x`, `YYYY`, `NNN`, `xxx`, `useXxx.ts`, `foo/`      | not one file                                                                                    |
| A slash-less code span                                 | `` `biome.json` ``, `` `.spec.ts` ``                                                      | names a kind of file far more often than a file (see above)                                     |
| An extensionless code span without a trailing slash    | `origin/main`, `application/json`, `tools/list`, `and/or`, `owner/repo`                   | a branch, a MIME type, a method — the same shape as a path                                      |
| Dotted code, calls, routes, scoped packages            | `process.env.X`, `foo.bar()`, `GET /health`, `@scope/pkg`                                 | code, not a path                                                                                |
| A line that says the file is produced                  | "the build writes `` `out/report.json` ``", "the generated …"                             | absent until something runs                                                                     |
| Build and tool output                                  | `dist/`, `build/`, `out/`, `coverage/`, `target/`, `node_modules/`, `.next/`, `.testbud/` | absent in a fresh checkout                                                                      |
| A local-only file                                      | `settings.local.json`, `.env.local`, `CLAUDE.local.md`                                    | kept uncommitted by convention                                                                  |
| A literal `.gitignore` entry, from any directory       | `/secrets/`, `scratch`, `web/.gitignore`'s `/cache/`                                      | the repository keeps it out of git; a nested entry is read from its own directory               |
| A local file beside its committed template             | `notes/plan.md` next to `notes/plan.template.md`, `.env` next to `.env.example`           | made from the template on each machine, absent from a checkout on purpose                       |
| A path through a submodule                             | a directory holding `.git`, or an empty one                                               | testbud cannot see inside it                                                                    |
| A skill's bundled resource                             | `[run](scripts/run.sh)` in a SKILL.md                                                     | [`skill-resource-resolves`](skill-resource-resolves.md) reports it — one reference, one finding |
| A path that climbs out of the repository               | `../../outside.md` from the root                                                          | not this repository's to judge                                                                  |
| A slot in a name                                       | `src/ComponentName.tsx`, `v/MAJOR.MINOR.md`, `skills/my-skill/SKILL.md`                   | a template to fill, not one file                                                                |
| A placeholder link                                     | `[docs](link)`, `[here](url)`, `[x](TODO)`                                                | the author has not written the target yet                                                       |
| Prose that says the path is not a pointer              | see the next section                                                                      | the sentence itself says the file is not meant to be there                                      |

## Prose that says it is not a pointer

Measured on 100 labelled findings from public repositories it was not written
against: about half of what resolved nowhere was a path the sentence itself
marked as an example, a deleted file, or a file to create. The words come from
the parse (a code span's own text is left out), and the unit is the markdown
**block** the reference sits in: a paragraph, a list item, a table row. Each
list is small on purpose, and lives in `src/core/prose-cues.ts`.

| Class                | Words                                                                           | Where they are read                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| gone                 | `deleted`, `deleting`, `removed`, `gone`, `obsolete`, `superseded`, "no longer" | anywhere in the block                                                                                                                                          |
| conditional          | "if present"; `if`/`when`/`whether` up to three words before `exist`/`exists`   | anywhere in the block                                                                                                                                          |
| not there yet        | "coming soon", "not yet"                                                        | anywhere in the block                                                                                                                                          |
| kept out of git      | "never commit", "not committed", "don't commit", "not tracked"                  | anywhere in the block                                                                                                                                          |
| to create            | `add`, `adds`, `create`, `initialize`, `initialise`, `scaffold`                 | up to three words before the reference, with no `to`/`in`/`into`/`under`/`from`/`of`/`on`/`at`/`inside` between: "add a row **to** `x.md`" still checks `x.md` |
| example (code spans) | `example`, `examples`, `e.g.`, `eg`                                             | the block, or a lead-in paragraph ending in a colon over the list                                                                                              |

An example word does not silence a **link**: a link is the author's explicit
pointer even inside an example.

The produced-file words are read on the reference's **source line**, links and
code spans alike, and any one of them anywhere on that line silences every
reference on it, whatever the word is about: `generate`, `generates`,
`generated`, `generating`, `create`, `creates`, `created`, `creating`, `write`,
`writes`, `written`, `emit`, `emits`, `emitted`, `output`, `outputs`, `produce`,
`produces`, `produced`, `gitignored`, `git-ignored`, `autogenerated`,
`auto-generated`, `regenerated`, `fetched`, `downloaded`, `materialized`,
`materialised`. "Write tests for `[the parser](src/parse.ts)`" therefore does not
check `src/parse.ts`: a missed finding, never a wrong one.

## What it cannot see

- **A path that resolves from a base you did not mean is reported clean.** If
  `CLAUDE.md` says `docs/api.md` and the file is only at `packages/web/docs/api.md`,
  the suffix match finds it. This is the price of a dead-only-when-nothing-resolves
  rule, accepted on purpose.
- **Reference-style links** (`[guide][g]` with `[g]: docs/guide.md` elsewhere) and a
  link split across two source lines are not read: each line is parsed alone, so
  every finding keeps its own line number.
- **A vendored folder under another name** (`external/`, `deps/`) has its
  instruction files read as the repository's own, and its files satisfy a
  suffix match.
- **A file reached only through a symbolic link** satisfies no suffix match. A
  link to `.` would otherwise loop forever, and a link out of the repository
  would let a file elsewhere on the machine count. A path written through a
  link (`[x](shared/a.md)` with `shared` a link) is looked up directly: through
  a link inside the repository it is the real file and resolves; through a
  link out of it (or one that resolves nowhere) it is reported, because a fresh
  checkout holds no such file. The same holds for a link that is itself the
  file: `[t](top.md)` with `top.md` a link out of the repository is reported.
- **A file under a vendored or fixture tree** (`vendor/`, `third_party/`,
  `fixtures/`, `testdata/` and the other folder names above) satisfies no suffix
  match, even when it is committed. Fixtures name missing files on purpose, and
  a vendored copy is another project's tree. A link into such a tree resolves
  only from the file's own directory, the repository root, the nearest package
  root or the skill's directory: `[a](vendor/kit/a.md)` from the root does,
  `[a](kit/a.md)` from the root is reported. A deliberate limit.
- **A double quote is counted per line**, straight or curly, outside code
  spans. After an odd number of them (an inch mark, a quotation that closes on
  the next line) a later code span on that line counts as quoted and is not
  read. A missed finding, never a wrong one.
- **A cue word about something else in the same block silences the reference.**
  "Removed the flag; see `docs/x.md`" drops `docs/x.md`. This is the accepted
  cost of reading words: a missed finding, never a wrong one. A cue in another
  block (a heading "Deprecated" over a list) is not read at all.
- **`.gitignore` patterns** (`*.log`, `!keep`) are not applied; only literal entries
  are, from every `.gitignore` in the tree. The cost is a missed silence, not a
  wrong one.
- **A template is known by five marks only**: `template`, `example`, `sample`,
  `dist`, `tmpl` (`<stem>.<mark>.<ext>` or `<name>.<mark>`). A template under
  another name, or in another directory, does not silence the file.
- **In the browser** (the testbud.dev demo) the repository is the set of files the page
  fetched, so a file it did not fetch looks missing, and `.testbudrc.json#exclude`
  is not applied.

## Opting out

The two markers `testbud` already reads:

```markdown
See `legacy/setup.md` for history. <!-- testbud:ignore -->
```

silences its line, and a `<!-- testbud:ignore-file -->` block silences the file.
`.testbudrc.json#exclude` drops a file from every check, this one included.
