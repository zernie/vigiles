/**
 * The host-side egress proxy as a child process (`src/egress-proxy.ts`): started
 * synchronously so a caller that then blocks in `spawnSync` (the sandbox run)
 * still has a live proxy, and stopped by its handle. The child is a separate
 * process, so its event loop is not the caller's.
 *
 * 🔴 It dies with the caller, however the caller ends: the caller holds the write
 * end of the proxy's stdin pipe, the kernel closes it when the caller exits (a
 * SIGKILL included), and the proxy exits on that end of file. No handler of the
 * caller's has to run, which a SIGKILL or a loop blocked in `spawnSync` never
 * lets it, and it works alike on macOS and Linux. libuv opens the pipe
 * close-on-exec, so srt and the command it runs never hold it open.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import type { EgressFailure, ProxyNetwork } from "../core/confine.js";
import { EXIT_WITH_PARENT } from "./egress-proxy-server.io.js";

export type EgressProxyOptions = ProxyNetwork & {
  /** A directory the proxy may write its log and port file into. */
  readonly ioDir: string;
  /**
   * The proxy process's env, where it reads the host's own `HTTPS_PROXY` /
   * `HTTP_PROXY` / `NO_PROXY` to chain through. Default: this process's.
   */
  readonly env?: NodeJS.ProcessEnv;
};

/** One recorded request; structurally an `EgressAttempt` of `src/sandbox.ts`. */
export interface ProxyAttempt {
  readonly host: string;
  readonly port: number;
  /** ms epoch when the proxy recorded it. */
  readonly ts: number;
  /** Whether the target was on the allow list (and so forwarded). */
  readonly allowed: boolean;
  /** Allowed, but a hop past the sandbox failed: which, and what it said. */
  readonly failed?: EgressFailure;
  /** Answered by the mock as the model host; the real host was never contacted. */
  readonly impersonated?: true;
}

export interface EgressProxyHandle {
  /** The 127.0.0.1 port the proxy listens on. */
  readonly port: number;
  /** Every CONNECT / absolute-URI request seen so far, allowed or not. */
  attempts(): readonly ProxyAttempt[];
  /** Kill the proxy process, synchronously. Idempotent. */
  stop(): void;
}

const WAIT_CAP_MS = 5_000;

const LogLine = z.union([
  z.object({
    host: z.string(),
    port: z.number(),
    ts: z.number(),
    allowed: z.boolean(),
    impersonated: z.literal(true).optional(),
  }),
  z.object({
    host: z.string(),
    port: z.number(),
    ts: z.number(),
    failed: z.object({
      hop: z.enum(["upstream-proxy", "target"]),
      detail: z.string(),
    }),
  }),
]);

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** The built entry: a sibling `egress-proxy.js` (dist), else `../dist` (vitest on src). */
function proxyEntry(): string {
  const here = import.meta.dirname;
  return (
    [
      join(here, "..", "egress-proxy.js"),
      join(here, "..", "..", "dist", "egress-proxy.js"),
    ].find((p) => existsSync(p)) ?? join(here, "..", "egress-proxy.js")
  );
}

function readPort(portFile: string): number {
  try {
    return Number(readFileSync(portFile, "utf-8").trim()) || 0;
  } catch {
    return 0;
  }
}

/** The line a proxy that refused to start left beside its port file, if any. */
function refusal(portFile: string): string | undefined {
  try {
    return readFileSync(`${portFile}.failed`, "utf-8").trim();
  } catch {
    return undefined;
  }
}

/** The proxy's port, or why there is none: it refused, or it never wrote one. */
type Started =
  | { readonly kind: "port"; readonly port: number }
  | { readonly kind: "refused"; readonly line: string }
  | { readonly kind: "timeout" };

function waitForPort(portFile: string, deadline: number): Started {
  const port = readPort(portFile);
  if (port > 0) return { kind: "port", port };
  const line = refusal(portFile);
  if (line !== undefined) return { kind: "refused", line };
  if (Date.now() >= deadline) return { kind: "timeout" };
  sleepSync(20);
  return waitForPort(portFile, deadline);
}

/**
 * Parse the proxy's ndjson log; a partially-flushed or foreign line is
 * skipped. A failure line is merged onto the latest attempt at its host and
 * port that has none yet: the proxy writes the attempt first, then how it
 * failed.
 */
export function parseLog(ndjson: string): readonly ProxyAttempt[] {
  return ndjson
    .split("\n")
    .flatMap((line) => {
      try {
        return [LogLine.parse(JSON.parse(line))];
      } catch {
        return [];
      }
    })
    .reduce<readonly ProxyAttempt[]>(
      (seen, l) => ("failed" in l ? withFailure(seen, l) : [...seen, l]),
      [],
    );
}

function withFailure(
  seen: readonly ProxyAttempt[],
  f: Readonly<{ host: string; port: number; failed: EgressFailure }>,
): readonly ProxyAttempt[] {
  const open = seen.map(
    (a) => a.host === f.host && a.port === f.port && a.failed === undefined,
  );
  const i = open.lastIndexOf(true);
  return i < 0
    ? seen
    : seen.map((a, j) => (j === i ? { ...a, failed: f.failed } : a));
}

function readAttempts(logFile: string): readonly ProxyAttempt[] {
  try {
    return parseLog(readFileSync(logFile, "utf-8"));
  } catch {
    return [];
  }
}

/**
 * Spawn the proxy; returns how to stop it. The SIGKILL goes through the child's
 * handle, never a bare pid: until this process reaps the child its pid cannot
 * be reused, so a second stop signals nothing foreign.
 */
function spawnProxy(
  files: Readonly<{ log: string; port: string }>,
  opts: EgressProxyOptions,
): () => void {
  const plan =
    opts.mockModel === undefined ? opts.allow : { mockModel: opts.mockModel };
  const argv = [files.log, files.port, JSON.stringify(plan)];
  const child = spawn(
    process.execPath,
    [proxyEntry(), ...argv, EXIT_WITH_PARENT],
    {
      stdio: ["pipe", "ignore", "ignore"],
      detached: true,
      env: opts.env ?? process.env,
    },
  );
  child.unref();
  // The pipe is the proxy's lifeline, not work for this process's event loop.
  if (child.stdin instanceof Socket) child.stdin.unref();
  return () => {
    child.kill("SIGKILL");
    child.stdin.destroy();
  };
}

/** Why the proxy has no port: its own refusal line, or the timeout with where to look. */
function notStarted(
  s: Exclude<Started, { kind: "port" }>,
  files: Readonly<{ log: string; port: string }>,
): string {
  switch (s.kind) {
    case "refused":
      return s.line;
    case "timeout":
      return `testbud egress proxy did not start within ${WAIT_CAP_MS} ms (no port in ${files.port}); entry ${proxyEntry()}, log ${files.log}`;
  }
}

/**
 * Start the proxy and wait (synchronously, up to ~5 s) for its port. Throws a
 * clear error naming the log on timeout, killing the child first.
 */
export function startEgressProxySync(
  opts: EgressProxyOptions,
): EgressProxyHandle {
  mkdirSync(opts.ioDir, { recursive: true });
  const files = {
    log: join(opts.ioDir, "egress.ndjson"),
    port: join(opts.ioDir, "egress.port"),
  };
  const stop = spawnProxy(files, opts);
  const started = waitForPort(files.port, Date.now() + WAIT_CAP_MS);
  if (started.kind === "port")
    return {
      port: started.port,
      attempts: () => readAttempts(files.log),
      stop,
    };
  stop();
  throw new Error(notStarted(started, files));
}
