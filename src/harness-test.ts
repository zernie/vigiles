/**
 * vigiles — deterministic Claude Code harness testing.
 *
 * Test what your *harness* does — hooks, settings, skills, instruction files —
 * without paying for or depending on a real model. `runHarnessTest` spins up the
 * real `claude` CLI (so your real hooks and settings fire exactly as in
 * production) but points it at a scripted mock model (`src/mock-model.ts`), so
 * the agent's turns are fixed and the outcome is reproducible. No API key, no
 * cost, CI-friendly.
 *
 *   const r = await runHarnessTest(claudeCodeAdapter, {
 *     project: { dir: "." },             // the repo as it ships, byte-copied
 *     model: scriptModel([
 *       { tool: "Bash", input: { command: "git push --force" } },
 *       { text: "done" },
 *     ]),
 *   });
 *   expect(r).toPass(check.hook("PreToolUse", { blocked: true }));
 *
 * The "steps" are the scripted model turns — their real home is deterministic
 * harness testing, not production enforcement.
 *
 * Note: the mock drives Bash and Stop hooks, and — verified on claude 2.1.169 —
 * the Edit/Write tools too (allowlisted past the permission prompt), so their
 * PreToolUse/PostToolUse hooks fire in this tier. The events the mock can't
 * trigger (PreCompact / Notification / SessionEnd / SubagentStop) belong to the
 * `runHook` unit tier.
 */
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import * as Result from "effect/Result";

import type { HarnessAdapter } from "./core/adapter.js";
import type {
  HarnessTestDriver,
  HarnessDriverContext,
  HarnessMockHandle,
  ToolCall,
  HookFacts,
  HookFire,
  LoadFacts,
  ParsedRun,
  ModelTurn,
  ModelRequest,
} from "./core/harness-driver.js";
import {
  parseHarnessTestSpec,
  type HarnessTestSpec,
  type TestableAdapter,
} from "./core/harness-test-spec.js";
import type { WorldHost } from "./core/world-host.js";
import { WorkspaceRefusalError } from "./core/world-refusal.js";
import {
  buildHarnessWorld,
  type BuiltWorld,
  type LoadedExtension,
} from "./harness-world-run.js";
import { stoppedAction } from "./run-hook.js";
import type { Trace, SubagentTrace } from "./core/eval-driver.js";
// `Trace`/`SubagentTrace` moved to `core/eval-driver.ts` so a core PORT
// (`HarnessLiveDriver.firedFor`) can take a trace — the core may not import
// this module. Re-exported here unchanged.
export type { Trace, SubagentTrace } from "./core/eval-driver.js";
import { assertHarnessTestable } from "./adapter-conformance.js";
import { recordCheck } from "./check-count.js";
import { overrunMessageFor } from "./core/script-overrun.js";
import { probeTrace } from "./coverage-probe.js";

import { claudeCodeRuntime } from "./adapters/claude-code/runtime.js";

import { startMock, scriptUnconsumedWarning } from "./mock-model.js";
import {
  parseReplies,
  replyFacts,
  reachedModel,
  bashCommandOf,
  loadFacts,
  observeHooksWith,
  streamSkillFacts,
} from "./adapters/claude-code/replies.js";

/** Re-exported for the eval tier's parser, which reads the same stream. */
export { parseReplies, replyFacts, reachedModel, streamSkillFacts };
import { defaultAdapter } from "./adapter-registry.js";
import { planStyleRun, styleReached } from "./core/output-style.js";
import { scrubbedRunEnv } from "./core/run-env.js";
import type {
  Confiner,
  ConfineRequest,
  ConfineResult,
} from "./core/confine.js";
import {
  confinedAgentCommand,
  decideSandbox,
  type SandboxMode,
} from "./sandbox.js";

export { scriptModel } from "./mock-model.js";
export type {
  ModelTurn,
  ModelRequest,
  ToolCall,
  HookFire,
  HarnessTestDriver,
} from "./core/harness-driver.js";
export { decideSandbox, specTrusted, type SandboxMode } from "./sandbox.js";
export type {
  HarnessTestSpec,
  TestableAdapter,
  TextTurn,
  ToolTurn,
  Refused,
} from "./core/harness-test-spec.js";
export type { LoadedExtension } from "./harness-world-run.js";

/**
 * What a harness test ran on: the tree digest of the project copy, and each
 * extension's snapshot with its own digest (an in-project extension shares the
 * project's).
 *
 * @public
 */
export interface HarnessTestSubject {
  readonly digest: string;
  readonly extensions: readonly LoadedExtension[];
}

/**
 * What `runHarnessTest` returns: the agent's trace plus the exit code, output,
 * the throwaway project and HOME it ran in, and what the harness reported
 * loading. Assert on it with the `check` helpers, and call `cleanup` (or use
 * `await using`) when done.
 *
 * @public
 */
export interface HarnessTestResult extends Trace {
  readonly exitCode: number;
  readonly stdout: string;
  /** Hook block messages and diagnostics land here. */
  readonly stderr: string;
  /** The project copy: the agent's working directory. */
  readonly cwd: string;
  /** The throwaway HOME the run used, beside the copy and never inside it. */
  readonly home: string;
  /** What the run ran on (see {@link HarnessTestSubject}). */
  readonly subject: HarnessTestSubject;
  /** What the harness reports it loaded, one fact per field. */
  readonly loaded: LoadFacts;
  /** Which hooks fired, as the adapter can tell (see `HookFacts`). */
  readonly hooks: HookFacts;
  /** Number of model turns the agent took (mock turns served). */
  readonly turns: number;
  /**
   * Remove the run's directory (the copy, HOME and the extension snapshots).
   * Call it in a `finally`, or let `await using` call it for you (below).
   */
  cleanup(): void;
  /**
   * The same cleanup, for explicit resource management:
   * `await using r = await runHarnessTest(adapter, spec)` removes the directory
   * when `r` leaves scope, even when an assertion throws. Needs TypeScript 5.2+
   * (which lowers the syntax) or Node 24+ for plain `.mjs`; on older Node call
   * `cleanup()` in a `finally`.
   */
  [Symbol.asyncDispose](): Promise<void>;
}

