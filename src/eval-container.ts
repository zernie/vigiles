/**
 * `env: { kind: "docker" }` for `runEval` (vigiles#599): deciding a
 * run can be a container run, and the machine checks before its first trial.
 * Each ATTEMPT then runs in a fresh container that is stopped before the
 * attempt is scored, so a process the agent started cannot write into the
 * trial's folder while it is scored (#626); what one attempt needs is in
 * `./eval-container-attempt.ts`.
 *
 * Why per attempt and not per trial: a retried attempt re-lays the trial
 * folder with rm + mkdir (a new inode), and a container started before that
 * would keep writing into the deleted folder. So one attempt is one
 * `ContainerHost.run`, called after the attempt's world is laid; it resolves
 * only after the container is stopped.
 *
 * A run on the host (`env: { kind: "local" }`) is decided here too: whether
 * it runs in the sandbox, allowed to reach only the hosts its model backend
 * needs, or without one and why (`readyHost`). A run that cannot name its
 * model hosts runs unconfined and its report says so; it is never a silent
 * pass.
 *
 * Everything here is pure or takes its effects as arguments; the spawn, the
 * temp dirs and the `--version` read stay in `./eval.ts`, and Docker stays in
 * the machine adapter behind the `ContainerHost` port (`./core/container.ts`).
 */
import { omit } from "remeda";

import type {
  ContainerHost,
  ContainerOptions,
  ContainerPreflight,
  HarnessImageRecipe,
  Mount,
} from "./core/container.js";
import type { UnconfinedWhy } from "./core/confinement.js";
import type { EnvRouteFacts } from "./core/env-route-facts.js";
import { AUTO_SANDBOX, type ParsedSandbox } from "./core/script-options.js";
import { expectsSandbox } from "./core/sandbox-route.js";
import type { EngineFingerprint, EvalHost } from "./core/eval-host.js";
import type {
  DockerRunEnv,
  LocalRunEnv,
  NormalizedRunEnv,
} from "./core/run-env.js";
import type {
  ContainerImageDeclaration,
  HarnessRuntime,
  KeptHomeFile,
} from "./core/runtime.js";
import {
  homeFileAnswers,
  readyHost,
  scrubbedAuthOf,
  type ConfinedExecution,
  type HostSandboxPlan,
  type MachineSandboxSlot,
  type ScrubbedAuth,
} from "./eval-host-ready.js";
import {
  CONTAINER,
  ContainerRefusalError,
  macAuthRefusal,
  ON_HOST,
  oneLine,
  refuseIf,
  RERUN,
} from "./eval-refusal.js";

export { CONTAINER, ContainerRefusalError, oneLine } from "./eval-refusal.js";

/** Where a run's agent process runs, once its harness and machine are known. */
export type ExecutionPlan =
  | {
      readonly kind: "host";
      /**
       * Set for `inherit: "none"` when the harness declares how a run
       * authenticates: what a scrubbed throwaway HOME cannot inherit from the
       * host's keychain, so the preflight can name the cure.
       */
      readonly scrubbedAuth?: ScrubbedAuth;
      /** What decides, before trial 1, whether the run gets the sandbox. */
      readonly sandbox: HostSandboxPlan;
    }
  | {
      readonly kind: "container";
      readonly options: ContainerOptions;
      readonly image: ContainerImageDeclaration;
      /** The harness's kept auth files: the container's HOME is seeded with them too. */
      readonly homeFiles: readonly KeptHomeFile[];
      /** The harness binary (`agentBinary`), named in the refusals. */
      readonly binary: string;
      readonly port: ContainerHost;
      /** Which vigiles the image carries: the engine the build fingerprinted. */
      readonly engine: EngineFingerprint;
    };

/** The container half of {@link ExecutionPlan}. */
export type ContainerPlan = Extract<
  ExecutionPlan,
  { readonly kind: "container" }
>;

/** How each trial of a run executes, once the machine answered ready. */
export type TrialExecution =
  /** On the host without a sandbox, and why. */
  | { readonly kind: "host"; readonly why: UnconfinedWhy }
  | ConfinedExecution
  | {
      readonly kind: "container";
      readonly plan: ContainerPlan;
      readonly recipe: HarnessImageRecipe;
      /** Where `ctx.sh` runs: the host, or nowhere under VIGILES_EXPECT_SANDBOX=1. */
      readonly checkShell: "host" | "refused";
    };

const noImage = (harness: string): string =>
  `${CONTAINER} is not supported for the ${harness} harness yet: its adapter declares no ` +
  `container image. Use ${ON_HOST}.`;

const NO_ADAPTER =
  `${CONTAINER} needs the container adapter, and this run was not given one. Run the eval ` +
  "with `vigiles eval <file>` or `paid_runEval` from vigiles/eval.";

/**
 * Decide, at the spec boundary, where this run's agent process runs: on the
 * host for `local`; for `docker`, the harness must declare
 * its image and the root must have wired the container adapter. Throws a
 * {@link ContainerRefusalError} naming which is missing.
 */
