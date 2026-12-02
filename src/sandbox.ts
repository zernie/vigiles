/**
 * vigiles — safe-by-default confinement for executing untrusted harness code.
 *
 * `runHarnessTest` runs the real agent CLI, which runs the real hooks of
 * whatever plugin you load. For code YOU authored (inline `settings`/`files`)
 * that's fine — trust is implicit. But pointing it at someone else's `plugin` /
 * `pluginDir` executes THEIR hooks with your privileges. This module makes that
 * safe by default: untrusted code is confined, or — if no sandbox is
 * available — the run refuses rather than executing unconfined.
 *
 * The harness tier confines through the confinement port (`src/core/confine.ts`):
 * the scripted mock runs on the HOST, and the confined agent reaches it as the
 * one allowed loopback host, through the backend's egress proxy. The command it
 * runs is {@link confinedAgentCommand}. The hook tier (`src/run-script.ts`)
 * confines through the same port.
 *
 * The policy (`decideSandbox`), trust test (`specTrusted`) and the confined
 * command are pure and unit-tested.
 */
import { spawnSync } from "node:child_process";

import { type ModelRequest } from "./mock-model.js";

/**
 * How to treat code execution. `"auto"` (default) is safe-by-default: trusted
 * code runs directly, untrusted code is sandboxed if possible and otherwise
 * refuses. `false` is the dangerous opt-out — run unconfined (you audited it, or
 * you trust the outer container). `"strict"` forces confinement even for trusted
 * code and throws if no sandbox is available.
 *
 * @public
 */
export type SandboxMode = "auto" | "strict" | false;

let cachedAvailable: boolean | undefined;

/**
 * Whether this environment can ACTUALLY confine untrusted code under bubblewrap.
 * **Linux only.** Critically, `bwrap --version` succeeding is NOT enough: many CI
 * runners and hardened hosts ship bubblewrap but disable the **unprivileged user
 * namespaces** it depends on, so a real confined exec fails even though the binary
 * is present. We probe that real capability — a throwaway `bwrap --unshare-all …
 * true` — and cache it, so we never *claim* confinement we can't deliver.
 * `decideSandbox` then correctly refuses untrusted code in such an environment
 * (rather than running it in a "sandbox" that doesn't actually sandbox), and the
 * sandbox-gated tests skip instead of failing. The result is cached because the
 * probe spawns a process and the answer can't change within a run.
 *
 * @public
 */
export function sandboxAvailable(): boolean {
  if (cachedAvailable === undefined) cachedAvailable = probeSandbox();
  return cachedAvailable;
}

function probeSandbox(): boolean {
  /* v8 ignore start -- non-Linux has no bwrap; CI/coverage runs on Linux */
  if (process.platform !== "linux") return false;
  /* v8 ignore stop */
  try {
    // The capability that fails when user namespaces are disabled is the
    // namespace creation itself (`--unshare-all`), so probe exactly that.
    return (
      spawnSync("bwrap", ["--unshare-all", "--ro-bind", "/", "/", "true"], {
        stdio: "ignore",
        timeout: 10_000,
      }).status === 0
    );
  } catch {
    /* v8 ignore start -- defensive: spawnSync only throws on a fork failure */
    return false;
    /* v8 ignore stop */
  }
}

/**
 * Is this spec's executed code trusted? Inline `settings`/`files` you authored
 * are trusted; any external `plugin` / `pluginDir` brings in third-party hooks
 * and is NOT — committing it to your repo is the same trust decision as a
 * dependency, so the trust boundary follows provenance: foreign = confined.
 */
export function specTrusted(spec: {
  plugin?: string;
  pluginDir?: string;
}): boolean {
  return spec.plugin === undefined && spec.pluginDir === undefined;
}

/** The chosen action for a run: execute directly, confine it, or refuse. */
export type SandboxDecision =
  | { readonly action: "direct" }
  | { readonly action: "sandbox" }
  | { readonly action: "throw"; readonly reason: string };

/**
 * The pure safe-by-default policy. Untrusted code NEVER runs unconfined unless
 * the caller explicitly opted out (`mode: false`). This is the whole security
 * contract, isolated as a pure function so it is exhaustively unit-tested.
 */