/**
 * The cleanup half of a run result: one removal, reachable as `cleanup()` and
 * as `Symbol.asyncDispose`, so `await using` and a `finally` do the same thing.
 */
export function disposableRun(
  cwd: string,
): Pick<HarnessTestResult, "cleanup" | typeof Symbol.asyncDispose> {
  const cleanup = (): void => {
    rmSync(cwd, { recursive: true, force: true });
  };
  return {
    cleanup,
    [Symbol.asyncDispose]: (): Promise<void> => {
      cleanup();
      return Promise.resolve();
    },
  };
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => {
      if (typeof b === "string") return b;
      const t = (b as { text?: unknown }).text;
      return typeof t === "string" ? t : "";
    })
    .join("");
}

/**
 * Parse `--output-format stream-json` (the run's captured stream) into the
 * tools the agent invoked, each joined to its result by id. Returns [] for the
 * non-stream `json` output. The seam that lets a test assert on the agent's
 * actions, not a brittle stdout substring.
 *
 * @public
 */
export function parseToolCalls(streamJson: string): ToolCall[] {
  const uses: { id: string; name: string; input: unknown }[] = [];
  const results = new Map<string, { text: string; isError: boolean }>();
  for (const line of streamJson.split("\n")) {
    if (!line.trim()) continue;
    let evt: { message?: { content?: unknown } };
    try {
      evt = JSON.parse(line) as { message?: { content?: unknown } };
    } catch {
      continue;
    }
    const content = evt.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content as Array<Record<string, unknown>>) {
      if (b.type === "tool_use" && typeof b.name === "string") {
        const id = typeof b.id === "string" ? b.id : "";
        uses.push({ id, name: b.name, input: b.input });
      } else if (b.type === "tool_result") {
        const id = typeof b.tool_use_id === "string" ? b.tool_use_id : "";
        results.set(id, {
          text: contentText(b.content),
          isError: b.is_error === true,
        });
      }
    }
  }
  return uses.map((u) => toolCallOf(u, results.get(u.id)));
}

/** One parsed tool use joined to its result, with the shell fact the adapter reads. */
function toolCallOf(
  use: { readonly name: string; readonly input: unknown },
  result: { readonly text: string; readonly isError: boolean } | undefined,
): ToolCall {
  const shell = bashCommandOf(use.name, use.input);
  return {
    name: use.name,
    input: use.input,
    resultText: result?.text ?? "",
    isError: result?.isError ?? false,
    ...(shell === undefined ? {} : { shell }),
  };
}

/**
 * Recover sub-agent runs as nested traces. A subagent-dispatch tool call (the
 * `Agent` tool on the live CLI — older docs say `Task` — carrying an
 * `input.subagent_type`) spawns a subagent whose own events the CLI tags with a
 * top-level `parent_tool_use_id` = the dispatch tool-use id. We group those
 * tagged tool calls under their dispatch, keyed by `subagent_type`. **Schema
 * verified against real claude output** (`parent_tool_use_id` sibling of
 * `message`, `subagent_type` in the dispatch input; tool named `Agent`) — the
 * same `message.content` line shape `parseToolCalls` consumes, and we match the
 * input field NOT the tool name so a future rename can't break it. Pure; empty
 * for a harness that doesn't emit `parent_tool_use_id` (e.g. Codex).
 */
export function parseSubagents(streamJson: string): SubagentTrace[] {
  const tasks = new Map<string, string>(); // dispatch id → subagent name
  const dispatchOutput = new Map<string, string>(); // dispatch id → returned text
  const byParent = new Map<
    string,
    {
      uses: { id: string; name: string; input: unknown }[];
      results: Map<string, { text: string; isError: boolean }>;
    }
  >();
  const groupFor = (
    parent: string,
  ): {
    uses: { id: string; name: string; input: unknown }[];
    results: Map<string, { text: string; isError: boolean }>;
  } => {
    let g = byParent.get(parent);
    if (!g) {
      g = { uses: [], results: new Map() };
      byParent.set(parent, g);
    }
    return g;
  };

  for (const line of streamJson.split("\n")) {
    if (!line.trim()) continue;
    let evt: { message?: { content?: unknown }; parent_tool_use_id?: unknown };
    try {
      evt = JSON.parse(line) as typeof evt;
    } catch {
      continue;
    }
    const content = evt.message?.content;
    if (!Array.isArray(content)) continue;
    const parent =
      typeof evt.parent_tool_use_id === "string"
        ? evt.parent_tool_use_id
        : undefined;
    for (const b of content as Array<Record<string, unknown>>) {
      if (b.type === "tool_use" && typeof b.name === "string") {
        const id = typeof b.id === "string" ? b.id : "";
        if (!parent) {
          // A subagent dispatch is any top-level tool_use whose input carries a
          // `subagent_type` — the dispatch tool is named "Agent" on the live CLI
          // (older docs say "Task"), so match the input field, NOT the tool name,
          // to survive the rename. Confirmed against real claude output. CC NOTE:
          // under `--plugin-dir` the value is NAMESPACED `plugin:agent` (captured
          // "reviewer-spec:code-reviewer"); the bare agent name is matched in the
          // `subagent()` check (src/check.ts), so the full id is preserved here.
          const sub = (b.input as { subagent_type?: string })?.subagent_type;
          if (typeof sub === "string") tasks.set(id, sub);
        }
        if (parent)
          groupFor(parent).uses.push({ id, name: b.name, input: b.input });
      } else if (b.type === "tool_result") {
        const id = typeof b.tool_use_id === "string" ? b.tool_use_id : "";
        if (parent) {
          groupFor(parent).results.set(id, {
            text: contentText(b.content),
            isError: b.is_error === true,
          });
        } else if (id) {
          // A top-level tool_result whose id is a subagent dispatch is the SUB's
          // RETURN to the orchestrator (where a result() vigiles:ok/err block
          // lands). Record it; matched to its dispatch by id below.
          dispatchOutput.set(id, contentText(b.content));
        }
      }
    }
  }

  const out: SubagentTrace[] = [];
  for (const [taskId, name] of tasks) {
    const g = byParent.get(taskId);
    const toolCalls = (g?.uses ?? []).map((u) =>
      toolCallOf(u, g?.results.get(u.id)),
    );
    out.push({ name, toolCalls, output: dispatchOutput.get(taskId) ?? "" });
  }
  return out;
}

