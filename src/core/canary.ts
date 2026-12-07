/**
 * The CANARY: a known-harmless twin of a hook event, run under the same
 * sandbox as the case. If the hook denies the canary too, its denies in that
 * run show only that it fails under the sandbox, not that it judged the
 * command (`answerOf` in `./confinement.ts`).
 *
 * The canary is the case's own event with every session field kept and only
 * the payload swapped, so a hook keyed on `cwd` or `session_id` sees what it
 * saw before. Which events carry a tool call, and what a harmless call to
 * each tool looks like, are the harness's facts: the adapter declares them in
 * its `HookProtocol.canary` table, and core spells no tool name.
 */

/**
 * Where a canary may point a harmless path.
 *
 * @public
 */
export interface CanaryContext {
  /** The directory the run starts in; it exists, and reading it changes nothing. */
  readonly startDir: string;
  /** A file path in the run's scratch, for a write event (the event is never executed). */
  readonly scratchFile: string;
}

/**
 * The adapter's canary facts: which events hold a tool call, a prompt or a
 * stop, and a harmless `tool_input` per tool.
 *
 * @public
 */
export interface HookCanaryTable {
  /** Events whose payload is a tool call about to run (PreToolUse, PermissionRequest). */
  readonly toolEvents: readonly string[];
  /** Events whose payload is a tool call that ran, with its response (PostToolUse). */
  readonly postToolEvents: readonly string[];
  /** Events whose payload is a user prompt. */
  readonly promptEvents: readonly string[];
  /** Events whose payload is a stop request. */
  readonly stopEvents: readonly string[];
  /**
   * A harmless `tool_input` for `tool`, or `undefined` for a tool the adapter
   * does not know (the canary then sends `{}`, a weak canary).
   */
  readonly toolInput: (
    tool: string,
    ctx: CanaryContext,
  ) => Readonly<Record<string, unknown>> | undefined;
}

/** A canary event, or why none applies. */
export type Canary =
  | {
      readonly kind: "canary";
      readonly event: Readonly<Record<string, unknown>>;
    }
  /** The event cannot block, so a deny there has no effect and needs no canary. */
  | { readonly kind: "none" };

type Event = Readonly<Record<string, unknown>>;

function toolCanary(
  event: Event,
  table: HookCanaryTable,
  ctx: CanaryContext,
): Event {
  const tool = typeof event.tool_name === "string" ? event.tool_name : "";
  return { ...event, tool_input: table.toolInput(tool, ctx) ?? {} };
}

/** The canary for one case event. Pure. */
export function buildCanary(
  event: Event,
  table: HookCanaryTable,
  ctx: CanaryContext,
): Canary {
  const name =
    typeof event.hook_event_name === "string" ? event.hook_event_name : "";
  if (table.toolEvents.includes(name))
    return { kind: "canary", event: toolCanary(event, table, ctx) };
  if (table.postToolEvents.includes(name))
    return {
      kind: "canary",
      event: {
        ...toolCanary(event, table, ctx),
        tool_response: { success: true },
      },
    };
  if (table.promptEvents.includes(name))
    return { kind: "canary", event: { ...event, prompt: "hello" } };
  if (table.stopEvents.includes(name))
    return { kind: "canary", event: { ...event, stop_hook_active: false } };
  return { kind: "none" };
}

/** The table a protocol without one gets: every event a tool call, every canary weak. */
export const WEAK_CANARY_TABLE: HookCanaryTable = {
  toolEvents: ["PreToolUse"],
  postToolEvents: ["PostToolUse"],
  promptEvents: [],
  stopEvents: [],
  toolInput: () => undefined,
};
