# `mcp-refs`

A `vigiles:mcp server#tool` mark in an instruction file names a tool that its
declared MCP server lists.

```json
{ "rules": { "mcp-refs": "warn" } }
```

|              |                                            |
| ------------ | ------------------------------------------ |
| **Default**  | `error`                                    |
| **Surface**  | instruction files with `vigiles:mcp` marks |
| **Bucket**   | external-decidable                         |
| **Detector** | `verifyMcpRefs`                            |

## What it checks

Each `<!-- vigiles:mcp server#tool -->` mark is checked against the MCP server
the repository's MCP config declares under that name: the server is started and
asked for its tools, and the named tool must be among them. With no MCP config
the check is skipped; a server is started only when a mark names it. A config
that does not parse makes the marks uncheckable, which is one finding naming the
marked files.

## Severity

- `"error"` (default) — a broken reference fails `lint` (exit `2`), as it did
  before the check had a rule id.
- `"warn"` — reported, exit code untouched.
- `false` / `"off"` — the marks are not read at all.

## See also

- The validation-rule matrix in
  [verifying instruction files](../verifying-instruction-files.md).