/**
 * The terminal `result` event — present in BOTH `--output-format` shapes (a
 * `{type:"result", …}` line in stream-json, the single object in `json`), or
 * null. The seam for the final answer + turn count without parsing twice.
 */
export function parseResultEvent(
  stdout: string,
): Record<string, unknown> | null {
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (evt.type === "result") return evt;
  }
  return null;
}

/** The agent's final answer text from a transcript / result object, or "". */
export function parseOutput(stdout: string): string {
  const result = parseResultEvent(stdout)?.result;
  return typeof result === "string" ? result : "";
}

/**
 * The hooks that fired, recorded from the CLI's `hook_response` stream events
 * (`--output-format stream-json`). Each carries the hook name/event, its exit
 * code, and whether it blocked — the honest record vs. inferring from marker
 * files. Returns [] for the non-stream `json` output (no per-hook events).
 */
function toHookFire(evt: Record<string, unknown>): HookFire {
  const exitCode =
    typeof evt.exit_code === "number" ? evt.exit_code : undefined;
  const event = text(evt.hook_event);
  return {
    name: text(evt.hook_name),
    event,
    exit:
      exitCode === undefined
        ? { reported: false }
        : { reported: true, code: exitCode },
    blocked: stoppedAction(
      { event, exitCode: exitCode ?? 0, stdout: text(evt.stdout) },
      // The stream parsed here is the default adapter's (`hook_response`).
      defaultAdapter.hookProtocol,
    ),
    output: text(evt.output),
  };
}

/** A stream-event field as text, "" when absent or not a string. */
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * The hooks a run fired, for a reader that needs the list. Throws when the run
 * could not show hooks, so "cannot tell" never reads as "none fired".
 */
export function firedHooks(facts: HookFacts): readonly HookFire[] {
  if (facts.observable) return facts.fired;
  throw new Error(
    `hooks are not observable in this ${facts.harness} run: ${facts.why}`,
  );
}

/**
 * The eval tier's hook facts: the same stream and the same init gate as the
 * harness tier, so a run whose hooks never streamed is never "none fired".
 */
export function streamHookFacts(stdout: string): HookFacts {
  return observeHooksWith(parseHooks)({
    stdout,
    stderr: "",
    version: "",
    declared: [],
  });
}

export function parseHooks(stdout: string): HookFire[] {
  const hooks: HookFire[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (evt.type === "system" && evt.subtype === "hook_response") {
      hooks.push(toHookFire(evt));
    }
  }
  return hooks;
}

/**
 * The first `claude` that has `--tools` (print mode). Found by diffing the
 * published `@anthropic-ai/claude-code` tarballs: 2.0.30 has no such option,
 * 2.0.31 does (the changelog does not list it; its 2.1.0 entry only extends the
 * flag to interactive mode).
 */
const TOOLS_FLAG_MIN_CLAUDE = "2.0.31";
/**
 * The `claude` flag that puts each hook's `hook_response` event in the stream.
 * Without it `r.hooks` is empty unless the caller's own env turns the events on
 * (#770).
 */
// eslint-disable-next-line local/no-rule-ids -- a Claude Code CLI flag that contains the words of a rule id, not the rule
export const HOOK_EVENTS_FLAG = "--include-hook-events";
/** The first Claude Code release with {@link HOOK_EVENTS_FLAG} (bisected over the published tarballs: 2.1.87 lacks it). */
const HOOK_EVENTS_FLAG_MIN_CLAUDE = "2.1.89";

/**
 * The names `--tools` takes for a `tools` list: trimmed and deduplicated.
 * `--allowedTools` takes permission rules (`Bash(git *)`); `--tools` takes tool
 * NAMES, and a rule there makes the CLI offer no tools at all. Reducing it to
 * `Bash` would offer more than the author wrote, so a rule is refused: it
 * belongs in `allowedTools`. Pure.
 */
export function toolAvailabilityList(
  tools: readonly string[],
): readonly string[] {
  const names = tools.map((entry) => entry.trim()).filter((n) => n !== "");
  const rule = names.find((name) => name.includes("("));
  if (rule !== undefined) {
    throw new Error(
      `tools takes bare tool names, and "${rule}" is a permission rule — put the rule in allowedTools and the name ("${rule.replace(/\(.*$/, "")}") in tools`,
    );
  }
  return [...new Set(names)];
}

/**
 * A scripted call to a tool an EXPLICIT `tools` list leaves out. The CLI answers
 * it with "No such tool available" and the run goes on, so a test that scripts
 * the call and then asserts on something else passes over a step that never
 * happened. A tool that exists but is not in `allowedTools` is NOT this: the CLI
 * refuses it for permission, which is a result a test can assert on. Returns the
 * message to throw, or undefined. MCP tools are not built-ins, so `--tools` does
 * not withhold them and they are skipped. Pure.
 */
export function unofferedScriptedTool(
  model: readonly ModelTurn[],
  tools: readonly string[] | undefined,
): string | undefined {
  if (tools === undefined) return undefined;
  const exist = toolAvailabilityList(tools);
  const at = model.findIndex(
    (t) =>
      t.tool !== undefined &&
      !t.tool.startsWith("mcp__") &&
      !exist.includes(t.tool),
  );
  return at < 0
    ? undefined
    : `scripted call to "${model[at]?.tool ?? ""}" on turn ${String(at + 1)}, but this run's tools are only: ${exist.join(", ")} — add it to tools`;
}

