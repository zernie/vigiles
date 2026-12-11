/**
 * The egress probe: does allowlisted egress (`egress: { allow }`) actually
 * route on this machine, and if not, at which step did it stop? It gates the
 * e2e allowlist tests (`src/run-hook.e2e.test.ts`), which skip by name with
 * the step, or fail with it where the environment promises egress. Test
 * support only: no entry exports it.
 */
import { once } from "./core/once.js";
import {
  REAL_DEPS,
  runScriptWith,
  type ScriptRunResult,
} from "./run-script.js";

/**
 * The step at which allowlisted egress stopped, in the order a request meets
 * them: the confined run itself, the proxy seeing the request, the proxy
 * allowing it, and the allowed host answering.
 *
 * @internal
 */
export type EgressProbeStep =
  | "sandbox"
  | "proxy-saw-nothing"
  | "proxy-refused"
  | "upstream";

/**
 * Whether allowlisted egress routes here, or the step that stopped it with
 * what the run said there.
 *
 * @internal
 */
export type EgressProbe =
  | { readonly kind: "routes" }
  | {
      readonly kind: "not-routed";
      readonly step: EgressProbeStep;
      readonly detail: string;
    };

/** What each step means, for the line a skip or a strict failure prints. */
const STEP_MEANING: Readonly<Record<EgressProbeStep, string>> = {
  sandbox:
    "the confined run did not happen (the sandbox is unusable, or it or the proxy failed before curl ran)",
  "proxy-saw-nothing":
    "curl ran but the egress proxy recorded no request to the allowlisted host",
  "proxy-refused":
    "the egress proxy saw the request to the allowlisted host and refused it",
  upstream:
    "the proxy allowed the request but no HTTP status came back (no route or DNS to the host)",
};

/** The last `max` characters of `s`, trimmed, or `(empty)`. */
function tail(s: string, max = 400): string {
  const t = s.trim();
  return t === "" ? "(empty)" : t.slice(-max);
}

/**
 * Classify one probe run: `curl -w '%{http_code}'` to `host` under
 * `egress: { allow: [host] }`. Pure, so every step is tested without a network.
 *
 * @internal
 */
export function egressProbeOf(
  host: string,
  r: Pick<ScriptRunResult, "exitCode" | "stdout" | "stderr" | "egress">,
): EgressProbe {
  const said = `curl exited ${String(r.exitCode)}; stdout: ${tail(r.stdout)}; stderr: ${tail(r.stderr)}`;
  const seen = r.egress.filter((e) => e.host === host);
  const notRouted = (step: EgressProbeStep): EgressProbe => ({
    kind: "not-routed",
    step,
    detail: `${said}; proxy record: ${JSON.stringify(r.egress)}`,
  });
  if (seen.length === 0) return notRouted("proxy-saw-nothing");
  if (!seen.some((e) => e.allowed === true)) return notRouted("proxy-refused");
  // curl prints the status alone (`-w '%{http_code}'`), `000` when none came back.
  const status = Number(r.stdout.trim());
  return status >= 100 && status < 600
    ? { kind: "routes" }
    : notRouted("upstream");
}

/**
 * The one line a skipped or strictly failed egress test prints: the step that
 * stopped the probe, what that step means, and what the run said there.
 *
 * @internal
 */
export function egressProbeLine(
  p: Extract<EgressProbe, { kind: "not-routed" }>,
): string {
  return `allowlisted egress does not route here, step "${p.step}": ${STEP_MEANING[p.step]}. ${p.detail}`;
}

/** The host the probe asks for; any host that answers HTTPS will do. */
const PROBE_HOST = "example.com";

/**
 * Whether allowlisted egress can ACTUALLY reach the network here, and if not,
 * the step that stopped it. Run once per process: every e2e allowlist test
 * reads the same answer.
 *
 * @internal
 */
/* v8 ignore start -- reaches the network */
export const egressProbe: () => EgressProbe = once(() => {
  try {
    const r = runScriptWith(
      `curl -sS -m 8 -o /dev/null -w '%{http_code}' https://${PROBE_HOST}/`,
      "",
      { egress: { allow: [PROBE_HOST] }, timeoutMs: 20000 },
      REAL_DEPS,
    );
    return egressProbeOf(PROBE_HOST, r);
  } catch (e) {
    return {
      kind: "not-routed",
      step: "sandbox",
      detail: e instanceof Error ? e.message : String(e),
    };
  }
});
/* v8 ignore stop */
