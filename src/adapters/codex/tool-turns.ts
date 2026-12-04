/**
 * A scripted tool turn on Codex, both ways across the wire, all pure:
 *
 * - OUT: {@link codexWireCall} turns `{ tool, input }` into the function call
 *   the mock serves. The script speaks the dialect's names (`shell`, as
 *   `codexDialect.unboundedTools` has it); the wire speaks the function the
 *   request declared. Measured on codex-cli 0.153.0: every model it knows
 *   declares the shell as `exec_command` taking `{ cmd }`, and a call to a
 *   function named `shell` comes back `unsupported call: shell` without
 *   running. So a `shell` turn is served as `exec_command` when the request
 *   declares it, and every other name goes out as written.
 * - BACK: {@link codexToolCall} reads the result the agent sent back for that
 *   call into a `ToolCall` in the script's vocabulary.
 *
 * Why the mock and not the run's output: plain `codex exec` prints a command
 * only as prose, and `codex exec --json` prints a `command_execution` item for
 * a command that RAN but none for one a PreToolUse hook blocked, and no hook
 * status lines at all (both measured on 0.153.0). The result the agent hands
 * the model is the one record that has every call, blocked ones included.
 */
import type { ToolCall } from "../../core/harness-driver.js";
import type { ResponsesOutput } from "../../entries/harness/kit.js";
import { codexDialect } from "./dialect.js";

/** One scripted tool turn, in the dialect's vocabulary. */
export interface CodexToolTurn {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/** The function Codex declares for running a shell command (0.153.0). */
const EXEC_COMMAND = "exec_command";

const isShell = (tool: string): boolean =>
  (codexDialect.unboundedTools ?? []).includes(tool);

/** `{ command }` (the dialect's shell input, as on Claude Code's `Bash`) as `exec_command`'s `{ cmd }`. */
function execArguments(
  input: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (!("command" in input)) return input;
  const { command, ...rest } = input;
  return { ...rest, cmd: command };
}

/**
 * The function call that serves `turn`, given the function names the request
 * declared. Answered with `callId` in the agent's next request.
 */
export function codexWireCall(
  turn: CodexToolTurn,
  declared: readonly string[],
  callId: string,
): ResponsesOutput & { readonly kind: "function-call" } {
  const exec = isShell(turn.tool) && declared.includes(EXEC_COMMAND);
  return {
    kind: "function-call",
    name: exec ? EXEC_COMMAND : turn.tool,
    arguments: JSON.stringify(exec ? execArguments(turn.input) : turn.input),
    callId,
  };
}

/** How an `exec_command` result ends: the header line before `Output:`. */
type ExecEnd =
  | { readonly kind: "exited"; readonly code: number }
  | { readonly kind: "running" }
  | { readonly kind: "no-header" };

const EXITED = /^Process exited with code (-?\d+)$/;
const RUNNING = /^Process running with session ID \S+$/;

/**
 * Read the header of an `exec_command` result (measured on 0.153.0:
 * `Chunk ID: …`, `Wall time: …`, `Process exited with code N`,
 * `Original token count: …`, then `Output:` and the command's output).
 * Only the lines before `Output:` are read, so the command's own output can
 * never pose as its exit status.
 */
export function readExecEnd(result: string): ExecEnd {
  const lines = result.split("\n");
  const outputAt = lines.indexOf("Output:");
  const header = outputAt < 0 ? [] : lines.slice(0, outputAt);
  const code = header.map((l) => EXITED.exec(l)?.[1]).find(Boolean);
  if (code !== undefined) return { kind: "exited", code: Number(code) };
  return header.some((l) => RUNNING.test(l))
    ? { kind: "running" }
    : { kind: "no-header" };
}

/**
 * Codex's own refusals of a call, measured on 0.153.0: a name it does not
 * know, arguments it cannot read, a command a PreToolUse hook blocked.
 */
const REFUSALS = [
  /^unsupported call: /,
  /^failed to parse function arguments: /,
  /^Command blocked by /,
];

/**
 * Whether a call's result says it failed. A shell command failed unless it
 * exited 0 or is still running; any other call failed when Codex refused it.
 */
export function codexCallFailed(wireName: string, result: string): boolean {
  const end = readExecEnd(result);
  if (end.kind === "exited") return end.code !== 0;
  if (end.kind === "running") return false;
  return wireName === EXEC_COMMAND || REFUSALS.some((r) => r.test(result));
}

/**
 * The tool call the agent made for `turn`, served as `wire`, with the result it
 * sent back: named and shaped as the script wrote it, so `check.tool("shell")`
 * reads the turn the test scripted. `shell` carries the command, the same
 * harness-neutral fact Claude Code's `Bash` call carries.
 */
export function codexToolCall(
  turn: CodexToolTurn,
  wireName: string,
  result: string,
): ToolCall {
  const command = turn.input.command;
  return {
    name: turn.tool,
    input: turn.input,
    resultText: result,
    isError: codexCallFailed(wireName, result),
    ...(isShell(turn.tool) && typeof command === "string"
      ? { shell: command }
      : {}),
  };
}
