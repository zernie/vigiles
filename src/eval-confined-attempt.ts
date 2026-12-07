/**
 * One SANDBOXED attempt of a local eval (`env: { kind: "local", inherit:
 * "none" }` on a machine with srt): the agent binary run through the
 * `Confiner` port, allowed to reach only its model backend's hosts, writing
 * only the trial's own directories. And the check before trial 1 that those
 * hosts are reachable from inside the sandbox. Deciding that a run is
 * sandboxed is `./eval-container.ts`; the texts are `./core/eval-sandbox.ts`.
 *
 * Takes its effects as arguments: the confiner is handed in.
 */
import type { ConfineRequest, ConfineResult } from "./core/confine.js";
import type { AgentRunArgs, AgentRunner, RunOut } from "./core/eval-driver.js";
import {
  PREFLIGHT_HOST_TIMEOUT_MS,
  PREFLIGHT_SCRIPT,
  preflightRefusal,
} from "./core/eval-sandbox.js";
import type { Mount } from "./core/container.js";
import type { ConfinedExecution, MachineSandbox } from "./eval-host-ready.js";

const shQuote = (s: string): string => "'" + s.replaceAll("'", "'\\''") + "'";

/** Names the sandbox sets itself: the host's values would point outside it. */
const SANDBOX_OWNS = new Set(["TMPDIR", "TMP", "TEMP"]);

/** What a confined runner needs from `./eval.ts`. */
export interface ConfinedRunnerParts {
  /** The agent binary, found on the run's PATH inside the sandbox. */
  readonly binary: string;
  readonly argv: (a: AgentRunArgs) => readonly string[];
  /** The attempt's complete env (scrubbed, effort pinned, session identity gone). */
  readonly env: (a: AgentRunArgs) => Readonly<Record<string, string>>;
  /** A finished process as a run's output (`closedRun`). */
  readonly closed: (c: {
    readonly code: number | null;
    readonly signal: string | null;
    readonly timedOut: boolean;
    readonly stdout: string;
    readonly stderr: string;
  }) => Readonly<RunOut>;
}

/** Where one attempt runs: its sandbox, its mounts, and how to start it. */
export interface AttemptPlace {
  readonly ex: ConfinedExecution;
  readonly mounts: readonly Mount[];
  readonly parts: Pick<ConfinedRunnerParts, "binary" | "argv" | "env">;
}

/** The attempt's env inside the sandbox: its own plus the sandbox's, minus what the sandbox sets. */
function attemptEnv(
  a: AgentRunArgs,
  at: AttemptPlace,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries({ ...at.parts.env(a), ...at.ex.env }).filter(
      ([k]) => !SANDBOX_OWNS.has(k),
    ),
  );
}

/**
 * The request of one attempt: the binary and its argv as one quoted command,
 * started in the trial's project, writing only the attempt's own directories
 * (`mounts` with `rw`, the same set a container mounts), its HOME the trial's
 * throwaway HOME. Pure.
 */
export function confinedRequest(
  a: AgentRunArgs,
  at: AttemptPlace,
): ConfineRequest {
  const { ex, mounts, parts } = at;
  const env = attemptEnv(a, at);
  const writable = mounts.filter((m) => m.mode === "rw").map((m) => m.path);
  return {
    command: [parts.binary, ...parts.argv(a)].map(shQuote).join(" "),
    stdin: "",
    cwd: a.cwd,
    env,
    ...homeOf(env),
    network: { kind: "allow", hosts: ex.hosts },
    timeoutMs: a.timeoutMs,
    // The project first: srt starts the command in the first directory.
    writable: { kind: "throwaway", dirs: [a.cwd, ...writable] },
    baseEnv: "built",
  };
}

/** The attempt's HOME, when its env names one. */
function homeOf(env: Readonly<Record<string, string>>): {
  readonly home?: string;
} {
  const home = Object.hasOwn(env, "HOME") ? env.HOME : undefined;
  return home === undefined ? {} : { home };
}

