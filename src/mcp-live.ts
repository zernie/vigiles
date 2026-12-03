/**
 * LIVE MCP tool resolution, moved out of `scan.ts` so the scan carries no
 * process-spawning dependency: the scan is a deterministic read, and this is
 * the one MCP check that starts servers. It runs only under the audit's
 * consent, on the user's own repository (`src/cli-main.ts`).
 */
import { join } from "node:path";
import { mapValues } from "remeda";

import type { FileView } from "./core/file-view.js";
import type { HarnessDialect } from "./core/dialect.js";
import type { PluginLayout } from "./core/layout.js";
import { serversIn, type McpServers } from "./core/mcp-servers-file.js";
import {
  mcpRefMessage,
  verifyMcpContractTools,
  verifyMcpRefs,
  type McpRefError,
  type McpServerConfig,
} from "./core/mcp.js";
import {
  mcpContractToolMessage,
  type McpContractToolError,
} from "./core/mcp-contract-message.js";
import {
  collectMcpServers,
  standaloneMcpFile,
  type ScanReport,
} from "./scan.js";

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

/** One instruction file's `vigiles:mcp` marks the live servers did not confirm. */
export interface McpMarkFileErrors {
  readonly file: string;
  readonly errors: readonly McpRefError[];
}

/**
 * LIVE check of the `vigiles:mcp server#tool` marks in `marks.files` (paths relative
 * to `view.root`) against the servers the harness's MCP config declares — the
 * half of the `mcp-refs` rule `lint` leaves as "not checked", because it STARTS
 * each server a mark names (#949). So, like `verifyLiveMcpTools`, `audit` runs
 * it only under consent and only for the user's own repository. A file the
 * `mcp-refs` rule is off for (`marks.ruleOn` false) is not read, so its servers never
 * start. A config that does not parse starts nothing: `lint` already names it.
 */
export async function verifyLiveMcpMarks(
  view: FileView,
  marks: {
    readonly files: readonly string[];
    readonly ruleOn: (file: string) => boolean;
  },
  harness: { readonly layout: PluginLayout; readonly timeoutMs?: number },
): Promise<readonly McpMarkFileErrors[]> {
  const { config } = standaloneMcpFile(view, harness.layout);
  const servers =
    config.kind === "malformed" ? {} : serverConfigs(serversIn(config));
  if (Object.keys(servers).length === 0) return [];
  const live = { servers, timeoutMs: harness.timeoutMs ?? 10000 };
  // One file at a time, never `Promise.all`: each file's check starts the
  // servers its marks name, and N files naming one server must not start N
  // copies at once (a server that cannot run twice would read as unreachable).
  return marks.files
    .filter(marks.ruleOn)
    .reduce<Promise<readonly McpMarkFileErrors[]>>(async (done, file) => {
      const before = await done;
      const errors = await marksOf(view, file, live);
      return errors.length > 0 ? [...before, { file, errors }] : before;
    }, Promise.resolve([]));
}

/** One file's marks checked live; an unreadable file has none. */
async function marksOf(
  view: FileView,
  file: string,
  live: {
    readonly servers: Readonly<Record<string, McpServerConfig>>;
    readonly timeoutMs: number;
  },
): Promise<readonly McpRefError[]> {
  const read = view.read(join(view.root, file));
  return read.kind === "text"
    ? verifyMcpRefs(read.text, { ...live.servers }, live.timeoutMs)
    : [];
}

/** Render the live `vigiles:mcp` mark check (human-readable). */
export function formatMcpMarksReport(
  files: readonly McpMarkFileErrors[],
): string {
  if (files.length === 0) {
    return "Live MCP mark check: every vigiles:mcp mark resolves ✓";
  }
  return [
    "Live MCP mark check:",
    ...files.flatMap((f) =>
      f.errors.map(
        (e) => `  ✗ ${f.file}:${String(e.line)} ${mcpRefMessage(e)}`,
      ),
    ),
  ].join("\n");
}

/**
 * An entry that is not a startable server (no command): it fails to start and
 * is reported as `server-unreachable`, as it was when passed through raw.
 */
const UNSTARTABLE: McpServerConfig = { command: "" };

/** How to start each declared server; one that cannot start keeps its name. */
export function serverConfigs(
  servers: McpServers,
): Readonly<Record<string, McpServerConfig>> {
  return mapValues(servers, (server) =>
    server.kind === "stdio" ? server.config : UNSTARTABLE,
  );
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
