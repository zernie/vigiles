/**
 * One run in the sandbox: the confiner's request built from the route's
 * confinement, and the confiner's answer read back as a spawn result. Split
 * from `src/run-script.ts`, which routes the run and dispatches here.
 */
import type { EgressAttempt } from "./sandbox.js";
import type { ConfineRequest, Confiner } from "./core/confine.js";
import type { Confinement } from "./core/confinement.js";
import type { RunScriptOptions, ScriptSpawnResult } from "./run-script.js";

/** One confined run's command, input and options. */
interface ConfinedRun {
  readonly command: string;
  readonly stdin: string;
  readonly opts: RunScriptOptions;
  readonly extraWritable: readonly string[];
}

type Confined = Extract<Confinement, { readonly kind: "confined" }>;

/** The confiner's request for one run under `c`. */
function confineRequest(c: Confined, run: ConfinedRun): ConfineRequest {
  return {
    command: run.command,
    stdin: run.stdin,
    env: run.opts.env ?? {},
    network: c.network,
    timeoutMs: run.opts.timeoutMs ?? 10000,
    writable: c.writable,
    extraWritable: run.extraWritable,
    baseEnv: c.env,
  };
}

/**
 * Run a command in the sandbox. A failure of the sandbox itself (the command
 * never ran) throws: it is not the command's result, and must not be scored as
 * a hook exiting 1 or recorded as coverage.
 */
export function confinedSpawn(
  confiner: Readonly<Confiner>,
  c: Confined,
  run: ConfinedRun,
): ScriptSpawnResult {
  // The router saw a usable sandbox, but the run asks again: one that went
  // away in between fails here, never falls through to a direct run.
  if (confiner.kind === "unusable") throw new Error(confiner.reason);
  const r = confiner.runSync(confineRequest(c, run));
  if (!r.launched)
    throw new Error(
      `the sandbox failed before the command ran: ${r.stderr.trim()}`,
    );
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout,
    stderr: r.stderr,
    filesWritten: r.filesWritten,
    egress: r.egress,
    egressDropped:
      c.network.kind === "allow" ? refusedCount(r.egress) : undefined,
    timedOut: r.timedOut,
    createdDangerous:
      c.writable.kind === "caller-dir" ? r.createdDangerous : undefined,
  };
}

/** Allowlist mode: how many requests the proxy refused. */
function refusedCount(egress: readonly EgressAttempt[]): {
  readonly packets: number;
  readonly bytes: number;
} {
  return {
    packets: egress.filter((e) => e.allowed === false).length,
    bytes: 0,
  };
}
