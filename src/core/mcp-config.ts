/**
 * MCP-config verification — a declared MCP server that can't start. Each server
 * entry must say HOW to reach it: a `command` (stdio server) OR a `url` (http/sse
 * server). An entry with neither is malformed — the server silently never comes
 * up, and the tools it was meant to provide are missing. A JSON linter sees valid
 * JSON; only an MCP-shape-aware check knows the entry is unreachable.
 *
 * Pure + FP-safe: the command-or-url requirement is unambiguous (not a catalog we
 * might have wrong). ONE detector reused by scan + the `mcp-config` lint rule.
 */

import { malformedConfigMessage } from "./mcp-servers-file.js";

/** Why the MCP config is wrong: one server can't start, or a whole file was not read. */
export type McpIssue =
  | {
      readonly kind: "server";
      readonly server: string;
      readonly message: string;
    }
  | {
      /** A config file its harness reads as strict JSON does not parse (#742). */
      readonly kind: "config-unread";
      readonly file: string;
      readonly message: string;
    };

/** The issue for a config file that does not parse: none of its servers were read. */
export function unreadConfigIssue(file: string, reason: string): McpIssue {
  return {
    kind: "config-unread",
    file,
    message: malformedConfigMessage(file, reason),
  };
}

/** Why one server entry can't start, or `undefined` when it can. */
function serverIssue(server: string, raw: unknown): McpIssue | undefined {
  if (typeof raw !== "object" || raw === null) {
    return {
      kind: "server",
      server,
      message: `MCP server "${server}" is not a config object.`,
    };
  }
  const cfg = raw as Record<string, unknown>;
  const hasCommand = typeof cfg.command === "string" && cfg.command.length > 0;
  const hasUrl = typeof cfg.url === "string" && cfg.url.length > 0;
  return hasCommand || hasUrl
    ? undefined
    : {
        kind: "server",
        server,
        message: `MCP server "${server}" declares neither a "command" (stdio) nor a "url" (http/sse) — it can't start.`,
      };
}

/**
 * Validate a `mcpServers` map. Returns one issue per entry that declares neither
 * a `command` (stdio) nor a `url` (http/sse) — the two ways to reach a server.
 */
export function verifyMcpServers(
  servers: Readonly<Record<string, unknown>>,
): readonly McpIssue[] {
  return Object.entries(servers).flatMap(
    ([server, raw]) => serverIssue(server, raw) ?? [],
  );
}
