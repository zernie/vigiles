/**
 * The machine's one child-process primitive: spawn a program, read both
 * streams, kill it at vigiles's deadline, and say how it ended as a
 * `Termination` (the mapping is pure, in `src/core/child-run.ts`). A program
 * that never starts is a `not-started` result, never an unhandled `error`
 * event and never an exit code.
 *
 * The deadline and the kill come from Effect: the child is an
 * `acquireUseRelease` resource whose release kills it if it still runs, so an
 * interrupted run never leaves it behind, and the wait for `close` runs under
 * `timeoutOrElse`, whose fallback kills the child and waits for its `close`.
 */
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";

import {
  terminationOfClose,
  type ChildClose,
  type ChildRequest,
  type ChildRun,
} from "../core/child-run.js";
import { runEffect } from "../core/effect-run.js";

/** The signal vigiles's timer sends: the one a child cannot catch. */
const KILL_SIGNAL = "SIGKILL";

type Child = ChildProcessByStdio<null, Readable, Readable>;

/** Effect's `Effect` namespace, as `runEffect` hands it in (a type only: no load). */
type EffectApi = (typeof import("effect"))["Effect"];
type Effect<A> = import("effect").Effect.Effect<A>;

/** How the child's life ended: it closed, or it never started. */
type Settled =
  | {
      readonly kind: "closed";
      readonly code: number | null;
      readonly signal: string | null;
    }
  | {
      readonly kind: "not-started";
      readonly code: string;
      readonly message: string;
    };

/** A started child, with its end and its two streams as promises. */
interface Started {
  readonly child: Child;
  readonly settled: Promise<Settled>;
  readonly stdout: Promise<string>;
  readonly stderr: Promise<string>;
}

/** The facts the run ended with, before they are read into a {@link ChildRun}. */
interface Ended {
  readonly started: Started;
  readonly settled: Settled;
  readonly timerSignal?: string;
}

/**
 * Run `req` to its end. Resolves, never rejects, for a program that ran or
 * never started; the deadline kills the child and the result says
 * `timed-out` only when the child died of that kill.
 */
export async function runChild(req: ChildRequest): Promise<ChildRun> {
  const ended = await runEffect(({ Effect }) =>
    Effect.acquireUseRelease(
      Effect.sync(() => start(req)),
      (started) => watched(Effect, req, started),
      (started) =>
        Effect.sync(() => {
          stop(started.child);
        }),
    ),
  );
  return childRunOf(req, ended);
}

/** The child's end; past the deadline, the kill and then the end it caused. */
function watched(
  Effect: Readonly<EffectApi>,
  req: ChildRequest,
  started: Started,
): Readonly<Effect<Ended>> {
  const settled = Effect.promise(() => started.settled);
  return settled.pipe(
    Effect.map((s): Ended => ({ started, settled: s })),
    Effect.timeoutOrElse({
      duration: req.timeoutMs,
      orElse: () => pastDeadline(Effect, started, settled),
    }),
  );
}

/** At the deadline: kill the child if it still runs, then wait for its end. */
function pastDeadline(
  Effect: Readonly<EffectApi>,
  started: Started,
  settled: Readonly<Effect<Settled>>,
): Readonly<Effect<Ended>> {
  return Effect.sync(() => stop(started.child)).pipe(
    Effect.flatMap((killed) =>
      settled.pipe(
        Effect.map(
          (s): Ended => ({
            started,
            settled: s,
            ...(killed ? { timerSignal: KILL_SIGNAL } : {}),
          }),
        ),
      ),
    ),
  );
}

/** Spawn the child and start reading its end and its streams. */
function start(req: ChildRequest): Started {
  const child = spawn(req.binary, [...req.args], {
    cwd: req.cwd,
    env: req.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    child,
    settled: settledOf(child),
    stdout: textOf(child.stdout),
    stderr: textOf(child.stderr),
  };
}

/**
 * All of a stream's text, or "" when the stream errors. A stream read early
 * and awaited only on some paths must never reject unhandled: that would end
 * the process, the crash this module exists to prevent.
 */
export function textOf(stream: Readonly<Readable>): Promise<string> {
  return text(stream).catch(() => "");
}

/**
 * The child's end, settled once. `error` with no pid is a spawn that failed;
 * an `error` on a started child (a kill that failed) is not its end, and its
 * `close` still comes. The listener stays on, so no `error` goes unhandled.
 */
function settledOf(child: Readonly<Child>): Promise<Settled> {
  return new Promise((resolve) => {
    child.on("error", (e: Readonly<NodeJS.ErrnoException>) => {
      if (child.pid === undefined)
        resolve({
          kind: "not-started",
          code: e.code ?? "",
          message: e.message,
        });
    });
    child.on("close", (code, signal) => {
      resolve({ kind: "closed", code, signal });
    });
  });
}

/**
 * Kill the child if it has not exited; true only when this call sent the
 * kill, so a child that died before the deadline is never read as timed out.
 * TODO(#1190): this kills only the child, not its process group: a grandchild
 * that holds stdout open keeps `close` from coming after the kill.
 */
function stop(child: Readonly<Child>): boolean {
  if (child.exitCode !== null || child.signalCode !== null) return false;
  return child.kill(KILL_SIGNAL);
}

/** The run's result, once both streams are read. */
async function childRunOf(req: ChildRequest, e: Ended): Promise<ChildRun> {
  if (e.settled.kind === "not-started")
    return {
      kind: "not-started",
      binary: req.binary,
      code: e.settled.code,
      message: e.settled.message,
    };
  const close: ChildClose = {
    code: e.settled.code,
    signal: e.settled.signal,
    ...(e.timerSignal === undefined ? {} : { timerSignal: e.timerSignal }),
  };
  const [stdout, stderr] = await Promise.all([
    e.started.stdout,
    e.started.stderr,
  ]);
  return {
    kind: "ran",
    termination: terminationOfClose(close, req.timeoutMs),
    stdout,
    stderr,
  };
}
