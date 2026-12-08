/**
 * The script srt runs inside the sandbox, and who stops the run.
 *
 * srt itself starts in a scratch directory, so the script first `cd`s to the
 * run's start directory. Then it arms a DEADLINE: a background `sleep` that
 * kills what is left once the run's timeout plus one second has passed. The
 * deadline is what stops a run when no handler in vigiles can (a SIGKILLed
 * parent, a blocked `spawnSync`). Two forms, by what the OS gives:
 *
 * - `namespace` (Linux): bubblewrap gives the sandbox its own pid namespace, so
 *   `kill -KILL -1` from inside reaches only the sandbox's processes.
 * - `job-group` (macOS): Seatbelt has no pid namespace, and srt's SIGTERM does
 *   not take the sandboxed tree with it. So bash (`set -m`) runs the command as
 *   its own job group, writes the group id to `VIG_SRT_PGID` for vigiles to
 *   kill after a timeout, and kills that group on TERM, INT, HUP, the
 *   deadline, or when the command exits (a background child it left goes
 *   too). A process that calls `setsid` leaves the group and can outlive
 *   the run; that gap is documented as `processes: "may-outlive"`.
 *
 * Both write the launch marker first (`src/core/srt-policy.ts`), put the run's
 * own TMPDIR back (srt points it at a shared directory), and drop
 * `no_proxy`/`NO_PROXY` so that every request goes through vigiles's proxy.
 * The command and the paths come in through the environment, so nothing here
 * is quoted by hand.
 *
 * srt itself runs on the host, OUTSIDE the sandbox, with the environment it is
 * started with. So a variable that makes a host program load code (`NODE_OPTIONS`,
 * `LD_PRELOAD`, `PATH` …) is HELD: srt gets it under `VIG_SRT_HELD_<name>`, and
 * the script puts it back under its own name, inside, before the command runs.
 */

/**
 * Variables that make a program load or run a file: Node's preloads, the dynamic
 * loaders' libraries, the shells' startup files, and `PATH`, which picks the
 * helpers srt starts on the host (bubblewrap, socat). A hook may write the file
 * such a variable names, so its value must reach only the sandboxed command.
 */
export const HELD_ENV_NAMES: readonly string[] = [
  "PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_REPL_EXTERNAL_MODULE",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "GCONV_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FALLBACK_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "BASH_ENV",
  "ENV",
  // Not a loader, but the same hazard: srt's own Node process would trust the
  // CA it names, and a harness test points it at a CA made for the run.
  "NODE_EXTRA_CA_CERTS",
];

/** The name a held variable travels under through srt. */
export function heldName(name: string): string {
  return `VIG_SRT_HELD_${name}`;
}

/** The script lines that put each held variable back, inside the sandbox. */
const RESTORE_HELD = HELD_ENV_NAMES.map((name) => {
  const held = heldName(name);
  return `if [ -n "\${${held}+x}" ]; then export ${name}="$${held}"; unset ${held}; fi`;
}).join("\n");

/** How the script stops the run: the OS decides. */
export type SrtLauncher = "namespace" | "job-group";

/** What the launch script needs to know, passed in its environment. */
export interface SrtLaunchFacts {
  readonly startDir: string;
  /** The run's timeout plus one second, rounded up. */
  readonly deadlineSeconds: number;
  /** Where the job-group launcher writes the command's group id. */
  readonly pgidFile: string;
}

/** The launcher this platform needs. */
export function launcherFor(platform: NodeJS.Platform): SrtLauncher {
  return platform === "linux" ? "namespace" : "job-group";
}

/** The deadline for a run with this timeout. */
export function deadlineSeconds(timeoutMs: number): number {
  return Math.ceil(timeoutMs / 1000) + 1;
}

const PREAMBLE =
  ': > "$VIG_SRT_LAUNCHED" && export TMPDIR="$VIG_SRT_TMP" && ' +
  'cd "$VIG_SRT_START" || exit 125';

const SCRIPTS: Readonly<Record<SrtLauncher, string>> = {
  namespace: [
    PREAMBLE,
    RESTORE_HELD,
    '( sleep "$VIG_SRT_DEADLINE"; kill -KILL -1 ) >/dev/null 2>&1 </dev/null &',
    "unset VIG_SRT_LAUNCHED VIG_SRT_TMP VIG_SRT_START VIG_SRT_DEADLINE VIG_SRT_PGID no_proxy NO_PROXY",
    'exec sh -c "$VIG_SRT_CMD"',
  ].join("\n"),
  "job-group": [
    PREAMBLE,
    RESTORE_HELD,
    'pgid_file="$VIG_SRT_PGID"; deadline="$VIG_SRT_DEADLINE"; cmd="$VIG_SRT_CMD"',
    "unset VIG_SRT_LAUNCHED VIG_SRT_TMP VIG_SRT_START VIG_SRT_DEADLINE VIG_SRT_PGID VIG_SRT_CMD no_proxy NO_PROXY",
    "set -m",
    'sh -c "$cmd" & job=$!',
    'printf %s "$job" > "$pgid_file"',
    '( sleep "$deadline" && kill -KILL -"$job" ) >/dev/null 2>&1 </dev/null & dog=$!',
    // Both are in their own groups now; without job control bash prints no job notices.
    "set +m",
    'trap \'kill -KILL -"$job" 2>/dev/null; kill -- -"$dog" 2>/dev/null; exit 143\' TERM INT HUP',
    'wait "$job"; rc=$?',
    // A background child the command left in its group goes with the run.
    'kill -KILL -"$job" 2>/dev/null; kill -- -"$dog" 2>/dev/null',
    'exit "$rc"',
  ].join("\n"),
};

/** The argv srt runs for this launcher: dash refuses `set -m` without a tty, so the job group needs bash. */
export function launchArgv(launcher: SrtLauncher): readonly string[] {
  const shell = launcher === "job-group" ? "/bin/bash" : "sh";
  return [shell, "-c", SCRIPTS[launcher]];
}
