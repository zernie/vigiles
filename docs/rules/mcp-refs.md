# `mcp-refs`

A `testbud:mcp server#tool` mark in an instruction file names a tool that its
declared MCP server lists.

```json
{ "rules": { "mcp-refs": "warn" } }
```

|              |                                            |
| ------------ | ------------------------------------------ |
| **Default**  | `error`                                    |
| **Surface**  | instruction files with `testbud:mcp` marks |
| **Bucket**   | external-decidable                         |
| **Detector** | `verifyMcpRefs`                            |

## What it checks

Each `<!-- testbud:mcp server#tool -->` mark is checked against the MCP server
the repository's MCP config declares under that name. The check has two halves:

| Half   | Where it runs                                         | What it decides                                                    |
| ------ | ----------------------------------------------------- | ------------------------------------------------------------------ |
| Static | `lint` (and so CI)                                    | The named server is declared in the MCP config.                    |
| Live   | `testbud audit`, after you allow its executing checks | The server, started and asked for its tools, lists the named tool. |

`lint` never starts an MCP server: starting one can connect to a real backend,
and `lint` is a read that runs anywhere, CI included. So a mark on a declared
server is reported as **not checked** (`?`, counted apart from errors and
warnings, exit code untouched), never as passed. `testbud audit` checks those
marks live once you allow it, and only on your own repository.

With no MCP config the check is skipped. A config that does not parse makes the
marks uncheckable, which is one finding naming the marked files.

## Severity

- `"error"` (default) — a mark on an undeclared server fails `lint` (exit
  `2`). A mark only the live check can answer stays "not checked" at any level.
- `"warn"` — reported, exit code untouched.
- `false` / `"off"` — the marks are not read at all.

## See also

- The validation-rule matrix in
  [verifying instruction files](../verifying-instruction-files.md).
