/**
 * Whether a run on this machine (`env: { kind: "local" }`) can start, and
 * where it runs: in the sandbox, allowed to reach only the hosts its model
 * backend needs, or without one and why. A scrubbed run that cannot be
 * confined (no sandbox here, or model hosts nobody can name) is refused; only
 * the caller's own opt-out runs it on the host, and its report says so.
 * A scrubbed run (`inherit: "none"`) must also have a login that works for
 * the whole run. Pure, or takes its effects as arguments (`ReadyMachine`).
 */
import type { Confiner } from "./core/confine.js";
import type { Confinement, UnconfinedWhy } from "./core/confinement.js";
import type { NonEmpty } from "./core/harness-evidence.js";
import { caPathEnv, keptHomeCopy } from "./core/run-env.js";
import { PASSED_IN_REFUSAL } from "./core/sandbox-texts.js";
import type {
  ContainerImageDeclaration,
  HarnessRuntime,
  KeptHomeFile,
} from "./core/runtime.js";
import {
  resolveRoute,
  type ModelEgress,
  type RouteFacts,
} from "./core/sandbox-route.js";
import { resolveExternal } from "./core/external-route.js";
import { AUTO_SANDBOX, type ParsedSandbox } from "./core/script-options.js";
import type {
  ExecutionPlan,
  ReadyMachine,
  TrialExecution,
} from "./eval-container.js";
import {
  ContainerRefusalError,
  macAuthRefusal,
  ON_HOST,
  refuseIf,
  RERUN,
  SCRUBBED_AUTH,
} from "./eval-refusal.js";

/**
 * The facts a host run's sandbox is decided from, once the machine answers.
 * Only `local/none` carries a `sandbox` option: `local/all` hands the run
 * your real HOME and network, which no sandbox gives, so a `"strict"` beside
 * it is refused when the plan is made and the option has nowhere to go.
 */
export type HostSandboxPlan = {
  /** The harness's model hosts and confined-run switches. */
  readonly runtime: Pick<
    HarnessRuntime,
    "name" | "modelEgress" | "confinedEnv"
  >;
} & (
  | {
      readonly env: "local/none";
      /** The spec's `sandbox` option, already parsed ("auto" when unset). */
      readonly option: ParsedSandbox;
    }
  | { readonly env: "local/all" }
);

/** How a scrubbed local run can authenticate: a token variable, or a login file under HOME. */
export interface ScrubbedAuth {
  readonly auth: Pick<ContainerImageDeclaration, "authEnv" | "authCure">;
  /** The auth files (relative to HOME) the throwaway HOME is seeded with. */
  readonly homeFiles: readonly KeptHomeFile[];
  /**
   * Every variable the scrubbed run keeps (`RunEnvPolicy.keep`: auth and
   * backend selection only). Any of them set means another login route, such
   * as a cloud backend or a gateway token, so the check stays silent rather
   * than guess which routes need what.
   */
  readonly keptEnv: readonly string[];
}

/** How a scrubbed run of `runtime`, whose image declares `auth`, can log in. */
export function scrubbedAuthOf(
  auth: ContainerImageDeclaration,
  runtime: Pick<HarnessRuntime, "runEnv">,
): ScrubbedAuth {
  return {
    auth,
    homeFiles: runtime.runEnv?.keepHomeFiles ?? [],
    keptEnv: runtime.runEnv?.keep ?? [],
  };
}

/** A host run in the sandbox: what the sandbox allows, and the backend that runs it. */
export interface ConfinedExecution {
  readonly kind: "confined";
  /** The only hosts the run may reach: its model backend's. */
  readonly hosts: readonly string[];
  /** macOS has no process namespace, so a process that leaves its group can outlive the trial. */
  readonly processes: "contained" | "may-outlive";
  readonly confiner: Extract<Confiner, { readonly kind: "usable" }>;
  /**
   * Added to each attempt's env inside the sandbox: the host's CA-bundle
   * variables (a proxy that decrypts HTTPS signs with a CA only they name)
   * and the harness's confined-run switches.
   */
  readonly env: Readonly<Record<string, string>>;
}

/** What a kept login file gives a scrubbed run: nothing, a usable copy, or a refusal. */
type HomeFileAnswer =
  | { readonly kind: "absent" }
  | { readonly kind: "usable" }
  | { readonly kind: "refused"; readonly line: string };

