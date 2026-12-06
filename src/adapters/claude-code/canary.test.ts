import { expect, test } from "vitest";

import { buildCanary } from "../../core/canary.js";
import { claudeCodeCanaryTable } from "./canary.js";
import { claudeCodeHookProtocol } from "./hook-protocol.js";

const CTX = { startDir: "/repo", scratchFile: "/scratch/vigiles-canary.txt" };

test("the protocol carries the canary table", () => {
  expect(claudeCodeHookProtocol.canary).toBe(claudeCodeCanaryTable);
});

test.each<[string, Record<string, unknown>]>([
  ["Bash", { command: "true", description: "vigiles canary" }],
  ["Read", { file_path: "/repo" }],
  ["Write", { file_path: "/scratch/vigiles-canary.txt", content: "canary" }],
  ["WebFetch", { url: "https://example.com/", prompt: "vigiles canary" }],
])("a %s call gets a harmless input", (tool, want) => {
  // Guards: the canary never carries the case's own (dangerous) payload.
  const c = buildCanary(
    {
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: { command: "rm -rf /" },
    },
    claudeCodeCanaryTable,
    CTX,
  );
  expect(c.kind === "canary" ? c.event.tool_input : "none").toEqual(want);
});

test("PermissionRequest is a tool event; SessionStart cannot block", () => {
  expect(
    buildCanary(
      { hook_event_name: "PermissionRequest", tool_name: "Bash" },
      claudeCodeCanaryTable,
      CTX,
    ).kind,
  ).toBe("canary");
  expect(
    buildCanary({ hook_event_name: "SessionStart" }, claudeCodeCanaryTable, CTX)
      .kind,
  ).toBe("none");
});
