import { expect, test } from "vitest";

import {
  buildCanary,
  WEAK_CANARY_TABLE,
  type HookCanaryTable,
} from "./canary.js";

const TABLE: HookCanaryTable = {
  toolEvents: ["Pre"],
  postToolEvents: ["Post"],
  promptEvents: ["Prompt"],
  stopEvents: ["Halt"],
  toolInput: (tool, ctx) =>
    tool === "Shell" ? { command: "true", at: ctx.startDir } : undefined,
};
const CTX = { startDir: "/repo", scratchFile: "/scratch/c.txt" };
const SESSION = {
  session_id: "s1",
  transcript_path: "/t.jsonl",
  cwd: "/repo",
  permission_mode: "default",
};

test("a tool event keeps every session field and swaps only the payload", () => {
  // Guards: a hook keyed on cwd or session_id sees the same session in its canary.
  const c = buildCanary(
    {
      ...SESSION,
      hook_event_name: "Pre",
      tool_name: "Shell",
      tool_input: { command: "rm -rf /" },
    },
    TABLE,
    CTX,
  );
  expect(c).toEqual({
    kind: "canary",
    event: {
      ...SESSION,
      hook_event_name: "Pre",
      tool_name: "Shell",
      tool_input: { command: "true", at: "/repo" },
    },
  });
});

test("an unknown tool gets the weak canary, an empty input", () => {
  const c = buildCanary(
    { hook_event_name: "Pre", tool_name: "mcp__x", tool_input: { a: 1 } },
    TABLE,
    CTX,
  );
  expect(c.kind === "canary" ? c.event.tool_input : "none").toEqual({});
});

test("a post-tool event also gets a successful response", () => {
  const c = buildCanary(
    { hook_event_name: "Post", tool_name: "Shell", tool_response: { x: 1 } },
    TABLE,
    CTX,
  );
  expect(c.kind === "canary" ? c.event.tool_response : "none").toEqual({
    success: true,
  });
});

test("prompt and stop events get their harmless payloads", () => {
  const p = buildCanary(
    { hook_event_name: "Prompt", prompt: "delete it all" },
    TABLE,
    CTX,
  );
  expect(p.kind === "canary" ? p.event.prompt : "none").toBe("hello");
  const s = buildCanary(
    { hook_event_name: "Halt", stop_hook_active: true },
    TABLE,
    CTX,
  );
  expect(s.kind === "canary" ? s.event.stop_hook_active : "none").toBe(false);
});

test("an event that cannot block gets no canary", () => {
  // Guards: a deny there has no effect, so there is nothing to vouch for.
  expect(buildCanary({ hook_event_name: "SessionStart" }, TABLE, CTX)).toEqual({
    kind: "none",
  });
});

test("the weak table makes every tool canary empty", () => {
  const c = buildCanary(
    {
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "x" },
    },
    WEAK_CANARY_TABLE,
    CTX,
  );
  expect(c.kind === "canary" ? c.event.tool_input : "none").toEqual({});
});
