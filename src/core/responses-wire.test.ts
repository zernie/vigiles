/**
 * The Responses wire halves a mock needs: the stream that answers a request,
 * and the call results the next request carries. Pure; the real-agent proof is
 * the Codex mock's gated test (src/adapters/codex/mock-model.test.ts).
 */
import { test, expect } from "vitest";
import { z } from "zod";

import {
  experimental_renderResponsesStream,
  experimental_responsesCallOutputs,
} from "./responses-wire.js";

/** The `data:` payloads of an SSE stream, parsed. */
const event = z.record(z.string(), z.unknown());
const events = (sse: string): readonly Readonly<Record<string, unknown>>[] =>
  sse
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => event.parse(JSON.parse(l.slice("data: ".length))));

test("a text answer streams the nine measured events, the text in the completed response", () => {
  const sse = experimental_renderResponsesStream(
    { kind: "text", text: "HELLO" },
    "m",
  );
  const types = events(sse).map((e) => e.type);
  // Guards: the sequence real codex completes a turn on, in its order.
  expect(types).toEqual([
    "response.created",
    "response.in_progress",
    "response.output_item.added",
    "response.content_part.added",
    "response.output_text.delta",
    "response.output_text.done",
    "response.content_part.done",
    "response.output_item.done",
    "response.completed",
  ]);
  // Guards: the completed response carries the message, so a client reading
  // only `response.completed` still gets the text.
  expect(JSON.stringify(events(sse).at(-1))).toContain("HELLO");
});

test("a function call arrives whole, with its name, arguments and call id", () => {
  const sse = experimental_renderResponsesStream(
    {
      kind: "function-call",
      name: "exec_command",
      arguments: '{"cmd":"echo hi"}',
      callId: "call_7",
    },
    "m",
  );
  const all = events(sse);
  // Guards: no text events on a call turn, which would make the agent read
  // the turn as an answer and never run the call.
  expect(all.map((e) => e.type)).toEqual([
    "response.created",
    "response.in_progress",
    "response.output_item.added",
    "response.output_item.done",
    "response.completed",
  ]);
  const done = all.find((e) => e.type === "response.output_item.done");
  // Guards: the item the agent executes names the function and the id it
  // answers with, and carries the arguments as JSON text.
  expect(done?.item).toMatchObject({
    type: "function_call",
    name: "exec_command",
    arguments: '{"cmd":"echo hi"}',
    call_id: "call_7",
  });
});

test("call results are read by call id, from a string or from content parts", () => {
  const body = JSON.stringify({
    input: [
      { type: "message", role: "user", content: [{ text: "go" }] },
      { type: "function_call", call_id: "a", name: "x", arguments: "{}" },
      { type: "function_call_output", call_id: "a", output: "first" },
      {
        type: "function_call_output",
        call_id: "b",
        output: [{ type: "input_text", text: "sec" }, { text: "ond" }],
      },
    ],
  });
  // Guards: each result is keyed by the id the call was served with; the
  // call item itself and the user message are not results.
  expect([...experimental_responsesCallOutputs(body)]).toEqual([
    ["a", "first"],
    ["b", "second"],
  ]);
});

test("a body that is not a Responses request has no call results", () => {
  // Guards: a malformed body reads as "nothing came back", never a throw
  // inside the mock's request handler.
  expect(experimental_responsesCallOutputs("{not json").size).toBe(0);
  expect(experimental_responsesCallOutputs('{"input":"x"}').size).toBe(0);
  // Guards: a result item missing its call id cannot be joined, so it is skipped.
  expect(
    experimental_responsesCallOutputs(
      JSON.stringify({
        input: [{ type: "function_call_output", output: "x" }],
      }),
    ).size,
  ).toBe(0);
});