export function planExecution(
  env: NormalizedRunEnv,
  runtime: Pick<
    HarnessRuntime,
    | "name"
    | "agentBinary"
    | "containerImage"
    | "runEnv"
    | "modelEgress"
    | "confinedEnv"
  >,
  place: {
    /** The machine ports a root wired; a container run needs its adapter. */
    readonly host?: EvalHost;
    /** The spec's `sandbox` option, already parsed; undefined when the spec set none. */
    readonly sandbox?: ParsedSandbox;
  } = {},
): ExecutionPlan {
  switch (env.kind) {
    case "local":
      return hostPlan(env, runtime, place.sandbox);
    case "docker":
      if (place.sandbox !== undefined)
        throw new ContainerRefusalError(SANDBOX_IN_CONTAINER);
      return containerPlan(containerOptionsOf(env), runtime, place.host);
  }
}

const SANDBOX_IN_CONTAINER =
  'runEval: `sandbox` sets the sandbox of a run on this machine (env: { kind: "local" }); ' +
  "a docker env already runs each attempt in a container. Remove `sandbox`, then re-run.";

function hostPlan(
  env: LocalRunEnv,
  runtime: Pick<
    HarnessRuntime,
    "name" | "containerImage" | "runEnv" | "modelEgress" | "confinedEnv"
  >,
  option: ParsedSandbox | undefined,
): ExecutionPlan {
  if (env.inherit === "all") {
    if (option?.kind === "strict")
      throw new ContainerRefusalError(STRICT_WITH_INHERIT_ALL);
    if (option?.kind === "external" || option?.kind === "unsandboxed")
      throw new TypeError(OPT_OUT_WITH_INHERIT_ALL);
    return { kind: "host", sandbox: { env: "local/all", runtime } };
  }
  const sandbox: HostSandboxPlan = {
    env: "local/none",
    option: option ?? AUTO_SANDBOX,
    runtime,
  };
  const image = runtime.containerImage;
  if (image === undefined) return { kind: "host", sandbox };
  return {
    kind: "host",
    sandbox,
    scrubbedAuth: scrubbedAuthOf(image, runtime),
  };
}

const OPT_OUT_WITH_INHERIT_ALL =
  'runEval: `env: { kind: "local", inherit: "all" }` already runs on your machine without the sandbox, ' +
  "so a `sandbox` opt-out beside it has nothing to switch off and its statement would never be printed. " +
  'Drop one: `inherit: "none"` with the opt-out, or `inherit: "all"` alone.';

const STRICT_WITH_INHERIT_ALL =
  'runEval: `sandbox: "strict"` refuses to run without the sandbox, and ' +
  '`env: { kind: "local", inherit: "all" }` gives the run your own HOME and network, ' +
  'which no sandbox does. Drop one: `inherit: "none"` runs in the sandbox, or remove ' +
  '`sandbox: "strict"` to run on your machine as `inherit: "all"` says.';

/** A docker env's {@link ContainerOptions}: everything but `kind` and `home`. */
function containerOptionsOf(env: DockerRunEnv): ContainerOptions {
  return omit(env, ["kind", "home"]);
}

function containerPlan(
  options: ContainerOptions,
  runtime: Pick<
    HarnessRuntime,
    "name" | "agentBinary" | "containerImage" | "runEnv"
  >,
  host: EvalHost | undefined,
): ContainerPlan {
  const image = runtime.containerImage;
  if (image === undefined)
    throw new ContainerRefusalError(noImage(runtime.name));
  const port = host?.container;
  if (host === undefined || port === undefined)
    throw new ContainerRefusalError(NO_ADAPTER);
  return {
    kind: "container",
    options,
    image,
    homeFiles: runtime.runEnv?.keepHomeFiles ?? [],
    binary: runtime.agentBinary,
    port,
    engine: host.engineFingerprint(),
  };
}

/** One line per preflight answer that stops the run, naming the cure; undefined when ready. */
export function preflightRefusal(p: ContainerPreflight): string | undefined {
  switch (p.kind) {
    case "ready":
      return undefined;
    case "no-docker":
      return `${CONTAINER} needs Docker, and no Docker daemon answered. Start Docker Desktop (macOS) or the docker service (Linux), ${RERUN} (${oneLine(p.detail)})`;
    case "no-testcontainers":
      return `${CONTAINER} needs the testcontainers package, which is not installed. Run \`npm i -D testcontainers\`, ${RERUN}`;
    case "testcontainers-failed":
      return `${CONTAINER} could not load the testcontainers package (${oneLine(p.detail)}). Reinstall it with \`npm i -D testcontainers\`, ${RERUN}`;
    case "node-too-old":
      return `${CONTAINER} needs Node ${p.need} or newer (testcontainers requires it), and this is Node ${p.have}. Upgrade Node, or use ${ON_HOST}, ${RERUN}`;
    case "ryuk-disabled":
      return `${CONTAINER} needs Ryuk, the testcontainers reaper that removes a container vigiles could not, and TESTCONTAINERS_RYUK_DISABLED turns it off. Unset it, ${RERUN}`;
    case "mount-failed":
      return `${CONTAINER} could not mount ${p.path} into a container (${oneLine(p.detail)}). Share that directory with Docker (Docker Desktop: Settings → Resources → File sharing), ${RERUN}`;
    case "no-egress":
      return `${CONTAINER}: a container could not reach ${p.url} (${oneLine(p.detail)}). Behind a proxy that decrypts HTTPS, point NODE_EXTRA_CA_CERTS at its CA file (the image vigiles builds trusts it; a named image must already); networkMode: "none" blocks the model API too, ${RERUN}`;
    case "image-failed":
      return `${CONTAINER} could not build or pull its image (${oneLine(p.detail)}). Check the image name and the network, ${RERUN}`;
  }
}

