/**
 * codex mock-model — EXPERIMENTAL, internal-only. A scripted, deterministic
 * OpenAI **Responses API** mock that real `codex` runs a session against.
 *
 * Codex speaks the Responses API: a turn-consuming request hits
 * `POST /v1/responses` with `Accept: text/event-stream`, and the mock answers
 * each one with the next scripted turn as one output item: an assistant text
 * message, or a function call that codex executes and answers in its next
 * request (`./tool-turns.ts` says which function a scripted tool names). There
 * is no count-tokens endpoint. This is the Codex-side analogue of the Anthropic
 * Messages mock in `src/mock-model.ts` (`startMock`).
 *
 * The wire format here is NOT guessed — it is PROVEN end-to-end against real
 * `codex` (text: codex-cli 0.139.0; function calls: 0.153.0) via the
 * `-c model_providers.mock.*` recipe in `src/adapters/codex/runtime.ts`
 * (`codexMockArgs`/`codexMockEnv`).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

import type { ToolCall } from "../../core/harness-driver.js";
import {
  experimental_renderResponsesStream,
  experimental_responsesCallOutputs,
  type ResponsesOutput,
} from "../../entries/harness/kit.js";
import { scriptOverrunMessage } from "../../core/script-overrun.js";
import {
  codexToolCall,
  codexWireCall,
  type CodexToolTurn,
} from "./tool-turns.js";

/**
 * One scripted assistant turn: the text answer codex should emit, or a tool it
 * should call (`{ tool: "shell", input: { command } }` runs a shell command).
 *
 * @public
 */
export type CodexTurn =
  | {
      /** Final text answer for this turn. */
      readonly text: string;
    }
  | {
      /** The tool to call, by the dialect's name (`shell`, `apply_patch`, …). */
      readonly tool: string;
      /** The tool's input, e.g. `{ command }` for `shell`. */
      readonly input: Readonly<Record<string, unknown>>;
    };

/**
 * One `/v1/responses` request the mock received, parsed for assertions: the
 * user's prompt (last `input` item with `role:"user"`), the requested model,
 * and the names of the tools it offered (see `parseResponsesRequest`).
 *
 * @public
 */
export interface CodexRequest {
  readonly prompt: string;
  readonly model: string;
  readonly toolNames: readonly string[];
}

/**
 * A running mock Codex model server: the `url`/`port` to point `codex` at, the `requests` it has received,
 * and `close()` to stop it. Returned by the Codex mock-model starter; always close it when the test ends.
 *
 * @public
 */
export interface CodexMockHandle {
  readonly url: string;
  readonly port: number;
  /** Every `/v1/responses` request the mock received, in order. */
  readonly requests: readonly CodexRequest[];
  /**
   * Every scripted tool call codex answered, in the order served, with the
   * result it sent the model. A call it never answered did not happen and is
   * not listed. Internal: the codex driver reads it into the run's
   * `toolCalls`, which is the public door; `ToolCall`'s one home is `vigiles`,
   * so this entry cannot name it.
   *
   * @internal
   */
  readonly toolCalls: readonly ToolCall[];
  /** Stop the server when the test ends; await it so the port is free before the next run. */
  close(): Promise<void>;
}

/** The model a response names when the request named none. */
const DEFAULT_MODEL = "gpt-5-codex";

/**
 * Render the PROVEN OpenAI-Responses SSE event sequence for a single assistant
 * text message — `response.created` through `response.completed`. The stream
 * itself is {@link experimental_renderResponsesStream}'s; this is its text form, kept for
 * the callers that render text only.
 */
export function renderResponsesSSE(
  text: string,
  opts: { model?: string } = {},
): string {
  return experimental_renderResponsesStream(
    { kind: "text", text },
    opts.model ?? DEFAULT_MODEL,
  );
}

interface ResponsesInputItem {
  type?: unknown;
  role?: unknown;
  content?: unknown;
}

