/**
 * vigiles — safe-by-default confinement for executing untrusted harness code.
 *
 * `runHarnessTest` runs the real agent CLI, which runs the real hooks of
 * whatever plugin you load. For code YOU authored (an inline project) that's
 * fine — trust is implicit. But loading someone else's plugin extension
 * executes THEIR hooks with your privileges. This module makes that
 * safe by default: untrusted code is confined, or — if no sandbox is
 * available — the run refuses rather than executing unconfined.
 *
 * The harness tier confines through the confinement port (`src/core/confine.ts`):
 * the scripted mock runs on the HOST, and the confined agent reaches it as the
 * one allowed loopback host, through the backend's egress proxy. The command it
 * runs is {@link confinedAgentCommand}. The hook tier (`src/run-script.ts`)
 * confines through the same port.
 *
 * The confined command is pure and unit-tested. Where a run goes (confined,
 * unconfined, refused) is decided by the shared router, `resolveRoute` in
 * `src/core/sandbox-route.ts`, which `runHarnessTest` reaches through
 * `src/harness-route.ts`.
 */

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
