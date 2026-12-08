/**
 * This process's probe-free route facts: its env and which container marker
 * files exist. Never starts the sandbox probe, so `sandbox: { external }` is
 * routed without it.
 */
import { existsSync } from "node:fs";

import {
  CONTAINER_MARKER_FILES,
  envRouteFacts,
  type EnvRouteFacts,
} from "../core/env-route-facts.js";

/* v8 ignore start -- reads this machine; the decision is tested in core */
/** The env facts of this process. */
export function realEnvRouteFacts(): EnvRouteFacts {
  return envRouteFacts(
    process.env,
    CONTAINER_MARKER_FILES.filter((p) => existsSync(p)),
  );
}
/* v8 ignore stop */