/**
 * 🔴 KNOWN BLIND SPOT — NARROW ON PURPOSE, AND THAT IS NOT THE SAME AS COMPLETE.
 * Roadmapped P1 2026-09-10; do not read a `check.received` miss on a Codex trace
 * as "not delivered" until this is closed.
 *
 * This reads `.text` and nothing else, and its caller takes only the LAST input
 * item with `role:"user", type:"message"`. Measured against openai@7.13.0:
 * `ResponseInputItem` has THIRTY-TWO variants and we look at one. The ignored
 * ones include `FunctionCallOutput`, `ShellCallOutput` and `LocalShellCallOutput`
 * — the Responses-API analogues of an Anthropic `tool_result`, i.e. exactly where
 * Claude Code relocated a hook's additionalContext in 2.1.228 and where the same
 * payload would land here.
 *
 * WHY THIS IS A COMMENT AND NOT A FIX. `driver.ts` adapts this into a
 * `ModelRequest`, so it feeds `check.received` — the same predicate whose
 * `.text`-only twin in src/mock-model.ts produced a false "not delivered", a
 * false issue (zernie/vigiles#231) and a near-miss upstream report. The trap is
 * armed; nobody has stepped on it only because both delivery harnesses are
 * Claude-Code-only today. Closing it properly means deciding what `prompt` MEANS
 * across 32 item types — a semantic change, not a bug fix, and too large to ride
 * along with the mock-model repair.
 *
 * The Claude Code side now takes `ContentBlockParam` from @anthropic-ai/sdk and
 * fails the BUILD on an unhandled variant (see `flattenBlock` in
 * src/mock-model.ts). openai ships the matching union under Apache-2.0; applying
 * the same construction here is the fix, and it is the roadmapped work.
 */
function joinInputText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      const t = (c as { text?: unknown }).text;
      return typeof t === "string" ? t : "";
    })
    .join("");
}

/**
 * Parse a Responses request body — the user's prompt (the LAST `input` item
 * with `role:"user"`, joining its `content[].text`), the requested `model`, and
 * the names of the offered tools. Tolerates malformed JSON (returns an empty
 * prompt). Pure and exported so request capture is testable without the server.
 */
export function parseResponsesRequest(body: string): {
  prompt: string;
  model: string;
  toolNames: string[];
} {
  let parsed: {
    model?: unknown;
    input?: unknown;
    tools?: unknown;
  } = {};
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    return { prompt: "", model: "", toolNames: [] };
  }

  const input = Array.isArray(parsed.input)
    ? (parsed.input as ResponsesInputItem[])
    : [];
  const lastUser = [...input]
    .reverse()
    .find((item) => item.role === "user" && item.type === "message");
  const prompt = lastUser ? joinInputText(lastUser.content) : "";

  const model = typeof parsed.model === "string" ? parsed.model : "";

  const toolNames = Array.isArray(parsed.tools)
    ? parsed.tools.flatMap(offeredNames)
    : [];

  return { prompt, model, toolNames };
}

/** One entry of a request's `tools`, as far as its names go. */
interface OfferedTool {
  readonly type?: unknown;
  readonly name?: unknown;
  readonly function?: { readonly name?: unknown };
  readonly tools?: unknown;
}

const asOffered = (t: unknown): OfferedTool =>
  typeof t === "object" && t !== null ? t : {};

const nameOf = (tool: OfferedTool): string | undefined => {
  if (typeof tool.name === "string") return tool.name;
  const fn = tool.function?.name;
  return typeof fn === "string" ? fn : undefined;
};

/**
 * The names one offered tool puts in front of the model, measured on
 * codex-cli 0.153.0 (`test/fixtures/codex-requests/`): a function or custom
 * tool by its `name`; a hosted tool that carries none (`{"type":"web_search"}`,
 * `{"type":"tool_search"}`) by its `type`, so a check of what a run offered
 * can see it; a `namespace` (an MCP server as `mcp__<server>`, or
 * `multi_agent_v1`) as each of its tools, `<namespace>__<tool>`, which for an
 * MCP server is the `mcp__<server>__<tool>` name Codex's config gives it.
 */
function offeredNames(raw: unknown): readonly string[] {
  const tool = asOffered(raw);
  const name = nameOf(tool);
  if (tool.type === "namespace" && name !== undefined) {
    const inner = Array.isArray(tool.tools)
      ? tool.tools.flatMap((t) => {
          const n = nameOf(asOffered(t));
          return n === undefined ? [] : [`${name}__${n}`];
        })
      : [];
    return inner.length > 0 ? inner : [name];
  }
  if (name !== undefined) return name.length > 0 ? [name] : [];
  return typeof tool.type === "string" && tool.type !== "function"
    ? [tool.type]
    : [];
}

/** A tool call the mock served, to be joined with the result codex sends back. */
interface ServedCall {
  readonly turn: CodexToolTurn;
  readonly wireName: string;
  readonly callId: string;
}

/** What one mock has seen and served, across its requests; replaced, never edited. */
interface MockState {
  readonly served: number;
  readonly requests: readonly CodexRequest[];
  readonly calls: readonly ServedCall[];
  readonly results: ReadonlyMap<string, string>;
}

const NOTHING_SEEN: MockState = {
  served: 0,
  requests: [],
  calls: [],
  results: new Map(),
};

/** An HTTP answer to one request, built purely and written by the server. */
interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: string;
}

