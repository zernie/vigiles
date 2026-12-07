/**
 * The confinement PORT: what vigiles asks of a sandbox when it runs code it
 * does not trust (a foreign hook, a foreign plugin's agent run). One port for
 * both tiers — the hook tier (synchronous, `runScript`) and the harness tier
 * (asynchronous, `runHarnessTest`) — so a backend is ONE adapter and neither
 * tier knows which backend runs it. The backend lives in `src/host/`; the
 * composition root picks it and hands it in.
 *
 * The network is a closed union, not flags: "no network", "record what it
 * tried", and "reach only these hosts" are three different promises, and the
 * harness tier's mock model is just one allowed loopback host.
 */
import type { Writable } from "./confinement.js";

/**
 * What a confined run may reach.
 *
 * @public
 */
export type ConfineNetwork =
  /** Nothing; attempts are blocked and not recorded. */
  | { readonly kind: "none" }
  /** Nothing; every attempt a proxy-honouring client makes is recorded. */
  | { readonly kind: "record" }
  /**
   * Only these entries (`host` or `host:port`, exact match); every attempt is
   * recorded with whether it was allowed. `127.0.0.1:<port>` reaches a server
   * on the host's loopback, which is how the harness tier reaches its mock.
   */
  | { readonly kind: "allow"; readonly hosts: readonly string[] };

/** One confined run. */
export interface ConfineRequest {
  /** A shell command, run as `sh -c <command>`. */
  readonly command: string;
  readonly stdin: string;
  /**
   * The working directory; the only place besides scratch it may write.
   * Absent: a fresh empty directory, removed after the run.
   */
  readonly cwd?: string;
  /** Added to a BUILT environment (PATH, a fresh HOME and TMPDIR); the host's is never inherited. */
  readonly env: Readonly<Record<string, string>>;
  /**
   * A HOME the caller prepared (settings the command must see); the command may
   * write there. Absent: a fresh empty HOME, removed after the run.
   */
  readonly home?: string;
  readonly network: ConfineNetwork;
  readonly timeoutMs: number;
  /**
   * Where it starts and may write. Absent: `cwd` as a throwaway directory
   * (no dangerous-path denies), or a fresh one when `cwd` is absent too.
   */
  readonly writable?: Writable;
  /** More absolute directories it may write: the caller's `writable` option. */
  readonly extraWritable?: readonly string[];
  /**
   * `inherited`: the host's environment, then `env` (the caller's own code).
   * `built` (default): only PATH, a fresh HOME and TMPDIR, then `env`.
   */
  readonly baseEnv?: "built" | "inherited";
}

/** One network attempt the run made. */
export interface ConfinedEgress {
  readonly host: string;
  readonly port: number;
  /** ms epoch when it was recorded. */
  readonly ts: number;
  /** `allow` mode: whether it was on the list. Undefined under `record`, where nothing passes. */
  readonly allowed?: boolean;
  /** Allowed, but the proxy could not reach it: which hop failed, and why. */
  readonly failed?: EgressFailure;
}

/** The hop an allowed attempt failed at, past the sandbox. */
export interface EgressFailure {
  /** `upstream-proxy`: the host's own HTTPS proxy refused or failed; `target`: the host itself. */
  readonly hop: "upstream-proxy" | "target";
  /** What the hop said (a status line or an error code), never a credential. */
  readonly detail: string;
}

/**
 * What came back. `launched: false` means the BACKEND failed before the
 * command started; callers must not read `status` as the command's exit then.
 */
export type ConfineResult =
  | {
      readonly launched: true;
      readonly status: number | null;
      readonly signal: string | null;
      readonly stdout: string;
      readonly stderr: string;
      /** Paths under the writable start dir the run created or changed, relative, sorted. */
      readonly filesWritten: readonly string[];
      /**
       * `caller-dir`: dangerous paths (srt's list) that did not exist before the
       * run and do now. An absent path cannot be denied, so it is reported.
       */
      readonly createdDangerous: readonly string[];
      /** The run's own timer stopped it; never read from the exit code. */
      readonly timedOut: boolean;
      /** Empty under `none`. */
      readonly egress: readonly ConfinedEgress[];
    }
  | { readonly launched: false; readonly stderr: string };

/** A backend that can confine here, or why it cannot. */
export type Confiner =
  | {
      readonly kind: "usable";
      /** The backend's name for messages, e.g. "sandbox-runtime". */
      readonly name: string;
      readonly runSync: (req: ConfineRequest) => ConfineResult;
      readonly run: (req: ConfineRequest) => Promise<ConfineResult>;
    }
  | { readonly kind: "unusable"; readonly reason: string };

/**
 * The files in `after` that are new or changed vs `before`: what a confined run
 * wrote to its work dir. Each tree maps a relative path to a content signature.
 */
export function diffTrees(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
): readonly string[] {
  return Object.keys(after)
    .filter((path) => before[path] !== after[path])
    .sort((a, b) => a.localeCompare(b));
}