/**
 * The agent's own tool results, read off the requests it sent back to the model,
 * that say a scripted tool does not exist. The CLI answers an unknown name
 * (`Bsh` for `Bash`, an `mcp__` server that is not configured) with an error
 * RESULT and carries on, exit 0, so a test that asserts "the call errored and
 * left no side effect" passes on a typo. `tools` cannot catch it: the pre-flight
 * skips `mcp__` names and only runs when `tools` is given. Side-channel requests
 * are the CLI's own bookkeeping and are not read. Returns the message to throw,
 * or undefined. Pure.
 *
 * Only the BARE name counts (#666, measured on 2.1.335): an unknown name comes
 * back as `No such tool available: Bsh`, while a tool that exists but is not
 * offered here comes back with a sentence after it, and that refusal is a
 * result a test asserts on. Seen so far: `Bash. Bash is disabled for this
 * session, in subagents as well as here.` (a `permissions.deny` rule) and
 * `Bash. Bash is not among the tools available here. Continue with the tools
 * you have.` (a skill's fenced subagent without Bash). Anything after the name
 * therefore reads as "known, not offered", so a new CLI wording misses toward
 * silence instead of turning a correct fence or deny test red.
 */
export function noSuchToolMessage(
  model: readonly ModelTurn[],
  requests: readonly ModelRequest[],
): string | undefined {
  // The CLI's own wording, inside its error wrapper, for a name the script
  // calls: the agent calls tools only from the script, so the same words in the
  // prompt or in a hook's injected text are not a result of this run.
  const said = requests
    .filter((r) => r.sideChannel !== true)
    .flatMap((r) => r.messages)
    .flatMap((m) => [...m.text.matchAll(NO_SUCH_TOOL)].map((x) => x[1] ?? ""));
  const hit = [
    ...new Set(model.flatMap((t) => (t.tool === undefined ? [] : [t.tool]))),
  ].find((name) => said.some((rest) => unknownToolNamed(name, rest)));
  if (hit === undefined) return undefined;
  const at = model.findIndex((t) => t.tool === hit);
  const turn = at < 0 ? "" : ` on turn ${String(at + 1)}`;
  return `scripted call to "${hit}"${turn}: the CLI answered "No such tool available: ${hit}", so the call never ran and the test would carry on over a step that did not happen. Check the name for a typo; an mcp__ tool also needs its server configured in the fixture.`;
}

/** The text after "No such tool available: " inside the CLI's error wrapper. */
const NO_SUCH_TOOL =
  /<tool_use_error>Error: No such tool available: ([^<]*)<\/tool_use_error>/g;

/**
 * Whether `rest` (the text after "No such tool available: ") says the tool
 * `name` is unknown: exactly the bare name, nothing after it. Pure.
 */
function unknownToolNamed(name: string, rest: string): boolean {
  return rest === name;
}

/**
 * A run on a `claude` older than 2.1.89 exits at argument parsing on
 * {@link HOOK_EVENTS_FLAG}. Same shape as {@link unsupportedToolsFlag}. Pure.
 */
export function unsupportedHookEventsFlag(stderr: string): string | undefined {
  return stderr.includes(`unknown option '${HOOK_EVENTS_FLAG}'`)
    ? `this \`claude\` does not know \`${HOOK_EVENTS_FLAG}\`, which runHarnessTest passes on every run so \`r.hooks\` records each hook. Update Claude Code to ${HOOK_EVENTS_FLAG_MIN_CLAUDE} or newer. Running without it would report no hook firing whatever the hooks did.`
    : undefined;
}

/**
 * A run on a `claude` that predates `--tools` exits at argument parsing, and
 * commander's "unknown option" says nothing about WHY vigiles passed it. Returns
 * the message to throw, or undefined when the run did not die that way. Pure.
 */
export function unsupportedToolsFlag(stderr: string): string | undefined {
  return /unknown option '--tools'/.test(stderr)
    ? `this \`claude\` does not know \`--tools\`, which runHarnessTest passes for the \`tools\` field (which tools exist). Update Claude Code to ${TOOLS_FLAG_MIN_CLAUDE} or newer. Running without it would hand the agent every tool while the test reads as if it were restricted.`
    : undefined;
}

/**
 * The `claude` CLI argv for a harness run (shared by the direct and sandboxed
 * paths). The stream is always on, with the hook-event flag, so whether hook
 * events are observable is a fact of the run, never a caller's choice. Each
 * extension snapshot is one `--plugin-dir`. `ANTHROPIC_BASE_URL` is set by the
 * caller's environment / wrapper, not here. Pure, so the arg shape is
 * unit-tested.
 */
export function buildClaudeArgs(
  ctx: Pick<
    HarnessDriverContext,
    "prompt" | "tools" | "allowedTools" | "extensions"
  >,
): string[] {
  const approved = ctx.allowedTools ?? ["Read", "Edit", "Write", "Bash"];
  return [
    "-p",
    ctx.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    HOOK_EVENTS_FLAG,
    "--model",
    "claude-sonnet-4-5",
    ...ctx.extensions.flatMap((e) => ["--plugin-dir", e.dir]),
    // `tools` = which tools EXIST (`--tools`, the availability list). Omitted:
    // nothing is withheld.
    ...(ctx.tools === undefined
      ? []
      : ["--tools", toolAvailabilityList(ctx.tools).join(",")]),
    // `allowedTools` = which are PRE-APPROVED (`--allowedTools`); it never
    // restricts. An empty list approves nothing, so the flag is left out (a bare
    // `--allowedTools` exits before any model turn).
    ...(approved.length === 0 ? [] : ["--allowedTools", ...approved]),
  ];
}

/** Parse the `claude` stdout/stream into the unified trace fields. */
export function parseClaudeRun(stdout: string): ParsedRun {
  const toolCalls = parseToolCalls(stdout);
  return {
    toolCalls,
    output: parseOutput(stdout),
    replies: replyFacts(stdout),
    skills: streamSkillFacts(stdout, toolCalls),
    loaded: loadFacts(stdout),
  };
}

/**
 * The spawn env of one harness-tier run: a throwaway HOME/TMPDIR at `homeDir`,
 * the OS essentials, and nothing else from the caller — no harness auth (the
 * scripted mock needs none, and a config-dir variable would point the run back
 * at the real config), no identity, no secrets — with the adapter's world env
 * and the runtime's mock wiring on top. The same scrubbed shape as the eval
 * tier's `env: { kind: "local", inherit: "none" }` (`scrubbedRunEnv`), without
 * the auth. Pure — the testable seam of the un-coverable spawn.
 */
export function harnessSpawnEnv(
  overlay: Readonly<Record<string, string>>,
  homeDir: string,
  base: NodeJS.ProcessEnv = process.env,
): Readonly<Record<string, string>> {
  return { ...scrubbedRunEnv(base, { home: homeDir }), ...overlay };
}

