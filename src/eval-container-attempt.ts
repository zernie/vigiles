/**
 * One container ATTEMPT of `env: { kind: "docker" }` (vigiles#599):
 * its mounts, how a command the eval writes calls back into vigiles inside the
 * image, the runner that is one `ContainerHost.run`, and what the attempt adds
 * to the cache key, the lock and the report. Deciding a run can be a container
 * run, and the checks before trial 1, are in `./eval-container.ts`.
 *
 * Pure, or takes its effects as arguments: the port is the only effect, and
 * `./eval.ts` hands it in.
 */
import {
  CONTAINER_VIGILES_CLI,
  type ContainerAttempt,
  type Mount,
} from "./core/container.js";
import type { AgentRunArgs, AgentRunner, RunOut } from "./core/eval-driver.js";
import type { EvalReport } from "./core/eval-report.js";
import { evalSandboxReportLines } from "./core/eval-sandbox.js";
import type { HookFire } from "./core/harness-driver.js";
import {
  CONTAINER,
  oneLine,
  type ExecutionPlan,
  type TrialExecution,
} from "./eval-container.js";
import type { StubLauncher } from "./tool-stub.js";

/** The host directories one attempt reads or writes, each mounted at its own path. */
export interface AttemptDirs {
  /**
   * The trial's world: the project copy, the throwaway HOME, the extension
   * copies and the settings file all sit under it.
   */
  readonly runDir: string;
  /** The extension copies under `runDir`, mounted again read only. */
  readonly extensionDirs?: readonly string[];
  /** The workspace's base record; the agent never writes it. */
  readonly baseDir?: string;
  /** The stub root: shims, rules, and the call log the shims write. */
  readonly stubRoot?: string;
  /** Where the run writes its model requests (the context check). */
  readonly captureDirs: readonly string[];
}

const rw = (path: string | undefined): readonly Mount[] =>
  path === undefined ? [] : [{ path, mode: "rw" }];
const ro = (path: string | undefined): readonly Mount[] =>
  path === undefined ? [] : [{ path, mode: "ro" }];

/** The mounts of one attempt. Pure. */
export function attemptMounts(dirs: AttemptDirs): readonly Mount[] {
  return [
    ...rw(dirs.runDir),
    ...(dirs.extensionDirs ?? []).flatMap(ro),
    ...ro(dirs.baseDir),
    ...rw(dirs.stubRoot),
    ...dirs.captureDirs.flatMap(rw),
  ];
}

/**
 * How a command the eval writes for the agent calls back into vigiles: on the
 * host, this node and this package's `cli.js` (as before); in a container, the
 * image's `node` and the vigiles the image carries.
 */
export function launcherFor(
  ex: TrialExecution,
  host: StubLauncher,
): StubLauncher {
  // A sandboxed attempt runs on the host's own files: this node and CLI.
  return ex.kind === "container"
    ? { node: "node", cli: CONTAINER_VIGILES_CLI }
    : host;
}

/** The auto-wired PreToolUse intercept hook's command, for a launcher. */
export function interceptCommand(launcher: StubLauncher): string {
  return `"${launcher.node}" "${launcher.cli}" hook-runtime intercept-tool`;
}

/** A fire's exit code, when the harness reported one. */
const exitCodeOf = (h: HookFire): number | undefined =>
  h.exit.reported ? h.exit.code : undefined;

/** 126 (not executable) or 127 (not found): the command is not in the image. */
const notRunnable = (code: number | undefined): boolean =>
  code === 126 || code === 127;

/**
 * Why a container attempt cannot be scored because a hook could not run:
 * exit 126 (not executable) or 127 (not found) means the hook's command is not
 * in the image, so the attempt measured a harness without that hook.
 */
export function hookCouldNotRun(
  hooks: readonly HookFire[],
): string | undefined {
  const broken = hooks.find((h) => notRunnable(exitCodeOf(h)));
  if (broken === undefined) return undefined;
  const said = oneLine(broken.output).slice(0, 200);
  const tail = said === "" ? "" : `: ${said}`;
  return (
    `hook could not run (exit ${String(exitCodeOf(broken))}): its command is missing in the container image — ` +
    `${broken.name || broken.event}${tail}. The attempt is not scored. ` +
    `Use an image that has the command (env.image), or env: { kind: "local", inherit: "none" }.`
  );
}

/** What a container runner needs from `./eval.ts`: the argv, the env, the hooks of a run. */
export interface ContainerRunnerParts {
  readonly argv: (a: AgentRunArgs) => readonly string[];
  /** The complete env of the attempt (effort pinned, session identity gone). */
  readonly env: (a: AgentRunArgs) => Readonly<Record<string, string>>;
  readonly hooks: (out: Readonly<RunOut>) => readonly HookFire[];
}