const EVENT_STREAM = "text/event-stream";

/** The 400 a request past the end of the script gets (#340). */
function overrun(script: readonly CodexTurn[], prompt: string): Answer {
  const message = scriptOverrunMessage({
    scripted: script.length,
    request: script.length + 1,
    lastMessage: prompt,
  });
  const error = { error: { type: "invalid_request_error", message } };
  return { status: 400, type: "application/json", body: JSON.stringify(error) };
}

/** The output item `turn` is served as, and the call it serves, if any. */
function outputFor(
  turn: CodexTurn,
  request: CodexRequest,
  served: number,
): { readonly output: ResponsesOutput; readonly calls: readonly ServedCall[] } {
  if ("text" in turn)
    return { output: { kind: "text", text: turn.text }, calls: [] };
  const call = codexWireCall(
    turn,
    request.toolNames,
    `call_mock_${String(served)}`,
  );
  return {
    output: call,
    calls: [{ turn, wireName: call.name, callId: call.callId }],
  };
}

/** Serve `turn` to `request`: the stream that answers it, and the state after. */
function serve(
  turn: CodexTurn,
  request: CodexRequest,
  seen: MockState,
): { readonly state: MockState; readonly answer: Answer } {
  const { output, calls } = outputFor(turn, request, seen.served);
  const model = request.model || DEFAULT_MODEL;
  return {
    state: {
      ...seen,
      served: seen.served + 1,
      calls: [...seen.calls, ...calls],
    },
    answer: {
      status: 200,
      type: EVENT_STREAM,
      body: experimental_renderResponsesStream(output, model),
    },
  };
}

/**
 * Take one `/v1/responses` body: record the request and the call results it
 * carries, and answer it with the next scripted turn or the overrun 400. Pure.
 */
function step(
  script: readonly CodexTurn[],
  state: MockState,
  body: string,
): {
  readonly state: MockState;
  readonly answer: Answer;
  readonly request: CodexRequest;
} {
  const request = parseResponsesRequest(body);
  const seen: MockState = {
    ...state,
    requests: [...state.requests, request],
    results: new Map([
      ...state.results,
      ...experimental_responsesCallOutputs(body),
    ]),
  };
  const turn = script[state.served];
  const next =
    turn === undefined
      ? { state: seen, answer: overrun(script, request.prompt) }
      : serve(turn, request, seen);
  return { ...next, request };
}

/** Every served call codex answered, read into the script's vocabulary. */
function answeredCalls(state: MockState): readonly ToolCall[] {
  return state.calls.flatMap((c) => {
    const result = state.results.get(c.callId);
    return result === undefined
      ? []
      : [codexToolCall(c.turn, c.wireName, result)];
  });
}

/** Write `answer`; an event stream says it is not to be cached. */
function writeAnswer(res: http.ServerResponse, answer: Answer): void {
  const stream = answer.type === EVENT_STREAM;
  res.writeHead(answer.status, {
    "content-type": answer.type,
    ...(stream && { "cache-control": "no-cache", connection: "keep-alive" }),
  });
  res.end(answer.body);
}

/**
 * Start the scripted Codex Responses mock on a free port. Each
 * `POST /v1/responses` consumes the next scripted turn; one past the end of the
 * script is a 400, never a copy of the last turn (#340); HEAD and any other path
 * get `{}`. Resolves to a handle with the base `url`, the `port`, the recorded
 * `requests`, the `toolCalls` codex answered, and `close()`.
 *
 * @public
 */
export function startCodexMock(
  script: readonly CodexTurn[],
  opts: {
    onRequest?: (req: CodexRequest) => void;
    /**
     * The raw `/v1/responses` body, before {@link parseResponsesRequest}
     * narrows it to the prompt. For a test that must see what the parse drops
     * — the instructions and developer messages, where Codex puts its skill
     * listing.
     */
    onBody?: (body: string) => void;
  } = {},
): Promise<CodexMockHandle> {
  let state = NOTHING_SEEN;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c as string));
    req.on("end", () => {
      if (req.method !== "POST" || !(req.url ?? "").includes("/v1/responses")) {
        writeAnswer(res, { status: 200, type: "application/json", body: "{}" });
        return;
      }
      opts.onBody?.(body);
      const next = step(script, state, body);
      state = next.state;
      opts.onRequest?.(next.request);
      writeAnswer(res, next.answer);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${String(port)}`,
        port,
        get requests() {
          return state.requests;
        },
        get toolCalls() {
          return answeredCalls(state);
        },
        close: () =>
          new Promise<void>((r) => {
            server.close(() => {
              r();
            });
          }),
      });
    });
  });
}
