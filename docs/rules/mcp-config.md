# mcp-config

Flag a declared **MCP server** that can't start. Every server entry must say how
to reach it — a `command` (a stdio server) **or** a `url` (an http/sse server).
An entry with neither is malformed: the server silently never comes up and the
tools it was meant to provide are missing. Same detector `vigiles audit` uses
(`verifyMcpServers` in `src/core/mcp-config.ts`); one detector, two callers.

## What it flags

```jsonc
"mcpServers": {
  "good":   { "command": "node", "args": ["server.js"] }, // ✓ stdio
  "remote": { "url": "https://example.com/sse" },          // ✓ http/sse
  "broken": { "args": ["x"] }                              // ✗ no command/url — can't start
}
```

FP-safe: the command-or-url requirement is unambiguous (not a catalog that could
be incomplete), so every offending entry is a real defect.

It also flags a config file that does not parse. Before, such a file read as "no
servers", so every check that needs the server list passed silently:

```text
⚠ [mcp-config] .mcp.json does not parse (Expected double-quoted property name in JSON at position 40 (line 1 column 41)): its MCP servers were not read.
```

While the file does not parse, the checks that ask "is this server declared?"
(`mcp-tool-resolves`, `mcp-hook-target-resolves`) stay silent instead of blaming
the servers the file hides.

Only a file its harness reads as strict JSON is judged. Claude Code and Codex
read `.mcp.json` as JSON. OpenCode reads `opencode.json` as JSONC (comments and
trailing commas are allowed), and vigiles has no JSONC reader there, so a file
strict JSON cannot read is left unjudged rather than reported: a valid file is
never called broken.

## Configuration

```json
{ "rules": { "mcp-config": "warn" } }
```

### Severity

| Value              | Behavior                                                   |
| ------------------ | ---------------------------------------------------------- |
| `"error"`          | `vigiles lint` exits non-zero (2) on an unstartable server |
| `"warn"` (default) | Prints a warning, exits 0                                  |
| `false`            | Skip the check                                             |

## Scope

Reads `mcpServers` from `.mcp.json` and the plugin manifest
(`.claude-plugin/plugin.json`). Codex's TOML `[mcp_servers]` is not yet parsed (a
documented gap — the JSON Claude Code shape is the common case).

## Why

An MCP server is how a plugin extends the agent's tools; a misconfigured one is a
silent capability gap. Catching an unstartable server deterministically, before
it ships, is the same verification applied to the MCP surface.
