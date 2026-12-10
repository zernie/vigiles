# subagent-frontmatter

Flag a **subagent** (`agents/*.md`) missing a required frontmatter field. Per the
[subagent docs](https://code.claude.com/docs/en/sub-agents), a subagent
**requires** both `name` and `description`. With a `name` and no `description`,
Claude Code skips the file. With no `name`, a plugin's agent still loads under its
file name, so the finding says so and names the agent it loads as (a project's own
file with no `name` is documentation, see below). Same detector
`vigiles audit` uses (`frontmatterIssues`); one detector, two callers.

## Skills are deliberately NOT checked

A `SKILL.md` requires **no** frontmatter: per the
[skills docs](https://code.claude.com/docs/en/skills) every field is optional —
`name` falls back to the **directory name** and `description` to the **first
paragraph of the body**. So a frontmatter-less skill still loads and can fire;
flagging it would be a false positive. (Whether its fallback description is a
_good_ trigger surface is a behavioral question — measure it with
the `audit` trigger tier / `measureTriggerRate`, don't assert it structurally.)

## What it flags

Two kinds of subagent-frontmatter defect, one rule:

| Kind             | Surface          | Example failure                                                                        |
| ---------------- | ---------------- | -------------------------------------------------------------------------------------- |
| Missing required | `agents/**/*.md` | `name` without `description` → skipped; no `name` in a plugin → loads as its file name |
| Invalid value    | `agents/**/*.md` | `model: sonet` / `color: yelow` → silently falls back / ignored                        |

The **invalid-value** half cross-references the `model:` against the alias set
(`inherit`/`sonnet`/`opus`/`haiku`) and `color:` against the color enum, flagging
only a **close typo** (≤2 edits) — a full/dated model id (`claude-sonnet-4-5`) is
an explicit form and left alone, and an unrecognized far-off value is suppressed
(high-precision, no cry-wolf).

> **Correction, 2026-09-08.** This read "matches Anthropic's own `claude plugin
validate` + cclint." **Measured:** `node tools/measure-validate-overlap.mjs`
> against Claude Code 2.1.263 plants `model: sonnnet` in a subagent and
> `claude plugin validate` passes it — repo-local `.claude/` and packaged plugin,
> default and `--strict`. The **missing-required** half above IS shared (it warns on
> a subagent with no description); the **invalid-value** half is not. cclint was
> never run by anything in this repo, so it should not have been named at all.
> **What would invalidate this:** a new Claude Code minor. Re-run the probe.

This is the rule that catches the real bug the plugin sweep found: a marketplace
shipping subagents (`changelog-generator`, `content-creator`, …) with **no
frontmatter at all**. In a plugin such a file still loads, under its file name,
but with no `description` there is nothing for the model to dispatch on.

## Configuration

```json
{ "rules": { "subagent-frontmatter": "warn" } }
```

### Severity

| Value              | Behavior                                                      |
| ------------------ | ------------------------------------------------------------- |
| `"error"`          | `vigiles lint` exits non-zero (2) on a missing required field |
| `"warn"` (default) | Prints a warning, exits 0                                     |
| `false`            | Skip the check                                                |

## Scope

`agents/**/*.md` + `.claude/agents/**/*.md` — **recursively**, because the harness
reads them that way: _"Plugin `agents/` directories are also scanned recursively …
a file at `agents/review/security.md` in plugin `my-plugin` registers as
`my-plugin:review:security`"_
([sub-agents docs](https://code.claude.com/docs/en/sub-agents)). A subagent in a
subfolder is reported under that scoped name (`review:security`); a top-level one
keeps its bare filename.

Two dirs that merely _contain_ the word are excluded, since the harness does not
load subagents from either: `skills/<x>/agents/…` (skill-internal worker docs) and
`commands/**/agents/…` (a command namespaced `/agents:…`).

### Files the harness reads as documentation

Not every `.md` in an agents directory is a subagent. Which ones are depends on
where the directory is:

| Where                             | A file with no `name`                    |
| --------------------------------- | ---------------------------------------- |
| a project's own `.claude/agents/` | documentation: skipped, never registered |
| a plugin's `agents/`              | registered, under its file name          |

So a `README.md` or an `ATTRIBUTION.md` in a project's `.claude/agents/` is not
an agent: it draws no finding here, is not counted in the agent inventory or the
Safety ring, and is listed under **Not loaded (not graded)** with the reason. A
file with a `name` and no `description` is still reported: the harness skips it.
The rule is the harness's own, recorded in its adapter
(`HarnessDialect.experimental_agentFiles`), from the
[sub-agents docs](https://code.claude.com/docs/en/sub-agents) ("Subagent files
Claude Code skips") and a live probe of the agents a session registers.

Deterministic, model-free.

## Why

A subagent without its required frontmatter is the cheapest, highest-confidence
bug a harness can ship: it silently never registers, so the capability the author
intended simply isn't there. No model needed to know it won't load.
