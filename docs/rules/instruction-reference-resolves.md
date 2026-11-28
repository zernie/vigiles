# instruction-reference-resolves

Flag a **path named in prose** — in an instruction file, a skill, a subagent or a
command — that exists **nowhere** the reader could look. An instruction file says
"see [the release guide](docs/release.md)" or "the entry point is
`` `src/main.ts` ``"; the file was renamed a month ago; the agent follows the
pointer, gets nothing, and carries on guessing. Same detector in `vigiles lint`
and `vigiles audit` (`deadReferences` in `src/core/instruction-references.ts`).

## Experimental: off by default, never graded

This rule is in the **`experimental`** group: checks vigiles ships but has not
measured as reliable enough to grade you on. That means:

- it is **off** unless you turn it on;
- turned on, it reports at **`warn`** — `vigiles lint` still exits 0;
- it **never counts toward the `audit` score**. Its findings appear in the
  **"Experimental — not graded"** block, after the grade.

**Why it is experimental.** Whether a file exists is a fact; whether a code span
**is a path** is a judgment. Its first version reported 26 references on this
repository, and one was a real missing file: the rest named a _kind_ of file
(`` `.spec.ts` ``, `` `biome.json` `` in a list of what a target repository may
carry), an RPC method (`` `tools/list` ``) or a local-only file. The shapes below
are what that reading removed.

**Measured precision: 42%.** On 223 public repositories it was not written
against, it reported 163 findings; two blind raters labelled a random 100 of
them, and 42 were real dead references by both (95% Wilson interval 33–52%,
Cohen's kappa 0.92). The rest were mostly example names in template text, files
a build or the agent creates at run time, and paths the text says were removed.
The bar for leaving the experimental group is 90%, so it stays opt-in: use it to
find candidates you then check by hand, not as a gate.

**Turn it on for one run:**

```bash
npx vigiles audit --preset=experimental
npx vigiles lint --preset=experimental
```

**Turn it on for the repository**, the whole experimental group or this rule
alone:

```json
{ "extends": ["vigiles:recommended", "vigiles:experimental"] }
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
and every skill, subagent and command its layout recognises. A skill linked into
the layout from elsewhere (`.claude/skills/x` → `skills/x`) is read once, at the
file it points to. The frontmatter is not prose and is not read.

**Which references.** The markdown parser decides, never a pattern over the line:

- a **link** or **image** destination: `[guide](docs/guide.md)`, `![](img/a.png)`;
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
   `packages/web/README.md`).

A directory counts as resolved. A `#heading`, a link's `?query` and a `:12` line
suffix are stripped first.

## What it does not report

| Shape                                                  | Example                                                                                   | Why                                                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Code, raw HTML, a blockquote                           | a fenced block, an indented block, `<div>`, `<!-- -->`, `> quoted`                        | a drawing or a quotation, not a pointer                                                         |
| A code span in a link's text, or inside a double quote | ``[`a.ts`](b.ts)`` (only `b.ts` is read), `"`` `x/y.sh` `` fails on Y"`                   | display text, an example sentence                                                               |
| A URL or any `scheme:`                                 | `https://…`, `mailto:`, `node:fs`                                                         | not a repository path                                                                           |
| A bare anchor                                          | `#install`                                                                                | same file                                                                                       |
| A symbol reference in a code span                      | `` `src/a.ts#parse` ``                                                                    | the symbol-reference check reads that shape, file and symbol together                           |
| Absolute, home, variables                              | `/etc/x`, `~/x`, `$HOME/x`, `${X}/y`, `%APPDATA%\x`                                       | not relative to the repository                                                                  |
| Patterns and placeholders                              | `*.ts`, `{a,b}`, `<name>.md`, `path/to/x`, `YYYY`, `NNN`, `xxx`, `foo/`                   | not one file                                                                                    |
| A slash-less code span                                 | `` `biome.json` ``, `` `.spec.ts` ``                                                      | names a kind of file far more often than a file (see above)                                     |
| An extensionless code span without a trailing slash    | `origin/main`, `application/json`, `tools/list`, `and/or`, `owner/repo`                   | a branch, a MIME type, a method — the same shape as a path                                      |
| Dotted code, calls, routes, scoped packages            | `process.env.X`, `foo.bar()`, `GET /health`, `@scope/pkg`                                 | code, not a path                                                                                |
| A line that says the file is produced                  | "the build writes `` `out/report.json` ``", "the generated …"                             | absent until something runs                                                                     |
| Build and tool output                                  | `dist/`, `build/`, `out/`, `coverage/`, `target/`, `node_modules/`, `.next/`, `.vigiles/` | absent in a fresh checkout                                                                      |
| A local-only file                                      | `settings.local.json`, `.env.local`, `CLAUDE.local.md`                                    | kept uncommitted by convention                                                                  |
| A literal root `.gitignore` entry                      | `/secrets/`, `scratch`                                                                    | the repository keeps it out of git                                                              |
| A path through a submodule                             | a directory holding `.git`, or an empty one                                               | vigiles cannot see inside it                                                                    |
| A skill's bundled resource                             | `[run](scripts/run.sh)` in a SKILL.md                                                     | [`skill-resource-resolves`](skill-resource-resolves.md) reports it — one reference, one finding |
| A path that climbs out of the repository               | `../../outside.md` from the root                                                          | not this repository's to judge                                                                  |

## What it cannot see

- **A path that resolves from a base you did not mean is reported clean.** If
  `CLAUDE.md` says `docs/api.md` and the file is only at `packages/web/docs/api.md`,
  the suffix match finds it. This is the price of a dead-only-when-nothing-resolves
  rule, accepted on purpose.
- **Reference-style links** (`[guide][g]` with `[g]: docs/guide.md` elsewhere) and a
  link split across two source lines are not read: each line is parsed alone, so
  every finding keeps its own line number.
- **An instruction file loaded on demand** (a nested `CLAUDE.md` in a subdirectory)
  is not read: only what the harness loads at a session's start.
- **`.gitignore` patterns** (`*.log`, `!keep`) are not applied; only literal entries
  are. The cost is a missed silence, not a wrong one.
- **In the browser** (the vigiles.sh demo) the repository is the set of files the page
  fetched, so a file it did not fetch looks missing, and `.vigilesrc.json#exclude`
  is not applied.

## Opting out

The two markers `vigiles` already reads:

```markdown
See `legacy/setup.md` for history. <!-- vigiles:ignore -->
```

silences its line, and a `<!-- vigiles:ignore-file -->` block silences the file.
`.vigilesrc.json#exclude` drops a file from every check, this one included.