/** A confined result as a run's output; a sandbox that never started is a failed start. */
export function confinedOut(
  r: ConfineResult,
  closed: ConfinedRunnerParts["closed"],
): Readonly<RunOut> {
  if (!r.launched)
    return {
      code: -1,
      stdout: "",
      stderr: `the sandbox did not start the agent: ${r.stderr}`,
    };
  return closed({
    code: r.status,
    signal: r.signal,
    timedOut: r.timedOut,
    stdout: r.stdout,
    stderr: r.stderr,
  });
}

/**
 * The runner of one sandboxed attempt.
 *
 * TODO(#1072): the `Confiner` port takes no abort signal, so a cancelled eval
 * waits for a running sandboxed attempt to reach its own timeout.
 */
export function confinedRunner(
  ex: ConfinedExecution,
  mounts: readonly Mount[],
  parts: ConfinedRunnerParts,
): AgentRunner {
  return (a) =>
    ex.confiner
      .run(confinedRequest(a, { ex, mounts, parts }))
      .then((r) => confinedOut(r, parts.closed));
}

/**
 * The check before trial 1: one confined `node -e` that tries every host
 * through the sandbox's proxy chain; the refusal naming the failing hop, or
 * undefined. `node` is this process's own binary, which the sandbox can read.
 */
export const confinedPreflight =
  (node: string): MachineSandbox["preflight"] =>
  async (p) => {
    const r = await p.confiner.run({
      command: [node, "-e", PREFLIGHT_SCRIPT, JSON.stringify(p.hosts)]
        .map(shQuote)
        .join(" "),
      stdin: "",
      env: { ...p.env },
      network: { kind: "allow", hosts: p.hosts },
      timeoutMs: PREFLIGHT_HOST_TIMEOUT_MS + 15_000,
      baseEnv: "built",
    });
    return preflightRefusal(
      r.launched
        ? { hosts: p.hosts, ...r }
        : {
            hosts: p.hosts,
            launched: false,
            stdout: "",
            stderr: r.stderr,
            egress: [],
          },
    );
  };

/** Where a confined trial's `ctx.sh` runs: the trial's own sandbox, after the agent. */
export interface ShellPlace {
  readonly ex: ConfinedExecution;
  /** The attempt's mounts: their `rw` paths are what the command may write. */
  readonly mounts: readonly Mount[];
  /** The trial's project, where the command starts. */
  readonly cwd: string;
  /** The trial's env (scrubbed, its throwaway HOME, the stub dir on PATH); none adds nothing to the built one. */
  readonly env: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs: number;
}

/**
 * The request of one `ctx.sh` call in a confined trial: the author's command,
 * run in the sandbox the agent ran in — the same env, HOME, model hosts and
 * writable dirs — because what it executes (a `test` script, a Makefile) may
 * be the agent's. Pure.
 */
export function confinedShellRequest(
  command: string,
  at: ShellPlace,
): ConfineRequest {
  const env = Object.fromEntries(
    Object.entries({ ...at.env, ...at.ex.env }).filter(
      ([k]) => !SANDBOX_OWNS.has(k),
    ),
  );
  const writable = at.mounts.filter((m) => m.mode === "rw").map((m) => m.path);
  return {
    command,
    stdin: "",
    cwd: at.cwd,
    env,
    ...homeOf(env),
    network: { kind: "allow", hosts: at.ex.hosts },
    timeoutMs: at.timeoutMs,
    writable: { kind: "throwaway", dirs: [at.cwd, ...writable] },
    baseEnv: "built",
  };
}

/**
 * `ctx.sh` of a confined trial: trimmed stdout, also on a non-zero exit (a
 * linter exits 2 and still prints its findings), as the host `sh` returns it.
 * A sandbox that did not start throws: an empty answer would score as a
 * command that printed nothing.
 */
export function confinedShell(at: ShellPlace): (command: string) => string {
  return (command) => {
    const r = at.ex.confiner.runSync(confinedShellRequest(command, at));
    if (!r.launched)
      throw new Error(
        `ctx.sh: the sandbox did not start \`${command}\`: ${r.stderr}`,
      );
    return r.stdout.trim();
  };
}
