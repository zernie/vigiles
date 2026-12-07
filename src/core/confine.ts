/**
 * The confinement PORT: what vigiles asks of a sandbox when it runs code it
 * does not trust (a foreign hook, a foreign plugin's agent run). One port for
 * both tiers — the hook tier (synchronous, `runScript`) and the harness tier
 * (asynchronous, `runHarnessTest`) — so a backend is ONE adapter and neither
 * tier knows which backend runs it. The backend lives in `src/host/`; the
 * composition root picks it and hands it in.
 *
 * The network is a closed union, not flags: "no network", "record what it
 * tried", "reach only these hosts" and "the model host is the mock" are four
 * different promises.
 */
import type { Writable } from "./confinement.js";
import type { HarnessSecretFiles } from "./harness-secrets.js";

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
  | { readonly kind: "allow"; readonly hosts: readonly string[] }
  /**
   * The harness tier's mock model, reached as the harness's own model host:
   * the egress proxy answers `CONNECT <host>:443` itself, with TLS from a CA
   * made for this run, and forwards each request to `mockUrl`. Nothing else
   * is reached; every other attempt is recorded and refused. A separate
   * variant, never a field on `allow`, so a run that must reach the REAL
   * host (a confined eval) can never be answered by a stand-in.
   */
  | {
      readonly kind: "mock-model";
      /** The host the binary calls, e.g. `api.anthropic.com`. */
      readonly host: string;
      /** The mock on the host's loopback, e.g. `http://127.0.0.1:41234`. */
      readonly mockUrl: string;
      /** The trust bundle the backend writes before the run starts. */
      readonly caBundle: CaBundle;
    };

/**
 * Where the run's CA certificate is written, and what goes before it. Only
 * the public certificate is written; its private key never leaves the
 * proxy's memory and is dropped once the host's certificate is signed.
 *
 * @public
 */
export interface CaBundle {
  /** The file to write; the run's trust variable or flag names it. */
  readonly path: string;
  /**
   * CA files the run already trusted under that variable: their bytes go
   * first, so the bundle adds the run's CA rather than replace them. One
   * that cannot be read refuses the run.
   */
  readonly include: readonly string[];
}

/** The mock-model network's facts, as a backend's proxy receives them. */
export type MockModelPlan = Omit<
  Extract<ConfineNetwork, { kind: "mock-model" }>,
  "kind"
>;

/**
 * What a backend's egress proxy lets through, from a network that has one:
 * `host` or `host:port` entries (exact match; empty = record-only), or, as
 * `mockModel`, nothing but the model host, answered by the mock. The type
 * keeps the two apart: a stand-in never sits beside a list of real hosts.
 */
export type ProxyNetwork =
  | { readonly allow: readonly string[]; readonly mockModel?: never }
  | { readonly allow: readonly []; readonly mockModel: MockModelPlan };

/** The proxy a network needs; `none` needs none. */
export function proxyNetwork(net: ConfineNetwork): ProxyNetwork | undefined {
  switch (net.kind) {
    case "none":
      return undefined;
    case "record":
      return { allow: [] };
    case "allow":
      return { allow: net.hosts };
    case "mock-model":
      return {
        allow: [],
        mockModel: {
          host: net.host,
          mockUrl: net.mockUrl,
          caBundle: net.caBundle,
        },
      };
  }
}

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
   * `built` (default): only PATH, a fresh HOME and TMPDIR, then `env`; with a
   * `record` or `allow` network, the host's CA path variables too.
   */
  readonly baseEnv?: "built" | "inherited";
  /**
   * Login files of a harness the confiner was not built with (a third-party
   * adapter passed to the run), HOME-relative: denied like the registered
   * harnesses' own. Minted only by `harnessSecretFiles`.
   */
  readonly alsoDeny?: HarnessSecretFiles;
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
  /**
   * `mock-model` mode: the proxy answered this attempt itself, as the model
   * host, and the mock served it; the real host was never contacted.
   */
  readonly impersonated?: true;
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

/** What a backend saw of a launch that never reached the command. */
export interface NotLaunched {
  readonly stderr: string;
  readonly stdout: string;
  readonly status: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  /** The spawn's own error (`ENOENT`, `E2BIG`, ...), if the backend could not be started. */
  readonly spawnError?: string;
}

/**
 * The reason a launch failed, never empty: the backend's stderr when it wrote
 * one, else what is known of how it ended (spawn error, timeout, signal, exit
 * status) with any stdout it printed.
 */
export function notLaunchedReason(r: NotLaunched): string {
  const said = r.stderr.trim();
  if (said !== "") return said;
  const out = r.stdout.trim();
  const tail = out === "" ? "with no output" : `stdout: ${out.slice(-2000)}`;
  return `${howItEnded(r)} before the command started, ${tail}`;
}

function howItEnded(r: NotLaunched): string {
  if (r.spawnError !== undefined) return `it could not start (${r.spawnError})`;
  if (r.timedOut) return "it timed out";
  if (r.signal !== null) return `it was stopped by ${r.signal}`;
  return r.status === null
    ? "it ended with no exit status"
    : `it exited ${String(r.status)}`;
}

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
