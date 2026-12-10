/**
 * Spawn srt and own how the run stops. The script srt runs (and its in-sandbox
 * deadline) is `src/core/srt-launch.ts`; this file is the host half.
 *
 * - srt is never `detached`: it stays in the caller's process group, so a
 *   terminal Ctrl-C reaches it and srt tears the sandbox down.
 * - A timeout is testbud's own fact, never read from the exit code (srt exits 0
 *   on SIGTERM). Sync: `spawnSync`'s timer sends SIGTERM and reports
 *   `ETIMEDOUT`. Async: our timer sends SIGTERM, then SIGKILL one second later
 *   if srt has not closed.
 * - After a timeout on the job-group launcher (macOS), the command's own group
 *   is killed by the id the launcher wrote, since srt's SIGTERM leaves it running.
 * - While async runs are in flight, SIGINT, SIGTERM and SIGHUP to this process
 *   SIGTERM every srt child and stop every egress proxy registered with
 *   `stopOnSignal` first, then the signal is raised again. The handlers go when
 *   the last run ends, so testbud never keeps a process alive. A blocked
 *   `spawnSync` cannot run a handler; the deadline covers srt, and the proxy's
 *   stdin pipe covers the proxy (`src/host/egress-proxy.io.ts`).
 */
import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnSyncReturns,
} from "node:child_process";
import { readFileSync } from "node:fs";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";

import type { SrtLauncher } from "../core/srt-launch.js";

/** One srt process to start: node runs `argv` (srt's CLI and its arguments). */
export interface SrtSpawn {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: string;
  readonly timeoutMs: number;
  readonly launcher: SrtLauncher;
  readonly pgidFile: string;
}

/** How srt ended. `timedOut` is set by testbud's timer alone. */
export interface SrtSpawnResult {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** The spawn's own error other than its timeout (`ENOENT`, `E2BIG`, `ENOBUFS`, ...). */
  readonly spawnError?: string;
}

/** The grace srt gets after SIGTERM before SIGKILL, async route. */
const KILL_GRACE_MS = 1000;

/** Kill the job group the job-group launcher recorded, if it did. */
export function killJobGroup(s: Pick<SrtSpawn, "launcher" | "pgidFile">): void {
  if (s.launcher !== "job-group") return;
  try {
    const pgid = Number.parseInt(readFileSync(s.pgidFile, "utf-8"), 10);
    if (pgid > 1) process.kill(-pgid, "SIGKILL");
  } catch {
    // No id written (srt never launched) or the group is already gone.
  }
}

/** `spawnSync`'s own timer fired. */
function isTimeout(error: Readonly<Error> | undefined): boolean {
  return error !== undefined && "code" in error && error.code === "ETIMEDOUT";
}

/**
 * The most a sandboxed run may print before it is cut off: the guardrail
 * battery's driver prints every case's output (each capped at 64 KiB) from
 * one launch, past `spawnSync`'s default of 1 MiB.
 */
const SRT_MAX_BUFFER = 64 * 1024 * 1024;

/** Run srt and wait; a timeout is `spawnSync`'s own ETIMEDOUT. */
export function spawnSrtSync(s: SrtSpawn): SrtSpawnResult {
  const res: Readonly<SpawnSyncReturns<string>> = spawnSync(
    process.execPath,
    [...s.argv],
    {
      cwd: s.cwd,
      env: s.env,
      input: s.stdin,
      encoding: "utf-8",
      timeout: s.timeoutMs,
      killSignal: "SIGTERM",
      maxBuffer: SRT_MAX_BUFFER,
    },
  );
  const timedOut = isTimeout(res.error);
  if (timedOut) killJobGroup(s);
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout,
    stderr: res.stderr,
    timedOut,
    ...spawnErrorOf(res.error, timedOut),
  };
}

/** A spawn error other than the timeout, which `timedOut` already says. */
function spawnErrorOf(
  error: Readonly<Error> | undefined,
  timedOut: boolean,
): { readonly spawnError?: string } {
  return error === undefined || timedOut ? {} : { spawnError: error.message };
}

/** What to stop if this process is signalled: each in-flight srt child and proxy. */
const inFlight = new Set<() => void>();
const RELAYED: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

function stopAll(): void {
  inFlight.forEach((stop) => {
    stop();
  });
}

function relay(sig: NodeJS.Signals): void {
  stopAll();
  uninstall();
  process.kill(process.pid, sig);
}

const handlers = new Map(
  RELAYED.map((sig) => [
    sig,
    () => {
      relay(sig);
    },
  ]),
);

function install(): void {
  handlers.forEach((h, sig) => process.once(sig, h));
  process.once("exit", stopAll);
}

function uninstall(): void {
  handlers.forEach((h, sig) => process.removeListener(sig, h));
  process.removeListener("exit", stopAll);
}

/**
 * Run `stop` if this process is signalled (or exits) before the returned
 * release is called. The confiner registers each async run's egress proxy here.
 */
export function stopOnSignal(stop: () => void): () => void {
  // A fresh function per registration, so one `stop` held twice is two entries.
  const entry = (): void => {
    stop();
  };
  if (inFlight.size === 0) install();
  // eslint-disable-next-line functional/immutable-data -- the module's registry.
  inFlight.add(entry);
  return () => {
    // eslint-disable-next-line functional/immutable-data -- the module's registry.
    inFlight.delete(entry);
    if (inFlight.size === 0) uninstall();
  };
}

/** The exit of a spawned child: its code and signal, or nulls if it never started. */
function exited(
  child: Readonly<ChildProcess>,
): Promise<readonly [number | null, NodeJS.Signals | null]> {
  return new Promise((resolve) => {
    child.once("error", () => {
      resolve([null, null]);
    });
    child.once("close", (code, signal) => {
      resolve([code, signal]);
    });
  });
}

/** Resolves `true` when `ms` passes first, `false` when `done` settles first. */
async function outlasts(done: Promise<unknown>, ms: number): Promise<boolean> {
  const ac = new AbortController();
  const timer = delay(ms, true, { signal: ac.signal }).catch(() => false);
  const first = await Promise.race([done.then(() => false), timer]);
  ac.abort();
  return first;
}

/** SIGTERM after the timeout, SIGKILL after the grace; `true` when the timeout fired. */
async function enforceTimeout(
  child: Readonly<ChildProcess>,
  closed: Promise<unknown>,
  s: SrtSpawn,
): Promise<boolean> {
  if (!(await outlasts(closed, s.timeoutMs))) return false;
  child.kill("SIGTERM");
  killJobGroup(s);
  if (await outlasts(closed, KILL_GRACE_MS)) child.kill("SIGKILL");
  return true;
}

/** Run srt without blocking the event loop, so a server in this process keeps answering. */
export async function spawnSrt(s: SrtSpawn): Promise<SrtSpawnResult> {
  const child = spawn(process.execPath, [...s.argv], {
    cwd: s.cwd,
    env: s.env,
  });
  const release = stopOnSignal(() => child.kill("SIGTERM"));
  child.stdin.end(s.stdin);
  const closed = exited(child);
  const [stdout, stderr, [status, signal], timedOut] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    closed,
    enforceTimeout(child, closed, s),
  ]).finally(release);
  return { status, signal, stdout, stderr, timedOut };
}
