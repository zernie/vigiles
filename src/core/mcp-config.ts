/**
 * MCP-config verification — a declared MCP server that can't start. Each server
 * entry must say HOW to reach it: a `command` (stdio server) OR a `url` (http/sse
 * server). An entry with neither is malformed — the server silently never comes
 * up, and the tools it was meant to provide are missing. A JSON linter sees valid
 * JSON; only an MCP-shape-aware check knows the entry is unreachable.
 *
 * Pure + FP-safe: the command-or-url requirement is unambiguous (not a catalog we
 * might have wrong). It reads entries already parsed by `mcp-servers-file.ts`,
 * never raw JSON. ONE detector reused by scan + the `mcp-config` lint rule.
 */

import {
  malformedConfigMessage,
  type McpServer,
  type McpServers,
  type Unstartable,
} from "./mcp-servers-file.js";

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

/** The message for an entry the check reports, or `undefined` for one it leaves alone. */
function unstartableMessage(
  server: string,
  why: Unstartable,
): string | undefined {
  switch (why) {
    case "not-an-object":
      return `MCP server "${server}" is not a config object.`;
    case "no-command-or-url":
      return `MCP server "${server}" declares neither a "command" (stdio) nor a "url" (http/sse) — it can't start.`;
    case "bad-launch-field":
      // A `command` with a wrongly typed field: not reported here, as before.
      return undefined;
  }
}

/** The issue for one parsed server, or none when it can start. */
function serverIssue(server: string, entry: McpServer): readonly McpIssue[] {
  if (entry.kind !== "unstartable") return [];
  const message = unstartableMessage(server, entry.why);
  return message === undefined ? [] : [{ kind: "server", server, message }];
}

/**
 * One issue per parsed server entry that declares neither a `command` (stdio)
 * nor a `url` (http/sse), or is not an object at all.
 */
export function serverIssues(servers: McpServers): readonly McpIssue[] {
  return Object.entries(servers).flatMap(([server, entry]) =>
    serverIssue(server, entry),
  );
}
