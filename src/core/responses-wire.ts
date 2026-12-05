/**
 * The OpenAI **Responses** wire protocol, the two halves a scripted mock model
 * needs: the SSE stream that answers one request with one output item (a text
 * message or a function call), and the function-call results the agent sends
 * back in its next request.
 *
 * Harness-agnostic on purpose: the Responses API is OpenAI's, not any one
 * agent's, so every harness that speaks it (Codex today) builds its mock on
 * this module, and which tool a scripted call names is the adapter's business.
 *
 * Both halves are PROVEN against a real agent, not read off the API reference:
 * codex-cli 0.153.0 completes a turn on the text stream, executes the function
 * call the call stream carries, and sends its result back as a
 * `function_call_output` item with the same `call_id` in the next request.
 */
import { z } from "zod";

import { jsonText } from "./json-text.js";

/**
 * One output item a mock answers a Responses request with: the assistant's
 * text, or a call to a function tool the request declared.
 *
 * @beta
 */
export type ResponsesOutput =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "function-call";
      /** The function's name, as the request's `tools` declared it. */
      readonly name: string;
      /** The call's arguments: a JSON object, as text. */
      readonly arguments: string;
      /** The id the agent answers the call with, in its next request. */
      readonly callId: string;
    };

const RESP_ID = "resp_mock_1";
const MSG_ID = "msg_mock_1";
const CALL_ITEM_ID = "fc_mock_1";

interface SseEvent {
  readonly type: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** The `response` object every envelope event carries. */
const responseObject = (
  model: string,
  status: "in_progress" | "completed",
  output: readonly unknown[],
) => ({ id: RESP_ID, object: "response", status, model, output, usage: null });

/** The events between `response.in_progress` and `response.completed` for a text message. */
function textEvents(text: string): readonly SseEvent[] {
  const at = { item_id: MSG_ID, output_index: 0, content_index: 0 };
  const item = { type: "message", id: MSG_ID, role: "assistant" };
  const part = { type: "output_text", text };
  return [
    {
      type: "response.output_item.added",
      data: {
        output_index: 0,
        item: { ...item, status: "in_progress", content: [] },
      },
    },
    {
      type: "response.content_part.added",
      data: { ...at, part: { type: "output_text", text: "" } },
    },
    { type: "response.output_text.delta", data: { ...at, delta: text } },
    { type: "response.output_text.done", data: { ...at, text } },
    { type: "response.content_part.done", data: { ...at, part } },
  ];
}

/** The completed item `output` carries in `output_item.done` and `response.completed`. */
function completedItem(
  output: ResponsesOutput,
): Readonly<Record<string, unknown>> {
  return output.kind === "text"
    ? {
        type: "message",
        id: MSG_ID,
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: output.text }],
      }
    : {
        type: "function_call",
        id: CALL_ITEM_ID,
        status: "completed",
        call_id: output.callId,
        name: output.name,
        arguments: output.arguments,
      };
}

/** The item's own events: a text message streams its text, a call arrives whole. */
function itemEvents(
  output: ResponsesOutput,
  item: Readonly<Record<string, unknown>>,
): readonly SseEvent[] {
  return output.kind === "text"
    ? textEvents(output.text)
    : [{ type: "response.output_item.added", data: { output_index: 0, item } }];
}

/**
 * Render the SSE stream that answers one Responses request with `output`,
 * as `model` (the model the request named, echoed in the response object):
 * `response.created` through `response.completed`. A text message streams as
 * the measured nine-event sequence; a function call arrives whole in
 * `response.output_item.added` and `response.output_item.done`, the shape a
 * real agent was measured to execute. Pure, so a mock's wire format is tested
 * without a server.
 *
 * @experimental Measured against one agent (codex-cli 0.153.0); the event set
 * grows when another harness on the Responses API needs more of it.
 * @beta
 */
export function experimental_renderResponsesStream(
  output: ResponsesOutput,
  model: string,
): string {
  const item = completedItem(output);
  const started = responseObject(model, "in_progress", []);
  const events: readonly SseEvent[] = [
    { type: "response.created", data: { response: started } },
    { type: "response.in_progress", data: { response: started } },
    ...itemEvents(output, item),
    { type: "response.output_item.done", data: { output_index: 0, item } },
    {
      type: "response.completed",
      data: { response: responseObject(model, "completed", [item]) },
    },
  ];
  return events
    .map(
      (e) =>
        `event: ${e.type}\ndata: ${JSON.stringify({ type: e.type, ...e.data })}\n\n`,
    )
    .join("");
}

/** A `function_call_output` input item: the result of one call, by its id. */
const callOutputItem = z.object({
  type: z.literal("function_call_output"),
  call_id: z.string(),
  // A string, or content parts whose text is the result.
  output: z.union([
    z.string(),
    z.array(z.object({ text: z.string().optional() })),
  ]),
});

const requestBody = z.object({ input: z.array(z.unknown()) });

/** The result's text: the string, or its content parts' text joined. */
const outputText = (
  output: Readonly<z.infer<typeof callOutputItem>["output"]>,
): string =>
  typeof output === "string"
    ? output
    : output.map((part) => part.text ?? "").join("");

/**
 * The function-call results a Responses request body sends back, by
 * `call_id`: what the agent reported to the model for each call it was asked
 * to make. An item of any other type is not a result and is skipped; a body
 * that is not a Responses request has none. Pure.
 *
 * @experimental Reads the result items only, not the other input item types.
 * @beta
 */
export function experimental_responsesCallOutputs(
  body: string,
): ReadonlyMap<string, string> {
  const parsed = jsonText.pipe(requestBody).safeParse(body);
  if (!parsed.success) return new Map();
  return new Map(
    parsed.data.input.flatMap((raw) => {
      const item = callOutputItem.safeParse(raw);
      return item.success
        ? [[item.data.call_id, outputText(item.data.output)] as const]
        : [];
    }),
  );
}
