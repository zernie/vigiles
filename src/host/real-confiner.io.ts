/**
 * The sandbox this machine offers, assembled from its parts: srt located and
 * probed, our egress proxy as srt's network. The composition of the real
 * confiner lives here, in the host layer, so the app layer that routes a run
 * takes it as a value and does no I/O of its own.
 */
import type { Confiner } from "../core/confine.js";
import { describeMissing } from "../core/sandbox-cure.js";
import { startEgressProxySync } from "./egress-proxy.io.js";
import { hostSandbox } from "./sandbox-availability.io.js";
import { hostSrtDeps, srtConfiner } from "./srt-confiner.io.js";
import { SRT_PACKAGE } from "./srt.io.js";

export { SRT_PACKAGE };

/* v8 ignore start -- the real machine: its probe launches the sandbox */
export function realConfiner(): Confiner {
  const a = hostSandbox();
  if (a.kind === "unusable")
    return {
      kind: "unusable",
      reason: a.missing.map(describeMissing).join("; "),
    };
  return srtConfiner({
    cli: a.cli,
    ...hostSrtDeps(),
    // TODO(#908): deny each harness adapter's own credential files.
    harnessSecrets: [],
    startProxy: startEgressProxySync,
  });
}
/* v8 ignore stop */

/**
 * Whether this machine can confine an untrusted run:
 * `@anthropic-ai/sandbox-runtime` is installed and its OS backend works
 * (Seatbelt on macOS; bubblewrap, socat and ripgrep with unprivileged user namespaces on
 * Linux). It runs a real confined probe, not a version check, so a host that
 * ships bubblewrap but disables user namespaces answers `false`, and untrusted
 * code there is refused rather than run in a sandbox that does not sandbox.
 * The answer is cached for the process.
 *
 * @public
 */
export function sandboxAvailable(): boolean {
  return realConfiner().kind === "usable";
}