export function decideSandbox(opts: {
  trusted: boolean;
  mode: SandboxMode;
  available: boolean;
}): SandboxDecision {
  // Explicit dangerous opt-out: run unconfined, trusted or not.
  if (opts.mode === false) return { action: "direct" };
  // Force confinement regardless of trust; refuse if we can't.
  if (opts.mode === "strict") {
    return opts.available
      ? { action: "sandbox" }
      : {
          action: "throw",
          reason:
            "sandbox: 'strict' requires Linux + bubblewrap (bwrap), which was not available",
        };
  }
  // auto: trusted code runs directly; untrusted must be confined or refused.
  if (opts.trusted) return { action: "direct" };
  return opts.available
    ? { action: "sandbox" }
    : {
        action: "throw",
        reason:
          "refusing to execute an untrusted plugin's hooks without a sandbox: " +
          "the sandbox needs Linux + bubblewrap (bwrap) — install it to run " +
          "confined, or pass sandbox: false to run unconfined if you trust this " +
          "code / the outer container",
      };
}

/** Parse the in-sandbox mock's ndjson request log into {@link ModelRequest}s. */
export function parseRequestLog(ndjson: string): ModelRequest[] {
  const out: ModelRequest[] = [];
  for (const line of ndjson.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as ModelRequest);
    } catch {
      /* a partially-written final line — skip */
    }
  }
  return out;
}

/** A network egress attempt a confined hook made — recorded, then blocked. */
export interface EgressAttempt {
  readonly host: string;
  readonly port: number;
  /** ms epoch when the attempt was recorded. */
  readonly ts: number;
  /**
   * Allowlist mode (`egress: { allow }`) only: whether this host was on the
   * allowlist (and so reachable). Undefined for the `recordEgress` proxy, where
   * every attempt is blocked.
   */
  readonly allowed?: boolean;
  /** Allowlist mode: packets the nftables counter recorded for this host. */
  readonly packets?: number;
  /** Allowlist mode: bytes the nftables counter recorded for this host. */
  readonly bytes?: number;
}

/**
 * Parse the egress recorder's ndjson log into {@link EgressAttempt}s. Pure, so
 * the record-shape and the malformed-line tolerance are unit-tested without a
 * sandbox. A line missing host/port is skipped (a partially-flushed final line).
 */
export function parseEgressLog(ndjson: string): EgressAttempt[] {
  const out: EgressAttempt[] = [];
  for (const line of ndjson.split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as Partial<EgressAttempt>;
      if (typeof o.host === "string" && typeof o.port === "number") {
        out.push({
          host: o.host,
          port: o.port,
          ts: Number(o.ts) || 0,
          ...(typeof o.allowed === "boolean" ? { allowed: o.allowed } : {}),
        });
      }
    } catch {
      /* a partially-written final line — skip */
    }
  }
  return out;
}

/** One shell word: single-quoted, each `'` closed, escaped and reopened. */
export function shellWord(word: string): string {
  const escaped = word.replaceAll("'", String.raw`'\''`);
  return `'${escaped}'`;
}

/**
 * Where a confined agent keeps its temp files: under the run's fresh HOME,
 * which the backend made writable. Not the backend's own TMPDIR:
 * sandbox-runtime overrides it with a fixed path that is read-only on Linux,
 * and the agent CLI exits on its first `mkdir` there.
 */
const CONFINED_TMP = '"$HOME/.tmp"';

/**
 * The shell command a confined harness run executes: the agent binary and its
 * argv, each one quoted word, so a prompt cannot break out of its argument.
 *
 * It undoes two things the confinement backend sets that the agent cannot run
 * with, for the agent and every child it starts (a hook, a Bash tool call):
 *
 * - `no_proxy`/`NO_PROXY` list the loopback names. The mock model is on the
 *   HOST's loopback, which a confined run reaches only through the egress
 *   proxy; a request that skips the proxy lands on the sandbox's own empty
 *   loopback, and the agent retries until the timeout. Both spellings go,
 *   because clients read either (curl reads `no_proxy`, then `NO_PROXY`).
 * - TMPDIR is not writable ({@link CONFINED_TMP}).
 */
export function confinedAgentCommand(
  binary: string,
  args: readonly string[],
): string {
  return [
    `mkdir -p ${CONFINED_TMP} &&`,
    `exec env -u no_proxy -u NO_PROXY TMPDIR=${CONFINED_TMP}`,
    ...[binary, ...args].map(shellWord),
  ].join(" ");
}