/**
 * The runner of one container attempt: one `ContainerHost.run` per call, which
 * resolves after the container is stopped. An attempt whose container could
 * not be confirmed stopped, or whose hook could not run, THROWS — it is never
 * scored, cached or locked, the same choice as the start guard.
 */
export function containerRunner(
  ex: Extract<TrialExecution, { readonly kind: "container" }>,
  mounts: readonly Mount[],
  parts: ContainerRunnerParts,
): AgentRunner {
  return (a) =>
    ex.plan.port
      .run({
        run: { ...a, env: { ...parts.env(a) }, replaceEnv: true },
        argv: parts.argv(a),
        mounts,
        recipe: ex.recipe,
        options: ex.plan.options,
      })
      .then((attempt) => scoredOut(attempt, parts));
}

function scoredOut(
  attempt: Readonly<ContainerAttempt>,
  parts: ContainerRunnerParts,
): Readonly<RunOut> {
  switch (attempt.kind) {
    case "stop-failed":
      throw new Error(
        `container attempt could not be confirmed stopped (${oneLine(attempt.detail)}): a process ` +
          "it started may still be writing, so the attempt is not scored, cached or locked.",
      );
    case "ran": {
      const broken = hookCouldNotRun(parts.hooks(attempt.out));
      if (broken !== undefined) throw new Error(broken);
      return attempt.out;
    }
  }
}

/**
 * What a container run adds to its LOCK inputs; undefined for a host run (its
 * bytes unchanged). Only what the author declared: the kind, the options, and
 * the image they named or the binary vigiles builds one for. Like a host lock,
 * it leaves out the harness version (so `--check` needs no harness binary) and
 * which vigiles the built image carries (so upgrading vigiles, or any change to
 * it, does not make every container lock stale).
 */
export function executionLockView(plan: ExecutionPlan): unknown {
  if (plan.kind === "host") return undefined;
  const image =
    plan.options.image === undefined
      ? { built: plan.binary }
      : { named: plan.options.image };
  return { kind: plan.kind, options: plan.options, image };
}

/**
 * What a container or sandboxed attempt adds to its CACHE key; undefined for
 * an unconfined host run, so its key is the one it always was.
 * The cache is local, so it pins more than the lock: the host binary's version
 * (the recipe) and the vigiles the image carries (the engine), and a cached
 * attempt never replays under another build.
 */
export function executionCacheView(ex: TrialExecution): unknown {
  switch (ex.kind) {
    case "host":
      return undefined;
    case "confined":
      // A sandboxed attempt can only reach `hosts`: an attempt cached before
      // the sandbox, or under another allowlist, is not this one.
      return { kind: ex.kind, hosts: ex.hosts, env: ex.env };
    case "container":
      return containerCacheView(ex);
  }
}

function containerCacheView(
  ex: Extract<TrialExecution, { readonly kind: "container" }>,
): unknown {
  const image =
    ex.plan.options.image === undefined
      ? { built: { recipe: ex.recipe, engine: ex.plan.engine } }
      : { named: ex.plan.options.image };
  return { kind: ex.kind, options: ex.plan.options, image };
}

/** The report's `containment`: which image ran the attempts, or why none did. */
export function containmentOf(
  ex: TrialExecution,
): NonNullable<EvalReport["containment"]> {
  if (ex.kind !== "container") return { kind: "none", why: "host-runner" };
  const image =
    ex.plan.options.image ??
    [ex.recipe.base, ...ex.recipe.npmPackages].join(" + ");
  return { kind: "container", image };
}

/** The report's `sandbox`: srt and what it allowed, or none and why; undefined in a container. */
export function sandboxReportOf(
  ex: TrialExecution,
): EvalReport["sandbox"] | undefined {
  switch (ex.kind) {
    case "host":
      return { kind: "none", why: ex.why };
    case "confined":
      return { kind: "srt", egress: ex.hosts, processes: ex.processes };
    case "container":
      return undefined;
  }
}

/** Printed once per host run: what a container would end. */
export const HOST_CONTAINMENT_LINE =
  "processes the agent started may outlive a trial and write while it is scored; " +
  `${CONTAINER} ends them.`;

/** A process an attempt started can outlive it: on the host runner, or in srt on macOS. */
function mayOutlive(
  report: Pick<EvalReport, "sandbox" | "containment">,
): boolean {
  return report.sandbox?.kind === "srt"
    ? report.sandbox.processes !== "contained"
    : report.containment?.kind === "none";
}

/** What a run prints once, never per trial: where its attempts ran, and what may outlive them. */
export function placementLines(
  report: Pick<EvalReport, "sandbox" | "containment">,
): readonly string[] {
  const sandbox =
    report.sandbox === undefined ? [] : evalSandboxReportLines(report.sandbox);
  return mayOutlive(report) ? [...sandbox, HOST_CONTAINMENT_LINE] : sandbox;
}
