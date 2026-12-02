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
 *   const r = await runHarnessTest({
 *     settings: { hooks: { Stop: [{ hooks: [{ type: "command",
 *       command: "test -f DONE || { echo 'not done' >&2; exit 2; }" }] }] } },
 *     model: scriptModel([
 *       { text: "I'm done" },                              // tries to stop → blocked
 *       { tool: "Bash", input: { command: "touch DONE" } },
 *       { text: "now done" },
 *     ]),
 *   });
 *   assert(JSON.parse(r.stdout).num_turns > 1);            // the Stop hook fired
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
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { resolve, join, dirname } from "node:path";

import type { HarnessAdapter } from "./core/adapter.js";
import type {
  HarnessTestDriver,
  HarnessDriverContext,
  HarnessMockHandle,
  ToolCall,
  HookFire,
  ParsedRun,
  ModelTurn,
  ModelRequest,
} from "./core/harness-driver.js";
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
  reachedModel,
  bashCommandOf,
  streamSkillFacts,
} from "./adapters/claude-code/replies.js";

/** Re-exported for the eval tier's parser, which reads the same stream. */
export { parseReplies, reachedModel, streamSkillFacts };
import { defaultAdapter } from "./adapter-registry.js";
import { planStyleRun, styleReached } from "./core/output-style.js";
import type { HarnessRuntime } from "./core/runtime.js";
import { scrubbedRunEnv, withoutSessionIdentity } from "./core/run-env.js";
import type { ConfineResult, Confiner } from "./core/confine.js";
import {
  confinedAgentCommand,
  decideSandbox,
  specTrusted,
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
import { resolveHarness } from "./plugin-loader.js";
import { diskView } from "./host/disk-view.io.js";
import { realConfiner } from "./host/real-confiner.io.js";
export { decideSandbox, specTrusted, type SandboxMode } from "./sandbox.js";

/**
 * Whether this machine can confine an untrusted run:
 * `@anthropic-ai/sandbox-runtime` is installed and its OS backend works
 * (Seatbelt on macOS; bubblewrap, socat and ripgrep with unprivileged user namespaces on
 * Linux). It runs a real confined probe, not a version check, so a host that
 * ships bubblewrap but disables user namespaces answers `false`, and untrusted
 * code there is refused rather than run in a sandbox that does not sandbox.
 * The answer is cached for the process.
 *
 * @public
 */
export function sandboxAvailable(): boolean {
  return realConfiner().kind === "usable";
}
import { makeTmpDir } from "./core/tmp-root.js";

/** @public */
export interface HarnessTestSpec {
  /** Fixture files to write in a fresh temp working dir (path → contents). */
  readonly files?: Record<string, string>;
  /** `.claude/settings.json` contents — the hooks/permissions under test. */
  readonly settings?: unknown;
  /**
   * Path to a real plugin/repo whose harness (hooks + CLAUDE.md + skills) is
   * loaded into the sandbox, so you test the assembled machine, not a retyped
   * subset. Inline `settings`/`files` layer on top. See src/plugin-loader.ts.
   */
  readonly plugin?: string;
  /**
   * Path to a plugin dir to install NATIVELY via `claude --plugin-dir`, so its
   * skills / commands / agents / hooks register and ACTIVATE the real way — a
   * scripted `Skill` tool_use resolves, and the real model can trigger them.
   * Unlike `plugin` (which materializes a file subset that does NOT register
   * skills for the `Skill` tool), this is the real install path, so point it at a
   * COMPLETE plugin (internal references resolve). Inline `settings`/`files` and
   * `plugin` still layer on top. Resolved to an absolute path.
   */
  readonly pluginDir?: string;
  /**
   * Path to an OUTPUT STYLE file to switch on for this run. The style is
   * written where the harness keeps styles, and selected by the name the
   * harness reads from the file — never by a name you type, because a setting
   * that misses the name loads no style and raises no error.
   *
   * The run is then checked: if no model request carried the style,
   * `runHarnessTest` THROWS instead of returning a trace, so a style that never
   * loaded cannot pass a test. Refused up front on a harness without output
   * styles, or when the fixture's files or settings already decide.
   *
   * What it proves is delivery. A scripted model does not read the style, so
   * nothing in this tier shows that a model FOLLOWS it.
   */
  readonly outputStyle?: string;
  // TODO(R2): wire `stubs?: readonly ToolStub[]` here too — write the stub dir
  // (`writeStubDir`) and PREPEND its bin dir to the spawned agent's PATH, and
  // fail the run on an unanswered call the way a script overrun fails it. The
  // eval tier has it; here the spawn goes through the per-harness
  // `HarnessTestDriver` seam (env built per-driver as `{ ...process.env,
  // ...wired.env }`), so the PATH overlay means touching that port. See
  // `src/tool-stub.ts`.
  /** The scripted model turns the agent will take. */
  readonly model: readonly ModelTurn[];
  /** The user prompt. Default: "go". */
  readonly prompt?: string;
  /**
   * Which tools EXIST in the session (`claude --tools`, Claude Code 2.0.31+). A
   * tool left out is not offered at all, so a call to it is "No such tool
   * available". Omitted, every tool exists. This is the field that withholds a
   * tool. Names only: a permission rule such as `Bash(git *)` is refused (put the
   * rule in `allowedTools`). `[]` is refused (an agent with no tools is never
   * served a scripted turn), and a scripted call to a tool the list leaves out
   * throws before the run starts. An MCP tool is not a built-in, so `--tools`
   * does not withhold it. Codex has no equivalent, so a run there refuses it.
   *
   * | field          | Claude Code flag  | meaning                      |
   * | -------------- | ----------------- | ---------------------------- |
   * | `tools`        | `--tools`         | which tools exist            |
   * | `allowedTools` | `--allowedTools`  | which are pre-approved       |
   */
  readonly tools?: readonly string[];
  /**
   * Which tools are PRE-APPROVED (`claude --allowedTools`), so they do not stop
   * on a permission prompt. Takes permission rules (`Bash(git *)`). Omitted:
   * Read, Edit, Write and Bash are approved. An explicit list REPLACES that
   * default, so `tools: ["Read", "Write"]` with `allowedTools: ["Skill"]` leaves
   * Write unapproved. `[]`: nothing is approved.
   *
   * It never removes a tool, and leaving a tool out is not a fence: in headless
   * mode Claude Code refuses only the calls it would have asked about. For Bash
   * that is a command that creates, changes or removes a file (`touch`, `>`),
   * inside or outside the working directory; a command with no file effect
   * (`ls`, `printf`, `id`) runs unapproved. So a refused `touch` proves the
   * file-change guard is live, not that Bash is withheld. To withhold a tool use
   * `tools`; to forbid its use put a deny rule in the fixture's
   * `settings.permissions.deny`.
   */
  readonly allowedTools?: readonly string[];
  /**
   * Capture the full event transcript (`--output-format stream-json`) into
   * `stdout`, instead of just the final result object, so you can assert on what
   * the agent's tools returned — e.g. the body a `Skill` tool_use resolved. With
   * this on, `stdout` is newline-delimited JSON events, not a single object.
   */
  readonly transcript?: boolean;
  /** Per-run wall-clock timeout in ms. Default 60000. */
  readonly timeoutMs?: number;
  /**
   * Confinement policy for the code this run executes (`src/sandbox.ts`).
   * Default `"auto"` is safe-by-default: an inline-only spec (you authored it)
   * runs directly, but an external `plugin` / `pluginDir` brings in untrusted
   * third-party hooks and is run confined — or, if no sandbox is available,
   * the run REFUSES rather than executing unconfined. Pass `false` to opt out
   * and run unconfined (you audited the code, or trust the outer container);
   * `"strict"` to force confinement even for trusted code.
   *
   * A confined run reaches nothing but the scripted mock, and a confined run
   * that never reaches it fails rather than passing with zero turns.
   */
  readonly sandbox?: SandboxMode;
}

/** @public */
export interface HarnessTestResult extends Trace {
  readonly exitCode: number;
  readonly stdout: string;
  /** Hook block messages and diagnostics land here. */
  readonly stderr: string;
  /** The temp working dir (inspect or clean it up). */
  readonly cwd: string;
  /** Number of model turns the agent took (mock turns served). */
  readonly turns: number;
  /**
   * Remove the temp working dir. Call it in a `finally`, or let
   * `await using` call it for you (below).
   */
  cleanup(): void;
  /**
   * The same cleanup, for explicit resource management:
   * `await using r = await runHarnessTest(spec)` removes the directory when `r`
   * leaves scope, even when an assertion throws. Needs TypeScript 5.2+ (which
   * lowers the syntax) or Node 24+ for plain `.mjs`; on older Node call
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
 * Parse `--output-format stream-json` (the `transcript: true` output) into the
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
    exitCode,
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
 */
export function noSuchToolMessage(
  model: readonly ModelTurn[],
  requests: readonly ModelRequest[],
): string | undefined {
  // The CLI's own wording, inside its error wrapper, for a name the script
  // calls: the agent calls tools only from the script, so the same words in the
  // prompt or in a hook's injected text are not a result of this run.
  const pattern =
    /<tool_use_error>Error: No such tool available: ([^\s<]+)<\/tool_use_error>/g;
  const scripted = new Set(
    model.flatMap((t) => (t.tool === undefined ? [] : [t.tool])),
  );
  const hit = requests
    .filter((r) => r.sideChannel !== true)
    .flatMap((r) => r.messages)
    .flatMap((m) => [...m.text.matchAll(pattern)].map((x) => x[1]))
    .find((name) => name !== undefined && scripted.has(name));
  if (hit === undefined) return undefined;
  const at = model.findIndex((t) => t.tool === hit);
  const turn = at < 0 ? "" : ` on turn ${String(at + 1)}`;
  return `scripted call to "${hit}"${turn}: the CLI answered "No such tool available: ${hit}", so the call never ran and the test would carry on over a step that did not happen. Check the name for a typo; an mcp__ tool also needs its server configured in the fixture.`;
}

/**
 * A run on a `claude` older than 2.1.89 exits at argument parsing on
 * {@link HOOK_EVENTS_FLAG}. Same shape as {@link unsupportedToolsFlag}. Pure.
 */
export function unsupportedHookEventsFlag(stderr: string): string | undefined {
  return stderr.includes(`unknown option '${HOOK_EVENTS_FLAG}'`)
    ? `this \`claude\` does not know \`${HOOK_EVENTS_FLAG}\`, which runHarnessTest passes on a \`transcript\` run so \`r.hooks\` records each hook. Update Claude Code to ${HOOK_EVENTS_FLAG_MIN_CLAUDE} or newer. Running without it would report no hook firing whatever the hooks did.`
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
 * paths). `ANTHROPIC_BASE_URL` is set by the caller's environment / wrapper, not
 * here. Pure, so the arg shape is unit-tested.
 */
export function buildClaudeArgs(
  spec: HarnessTestSpec,
  hasSettings: boolean,
): string[] {
  const approved = spec.allowedTools ?? ["Read", "Edit", "Write", "Bash"];
  return [
    "-p",
    spec.prompt ?? "go",
    ...(spec.transcript
      ? ["--output-format", "stream-json", "--verbose", HOOK_EVENTS_FLAG]
      : ["--output-format", "json"]),
    "--model",
    "claude-sonnet-4-5",
    ...(spec.pluginDir !== undefined
      ? ["--plugin-dir", resolve(spec.pluginDir)]
      : []),
    ...(hasSettings ? ["--settings", "settings.json"] : []),
    // `tools` = which tools EXIST (`--tools`, the availability list). Omitted:
    // nothing is withheld.
    ...(spec.tools === undefined
      ? []
      : ["--tools", toolAvailabilityList(spec.tools).join(",")]),
    // `allowedTools` = which are PRE-APPROVED (`--allowedTools`); it never
    // restricts. An empty list approves nothing, so the flag is left out (a bare
    // `--allowedTools` exits before any model turn).
    ...(approved.length === 0 ? [] : ["--allowedTools", ...approved]),
  ];
}

/** Build the `claude` argv from the driver context — wraps `buildClaudeArgs`. */
function buildClaudeArgsFromCtx(ctx: HarnessDriverContext): string[] {
  return buildClaudeArgs(
    {
      model: [],
      prompt: ctx.prompt,
      transcript: ctx.transcript,
      pluginDir: ctx.pluginDir,
      tools: ctx.tools,
      allowedTools: ctx.allowedTools,
    },
    ctx.hasSettings,
  );
}

/** Parse the `claude` stdout/stream into the unified trace fields. */
export function parseClaudeRun(stdout: string): ParsedRun {
  const toolCalls = parseToolCalls(stdout);
  return {
    toolCalls,
    hooks: parseHooks(stdout),
    output: parseOutput(stdout),
    replies: parseReplies(stdout),
    skills: streamSkillFacts(stdout, toolCalls),
  };
}

/**
 * Where a harness-tier run's agent gets HOME and the rest of its environment.
 *
 * - `inherit` — the caller's env (real HOME), minus the harness's declared
 *   session identity. The default of `runHarnessTest`: a test that reads the
 *   machine's config keeps doing so, but no run executes AS the caller's live
 *   session.
 * - `throwaway` — a fresh HOME/TMPDIR at `dir`, the OS essentials, and nothing
 *   else from the caller: no harness auth (the scripted mock needs none, and a
 *   config-dir variable would point the run back at the real config), no
 *   identity, no secrets. The same scrubbed shape as the eval tier's
 *   `env: { kind: "local", inherit: "none" }` (`scrubbedRunEnv`), without the auth.
 */
export type HarnessRunHome =
  | { readonly home: "inherit" }
  | { readonly home: "throwaway"; readonly dir: string };

/**
 * The spawn env of one harness-tier run: {@link HarnessRunHome} applied to
 * `base`, with the runtime's mock wiring on top. Pure — the testable seam of
 * the un-coverable spawn.
 */
export function harnessSpawnEnv(
  runtime: HarnessRuntime,
  wiredEnv: Readonly<Record<string, string>>,
  home: HarnessRunHome,
  base: NodeJS.ProcessEnv = process.env,
): Readonly<Record<string, string>> {
  switch (home.home) {
    case "inherit":
      return { ...withoutSessionIdentity(base, runtime.runEnv), ...wiredEnv };
    case "throwaway":
      return { ...scrubbedRunEnv(base, { home: home.dir }), ...wiredEnv };
  }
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

function writeFixture(
  cwd: string,
  files: Readonly<Record<string, string>>,
  settings: unknown,
): void {
  for (const [p, content] of Object.entries(files)) {
    const full = resolve(cwd, p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  if (settings !== undefined) {
    // `{cwd}` in any hook command is substituted with the working dir, so a
    // hook can reference an absolute path inside it (hooks don't run with the
    // project dir as cwd).
    const json = JSON.stringify(settings, null, 2).replaceAll("{cwd}", cwd);
    writeFileSync(join(cwd, "settings.json"), json);
  }
}

/**
 * The {@link HarnessRunHome} for a run in `cwd`. A throwaway HOME lives under
 * the run's own temp dir, as the eval tier's does, so `cleanup()` removes it
 * with everything else.
 */
function runHomeIn(cwd: string, home: HarnessRunHome["home"]): HarnessRunHome {
  return home === "throwaway"
    ? { home, dir: mkdtempSync(join(cwd, "home-")) }
    : { home };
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
    readonly home: HarnessRunHome;
  },
): Promise<RunOut> {
  const { cwd, baseUrl, timeoutMs, home } = run;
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
      env: harnessSpawnEnv(runtime, wired.env, home),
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
 * The Claude Code `HarnessTestDriver`: the existing argv/mock/parse seams bundled
 * behind the port the adapter-driven runner dispatches through. Behaviourally
 * identical to the previous hard-wired path.
 */
export const claudeCodeDriver: HarnessTestDriver = {
  runtime: claudeCodeRuntime,
  buildArgs: buildClaudeArgsFromCtx,
  startMock: (script): Promise<HarnessMockHandle> => startMock(script),
  parseRun: parseClaudeRun,
  available: claudeAvailable,
};
/* v8 ignore stop */

/**
 * Options for {@link runHarnessTest}.
 *
 * @public
 */
export interface RunHarnessTestOptions {
  /**
   * Which harness to drive. Defaults to Claude Code. Pass `codexAdapter`
   * (`vigiles/harness/codex`) to drive real `codex exec` against its Responses mock.
   * The adapter must support pillar 2 (`capabilities.harnessTesting`) and carry
   * a `harnessTestDriver`.
   */
  readonly adapter?: HarnessAdapter;
}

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
  cwd: string,
  stderr: string,
  model: readonly ModelTurn[],
  modelRequests: readonly ModelRequest[],
  tools?: readonly string[],
): void {
  const problem = runProblem(stderr, model, modelRequests, tools);
  if (problem === undefined) return;
  rmSync(cwd, { recursive: true, force: true });
  throw new Error(problem);
}

/* v8 ignore start -- spawns the real agent CLI + filesystem; exercised by the
   claude-backed + gated codex suites, excluded from the deterministic coverage
   gate (the parse helpers above carry the testable logic). */
function makeResult(
  cwd: string,
  out: { code: number; stdout: string; stderr?: string },
  parsed: ParsedRun,
  turns: number,
  modelRequests: readonly ModelRequest[],
): HarnessTestResult {
  // WHAT this run exercised, read off the transcript rather than the fixture: a
  // harness test installs a whole plugin, and what was INSTALLED is a set while
  // what RAN is one thing. See coverage-probe.ts.
  probeTrace({ toolCalls: parsed.toolCalls, hooks: parsed.hooks });
  return {
    exitCode: out.code,
    stdout: out.stdout,
    stderr: out.stderr ?? "",
    cwd,
    turns,
    toolCalls: parsed.toolCalls,
    hooks: parsed.hooks,
    output: parsed.output,
    ...(parsed.replies === undefined ? {} : { replies: parsed.replies }),
    ...(parsed.skills === undefined ? {} : { skills: parsed.skills }),
    modelRequests,
    subagents: parseSubagents(out.stdout),
    file: (p: string): string | null => {
      const f = resolve(cwd, p);
      return existsSync(f) ? readFileSync(f, "utf-8") : null;
    },
    ...disposableRun(cwd),
  };
}

/**
 * Run the real agent CLI against a scripted mock model, with the given fixture
 * and settings (hooks). Deterministic — same script, same result. Adapter-driven
 * (`opts.adapter`, default Claude Code); pass `codexAdapter` to drive real codex.
 *
 * Safe by default (Claude Code): an external `plugin` / `pluginDir` brings in
 * untrusted third-party hooks and is confined (`spec.sandbox`, default
 * `"auto"`): the agent runs under the confinement port (`src/core/confine.ts`)
 * and reaches only the mock on the host. If no backend is usable the run
 * REFUSES rather than executing unconfined. See `src/sandbox.ts`. The sandbox
 * path is Claude Code only — requesting confinement for another harness throws.
 *
 * @public
 */
export async function runHarnessTest(
  spec: HarnessTestSpec,
  opts: RunHarnessTestOptions = {},
): Promise<HarnessTestResult> {
  refuseUnrunnableSpec(spec);
  return runHarnessTestWith(spec, opts, {
    home: "inherit",
    confiner: realConfiner,
  });
}

/** The driver's view of one run of `spec`. Pure. */
function driverContext(
  spec: HarnessTestSpec,
  cwd: string,
  hasSettings: boolean,
  mockArgs: readonly string[],
): HarnessDriverContext {
  return {
    prompt: spec.prompt ?? "go",
    cwd,
    hasSettings,
    tools: spec.tools,
    allowedTools: spec.allowedTools,
    transcript: spec.transcript ?? false,
    pluginDir: spec.pluginDir,
    mockArgs,
  };
}

/**
 * The scripted model tells an agent turn from the CLI's own bookkeeping calls by
 * the tools the request declares (`isMainLoopRequest`). An agent with none is
 * never served a script turn, and the run would decide on nothing.
 */
function refuseUnrunnableSpec(spec: HarnessTestSpec): void {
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

/**
 * What one harness run is handed instead of reading the machine: where its
 * agent gets HOME ({@link HarnessRunHome}), and the backend that confines it
 * when the spec must be confined (`src/core/confine.ts`).
 */
export interface HarnessRunSeams {
  readonly home: HarnessRunHome["home"];
  /** Called only when the run must be confined: probing the backend costs a launch. */
  readonly confiner: () => Confiner;
}

/**
 * {@link runHarnessTest} with the run's HOME chosen by the caller — see
 * {@link HarnessRunHome}. Not on a public entry point: the one caller that needs
 * a throwaway HOME is vigiles's own preflight (`output-style-arms.ts`), whose
 * run must not depend on, or act as, the machine it happens to run on.
 */
export async function runHarnessTestIn(
  spec: HarnessTestSpec,
  opts: RunHarnessTestOptions,
  home: HarnessRunHome["home"],
): Promise<HarnessTestResult> {
  return runHarnessTestWith(spec, opts, { home, confiner: realConfiner });
}

/** How one run executes: directly, or under this usable confiner. */
type Execution =
  | { readonly kind: "direct" }
  | {
      readonly kind: "confined";
      readonly confiner: Extract<Confiner, { kind: "usable" }>;
    };

/**
 * Apply the safe-by-default policy (`decideSandbox`) with the injected
 * backend's availability, and refuse what cannot run. A confined run of a
 * harness other than Claude Code is refused: only Claude Code has been run
 * through the confiner.
 */
function chooseExecution(
  spec: HarnessTestSpec,
  runtimeName: string,
  getConfiner: () => Confiner,
): Execution {
  const policy = { trusted: specTrusted(spec), mode: spec.sandbox ?? "auto" };
  // A direct run never depends on availability, so it never pays the probe.
  if (decideSandbox({ ...policy, available: true }).action === "direct") {
    return { kind: "direct" };
  }
  const confiner = getConfiner();
  // decideSandbox refuses exactly when no backend is usable, so the refusal
  // names the backend's own reason rather than a generic one.
  if (confiner.kind === "unusable") {
    throw new Error(refusal(spec.sandbox, confiner.reason));
  }
  if (runtimeName !== claudeCodeRuntime.name) {
    throw new Error(
      `sandbox not supported for ${runtimeName}: confined execution is Claude Code only. Pass sandbox: false to run ${runtimeName} unconfined (you audited the code, or trust the outer container).`,
    );
  }
  return { kind: "confined", confiner };
}

/** Why a run that must be confined cannot be, and the way out. Pure. */
function refusal(mode: SandboxMode | undefined, reason: string): string {
  const what =
    mode === "strict"
      ? "sandbox: 'strict' requires confinement"
      : "refusing to execute an untrusted plugin's hooks without a sandbox";
  return `${what}, and no confinement backend is usable here: ${reason}. Pass sandbox: false to run unconfined if you trust this code / the outer container.`;
}

/** Remove a run's directory and fail it: no result is handed back to clean it. */
function failRun(cwd: string, message: string): never {
  rmSync(cwd, { recursive: true, force: true });
  throw new Error(message);
}

/**
 * Run the agent under `confiner`, reaching the host's mock as its one allowed
 * host. A confined run that never reached the mock is a failure, never a pass
 * with zero turns: inside a sandbox that means the route to the model is
 * broken, and every check on the run would be read off an empty transcript.
 */
async function runConfined(
  confiner: Extract<Confiner, { kind: "usable" }>,
  launch: AgentLaunch,
): Promise<Readonly<RunOut>> {
  const { runtime, mock } = launch;
  const res = await confiner.run({
    command: confinedAgentCommand(runtime.agentBinary, launch.args),
    stdin: "",
    cwd: launch.cwd,
    env: runtime.wireMock(mock.url).env,
    network: { kind: "allow", hosts: [new URL(mock.url).host] },
    timeoutMs: launch.timeoutMs,
  });
  return confinedOutcome(
    { cwd: launch.cwd, backend: confiner.name },
    res,
    mock.requests,
  );
}

/** A confined run's result as a {@link RunOut}, or the run failed. */
function confinedOutcome(
  run: { readonly cwd: string; readonly backend: string },
  res: ConfineResult,
  requests: readonly ModelRequest[],
): Readonly<RunOut> {
  const { cwd, backend } = run;
  if (!res.launched) {
    return failRun(
      cwd,
      `the sandbox (${backend}) failed before the agent started: ${res.stderr.trim()}`,
    );
  }
  if (requests.length === 0) {
    return failRun(
      cwd,
      `the agent never reached the model inside the sandbox (${backend}): ` +
        `exit ${String(res.status)}, signal ${String(res.signal)}, stderr: ${res.stderr.trim().slice(-2000)}`,
    );
  }
  // TODO(#743): a run killed by the timeout has no status; it reads as exit 1
  // here, never as a pass.
  return { code: res.status ?? 1, stdout: res.stdout, stderr: res.stderr };
}

/** Everything one agent launch needs, on either path. */
interface AgentLaunch {
  readonly execution: Execution;
  readonly runtime: HarnessTestDriver["runtime"];
  readonly args: readonly string[];
  readonly cwd: string;
  readonly mock: HarnessMockHandle;
  readonly timeoutMs: number;
  readonly home: HarnessRunHome["home"];
}

/** Launch the agent against the mock, confined or direct. */
function launchAgent(launch: AgentLaunch): Promise<Readonly<RunOut>> {
  return launch.execution.kind === "confined"
    ? runConfined(launch.execution.confiner, launch)
    : spawnAgent(launch.runtime, launch.args, {
        cwd: launch.cwd,
        baseUrl: launch.mock.url,
        timeoutMs: launch.timeoutMs,
        home: runHomeIn(launch.cwd, launch.home),
      });
}

/**
 * The driver's argv for this run. A driver refuses a spec it cannot run (Codex
 * and `tools`) inside buildArgs; that refusal must not leave the run's temp dir
 * behind (the mock is closed by the caller's finally).
 */
function argsFor(
  driver: HarnessTestDriver,
  spec: HarnessTestSpec,
  run: {
    readonly cwd: string;
    readonly hasSettings: boolean;
    readonly mockArgs: readonly string[];
  },
): readonly string[] {
  try {
    return driver.buildArgs(
      driverContext(spec, run.cwd, run.hasSettings, run.mockArgs),
    );
  } catch (error) {
    rmSync(run.cwd, { recursive: true, force: true });
    throw error;
  }
}

/**
 * {@link runHarnessTest} with its {@link HarnessRunSeams} handed in. Not on a
 * public entry point. The confined path ignores `home`: the backend builds the
 * agent's environment and HOME itself.
 */
export async function runHarnessTestWith(
  spec: HarnessTestSpec,
  opts: RunHarnessTestOptions,
  seams: HarnessRunSeams,
): Promise<HarnessTestResult> {
  // Tell the CLI runner this script exercised the harness, so a file that runs
  // NOTHING can be told apart from one that ran and passed. See check-count.ts.
  recordCheck();
  // Default (no adapter): the Claude Code driver.
  const driver: HarnessTestDriver = opts.adapter
    ? await requireDriver(opts.adapter)
    : claudeCodeDriver;
  const execution = chooseExecution(spec, driver.runtime.name, seams.confiner);
  const { files, settings, check } = fixtureFor(spec, opts.adapter);
  const cwd = makeTmpDir("harness");
  writeFixture(cwd, files, settings);
  // Both paths: the mock runs in this process, on the host's loopback. Start
  // it first so its URL feeds the driver's mock-wiring args.
  const mock = await driver.startMock(spec.model);
  try {
    const out = await launchAgent({
      execution,
      runtime: driver.runtime,
      args: argsFor(driver, spec, {
        cwd,
        hasSettings: settings !== undefined,
        mockArgs: driver.runtime.wireMock(mock.url).args,
      }),
      cwd,
      mock,
      timeoutMs: spec.timeoutMs ?? 60000,
      home: seams.home,
    });
    // A script that was never consumed is otherwise invisible — the run just
    // looks empty. `scriptUnconsumedWarning` names the one shape that produces
    // it (every request arriving without tool declarations, so nothing looked
    // like an agent turn) instead of leaving it to be rediscovered.
    warnUnconsumed(mock.count, mock.sideChannelCount ?? 0);
    assertRunSound(cwd, out.stderr, spec.model, mock.requests, spec.tools);
    return check(
      makeResult(cwd, out, driver.parseRun(out.stdout), mock.count, [
        ...mock.requests,
      ]),
    );
  } finally {
    await mock.close();
  }
}

/**
 * The fixture to write, and the check its result must pass. Without
 * `outputStyle` the check returns the result as it is.
 */
function fixtureFor(
  spec: HarnessTestSpec,
  adapter: HarnessAdapter | undefined,
): {
  readonly files: Readonly<Record<string, string>>;
  readonly settings: unknown;
  readonly check: (result: HarnessTestResult) => HarnessTestResult;
} {
  // One layout for both phases: the plugin is loaded the way the selected
  // harness lays it out, the same layout the style is then planned against.
  const { layout } = adapter ?? defaultAdapter;
  const resolved = resolveHarness(
    { plugin: spec.plugin, settings: spec.settings, files: spec.files },
    layout,
    diskView,
  );
  if (spec.outputStyle === undefined)
    return { ...resolved, check: (result) => result };
  const rules = layout.outputStyles;
  if (rules === undefined)
    throw new Error("outputStyle: this harness has no output styles");
  const plan = planStyleRun(
    layout,
    { path: spec.outputStyle, text: readStyleFile(spec.outputStyle) },
    resolved,
  );
  if (plan.kind === "refused") throw new Error(`outputStyle: ${plan.reason}`);
  return {
    files: plan.files,
    settings: plan.settings,
    check: (result) => {
      if (styleReached(rules, plan.style, result.modelRequests)) return result;
      throw new Error(
        `outputStyle: "${plan.style.name ?? ""}" never reached the model — ` +
          `no request carried it, so the harness did not load it. ` +
          `Work dir kept for inspection: ${result.cwd}`,
      );
    },
  };
}

/**
 * The files and settings a run with `outputStyle` writes — the style at its
 * place, selected by the name the harness reads from it. The same fixture
 * `runHarnessTest({ outputStyle })` runs, so an eval arm built from it gets
 * exactly what that run proved reaches the model.
 */
export function outputStyleFixture(
  outputStyle: string,
  adapter?: HarnessAdapter,
): {
  readonly files: Readonly<Record<string, string>>;
  readonly settings: unknown;
} {
  const { files, settings } = fixtureFor({ outputStyle, model: [] }, adapter);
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
