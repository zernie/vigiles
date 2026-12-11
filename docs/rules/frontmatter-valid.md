# frontmatter-valid

Flag a skill/agent whose `---` frontmatter block **exists but isn't valid YAML**
— so its fields may not parse as the author intended. Same detector `testbud
scan` uses (`loadFrontmatter` in `src/core/frontmatter-read.ts`: a real js-yaml
parse, then the harness's own leniency as its adapter declares it).

## Two findings: the harness drops the block, or only strict parsers do

A spec-compliant YAML parser (js-yaml) is **stricter** than some harnesses'
frontmatter loaders, so "not valid YAML" and "not loaded" are different facts.
testbud asks the harness's adapter how it loads a block and reports one of two
findings:

| The harness…                        | Finding                                                                                            | Effect                                                                                    |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **drops** the block                 | `frontmatter is not valid YAML — fields may not parse as intended`                                 | Every field is ignored: name, description, the tool contract                              |
| **reads** it though js-yaml rejects | `strict YAML parsers reject this frontmatter (<error>); claude-code reads it, other tools may not` | The harness is fine; another tool that parses the file (a linter, a sync tool) may not be |

**Claude Code reads more than strict YAML.** Checked live on Claude Code 2.1.340,
it reads a block whose one-line plain value:

```yaml
description: Use this agent when: the user asks for a review   # holds `: `
argument-hint: [video-path] [interval-seconds] [output-dir]   # opens with `[` but is no list
```

and it also reads a list item indented with a tab and a key given twice (the
last value wins). It still **drops** a block with an unclosed quote, a plain value
continued on the next line, a value ending in a colon, or a tab before a key.

For a harness where no such leniency has been checked (Codex, OpenCode), every
block js-yaml rejects is reported as dropped.

## How exact this is

testbud does not run the harness's parser. Claude Code reads frontmatter with
the YAML parser built into Bun, its runtime; testbud reads it with js-yaml and
adds the leniencies above. The two are different code, so the verdict is a
close model, not a replay:

- Every difference found so far is pinned in a test against Bun's recorded
  answers, so a known shape cannot drift back.
- A rare shape outside those cases may still be read differently by the two.
  The known ones are unusual YAML (an anchor such as `&x` in front of a value),
  not everyday headers.
- A new Claude Code release can change its parser. The recorded answers are
  re-checked when the Claude Code version testbud is validated against moves.

A block the harness reads stays a **warning** even when the rule is set to
`"error"`: it is a portability note, not a broken file.

## What it flags

```yaml
description: "an unclosed quote           # ✗ dropped by the harness
description: a value with: a colon       # ⚠ strict parsers reject it; Claude Code reads it
```

The file's other fields are still **salvaged** by the reader, so the rest of
`scan`/`lint` keeps working on a malformed file.

**Except the tool contract of a dropped block, which is not salvaged for
SCORING.** A salvaged `allowed-tools:` / `tools:` from a block the harness drops
is a regex guess, so `testbud audit` treats that unit's contract as
**inherits-all** rather than grading the guess — see
[lethal-trifecta](lethal-trifecta.md#a-contract-that-doesnt-parse-is-not-a-contract).
The live PreToolUse rail still uses the salvage (something to enforce beats
nothing); only the score refuses it. A block the harness reads keeps its contract.

## Configuration

```json
{ "rules": { "frontmatter-valid": "warn" } }
```

### Severity

| Value              | Behavior                                                       |
| ------------------ | -------------------------------------------------------------- |
| `"error"`          | `testbud lint` exits non-zero (2) on a block the harness drops |
| `"warn"` (default) | Prints a warning, exits 0                                      |
| `false`            | Skip the check                                                 |

## Scope

`skills/*/SKILL.md` + `agents/*.md` (and `.claude/...`). The block must be at the
file start (after an optional BOM / a leading testbud integrity comment) — a
`---` horizontal rule in the body is never mistaken for frontmatter.

A rule file (`.claude/rules/*.md`, whose `paths:` decides where it applies) is
judged strictly: no leniency has been checked for it, so a block js-yaml rejects
there is reported as dropped.

## See also

- [subagent-frontmatter](subagent-frontmatter.md) — required fields + valid `model`/`color`
  (a _parsed_ frontmatter that's missing/typo'd a field, vs this rule's _unparseable_ block).
