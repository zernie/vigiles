# skill-allowed-tools-typo

Flag a **SKILL.md `allowed-tools:` entry** that is a one-character typo of a real
tool, such as `Bsh` for `Bash`. The field pre-approves the tools it lists, so a
mistyped entry approves nothing. The harness does not reject an unknown name, so
the skill loads fine and the agent stops on a permission prompt the author meant
to remove. The detector is `skillAllowedToolTypos` in
`src/core/skill-allowed-tools.ts`, shared by `lint` and `audit`.

## On by default, as a warning

This rule is in the **`structural`** group, beside its subagent twin
[subagent-tool-contract](subagent-tool-contract.md). It fires only on a near
miss of a real tool name, and it found nothing on the 31 SKILL.md files in
vigiles's corpus of public plugins that declare `allowed-tools`. So:

- `vigiles lint` reports it at **`warn`** with no config, and still exits 0;
- under `vigiles:recommended` (which `init` writes) it is an **`error`** and
  fails the build;
- it counts toward the `audit` grade.

Turn it down for the repository:

```json
{ "rules": { "skill-allowed-tools-typo": "off" } }
```

## What it flags

```yaml
# skills/release/SKILL.md
allowed-tools: Bsh, Reed, Bash(git grep *), mcp__github__get_issue
```

```
⚠ skills/release/SKILL.md: release: allowed-tools entry "Bsh" is not a tool, so it pre-approves nothing; did you mean "Bash"?
⚠ skills/release/SKILL.md: release: allowed-tools entry "Reed" is not a tool, so it pre-approves nothing; did you mean "Read"?
```

The list is read the way the harness reads it: a comma list, a space list or a
YAML list, with `Bash(git grep *)` kept as one entry. The base name before `(`
is what gets checked.

## What it does not flag

The rule reports only a near miss of a real name. It is silent on:

- **any name in the harness's tool catalog**, whatever a subagent may use. A
  skill runs in the main session, so `AskUserQuestion` or `TaskCreate` is fine;
- **an MCP tool** (`mcp__server__tool`);
- **an unknown name with no near match**, such as `MultiEdit`, `BashOutput` or a
  tool newer than vigiles's catalog. vigiles cannot tell a retired or new tool
  from an invented one, and this rule claims only typos;
- **a case-only difference**, such as `read` for `Read`. Whether the harness
  matches tool names regardless of case is unverified;
- **a real name with one letter added or dropped at the end**, such as `LS`
  beside `LSP` or `Tasks` beside `Task`. Tool names come and go by suffix
  across releases (`LS` was a Claude Code tool, `LSP` is one now), so this
  shape is the most likely to be a real name.

## Scope

Skills, on a harness whose skills read `allowed-tools`. The harness adapter
declares which SKILL.md keys it reads. Claude Code reads `allowed-tools`. Codex
reads only `name` and `description`, so there the field does nothing and the
rule finds nothing.

## Cure

Fix the spelling to the suggested tool name, or remove the entry.

## See also

- [disallowed-tools-contract](disallowed-tools-contract.md): the same typo check
  for a subagent's block-list.
- [subagent-tool-contract](subagent-tool-contract.md): a subagent's `tools:`
  list against the catalog.
