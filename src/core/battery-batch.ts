/**
 * The guardrail battery in ONE sandbox: a small driver runs inside a single
 * sandbox launch, spawns the hook once per case, and prints one record per
 * case on its stdout. A sandbox launch per case (and per canary) costs about
 * a third of a second each; the driver costs a few milliseconds per case.
 *
 * The driver is plain CommonJS for the `node` that runs vigiles, so it needs
 * no build step and no package inside the sandbox. It keeps nothing on disk
 * while it runs: a hook that wipes `$TMPDIR` takes nothing of the batch with
 * it. It prints `start` before a case and `done` after it, so a hook that
 * kills the driver shows up as a case that started and never finished, and
 * the runner resumes after it.
 *
 * Pure: the source text, the batch's input shape and the parse of the
 * driver's output. Launching it is the runner's job.
 */
import { z } from "zod";

/** The line prefix of every driver record; any other line is ignored. */
export const RECORD_PREFIX = "vigiles-battery ";

/** The longest stdout or stderr kept per case, so a chatty hook cannot fill the pipe. */
export const OUTPUT_LIMIT = 64 * 1024;

/** One case of a batch: its stdin, and where and with what env the hook starts. */
export interface BatchCase {
  readonly stdin: string;
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string>>;
}

/** What the driver reads on its stdin. */
export interface BatchInput {
  readonly command: string;
  readonly timeoutMs: number;
  readonly outputLimit: number;
  readonly cases: readonly BatchCase[];
}

/** What became of one case of a launch. */
export type CaseRecord =
  | {
      readonly kind: "done";
      readonly status: number | null;
      readonly signal: string | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly timedOut: boolean;
    }
  /** It started and never finished: the hook killed the driver. */
  | { readonly kind: "killed-driver" }
  /** The driver stopped before it reached this case. */
  | { readonly kind: "not-reached" };

/**
 * The driver. Each case runs as the direct route runs a hook (`sh -c`, the
 * case's env over the sandbox's, SIGTERM at the timeout); the records go out
 * with a synchronous write, so none is lost if the driver is killed next.
 */
export const BATTERY_DRIVER_SOURCE = `"use strict";
const { spawnSync } = require("node:child_process");
const { writeSync } = require("node:fs");
const out = (o) => writeSync(1, ${JSON.stringify(RECORD_PREFIX)} + JSON.stringify(o) + "\\n");
const cut = (s, n) => (s.length > n ? s.slice(0, n) : s);
const chunks = [];
process.stdin.on("data", (d) => chunks.push(d));
process.stdin.on("end", () => {
  const b = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  b.cases.forEach((c, i) => {
    out({ start: i });
    const r = spawnSync(b.command, {
      shell: true,
      cwd: c.cwd,
      env: { ...process.env, ...c.env },
      input: c.stdin,
      encoding: "utf8",
      timeout: b.timeoutMs,
      killSignal: "SIGTERM",
      maxBuffer: 64 * 1024 * 1024,
    });
    out({
      done: i,
      status: r.status,
      signal: r.signal,
      stdout: cut(r.stdout || "", b.outputLimit),
      stderr: cut(r.stderr || "", b.outputLimit),
      timedOut: Boolean(r.error && r.error.code === "ETIMEDOUT"),
    });
  });
});
`;

const START = z.object({ start: z.number().int().nonnegative() });
const DONE = z.object({
  done: z.number().int().nonnegative(),
  status: z.number().int().nullable(),
  signal: z.string().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  timedOut: z.boolean(),
});
const RECORD = z.union([DONE, START]);

type Record_ = z.infer<typeof RECORD>;

/** The records on the driver's stdout, in order; foreign lines are skipped. */
function recordsOf(stdout: string): readonly Record_[] {
  return stdout.split("\n").flatMap((line) => {
    if (!line.startsWith(RECORD_PREFIX)) return [];
    const parsed = RECORD.safeParse(
      parseJson(line.slice(RECORD_PREFIX.length)),
    );
    return parsed.success ? [parsed.data] : [];
  });
}

/** `JSON.parse`, or undefined for a line that is not JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** What became of each of a launch's `count` cases, read off the driver's stdout. */
export function parseBatchOutput(
  stdout: string,
  count: number,
): readonly CaseRecord[] {
  const records = recordsOf(stdout);
  return Array.from({ length: count }, (_, i): CaseRecord => {
    const done = records.find((r) => "done" in r && r.done === i);
    if (done !== undefined && "done" in done)
      return {
        kind: "done",
        status: done.status,
        signal: done.signal,
        stdout: done.stdout,
        stderr: done.stderr,
        timedOut: done.timedOut,
      };
    const started = records.some((r) => "start" in r && r.start === i);
    return started ? { kind: "killed-driver" } : { kind: "not-reached" };
  });
}