/** Every kept file under the real HOME, as its sanitiser answers for this run's budget. */
export async function homeFileAnswers(
  files: readonly KeptHomeFile[],
  machine: Pick<ReadyMachine, "readHomeFile" | "nowMs" | "budgetMs">,
): Promise<readonly HomeFileAnswer[]> {
  return Promise.all(
    files.map(async (file): Promise<HomeFileAnswer> => {
      const contents = machine.readHomeFile(
        typeof file === "string" ? file : file.path,
      );
      if (contents === undefined) return { kind: "absent" };
      const copy = await keptHomeCopy(file, contents, machine);
      return copy.kind === "copy"
        ? { kind: "usable" }
        : {
            kind: "refused",
            line: `${ON_HOST}: ${copy.why}. ${copy.cure}, ${RERUN}`,
          };
    }),
  );
}

/**
 * The same refusal for `inherit: "none"`, which also passes when a variable
 * the run keeps is set, or the harness's login FILE exists and its copy works
 * for the whole run (the throwaway HOME is seeded with it). A login file whose
 * copy cannot work (it expires before the run's budget ends) is refused on any
 * OS, unless a kept variable logs the run in instead. Undefined when the run
 * can authenticate. The same check runs whether the run is confined or not:
 * the sandbox denies the Keychain too, so it adds no refusal of its own.
 */
export async function scrubbedAuthRefusal(
  scrubbed: ScrubbedAuth,
  machine: Pick<
    ReadyMachine,
    "platform" | "env" | "readHomeFile" | "nowMs" | "budgetMs"
  >,
): Promise<string | undefined> {
  if (scrubbed.keptEnv.some((name) => (machine.env[name] ?? "") !== ""))
    return undefined;
  const answers = await homeFileAnswers(scrubbed.homeFiles, machine);
  if (answers.some((a) => a.kind === "usable")) return undefined;
  const refused = answers.find((a) => a.kind === "refused");
  if (refused?.kind === "refused") return refused.line;
  return macAuthRefusal(machine, scrubbed.auth, SCRUBBED_AUTH);
}

/** The sandbox this machine offers a host run, as readiness reads it. */
export interface MachineSandbox {
  /** The machine's facts for the route (probes the sandbox once per process). */
  readonly facts: () => RouteFacts;
  readonly confiner: () => Confiner;
  /**
   * One confined check that every host is reachable through the sandbox's
   * proxy chain; the refusal naming the failing hop, or undefined.
   */
  readonly preflight: (p: {
    readonly confiner: Extract<Confiner, { readonly kind: "usable" }>;
    readonly hosts: readonly string[];
    readonly env: Readonly<Record<string, string>>;
  }) => Promise<string | undefined>;
}

/**
 * Where a host run's sandbox comes from: the machine's port, none because the
 * runner was passed in (vigiles does not start that agent, so the run is
 * refused unless the spec opts out), or none because no root wired the port,
 * which routes as a machine without the sandbox.
 */
export type MachineSandboxSlot =
  | { readonly kind: "port"; readonly port: MachineSandbox }
  | { readonly kind: "passed-in" }
  | { readonly kind: "unwired" };

/**
 * A host run: refused when a scrubbed run has no way to log in to the binary
 * vigiles drives, or when its route refuses (`sandbox: "strict"` or
 * `VIGILES_EXPECT_SANDBOX=1` on a machine without the sandbox) or its
 * sandbox cannot reach the model hosts. A runner that names no binary (one
 * passed in, such as a test's runner against a mock backend) needs no login
 * vigiles knows of, so it is never refused for one.
 */
export async function readyHost(
  plan: Extract<ExecutionPlan, { readonly kind: "host" }>,
  machine: ReadyMachine,
): Promise<TrialExecution> {
  if (plan.scrubbedAuth !== undefined && machine.rawVersion !== undefined)
    refuseIf(await scrubbedAuthRefusal(plan.scrubbedAuth, machine));
  return hostSandbox(plan.sandbox, machine);
}

/** A runner passed in starts its own agent: no sandbox vigiles could put around it. */
const PASSED_IN: UnconfinedWhy = {
  kind: "opted-out",
  reason: "the agent runner was passed in, so vigiles does not start the agent",
};

/** Placeholder dirs for the route: each trial supplies its own writable set. */
const PER_TRIAL: NonEmpty<string> = ["<each trial's own directories>"];

/** The model backend's hosts, or why they cannot be named. */
export function modelEgressOf(
  runtime: Pick<HarnessRuntime, "name" | "modelEgress">,
  env: Readonly<Record<string, string | undefined>>,
): ModelEgress {
  return (
    runtime.modelEgress?.(env) ?? {
      kind: "cannot-name",
      why: `the ${runtime.name} adapter declares no model hosts`,
    }
  );
}

