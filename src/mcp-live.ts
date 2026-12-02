/**
 * LIVE MCP tool resolution, moved out of `scan.ts` so the scan carries no
 * process-spawning dependency: the scan is a deterministic read, and this is
 * the one MCP check that starts servers. It runs only under the audit's
 * consent, on the user's own repository (`src/cli-main.ts`).
 */
import { mapValues } from "remeda";
import { z } from "zod";

import type { FileView } from "./core/file-view.js";
import type { HarnessDialect } from "./core/dialect.js";
import type { PluginLayout } from "./core/layout.js";
import { verifyMcpContractTools, type McpServerConfig } from "./core/mcp.js";
import {
  mcpContractToolMessage,
  type McpContractToolError,
} from "./core/mcp-contract-message.js";
import { collectMcpServers, type ScanReport } from "./scan.js";

/**
 * LIVE MCP tool resolution for a scanned plugin — the dynamic check no static
 * linter can do: it STARTS each declared MCP server and checks every
 * `mcp__server__tool` the plugin's agents reference actually exists on it
 * (catching rename/removal rot, e.g. `create_issue`→`issue_write`). Reuses the
 * already-computed `report` (its agents' tool lists) + the server configs
 * declared in `view`; returns `[]` when the plugin declares no MCP servers
 * (nothing to start). Async + side-effecting (spawns servers) — so `audit` runs
 * it only under consent and only for the user's OWN repo; a FOREIGN plugin's
 * servers are never spawned. See `verifyMcpContractTools` (core/mcp.ts).
 */
export async function verifyLiveMcpTools(
  view: FileView,
  report: Pick<ScanReport, "agents">,
  harness: {
    readonly layout: PluginLayout;
    readonly dialect: HarnessDialect;
    readonly timeoutMs?: number;
  },
): Promise<McpContractToolError[]> {
  const servers = serverConfigs(
    collectMcpServers(view, harness.layout).servers,
  );
  if (Object.keys(servers).length === 0) return [];
  const tools = report.agents.flatMap((a) => a.tools ?? []);
  return verifyMcpContractTools(
    tools,
    servers,
    harness.dialect,
    harness.timeoutMs ?? 10000,
  );
}

/** A server entry as it can be started. */
const ServerConfig = z.object({
  command: z.string(),
  args: z.array(z.string()).readonly().optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
});

/**
 * An entry that is not a startable server (no command): it fails to start and
 * is reported as `server-unreachable`, as it was when passed through raw.
 */
const UNSTARTABLE: McpServerConfig = { command: "" };

/** Each declared server's config, an unstartable one kept under its name. */
export function serverConfigs(
  raw: Readonly<Record<string, unknown>>,
): Readonly<Record<string, McpServerConfig>> {
  return mapValues(raw, (entry) => {
    const got = ServerConfig.safeParse(entry);
    return got.success ? got.data : UNSTARTABLE;
  });
}

/** Render the live MCP tool-check result (human-readable). */
export function formatMcpContractReport(
  errors: readonly McpContractToolError[],
): string {
  if (errors.length === 0) {
    return "Live MCP tool check: every referenced mcp__server__tool resolves ✓";
  }
  return [
    `Live MCP tool check — ${String(errors.length)} issue(s):`,
    ...errors.map((e) => "  ✗ " + mcpContractToolMessage(e)),
  ].join("\n");
}
