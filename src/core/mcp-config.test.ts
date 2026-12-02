/**
 * MCP-config detector suite (vitest). A server is reachable via a `command`
 * (stdio) or a `url` (http/sse); neither → it can't start. Entries go through
 * the real config parser first, as they do in scan, so the check never sees raw
 * JSON.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { serverIssues } from "./mcp-config.js";
import { mcpServersFileOf, serversIn } from "./mcp-servers-file.js";

const parsed = (mcpServers: Record<string, unknown>) =>
  serversIn(
    mcpServersFileOf(
      { kind: "text", text: JSON.stringify({ mcpServers }) },
      "json",
    ),
  );

test("a stdio (command) and an http (url) server both pass", () => {
  // Guards: the two ways to reach a server are both accepted.
  assert.deepEqual(
    serverIssues(
      parsed({
        local: { command: "node", args: ["s.js"] },
        remote: { url: "https://example.com/sse", type: "sse" },
      }),
    ),
    [],
  );
});

test("a server with neither command nor url is flagged", () => {
  const issues = serverIssues(parsed({ broken: { args: ["x"] } }));
  // Guards: the issue names the server it is about.
  assert.deepEqual(
    issues.map((i) => [i.kind, "server" in i ? i.server : i.file]),
    [["server", "broken"]],
  );
  // Guards: the message says what it costs.
  assert.match(issues[0].message, /can't start/);
});

test("a non-object entry is flagged", () => {
  const issues = serverIssues(parsed({ weird: "just-a-string" }));
  // Guards: a string entry is one issue, worded as not an object.
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /not a config object/);
});

test("an empty command/url string doesn't count", () => {
  // Guards: an empty command starts nothing.
  assert.equal(serverIssues(parsed({ s: { command: "" } })).length, 1);
});

test("a command with a wrongly typed field is not reported here", () => {
  // Guards: the check stays as narrow as before; only the live check sees it.
  assert.deepEqual(
    serverIssues(parsed({ s: { command: "node", args: "s.js" } })),
    [],
  );
});