/** The machine facts {@link readyExecution} reads, passed in so it stays testable. */
export interface ReadyMachine {
  /**
   * Reads the raw `--version` output of the binary the runner drives ("unknown"
   * when that binary is absent). Undefined when the runner drives no binary
   * vigiles knows: one passed in without a registered version.
   */
  readonly rawVersion: (() => string) | undefined;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The env's own route facts (no probe): `sandbox: { external }` is routed on them. */
  readonly envFacts: EnvRouteFacts;
  /** The contents of `rel`, a path under the real HOME, or undefined when it is no file. */
  readonly readHomeFile: (rel: string) => string | undefined;
  /** Now, in ms since the epoch: a login file's expiry is read against it. */
  readonly nowMs: number;
  /** How long the whole run may take: a login file must outlive it. */
  readonly budgetMs: number;
  /**
   * The sandbox the runner can put a host run in: the machine's port, none
   * for a runner passed in (vigiles does not start that agent), or none for a
   * root that wired no port (routed as a machine without the sandbox).
   */
  readonly sandbox: MachineSandboxSlot;
  /** Directories of the same kind trial 1 mounts, and how to remove them. */
  readonly probeMounts: () => {
    readonly mounts: readonly Mount[];
    readonly dispose: () => void;
  };
}

/**
 * Everything checked before trial 1 of a container run, in the order a user
 * fixes them: the host binary's version (the image pins it), macOS auth, then
 * the machine (Docker, testcontainers, the mounts, the image). Throws a
 * {@link ContainerRefusalError} with the cure. A host run: `readyHost`.
 */
export async function readyExecution(
  plan: ExecutionPlan,
  machine: ReadyMachine,
): Promise<TrialExecution> {
  if (plan.kind === "host") return readyHost(plan, machine);
  const recipe = recipeOrRefuse(plan, machine.rawVersion);
  refuseIf(macAuthRefusal(machine, plan.image));
  refuseIf(await containerHomeFileRefusal(plan, machine));
  const probe = machine.probeMounts();
  try {
    const answer = await plan.port.preflight({
      mounts: probe.mounts,
      recipe,
      options: plan.options,
      egressProbe: plan.image.egressProbe(machine.env),
    });
    refuseIf(preflightRefusal(answer));
  } finally {
    probe.dispose();
  }
  return { kind: "container", plan, recipe, checkShell: shellOf(machine) };
}

/** Where a container trial's `ctx.sh` may run, on this machine's promise. */
const shellOf = (m: ReadyMachine): "host" | "refused" =>
  expectsSandbox(m.env) ? "refused" : "host";

/**
 * A container run's login file must outlive the run as well: its HOME is
 * seeded with the same sanitised copy. Undefined when no kept file is refused,
 * or a token variable logs the run in instead.
 */
async function containerHomeFileRefusal(
  plan: ContainerPlan,
  machine: ReadyMachine,
): Promise<string | undefined> {
  if (plan.image.authEnv.some((name) => (machine.env[name] ?? "") !== ""))
    return undefined;
  const refused = (await homeFileAnswers(plan.homeFiles, machine)).find(
    (a) => a.kind === "refused",
  );
  return refused?.kind === "refused"
    ? refused.line.replace(ON_HOST, CONTAINER)
    : undefined;
}

function recipeOrRefuse(
  plan: ContainerPlan,
  readVersion: (() => string) | undefined,
): HarnessImageRecipe {
  if (readVersion === undefined)
    throw new ContainerRefusalError(
      `${CONTAINER} builds its image with the version of the ${plan.binary} the run drives, and this ` +
        `run's agent runner names no binary. Run the eval with \`vigiles eval <file>\` or \`paid_runEval\` ` +
        `from vigiles/eval, ${RERUN}`,
    );
  const rawVersion = readVersion();
  const recipe = plan.image.recipe(rawVersion);
  if (recipe !== undefined) return recipe;
  throw new ContainerRefusalError(
    `${CONTAINER} builds its image with the host's ${plan.binary} version, and \`${plan.binary} --version\` ` +
      `printed none (${oneLine(rawVersion)}). Install ${plan.binary}, ${RERUN}`,
  );
}
