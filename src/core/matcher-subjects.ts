/**
 * What a hook event's MATCHER is compared against — a harness fact, recorded on
 * the dialect (`HarnessDialect.experimental_hookMatcherSubjects`) and read by
 * the hook matcher check (`./hook-matcher.ts`).
 *
 * A matcher is not always a tool name. On a tool event it selects the tool the
 * call names; on a lifecycle event it selects a SOURCE: Claude Code compares a
 * `SessionStart` matcher with how the session started (`startup`, `resume`, …)
 * and a `Setup` matcher with the flag that ran setup (`init`, `maintenance`).
 * Judging a source matcher against the tool catalog told oh-my-claudecode,
 * whose `SessionStart` hook carries `"matcher": "init"`, to try `Edit` (#1124).
 *
 * An event the table does not hold is not judged: the harness compares its
 * matcher with something vigiles does not model (an agent type, a file name, a
 * server name), or ignores it. A dialect without the table keeps the old
 * reading, a tool name on every event, so an adapter written before it behaves
 * as it did.
 */

/**
 * What one event's matcher selects: the tool a call names, or one of a closed
 * list of sources the harness reports for that event.
 *
 * @public
 */
export type HookMatcherSubject =
  | { readonly kind: "tool-name" }
  | { readonly kind: "source"; readonly values: readonly string[] };

/**
 * The events whose matcher subject is recorded, with the vendor artifact the
 * table was read from.
 *
 * @public
 */
export interface HookMatcherSubjects {
  /** Each judged event and what its matcher selects; an event left out is not judged. */
  readonly events: Readonly<Record<string, HookMatcherSubject>>;
  /** e.g. `"code.claude.com/docs/en/hooks § Matcher patterns, read 2026-12-09"`. */
  readonly capturedFrom: string;
}

/**
 * The subject of `event`'s matcher, or `null` when the table holds a matcher
 * subject vigiles does not judge. No table at all means the tool-name reading.
 */
export function matcherSubjectOf(
  table: HookMatcherSubjects | undefined,
  event: string,
): HookMatcherSubject | null {
  if (table === undefined) return { kind: "tool-name" };
  // Own keys only: an event named `constructor` or `__proto__` would otherwise
  // read a property inherited from Object as its subject.
  return Object.hasOwn(table.events, event)
    ? (table.events[event] ?? null)
    : null;
}

/**
 * What is wrong with a table, one line each: an event the harness does not
 * fire, a source list that is empty or repeats a value, no `capturedFrom`.
 * Read by the adapter conformance kit.
 */
export function hookMatcherSubjectProblems(
  table: HookMatcherSubjects | undefined,
  hookEvents: readonly string[],
): readonly string[] {
  if (table === undefined) return [];
  return [
    ...Object.entries(table.events).flatMap(([event, subject]) =>
      eventProblems(event, subject, hookEvents),
    ),
    ...(table.capturedFrom.trim() === ""
      ? ["needs `capturedFrom`: the vendor page or probe it was read from"]
      : []),
  ];
}

/** The problems with one row of the table. */
function eventProblems(
  event: string,
  subject: HookMatcherSubject,
  hookEvents: readonly string[],
): readonly string[] {
  const unknown = hookEvents.includes(event)
    ? []
    : [`names "${event}", which is not in hookEvents`];
  if (subject.kind === "tool-name") return unknown;
  return [
    ...unknown,
    ...(subject.values.length === 0
      ? [`"${event}" lists no source; record it as unjudged by leaving it out`]
      : []),
    ...(new Set(subject.values).size === subject.values.length
      ? []
      : [`"${event}" lists a source twice`]),
  ];
}

/**
 * How a matcher on a SOURCE event fares: it reaches a source, it is a pattern
 * this check leaves to the regex check, or it is a single name no source holds.
 */
export type SourceMatcherVerdict =
  | { readonly kind: "fires" }
  | { readonly kind: "pattern" }
  | { readonly kind: "dead"; readonly message: string };

/** A single name: the one shape a source matcher is judged in. */
const SINGLE_NAME = /^[A-Za-z0-9_-]+$/;

/**
 * Judge a matcher on a source event. Only a single name is judged; a list or a
 * pattern is left alone, the same don't-cry-wolf line the tool checks draw. A
 * name is dead only when NO source contains it, which holds under both
 * matching styles: equality, and an unanchored regex, where `start` would
 * still reach `startup`. A name another event lists says to move the hook.
 */
export function judgeSourceMatcher(
  { event, matcher }: { readonly event: string; readonly matcher: string },
  values: readonly string[],
  table: HookMatcherSubjects | undefined,
): SourceMatcherVerdict {
  if (!SINGLE_NAME.test(matcher)) return { kind: "pattern" };
  if (values.some((v) => v.includes(matcher))) return { kind: "fires" };
  const owners = eventsWithSource(table, matcher);
  return {
    kind: "dead",
    message:
      owners.length > 0
        ? `Hook matcher \`${matcher}\` is a ${anyOf(owners)} source, not a \`${event}\` one — the hook never fires; move the hook to ${anyOf(owners)}.`
        : `Hook matcher \`${matcher}\` is not a \`${event}\` source — the hook never fires. \`${event}\` matches ${values.join(", ")}.`,
  };
}

/** `` `A` `` or `` `A` or `B` ``. */
function anyOf(names: readonly string[]): string {
  return names.map((n) => `\`${n}\``).join(" or ");
}

/** Every recorded event that lists `value` among its sources. */
function eventsWithSource(
  table: HookMatcherSubjects | undefined,
  value: string,
): readonly string[] {
  return Object.entries(table?.events ?? {}).flatMap(([event, subject]) =>
    subject.kind === "source" && subject.values.includes(value) ? [event] : [],
  );
}
