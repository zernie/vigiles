/**
 * Whether a hook run's result is the hook's own decision, and the result
 * shape that follows from it.
 *
 * A confined deny counts only when the hook lets a harmless CANARY through
 * under the same sandbox (`src/core/canary.ts`): a guard that fails closed
 * because the sandbox refused its write or its network call denies the canary
 * too, and its "block" then shows only that it broke. The canary runs lazily,
 * once, and only for a confined deny; an allow, a timeout and an unconfined
 * run need none.
 *
 * Two denies of the canary still count. A hook whose `condition` does not
 * select the canary is never asked about it (`not-selected`): the canary has
 * nothing to say there. A trusted hook that denies the canary unconfined too
 * (a deny-all guard, a tool-name guard) denies by design, not because the
 * sandbox broke it (`denies-anyway`); that re-check runs the hook unconfined,
 * so it is skipped for foreign code, `sandbox: "strict"` and a machine that
 * set `VIGILES_EXPECT_SANDBOX=1`.
 *
 * An undecided result keeps `blocked` in its type (dropping it would turn
 * every `r.blocked` into a compile error), but reading it throws
 * `CannotTellError`: `false` there would be a green "it did not block" over a
 * run that decided nothing. `JSON.stringify` never throws: `toJSON` carries
 * `verdict` and leaves `blocked` out.
 */
import { join } from "node:path";
import { omit } from "remeda";

import { CannotTellError } from "./check.js";
import { buildCanary, WEAK_CANARY_TABLE } from "./core/canary.js";
import {
  answerOf,
  type Answer,
  type CanaryOutcome,
} from "./core/confinement.js";
import type { HookProtocol } from "./core/hook-protocol.js";
import type { HookRunResult } from "./run-hook.js";
import { undecidedText } from "./core/sandbox-texts.js";
import {
  hostOf,
  runScriptUncounted,
  type RunScriptDeps,
  type RunScriptOptions,
  type ScriptRunResult,
  type SpawnedRunResult,
} from "./run-script.js";

/** What re-running the hook on its canary needs. */
export interface CanaryRun {
  readonly command: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly opts: RunScriptOptions;
  readonly deps: RunScriptDeps;
  readonly protocol: HookProtocol;
  /** Whether a run's exit or output denied, read mechanically. */
  readonly denied: (r: ScriptRunResult) => boolean;
  /** Whether the hook's declared condition lets the harness spawn it for `event`. */
  readonly selects: (event: Readonly<Record<string, unknown>>) => boolean;
}

/** The first line of `text`, trimmed. */
function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

/** The canary for the run's event: a harmless twin of it, or none. */
function canaryFor(run: CanaryRun): ReturnType<typeof buildCanary> {
  const host = hostOf(run.deps);
  return buildCanary(run.input, run.protocol.canary ?? WEAK_CANARY_TABLE, {
    startDir: run.opts.cwd ?? host.cwd,
    scratchFile: join(host.tmp, "vigiles-canary.txt"),
  });
}

/** Run the hook on the canary for its event, and read what it did. */
function canaryOutcome(run: CanaryRun): CanaryOutcome {
  const canary = canaryFor(run);
  if (canary.kind === "none") return { kind: "none" };
  if (!run.selects(canary.event)) return { kind: "not-selected" };
  const r = runScriptUncounted(
    {
      command: run.command,
      stdin: JSON.stringify(canary.event),
      opts: run.opts,
    },
    run.deps,
  );
  if (r.termination?.kind === "timed-out")
    return { kind: "timed-out", afterMs: r.termination.afterMs };
  if (!run.denied(r)) return { kind: "allowed" };
  if (deniesUnconfinedToo(run, canary.event)) return { kind: "denies-anyway" };
  return {
    kind: "denied",
    exitCode: r.exitCode,
    firstStderrLine: firstLine(r.stderr),
  };
}

/**
 * Whether the hook also denies the canary WITHOUT the sandbox: then the
 * sandbox is not why it denies, and its deny of the case stands. Asked only
 * of your own code (`trusted`), never under `"strict"` or
 * `VIGILES_EXPECT_SANDBOX`, which promise nothing runs unconfined. The input
 * is the harmless canary, and your own code ran unconfined on every input
 * before the sandbox was the default.
 */
function deniesUnconfinedToo(
  run: CanaryRun,
  event: Readonly<Record<string, unknown>>,
): boolean {
  if (!mayRunUnconfined(run)) return false;
  const opts = omit(run.opts, ["recordEgress", "egress", "writable"]);
  const r = runScriptUncounted(
    {
      command: run.command,
      stdin: JSON.stringify(event),
      opts: { ...opts, sandbox: { off: "the canary's unconfined re-check" } },
    },
    run.deps,
  );
  return r.termination?.kind !== "timed-out" && run.denied(r);
}

/** Whether this run's promises allow an unconfined canary. */
function mayRunUnconfined(run: CanaryRun): boolean {
  return (
    run.opts.trusted !== false &&
    run.opts.sandbox !== "strict" &&
    run.deps.facts?.().expectSandbox !== true
  );
}

/**
 * The answer for one spawned run. The canary runs only for a confined deny
 * that did not time out: everywhere else `answerOf` never reads it.
 */
export function hookAnswer(
  res: SpawnedRunResult,
  mechanicalBlock: boolean,
  run: CanaryRun,
): Answer {
  const { confinement, termination } = res;
  const needsCanary =
    confinement.kind === "confined" &&
    mechanicalBlock &&
    termination.kind !== "timed-out";
  return answerOf({
    confinement,
    termination,
    mechanicalBlock,
    canary: needsCanary ? canaryOutcome(run) : { kind: "none" },
  });
}

/** The JSON form of a result: its enumerable fields, never `blocked`. */
function jsonView(result: object): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(result).filter(([k]) => k !== "blocked"),
  );
}

/**
 * The finished result: `blocked` a plain field when the run decided, a
 * non-enumerable getter that throws when it did not; `toJSON` never emits it.
 */
export function withBlocked(
  base: Omit<HookRunResult, "blocked">,
  blocked: boolean,
  answer: Answer,
): HookRunResult {
  return Object.defineProperties(
    { ...base, blocked },
    {
      ...(answer.kind === "decided"
        ? {}
        : { blocked: throwingBlocked(answer) }),
      toJSON: {
        enumerable: false,
        value(this: object) {
          return jsonView(this);
        },
      },
    },
  );
}

/** The `blocked` of an undecided run: hidden from JSON, and it throws when read. */
function throwingBlocked(
  answer: Exclude<Answer, { readonly kind: "decided" }>,
): Readonly<PropertyDescriptor> {
  return {
    enumerable: false,
    get(): never {
      throw new CannotTellError([
        {
          verdict: "unknown",
          message: undecidedText(answer),
          harness: "runHook",
          why: `the hook run is ${answer.kind}`,
        },
      ]);
    },
  };
}
