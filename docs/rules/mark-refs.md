# `mark-refs`

A mark in an instruction file — `testbud:enforce`, `testbud:file` or
`testbud:cmd` — names a linter rule that exists and is enabled, a file that
exists, or a command that runs.

```json
{ "rules": { "mark-refs": "warn" } }
```

|              |                                                 |
| ------------ | ----------------------------------------------- |
| **Default**  | `error`                                         |
| **Surface**  | instruction files, hand-written or spec-managed |
| **Bucket**   | external-decidable                              |
| **Detector** | `verifyMarkdownModeRules`                       |

## What it checks

Every `<!-- testbud:enforce … -->`, `<!-- testbud:file … -->` and
`<!-- testbud:cmd … -->` comment in an instruction file is checked with the engine `compile` uses for a spec: the linter rule against
the linter's own catalog and your config, the file against the filesystem
(relative to the markdown file), the command against `package.json` scripts and
the filesystem. A mark that does not parse is a finding too.

A spec-managed file is checked too. `init` keeps a mark verbatim when it adopts a
file into a spec, and the compiled markdown carries it to the agent, so it is
checked there; the finding names the spec, since that is where you fix it.

A mark inside code (a fenced or indented code block, also inside a list item or
a quote, or a code span) is an example, not a mark, and is not read.

A rule the run could not check (its linter is not installed, say) prints `?`
and counts as "not checked": no evidence is neither a pass nor a failure.

It is the markdown twin of [`spec-refs`](spec-refs.md): the same references,
declared by a mark in the markdown instead of a builder in a spec. See
[markdown mode](../verifying-instruction-files.md#markdown-mode-the-zero-setup-floor).

## Severity

- `"error"` (default) — a broken reference fails `lint` (exit `2`), as it did
  before the check had a rule id.
- `"warn"` — reported, exit code untouched.
- `false` / `"off"` — the marks are not read at all.

## See also

- The validation-rule matrix in
  [verifying instruction files](../verifying-instruction-files.md).