/** Route a host run, then check its sandbox reaches the model before trial 1. */
async function hostSandbox(
  sandbox: HostSandboxPlan,
  machine: ReadyMachine,
): Promise<TrialExecution> {
  const slot = machine.sandbox;
  if (slot.kind !== "port") return portless(slot, sandbox, machine);
  const egress = modelEgressOf(sandbox.runtime, machine.env);
  const box = slot.port;
  const facts = box.facts();
  const c = routeEval(sandbox, egress, facts);
  if (c.kind === "unconfined") return { kind: "host", why: c.why };
  return confinedRun(box, {
    // An eval's confinement allows exactly the model hosts it was routed with.
    hosts: c.network.kind === "allow" ? c.network.hosts : [],
    processes: c.processes,
    env: { ...caPathEnv(machine.env), ...sandbox.runtime.confinedEnv },
    // A backend that fails after the facts said usable is routed again on
    // what it said, so "strict" and VIGILES_EXPECT_SANDBOX still refuse.
    reroute: (reason) =>
      routeEval(sandbox, egress, {
        ...facts,
        availability: {
          kind: "unusable",
          missing: [{ kind: "probe-failed", detail: reason }],
        },
      }),
  });
}

/** A host run with no port: a runner passed in, or a root that wired none. */
function portless(
  slot: Exclude<MachineSandboxSlot, { readonly kind: "port" }>,
  sandbox: HostSandboxPlan,
  machine: ReadyMachine,
): TrialExecution {
  if (slot.kind === "passed-in") return passedIn(sandbox, machine);
  const egress = modelEgressOf(sandbox.runtime, machine.env);
  return hostOn(routeEval(sandbox, egress, unwiredFacts(machine)));
}

/**
 * A runner passed in starts its own agent, which vigiles cannot confine, so
 * it is refused under "auto" and "strict" alike. It runs only on the spec's
 * own opt-out: `inherit: "all"`, `sandbox: { dangerouslyUnsandboxed }` with
 * its reason, or `sandbox: { external }` (refused under
 * `VIGILES_EXPECT_SANDBOX=1` when nothing here confirms it).
 */
function passedIn(
  sandbox: HostSandboxPlan,
  machine: ReadyMachine,
): TrialExecution {
  if (sandbox.env === "local/all") return { kind: "host", why: PASSED_IN };
  const option = sandbox.option;
  switch (option.kind) {
    case "auto":
    case "strict":
      throw new ContainerRefusalError(PASSED_IN_REFUSAL);
    case "unsandboxed":
      return {
        kind: "host",
        why: { kind: "opted-out", reason: option.consent },
      };
    case "external": {
      const route = resolveExternal(option.consent, machine.envFacts);
      if (route.kind === "refuse")
        throw new ContainerRefusalError(route.message);
      return { kind: "host", why: route.confinement.why };
    }
  }
}

/** The facts of a machine whose sandbox port no root wired: no sandbox, the env's promise kept. */
function unwiredFacts(machine: ReadyMachine): RouteFacts {
  return {
    availability: {
      kind: "unusable",
      missing: [{ kind: "probe-failed", detail: NO_PORT }],
    },
    platform: machine.platform,
    release: { os: "other", name: machine.platform },
    ...machine.envFacts,
  };
}

const NO_PORT =
  "no sandbox port was wired into this eval (EvalHost.sandbox), so vigiles cannot confine the agent it starts";

/** Where an eval run goes on these facts; a refusal throws. */
function routeEval(
  sandbox: HostSandboxPlan,
  egress: ModelEgress,
  facts: RouteFacts,
): Confinement {
  const route = resolveRoute(
    { kind: "eval", env: sandbox.env, modelEgress: egress, dirs: PER_TRIAL },
    sandbox.env === "local/none" ? sandbox.option : AUTO_SANDBOX,
    facts,
  );
  if (route.kind === "refuse") throw new ContainerRefusalError(route.message);
  return route.confinement;
}

/** The confined execution, once the backend runs and its preflight reached every host. */
async function confinedRun(
  box: MachineSandbox,
  at: Pick<ConfinedExecution, "hosts" | "processes" | "env"> & {
    readonly reroute: (reason: string) => Confinement;
  },
): Promise<TrialExecution> {
  const { reroute, ...run } = at;
  const confiner = box.confiner();
  if (confiner.kind === "unusable") return hostOn(reroute(confiner.reason));
  refuseIf(await box.preflight({ confiner, hosts: run.hosts, env: run.env }));
  return { kind: "confined", ...run, confiner };
}

/** A re-routed run without the backend: unconfined with its reason. */
function hostOn(c: Confinement): TrialExecution {
  /* v8 ignore start -- an unusable backend is never routed confined */
  if (c.kind !== "unconfined")
    throw new Error(
      "vigiles: internal error: a run routed confined without a usable sandbox; nothing ran. Please report this.",
    );
  /* v8 ignore stop */
  return { kind: "host", why: c.why };
}
