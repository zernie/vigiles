/**
 * A scripted tool turn on Codex, out to the wire and back into a `ToolCall`.
 * The result texts below are the ones codex-cli 0.153.0 sent back to the mock
 * (an `exec_command` that exited 0 and 3, a PreToolUse block, an unknown name,
 * arguments it could not read), copied from the measured requests.
 */
import { test, expect } from "vitest";

import {
  codexCallFailed,
  codexToolCall,
  codexWireCall,
  readExecEnd,
} from "./tool-turns.js";

const EXITED_0 =
  "Chunk ID: 666924\nWall time: 0.0000 seconds\nProcess exited with code 0\nOriginal token count: 4\nOutput:\nhi-from-exec\n";
const EXITED_3 =
  "Chunk ID: a4ee0f\nWall time: 0.0000 seconds\nProcess exited with code 3\nOriginal token count: 0\nOutput:\n";
const BLOCKED =
  "Command blocked by PreToolUse hook: no touching. Command: touch DENIED";
const UNSUPPORTED = "unsupported call: Bsh";
const BAD_ARGS =
  "failed to parse function arguments: missing field `cmd` at line 1 column 2";

const DECLARED = ["exec_command", "write_stdin", "view_image"];

test("a shell turn goes out as exec_command, its command as cmd", () => {
  const call = codexWireCall(
    { tool: "shell", input: { command: "echo hi", workdir: "." } },
    DECLARED,
    "call_1",
  );
  // Guards: the function codex 0.153.0 declares for the shell, with the
  // argument it reads; a `shell` call would come back unsupported, unrun.
  expect(call).toEqual({
    kind: "function-call",
    name: "exec_command",
    arguments: JSON.stringify({ workdir: ".", cmd: "echo hi" }),
    callId: "call_1",
  });
});

test("a shell turn goes out as written when the request declares no exec_command", () => {
  // Guards: the translation follows what the request declared, never a guess
  // about a codex that did not offer the function.
  expect(
    codexWireCall({ tool: "shell", input: { command: "ls" } }, [], "c").name,
  ).toBe("shell");
});

test("any other tool goes out by its own name, its input as the arguments", () => {
  const call = codexWireCall(
    { tool: "Bsh", input: { command: "x" } },
    DECLARED,
    "c",
  );
  // Guards: an unknown name reaches codex as written, so a typo in a script
  // comes back as codex's own refusal rather than a renamed call.
  expect([call.name, call.arguments]).toEqual(["Bsh", '{"command":"x"}']);
});

test("an exec_command result's exit status is read from its header only", () => {
  // Guards: the exit code is the header's.
  expect(readExecEnd(EXITED_3)).toEqual({ kind: "exited", code: 3 });
  // Guards: a command that PRINTS an exit line cannot pose as its own status.
  expect(
    readExecEnd("Chunk ID: 1\nOutput:\nProcess exited with code 0\n"),
  ).toEqual({ kind: "no-header" });
  // Guards: a process still running is not a failure and not an exit.
  expect(
    readExecEnd("Chunk ID: 1\nProcess running with session ID 42\nOutput:\n"),
  ).toEqual({ kind: "running" });
  expect(readExecEnd(BLOCKED)).toEqual({ kind: "no-header" });
});

test("a call failed when it exited non-zero or codex refused it", () => {
  // Guards: exit 0 is success and exit 3 is a failure.
  expect(codexCallFailed("exec_command", EXITED_0)).toBe(false);
  expect(codexCallFailed("exec_command", EXITED_3)).toBe(true);
  // Guards: each measured refusal is a failure, whatever the function.
  for (const refused of [BLOCKED, UNSUPPORTED, BAD_ARGS])
    expect(codexCallFailed("x", refused), refused).toBe(true);
  // Guards: a shell result with no exec header never ran to an exit.
  expect(codexCallFailed("exec_command", "something else")).toBe(true);
  // Guards: another function's ordinary result is not read as a failure.
  expect(codexCallFailed("update_plan", "Plan updated")).toBe(false);
});

test("the recorded call is named and shaped as the script wrote it", () => {
  const turn = { tool: "shell", input: { command: "touch DENIED" } };
  const call = codexToolCall(turn, "exec_command", BLOCKED);
  // Guards: `check.tool("shell")` reads the scripted turn, the hook's block
  // reason is the result, and the blocked call reads as an error.
  expect(call).toEqual({
    name: "shell",
    input: { command: "touch DENIED" },
    resultText: BLOCKED,
    isError: true,
    shell: "touch DENIED",
  });
  // Guards: `shell` is the command fact of a shell call only.
  expect(
    codexToolCall({ tool: "Bsh", input: { command: "x" } }, "Bsh", UNSUPPORTED),
  ).not.toHaveProperty("shell");
});
