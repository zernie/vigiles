/**
 * The sandbox this machine offers, assembled from its parts: srt located and
 * probed, our egress proxy as srt's network. The composition of the real
 * confiner lives here, in the host layer, so the app layer that routes a run
 * takes it as a value and does no I/O of its own.
 */
import type { Confiner } from "../core/confine.js";
import { startEgressProxySync } from "./egress-proxy.io.js";
import { hostSrtDeps, srtConfiner } from "./srt-confiner.io.js";
import { SRT_PACKAGE, srtAvailability } from "./srt.io.js";

export { SRT_PACKAGE };

/* v8 ignore start -- the real machine: its probe launches the sandbox */
export function realConfiner(): Confiner {
  const a = srtAvailability();
  if (a.kind === "unusable") return a;
  return srtConfiner({
    cli: a.cli,
    ...hostSrtDeps(),
    // TODO(#908): deny each harness adapter's own credential files.
    harnessSecrets: [],
    startProxy: startEgressProxySync,
  });
}
/* v8 ignore stop */
