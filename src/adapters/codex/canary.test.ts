import { expect, test } from "vitest";

import { buildCanary } from "../../core/canary.js";
import { codexCanaryTable } from "./canary.js";
import { codexHookProtocol } from "./hook-protocol.js";

const CTX = { startDir: "/repo", scratchFile: "/scratch/c.txt" };

test("the protocol carries the canary table", () => {
  expect(codexHookProtocol.canary).toBe(codexCanaryTable);
});

test("the shell tool, under either name, gets a harmless `true`", () => {
  for (const tool of ["Bash", "shell"]) {
    const c = buildCanary(
      {
        hook_event_name: "PreToolUse",
        tool_name: tool,
        tool_input: { command: "rm -rf /" },
      },
      codexCanaryTable,
      CTX,
    );
    expect(c.kind === "canary" ? c.event.tool_input : "none").toEqual({
      command: "true",
    });
  }
});

test("any other tool gets the weak canary", () => {
  const c = buildCanary(
    {
      hook_event_name: "PreToolUse",
      tool_name: "apply_patch",
      tool_input: { patch: "x" },
    },
    codexCanaryTable,
    CTX,
  );
  expect(c.kind === "canary" ? c.event.tool_input : "none").toEqual({});
});
