# hand-written-hook

One finding per **hook line vigiles did not write**. vigiles never parses a hook
command line, so it cannot say what a hand-written line runs, whether the script
it starts exists, or whether it swallows its own failure (`|| true`). The finding
names the hook and points at [compiled hooks](../compiled-hooks.md)
(`vigiles/hook`), whose line `vigiles compile` writes itself and
[`hook-script-exists`](hook-script-exists.md) checks exactly.

**Whether a hook works is answered only by running it** — `runHook` in a test,
or `vigiles test` ([harness testing](../harness-testing.md)).

## How a line is read

By **identity**, never by parsing. `vigiles compile` is the only writer of the
lines vigiles owns, and every compile records each hook's role in its stamp
(`.vigiles/hooks/<name>.json`). From those records `lint` rebuilds the exact
lines compile would write — with the same template functions compile calls —
and compares each wired line to them as a string:

| the wired line                                                                 | reading        | finding                                             |
| ------------------------------------------------------------------------------ | -------------- | --------------------------------------------------- |
| equal to a planned line                                                        | compiled       | none here; `hook-script-exists` checks files        |
| names one of the repo's hook sources (compile's merge key) but is not its line | edited / stale | `hook-script-exists`: "edited or stale — recompile" |
| anything else                                                                  | hand-written   | "vigiles did not write this line"                   |

The start-of-session check `compile` wires, the hook rows `vigiles init` writes
(every package manager and workspace depth it could have written them for) and
the nudges older `init` versions wired for Codex are planned lines too.

Shell parsing, interpreter lists and "which word is the script" were tried and
removed: each shell shape a parser learned exposed the next one it did not, and
even a perfect parse answers only "does one path exist", never "does the hook
work".

## How it is reported

The `Hooks` block of `audit` counts hook **lines**, one row per kind. A
hand-written line reads:

```
  · 2 hand-written hook line(s) (not compiled by vigiles)
```

and the `Tested` facts add that their coverage is **not measured** — vigiles
does not read what they run, so it never calls them untested
([`untested-hook`](untested-hook.md#scope)). The inventory count
(`inventory.hooks` in `audit --json`) is the number of hook lines.

## What it costs

A hand-written hook whose script is missing is **no longer detected
statically**. Compile it, or test it by running it.

If a rule in your instruction file relies on the script, a
[`vigiles:file`](../verifying-instruction-files.md#vigilesfile) mark beside the
rule keeps that path checked: `lint` fails when the script is renamed or
deleted. The mark checks the file exists, not what the hook does.

```markdown
- Never add a Co-Authored-By trailer; a hook blocks it.
<!-- vigiles:file hooks/git/pr-comment-block.sh -->
```

In a spec, the same is `file("hooks/git/pr-comment-block.sh")` in the rule's
prose. Both end the finding's line, so the fix is named where the gap is.

In a plugin repo, the hand-written hooks of `.claude/settings.json` are counted
in the `Hooks` block but not listed by this rule: the loader reads the
manifest's hooks and shadows the settings file.

In a repo that declares more than one harness in `.vigilesrc.json#harnesses`,
every declared harness's hooks are read, so this rule lists the hand-written
lines of each, whatever order the harnesses are declared in.

## Configuration

**Off by default, and not in `vigiles:recommended`.** The full cure this rule
offers is a compiled hook, written with the `experimental_define*` API from
`vigiles/hook`, and lint must not push anyone onto an
[experimental](../experimental.md) API. Opt in if you want the list:

```json
{ "rules": { "hand-written-hook": "warn" } }
```

| Value             | Behavior                          |
| ----------------- | --------------------------------- |
| `"error"`         | `vigiles lint` exits non-zero (2) |
| `"warn"`          | Prints a warning, exits 0         |
| `false` (default) | Skip the check                    |

It joins `vigiles:recommended` when compiled hooks leave experimental — the exit
criteria in [What `experimental_` means](../experimental.md#when-the-prefix-comes-off).
vigiles's own repository opts in at `warn`.

A config that still names `prefer-compiled-hooks` (the one-nudge-per-repo rule
this replaces) is refused with a message naming this rule.

## See also

- [hook-script-exists](hook-script-exists.md) — the files a compiled hook needs.
- [compiled-hooks](../compiled-hooks.md) — writing a hook vigiles can check.
