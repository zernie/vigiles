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
 * The trust test (`specTrusted`) and the confined command are pure and
 * unit-tested. Where a run goes (confined, unconfined, refused) is decided by
 * the shared router, `resolveRoute` in `src/core/sandbox-route.ts`, which
 * `runHarnessTest` reaches through `src/harness-route.ts`. `decideSandbox`
 * below is the older policy, still exported from this module and used by no
 * runner.
 */

/**
 * The package every confined run needs, named in the refusals below. The host
 * layer holds the same name (`SRT_PACKAGE` in `src/host/srt.io.ts`); this layer
 * may not import it, and `src/sandbox.test.ts` keeps the two equal.
 */
const SRT_PACKAGE = "@anthropic-ai/sandbox-runtime";

/**
 * The `sandbox` option of `runHarnessTest`. `"auto"` (default): the run is
 * confined where a sandbox works; where none does, an inline run (your own
 * project) goes unconfined with one line on stderr and a run with a plugin
 * extension refuses. `false`: run unconfined, quietly (you audited the code,
 * or you trust the outer container). `"strict"`: confined, or refuse.
 *
 * @public
 */
export type SandboxMode = "auto" | "strict" | false;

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
 * The older harness-test policy: trusted code direct, untrusted code confined
 * or refused, `mode: false` direct. No runner calls it any more: since inline
 * harness tests run confined too, `runHarnessTest` routes through
 * `harnessExecution` (`src/harness-route.ts`) and the shared `resolveRoute`.
 * It is a module export only (re-exported by `src/harness-test.ts`); no
 * package entry exports it.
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
          reason: `sandbox: 'strict' requires ${SRT_PACKAGE} (Seatbelt on macOS, bubblewrap on Linux), which was not available`,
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
          `the sandbox needs ${SRT_PACKAGE} (and bubblewrap, socat and ripgrep on Linux) — ` +
          "install it to run confined, or pass sandbox: false to run unconfined " +
          "if you trust this code / the outer container",
      };
}

/**
 * A network egress attempt a confined hook made — recorded, then blocked.
 *
 * @public
 */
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
  /** Packets seen for this host. The srt backend counts requests, so it leaves this unset. */
  readonly packets?: number;
  /** Bytes seen for this host. The srt backend does not count them, so it leaves this unset. */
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
 * The shell command a confined harness run executes: the agent binary and its
 * argv, each one quoted word, so a prompt cannot break out of its argument.
 * The backend fixes the environment the agent needs (TMPDIR, no `no_proxy`).
 */
export function confinedAgentCommand(
  binary: string,
  args: readonly string[],
): string {
  return ["exec", ...[binary, ...args].map(shellWord)].join(" ");
}