/* v8 ignore start -- spawns the real claude CLI + filesystem; exercised by the
   claude-backed suite, excluded from the deterministic coverage gate (the parse
   helpers above carry the testable logic). */
/**
 * Whether the agent CLI is available — harness tests need it.
 *
 * @public
 */
export function claudeAvailable(): boolean {
  try {
    return (
      // vigiles:free-tier — `--version` asks the binary to print and exit; it
      // never reaches a model backend, so it spends nothing.
      spawnSync(claudeCodeRuntime.agentBinary, ["--version"], {
        stdio: "ignore",
      }).status === 0
    );
  } catch {
    return false;
  }
}

interface RunOut {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Spawn the agent binary against the mock. The mock-wiring *args* are already in
 * `args` (the driver placed `wireMock(url).args` at the correct argv position
 * via `ctx.mockArgs`); here the env is {@link harnessSpawnEnv} of the caller's,
 * with `wireMock(url).env` on top. Driver-agnostic at the transport seam.
 */
function spawnAgent(
  runtime: HarnessTestDriver["runtime"],
  args: readonly string[],
  run: {
    readonly cwd: string;
    readonly baseUrl: string;
    readonly timeoutMs: number;
    readonly homeDir: string;
    readonly env: Readonly<Record<string, string>>;
  },
): Promise<RunOut> {
  const { cwd, baseUrl, timeoutMs, homeDir } = run;
  const wired = runtime.wireMock(baseUrl);
  return new Promise((resolvePromise) => {
    // vigiles:free-tier — the deterministic harness tier. `runtime.wireMock`
    // points the binary at the LOCAL scripted mock (base-URL env + dummy key),
    // so no real model is reached and nothing is billed. That is the whole
    // reason this tier is free and runs on every push.
    // TODO(#743): no 'error' listener; a spawn failure crashes the process.
    const child = spawn(runtime.agentBinary, [...args], {
      cwd,
      // Any key works — the mock ignores auth. wireMock supplies the overlay
      // env (base-URL var + dummy key for CC; the dummy key for Codex).
      env: harnessSpawnEnv({ ...run.env, ...wired.env }, homeDir),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      // TODO(#743): a timeout-killed run has code null and reads as exit 0.
      resolvePromise({ code: code ?? 0, stdout, stderr });
    });
  });
}

/**
 * The Claude Code transport half of its `HarnessTestDriver`: argv, mock, parse.
 * The adapter adds the world half (`prepareWorld`, `declaredExtensions`,
 * `observeHooks`) from its own module, so this app file names no adapter file
 * it does not already read.
 */
export type ClaudeCodeTransport = Omit<
  HarnessTestDriver,
  "observeHooks" | "prepareWorld" | "declaredExtensions"
>;

export const claudeCodeTransport: ClaudeCodeTransport = {
  runtime: claudeCodeRuntime,
  buildArgs: buildClaudeArgs,
  startMock: (script): Promise<HarnessMockHandle> => startMock(script),
  parseRun: parseClaudeRun,
  available: claudeAvailable,
};
/* v8 ignore stop */

/** Say so on stderr when side-channel calls arrived and no script turn was served. */
export function warnUnconsumed(count: number, sideChannelCount: number): void {
  const unconsumed = scriptUnconsumedWarning(count, sideChannelCount);
  if (unconsumed !== undefined) console.error(unconsumed);
}

/**
 * `tools` made only of names the CLI does not know leaves the agent with none:
 * every request then declares no tools, the mock files it as side-channel
 * traffic, and the script is never served, so the run decides nothing. Requests
 * that all came in that way, under an explicit `tools`, mean exactly that. No
 * request at all (a hook stopped the prompt) is a different run. Pure.
 */
function toolsResolvedToNothing(
  tools: readonly string[] | undefined,
  requests: readonly ModelRequest[],
): string | undefined {
  if (tools === undefined || requests.length === 0) return undefined;
  if (!requests.every((r) => r.sideChannel === true)) return undefined;
  return `tools ${JSON.stringify(tools)} gave the agent no tools: no name in it is a tool this CLI knows, so no request offered a tool and the script was never served. Check the names for typos.`;
}

/**
 * What makes a finished run unsound, most specific first, or undefined. Pure.
 */
export function runProblem(
  stderr: string,
  model: readonly ModelTurn[],
  modelRequests: readonly ModelRequest[],
  tools?: readonly string[],
): string | undefined {
  return (
    unsupportedToolsFlag(stderr) ??
    unsupportedHookEventsFlag(stderr) ??
    toolsResolvedToNothing(tools, modelRequests) ??
    // A typo'd last turn makes the CLI ask once more, so the overrun follows
    // from it: report the cause, not its effect.
    noSuchToolMessage(model, modelRequests) ??
    overrunMessageFor(model.length, modelRequests)
  );
}

/**
 * A run that proves nothing about the script fails the test instead of coming
 * back as a result: the `claude` on PATH predates `--tools` (needed for `tools`), or the agent
 * asked for a model turn the script did not have and the mock answered with an
 * error rather than an invented turn (#340), or a scripted call named a tool the
 * CLI does not have. Removes the run's directory, since
 * no result is handed back to clean it up.
 */
function assertRunSound(
  runDir: string,
  out: { readonly stderr: string; readonly requests: readonly ModelRequest[] },
  spec: Pick<RunnableSpec, "model" | "tools">,
): void {
  const problem = runProblem(out.stderr, spec.model, out.requests, spec.tools);
  if (problem === undefined) return;
  rmSync(runDir, { recursive: true, force: true });
  throw new Error(problem);
}

/** The spec fields the run itself reads, after the boundary parse. */
interface RunnableSpec {
  readonly model: readonly ModelTurn[];
  readonly prompt: string;
  readonly tools?: readonly string[];
  readonly allowedTools?: readonly string[];
  readonly timeoutMs: number;
  readonly sandbox: SandboxMode;
}

/** One finished agent process, before it is read into a result. */
interface FinishedRun {
  readonly out: { code: number; stdout: string; stderr?: string };
  readonly turns: number;
  readonly modelRequests: readonly ModelRequest[];
  /** The mock's record of the tool calls, for a driver whose output lacks them. */
  readonly toolCalls?: readonly ToolCall[];
}

/* v8 ignore start -- spawns the real agent CLI + filesystem; exercised by the
   claude-backed + gated codex suites, excluded from the deterministic coverage
   gate (the parse helpers above carry the testable logic). */
/** What the mock served and saw over one run, beside the process's output. */
const finishedRun = (
  out: Readonly<FinishedRun["out"]>,
  mock: Readonly<HarnessMockHandle>,
  modelRequests: readonly ModelRequest[],
): FinishedRun => ({
  out,
  turns: mock.count,
  modelRequests,
  ...(mock.toolCalls && { toolCalls: mock.toolCalls }),
});

function makeResult(
  world: BuiltWorld,
  driver: HarnessTestDriver,
  run: FinishedRun,
): HarnessTestResult {
  const { out, turns, modelRequests } = run;
  const stderr = out.stderr ?? "";
  const parsed = driver.parseRun(out.stdout);
  const toolCalls = run.toolCalls ?? parsed.toolCalls;
  const hooks = driver.observeHooks({
    stdout: out.stdout,
    stderr,
    version: world.version,
    declared: world.declared,
  });
  // WHAT this run exercised, read off the transcript rather than the fixture:
  // what was INSTALLED is a set, what RAN is one thing. See coverage-probe.ts.
  probeTrace({
    toolCalls,
    hooks: hooks.observable ? hooks.fired : [],
  });
  const cwd = world.projectDir;
  return {
    exitCode: out.code,
    stdout: out.stdout,
    stderr,
    cwd,
    home: world.homeDir,
    subject: { digest: world.digest, extensions: world.extensions },
    loaded: parsed.loaded,
    turns,
    toolCalls,
    hooks,
    output: parsed.output,
    replies: parsed.replies,
    ...(parsed.skills === undefined ? {} : { skills: parsed.skills }),
    modelRequests,
    subagents: parseSubagents(out.stdout),
    file: (p: string): string | null => {
      const f = resolve(cwd, p);
      return existsSync(f) ? readFileSync(f, "utf-8") : null;
    },
    ...disposableRun(world.runDir),
  };
}

/**
 * Run the real agent CLI of `adapter` against a scripted mock model, in a
 * world of its own: a byte copy of the `project` (`{ dir }` or `{ files }`), a
 * throwaway HOME beside it, and a snapshot of each extension. Deterministic —
 * same script, same result. Every refusal (a path that leaves the copy, a hook
 * file the copy lacks, a binary too old to report hooks, a field the harness
 * cannot honour) throws before the agent starts, naming the fix.
 *
 * `host` is the machine the world is built on; the public `runHarnessTest`
 * hands in the real one.
 */
export async function runHarnessTestWith<const A extends TestableAdapter>(
  host: WorldHost,
  adapter: A,
  spec: HarnessTestSpec<A>,
): Promise<HarnessTestResult> {
  return runHarnessTestOn(host, adapter, spec);
}

/**
 * {@link runHarnessTestWith} over any adapter and an unparsed spec: the one
 * path, used by callers that hold a widened adapter. The boundary schema is
 * what refuses here, not the type.
 */
export async function runHarnessTestOn(
  host: WorldHost,
  adapter: HarnessAdapter,
  raw: unknown,
): Promise<HarnessTestResult> {
  // Tell the CLI runner this script exercised the harness, so a file that runs
  // NOTHING can be told apart from one that ran and passed. See check-count.ts.
  recordCheck();
  const driver = await requireDriver(adapter);
  const spec = parsedSpec(adapter, raw);
  const runnable = runnableOf(spec);
  refuseUnrunnableSpec(runnable);
  const style = styleFor(spec, adapter);
  const world = buildHarnessWorld({ adapter, driver, host }, spec, style);
  return style.check(await runIn(host, { driver, spec: runnable, world }));
}

/** The spec through the adapter's boundary schema, or a refusal naming each issue. */
function parsedSpec(adapter: HarnessAdapter, raw: unknown): HarnessTestSpec {
  if (!adapter.harnessTesting)
    throw new Error(`${adapter.name} cannot drive runHarnessTest`);
  const parsed = parseHarnessTestSpec(adapter.harnessTest, adapter.name, raw);
  if (Result.isSuccess(parsed)) return parsed.success;
  throw new WorkspaceRefusalError(
    { kind: "spec-invalid", issues: parsed.failure },
    "runHarnessTest",
  );
}

/** The fields the run reads, with their defaults applied. Pure. */
function runnableOf(spec: HarnessTestSpec): RunnableSpec {
  const tools = Array.isArray(spec.tools) ? spec.tools : undefined;
  return {
    model: spec.model.flatMap((t) => ("text" in t || "tool" in t ? [t] : [])),
    prompt: spec.prompt ?? "go",
    ...(tools === undefined ? {} : { tools }),
    ...(spec.allowedTools === undefined
      ? {}
      : { allowedTools: spec.allowedTools }),
    timeoutMs: spec.timeoutMs ?? 60000,
    sandbox: spec.sandbox ?? "auto",
  };
}

/**
 * The scripted model tells an agent turn from the CLI's own bookkeeping calls by
 * the tools the request declares (`isMainLoopRequest`). An agent with none is
 * never served a script turn, and the run would decide on nothing.
 */
function refuseUnrunnableSpec(
  spec: Pick<RunnableSpec, "model" | "tools">,
): void {
  if (
    spec.tools !== undefined &&
    toolAvailabilityList(spec.tools).length === 0
  ) {
    throw new Error(
      "tools: [] leaves the agent with no tools (a list of blank names counts as empty), and the scripted model only serves a turn to a request that declares tools — no script turn would be consumed. Name the tools the agent has.",
    );
  }
  const unoffered = unofferedScriptedTool(spec.model, spec.tools);
  if (unoffered !== undefined) throw new Error(unoffered);
}

/** The driver's view of one run. Pure. */
function driverContext(
  spec: RunnableSpec,
  world: BuiltWorld,
  mockArgs: readonly string[],
): HarnessDriverContext {
  return {
    prompt: spec.prompt,
    cwd: world.projectDir,
    ...(spec.tools === undefined ? {} : { tools: spec.tools }),
    ...(spec.allowedTools === undefined
      ? {}
      : { allowedTools: spec.allowedTools }),
    extensions: world.extensions.map((e) => ({ kind: e.kind, dir: e.dir })),
    mockArgs,
  };
}

/** The argv, or the driver's refusal with the run dir removed. */
function argsFor(
  driver: HarnessTestDriver,
  ctx: HarnessDriverContext,
  runDir: string,
): readonly string[] {
  try {
    return driver.buildArgs(ctx);
  } catch (error) {
    rmSync(runDir, { recursive: true, force: true });
    throw error;
  }
}

/** One run's driver, its parsed spec and the world it runs in. */
interface WorldRun {
  readonly driver: HarnessTestDriver;
  readonly spec: RunnableSpec;
  readonly world: BuiltWorld;
}

/** Run the agent in the built world, confined or direct. */
async function runIn(
  host: WorldHost,
  run: WorldRun,
): Promise<HarnessTestResult> {
  const { driver, spec, world } = run;
  const execution = chooseExecution(
    { trusted: world.extensions.length === 0, mode: spec.sandbox },
    driver.runtime.name,
    host.confiner,
  );
  if (execution.kind === "refuse") {
    rmSync(world.runDir, { recursive: true, force: true });
    throw new ConfinementRefusedError(execution.why, execution.reason);
  }
  return execution.kind === "confined"
    ? runConfined(execution.confiner, run)
    : runDirect(driver, spec, world);
}

/** How one run executes, or why it may not. */
type Execution =
  | { readonly kind: "direct" }
  | { readonly kind: "confined"; readonly confiner: UsableConfiner }
  | {
      readonly kind: "refuse";
      readonly why: ConfinementRefusal;
      readonly reason: string;
    };

/**
 * Why a run that must be confined was refused: no backend is usable here, or
 * the harness was never run through the confiner (only Claude Code has been).
 */
export type ConfinementRefusal = "no-backend" | "runtime-not-confinable";

/**
 * A run that must be confined and cannot be: thrown before the agent starts,
 * its `why` a stable code a test reads beside the message a human reads.
 */
export class ConfinementRefusedError extends Error {
  constructor(
    readonly why: ConfinementRefusal,
    message: string,
  ) {
    super(message);
    this.name = "ConfinementRefusedError";
  }
}

type UsableConfiner = Extract<Confiner, { kind: "usable" }>;

/**
 * Apply the safe-by-default policy (`decideSandbox`) with the host's backend,
 * and refuse what cannot run. A confined run of a harness other than Claude
 * Code is refused: only Claude Code has been run through the confiner.
 */
function chooseExecution(
  policy: { readonly trusted: boolean; readonly mode: SandboxMode },
  runtimeName: string,
  getConfiner: () => Confiner,
): Execution {
  // A direct run never depends on availability, so it never pays the probe.
  if (decideSandbox({ ...policy, available: true }).action === "direct") {
    return { kind: "direct" };
  }
  const confiner = getConfiner();
  // decideSandbox refuses exactly when no backend is usable, so the refusal
  // names the backend's own reason rather than a generic one.
  if (confiner.kind === "unusable") {
    return {
      kind: "refuse",
      why: "no-backend",
      reason: refusal(policy.mode, confiner.reason),
    };
  }
  if (runtimeName !== claudeCodeRuntime.name) {
    return {
      kind: "refuse",
      why: "runtime-not-confinable",
      reason: `sandbox not supported for ${runtimeName}: confined execution is Claude Code only. Pass sandbox: false to run ${runtimeName} unconfined (you audited the code, or trust the outer container).`,
    };
  }
  return { kind: "confined", confiner };
}

/** Why a run that must be confined cannot be, and the way out. Pure. */
function refusal(mode: SandboxMode, reason: string): string {
  const what =
    mode === "strict"
      ? "sandbox: 'strict' requires confinement"
      : "refusing to execute an untrusted plugin's hooks without a sandbox";
  return `${what}, and no confinement backend is usable here: ${reason}. Pass sandbox: false to run unconfined if you trust this code / the outer container.`;
}

/** Remove a run's directory and fail it: no result is handed back to clean it. */
function failRun(runDir: string, message: string): never {
  rmSync(runDir, { recursive: true, force: true });
  throw new Error(message);
}

/**
 * Confined path (Claude Code only): the mock runs on the host and is the one
 * host the sandbox lets the agent reach, through vigiles's egress proxy. A
 * confined run that never reached the mock is a failure, never a pass with
 * zero turns: inside a sandbox that means the route to the model is broken,
 * and every check on the run would be read off an empty transcript.
 */
async function runConfined(
  confiner: UsableConfiner,
  run: WorldRun,
): Promise<HarnessTestResult> {
  const mock = await run.driver.startMock(run.spec.model);
  try {
    const res = await confiner.run(confinedRequest(run, mock.url));
    return confinedResult(run, { backend: confiner.name, res, mock });
  } finally {
    await mock.close();
  }
}

/** The finished confined run as a result, or a failure (see `confinedOutcome`). */
function confinedResult(
  run: WorldRun,
  done: {
    readonly backend: string;
    readonly res: ConfineResult;
    readonly mock: HarnessMockHandle;
  },
): HarnessTestResult {
  const { driver, spec, world } = run;
  const { mock } = done;
  const requests = [...mock.requests];
  const where = { runDir: world.runDir, backend: done.backend };
  const reached = {
    requests,
    stoppedByHook: (ran: {
      readonly stdout: string;
      readonly stderr: string;
    }) => hookStoppedRun(driver, world, ran),
  };
  const out = confinedOutcome(where, done.res, reached);
  warnUnconsumed(mock.count, mock.sideChannelCount ?? 0);
  assertRunSound(world.runDir, { stderr: out.stderr, requests }, spec);
  return makeResult(world, driver, finishedRun(out, mock, requests));
}

/** The agent's launch inside the sandbox, wired to the host's mock at `mockUrl`. */
function confinedRequest(run: WorldRun, mockUrl: string): ConfineRequest {
  const { driver, spec, world } = run;
  const wired = driver.runtime.wireMock(mockUrl);
  const ctx = driverContext(spec, world, wired.args);
  const args = argsFor(driver, ctx, world.runDir);
  return {
    command: confinedAgentCommand(driver.runtime.agentBinary, args),
    stdin: "",
    cwd: world.projectDir,
    home: world.homeDir,
    env: { ...world.env, ...wired.env },
    network: { kind: "allow", hosts: [new URL(mockUrl).host] },
    timeoutMs: spec.timeoutMs,
  };
}

/** What a confined run reached: the model's requests, and whether a hook stopped it first. */
interface ModelReach {
  readonly requests: readonly ModelRequest[];
  readonly stoppedByHook: (ran: {
    readonly stdout: string;
    readonly stderr: string;
  }) => boolean;
}

/** The run's exit, or a failure when the sandbox never launched it or it never reached the model. */
function confinedOutcome(
  run: { readonly runDir: string; readonly backend: string },
  res: ConfineResult,
  reached: ModelReach,
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  const { runDir, backend } = run;
  if (!res.launched) {
    return failRun(
      runDir,
      `the sandbox (${backend}) failed before the agent started: ${res.stderr.trim()}`,
    );
  }
  // No model request is a broken route to the model, unless a hook stopped the
  // run before it (a UserPromptSubmit veto): that run is a result to inspect.
  if (reached.requests.length === 0 && !reached.stoppedByHook(res)) {
    return failRun(
      runDir,
      `the agent never reached the model inside the sandbox (${backend}): ` +
        `exit ${String(res.status)}, signal ${String(res.signal)}, stderr: ${res.stderr.trim().slice(-2000)}`,
    );
  }
  // TODO(#743): a run killed by the timeout has no status; it reads as exit 1
  // here, never as a pass.
  return { code: res.status ?? 1, stdout: res.stdout, stderr: res.stderr };
}

/** Whether a hook the run observed blocked: the run ended by design, not by a broken route. */
function hookStoppedRun(
  driver: HarnessTestDriver,
  world: BuiltWorld,
  ran: { readonly stdout: string; readonly stderr: string },
): boolean {
  const facts = driver.observeHooks({
    ...ran,
    version: world.version,
    declared: world.declared,
  });
  return facts.observable && facts.fired.some((h) => h.blocked);
}

/** Direct path: the mock runs in this process; the agent reaches it over localhost. */
async function runDirect(
  driver: HarnessTestDriver,
  spec: RunnableSpec,
  world: BuiltWorld,
): Promise<HarnessTestResult> {
  const mock = await driver.startMock(spec.model);
  try {
    const wired = driver.runtime.wireMock(mock.url).args;
    const args = argsFor(
      driver,
      driverContext(spec, world, wired),
      world.runDir,
    );
    const out = await spawnAgent(driver.runtime, args, {
      cwd: world.projectDir,
      baseUrl: mock.url,
      timeoutMs: spec.timeoutMs,
      homeDir: world.homeDir,
      env: world.env,
    });
    warnUnconsumed(mock.count, mock.sideChannelCount ?? 0);
    const requests = [...mock.requests];
    assertRunSound(world.runDir, { stderr: out.stderr, requests }, spec);
    return makeResult(world, driver, finishedRun(out, mock, requests));
  } finally {
    await mock.close();
  }
}

/** The files and user-layer settings a run adds, and the check its result must pass. */
interface StyleRun {
  readonly files: Readonly<Record<string, string>>;
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly check: (result: HarnessTestResult) => HarnessTestResult;
}

/**
 * The output style of `spec`, planned against the adapter's layout: the style
 * file written into the copy, its selection put in the user layer. Without
 * `outputStyle` the settings pass through and the check returns the result.
 */
function styleFor(
  spec: Pick<HarnessTestSpec, "outputStyle" | "settings">,
  adapter: HarnessAdapter,
): StyleRun {
  const settings = spec.settings;
  if (spec.outputStyle === undefined)
    return { files: {}, ...(settings && { settings }), check: (r) => r };
  const { layout } = adapter;
  const rules = layout.outputStyles;
  if (rules === undefined)
    throw new Error("outputStyle: this harness has no output styles");
  const source = {
    path: spec.outputStyle,
    text: readStyleFile(spec.outputStyle),
  };
  const plan = planStyleRun(layout, source, { files: {}, settings });
  if (plan.kind === "refused") throw new Error(`outputStyle: ${plan.reason}`);
  return {
    files: plan.files,
    settings: plan.settings,
    check: (result) => {
      if (styleReached(rules, plan.style, result.modelRequests)) return result;
      throw new Error(
        `outputStyle: "${plan.style.name ?? ""}" never reached the model — ` +
          `no request carried it, so the harness did not load it. ` +
          `Run dir kept for inspection: ${result.cwd}`,
      );
    },
  };
}

/**
 * The files and settings a run with `outputStyle` adds — the style at its
 * place, selected by the name the harness reads from it. The same plan
 * `runHarnessTest(adapter, { outputStyle })` runs, so an eval arm built from it gets
 * exactly what that run proved reaches the model.
 */
export function outputStyleFixture(
  outputStyle: string,
  adapter: HarnessAdapter,
): {
  readonly files: Readonly<Record<string, string>>;
  readonly settings: unknown;
} {
  const { files, settings } = styleFor({ outputStyle }, adapter);
  return { files, settings };
}

/** The style file's text, or a clear error naming the path. */
function readStyleFile(path: string): string {
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Error(`outputStyle: no such file: ${path}`);
  return readFileSync(abs, "utf-8");
}

/** Pull the pillar-2 driver off an adapter, asserting it supports testing. */
async function requireDriver(
  adapter: HarnessAdapter,
): Promise<HarnessTestDriver> {
  assertHarnessTestable(adapter);
  if (!adapter.harnessTestDriver) {
    throw new Error(
      `Adapter "${adapter.name}" declares harnessTesting but carries no harnessTestDriver — it cannot drive runHarnessTest.`,
    );
  }
  return await adapter.harnessTestDriver();
}
/* v8 ignore stop */
