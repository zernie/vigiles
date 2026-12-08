/**
 * THE ONE ROUTING DECISION for every run vigiles starts: confined (and how),
 * unconfined (and why), or refused. Pure; the machine's facts come in as a
 * value. It replaces the per-tier copies that each decided a slice and fell
 * behind each other. CI is never an input: the same repo routes the same on a
 * laptop and on a runner, and only `VIGILES_EXPECT_SANDBOX` (a promise the
 * caller makes) turns an unconfined run into a refusal.
 */
import type { AnyNonEmptyArray } from "ts-essentials";
import type { NonEmpty } from "./harness-evidence.js";

import type { ConfineNetwork } from "./confine.js";
import type {
  Confinement,
  Missing,
  SandboxAvailability,
  UnconfinedWhy,
  Writable,
} from "./confinement.js";
import type { EnvRouteFacts } from "./env-route-facts.js";
import type { ParsedSandbox } from "./script-options.js";
import type { OsRelease } from "./sandbox-cure.js";
import {
  batteryRefusalText,
  expectSandboxText,
  externalUnconfirmedRefusal,
  missingText,
  refusalText,
  strictText,
  unnamedHostsText,
  unusableWhy,
} from "./sandbox-texts.js";

/**
 * What the model backend lets an eval reach, as the adapter names it.
 *
 * @public
 */
export type ModelEgress =
  // Spelled out rather than `NonEmpty`, which lives in another entry and so
  // could not be named from the kit.
  | {
      readonly kind: "hosts";
      readonly hosts: Readonly<AnyNonEmptyArray<string>>;
    }
  | { readonly kind: "cannot-name"; readonly why: string };

/** The kind of run being routed, with what its route depends on. */
export type RouteSurface =
  /** `runHook` / `runScript`. */
  | {
      readonly kind: "script";
      readonly trusted: boolean;
      readonly cwd?: string;
      readonly network: ConfineNetwork;
      /** Where the command starts when no `cwd` is given. */
      readonly startDir: string;
    }
  /** The guardrail battery over a hook given as a command string. */
  | {
      readonly kind: "battery";
      readonly startDir: string;
      /**
       * `false`: foreign code (a plugin's guard), run with a built env in a
       * fresh dir as `trusted: false` runs a hook. Default: your own.
       */
      readonly trusted?: boolean;
      /** The cross-repo set: real git repos vigiles builds and deletes. */
      readonly throwaway?: NonEmpty<string>;
      readonly unconfinedBattery?: { readonly reason: string };
    }
  /** `runHarnessTest`: inline (your own settings) or a foreign plugin. */
  | {
      readonly kind: "harness";
      readonly extension: boolean;
      readonly network: ConfineNetwork;
      readonly dirs: NonEmpty<string>;
    }
  /** A local `runEval`, and every measurement placed like one (`measureTriggerRate`, the selection matrix, the gate attacks). */
  | {
      readonly kind: "eval";
      readonly env: "local/none" | "local/all";
      readonly modelEgress: ModelEgress;
      readonly dirs: NonEmpty<string>;
    };

export { expectsSandbox } from "./env-route-facts.js";

/**
 * The machine, as the route reads it. `expectSandbox` is
 * `VIGILES_EXPECT_SANDBOX=1`: every unconfined run but the caller's own
 * opt-out refuses. A promise about the machine (no run falls off the sandbox
 * for want of one), not a veto on a choice the caller stated:
 * `sandbox: { dangerouslyUnsandboxed }`, `unconfinedBattery` and an eval's
 * `inherit: "all"` each carry their reason and still run, and
 * `sandbox: { external }` runs where a marker confirms it.
 */
export interface RouteFacts extends EnvRouteFacts {
  readonly availability: SandboxAvailability;
  readonly platform: string;
  readonly release: OsRelease;
}

/**
 * A route: run (with the confinement it gets) or refuse.
 *
 * @public
 */
export type Route =
  | { readonly kind: "run"; readonly confinement: Confinement }
  | { readonly kind: "refuse"; readonly message: string };

type Confined = Extract<Confinement, { kind: "confined" }>;

/** The route of a caller's opt-out: unconfined with its why, or refused. */
export type OptOutRoute =
  | {
      readonly kind: "run";
      readonly confinement: Extract<Confinement, { kind: "unconfined" }>;
    }
  | { readonly kind: "refuse"; readonly message: string };

const SURFACE_NAME: Readonly<Record<RouteSurface["kind"], string>> = {
  script: "this hook",
  battery: "the guardrail battery",
  harness: "this harness test",
  eval: "this eval",
};

function processesOn(platform: string): Confined["processes"] {
  return platform === "linux" ? "contained" : "may-outlive";
}

/** Where a hook or script may write: your own code keeps its start dir read-only. */
function scriptWritable(
  s: Extract<RouteSurface, { kind: "script" }>,
): Writable {
  if (s.cwd !== undefined) return { kind: "caller-dir", dir: s.cwd };
  return s.trusted
    ? { kind: "scratch-only", startDir: s.startDir }
    : { kind: "fresh" };
}

function scriptTarget(
  s: Extract<RouteSurface, { kind: "script" }>,
): Omit<Confined, "kind" | "processes"> {
  // A network run (record or allow) gets a built env, so the proxy's view of
  // what it reaches is not muddied by the host's own proxy variables.
  const built = !s.trusted || s.network.kind !== "none";
  return {
    profile: s.trusted ? "guarded" : "isolated",
    env: built ? "built" : "inherited",
    writable: scriptWritable(s),
    network: s.network,
  };
}

/** The confinement each surface gets when the sandbox runs. */
function target(s: RouteSurface): Omit<Confined, "kind" | "processes"> {
  switch (s.kind) {
    case "script":
      return scriptTarget(s);
    case "battery":
      return batteryTarget(s);
    case "harness":
      return isolated(s.network, s.dirs);
    case "eval":
      return isolated(
        s.modelEgress.kind === "hosts"
          ? { kind: "allow", hosts: [...s.modelEgress.hosts] }
          : { kind: "none" },
        s.dirs,
      );
  }
}

/** The battery: your own guard guarded, a foreign one isolated; never a network. */
function batteryTarget(
  s: Extract<RouteSurface, { kind: "battery" }>,
): Omit<Confined, "kind" | "processes"> {
  const own = s.trusted !== false;
  return {
    profile: own ? "guarded" : "isolated",
    env: own ? "inherited" : "built",
    writable: batteryWritable(s.throwaway, own ? s.startDir : undefined),
    network: { kind: "none" },
  };
}

/** The cross-repo set's repos; else the start dir read-only, or a fresh dir for foreign code. */
function batteryWritable(
  throwaway: NonEmpty<string> | undefined,
  startDir: string | undefined,
): Writable {
  if (throwaway !== undefined) return { kind: "throwaway", dirs: throwaway };
  return startDir === undefined
    ? { kind: "fresh" }
    : { kind: "scratch-only", startDir };
}

function isolated(
  network: ConfineNetwork,
  dirs: NonEmpty<string>,
): Omit<Confined, "kind" | "processes"> {
  return {
    profile: "isolated",
    env: "built",
    writable: { kind: "throwaway", dirs },
    network,
  };
}

/** A reason this run goes unconfined before the machine is asked, if any. */
function chosenUnconfined(
  s: RouteSurface,
  option: ParsedSandbox,
): UnconfinedWhy | undefined {
  if (s.kind === "battery")
    return s.unconfinedBattery === undefined
      ? undefined
      : { kind: "opted-out", reason: s.unconfinedBattery.reason };
  if (option.kind === "unsandboxed")
    return { kind: "opted-out", reason: option.consent };
  return s.kind === "eval" ? EVAL_ENV[s.env] : undefined;
}

/**
 * `sandbox: { external }`, routed on the env's facts alone (no probe): it
 * runs without srt, confirmed or not, except that `VIGILES_EXPECT_SANDBOX=1`
 * needs a container marker or a GitHub-hosted runner to confirm it. The
 * battery has its own bypass and never reads `sandbox`.
 */
export function resolveExternal(
  reason: string,
  f: EnvRouteFacts,
): OptOutRoute {
  const confirmed = f.inContainer || f.githubHosted;
  if (f.expectSandbox && !confirmed)
    return { kind: "refuse", message: externalUnconfirmedRefusal() };
  return {
    kind: "run",
    confinement: {
      kind: "unconfined",
      why: { kind: "external", reason, confirmed },
    },
  };
}

/** `local/all` is the eval's own opt-out; `local/none` asks the machine. */
const EVAL_ENV: Readonly<
  Partial<Record<"local/none" | "local/all", UnconfinedWhy>>
> = {
  "local/all": {
    kind: "opted-out",
    reason: "env local/all gives the run the host's own files and network",
  },
};

/**
 * A scrubbed eval whose model hosts cannot be named has no allowlist to run
 * in, so it is refused rather than run on the host: the agent's actions are
 * the model's. The caller's own opt-out was read before this.
 */
function unnamedHostsRefusal(
  s: RouteSurface,
  option: ParsedSandbox,
): Route | undefined {
  if (s.kind !== "eval" || s.modelEgress.kind !== "cannot-name") return;
  const why = s.modelEgress.why;
  const message =
    option.kind === "strict"
      ? strictText(SURFACE_NAME.eval, why)
      : unnamedHostsText(why);
  return { kind: "refuse", message };
}

/**
 * Whether a run of this surface must never go unconfined for want of a
 * sandbox. Hook and script code runs on the host only on the caller's own
 * opt-out, and an eval's actions are the model's; only an inline harness test
 * (your own settings, no extension) falls back.
 */
function mustConfine(s: RouteSurface): boolean {
  return s.kind !== "harness" || s.extension;
}

/** The refusal for a run that needs a sandbox this machine lacks. */
function refuseUnusable(
  s: RouteSurface,
  option: ParsedSandbox,
  f: RouteFacts & { readonly missing: NonEmpty<Missing> },
): Route {
  const t = { missing: f.missing, release: f.release };
  const name = SURFACE_NAME[s.kind];
  if (option.kind === "strict")
    return { kind: "refuse", message: strictText(name, unusableWhy(t)) };
  if (s.kind === "battery")
    return {
      kind: "refuse",
      message: batteryRefusalText({ ...t, githubHosted: f.githubHosted }),
    };
  return {
    kind: "refuse",
    message: refusalText(name, t, s.kind === "eval" ? "model" : "caller"),
  };
}

/** The words for why an unconfined run had no sandbox. */
function whyText(
  why: Exclude<UnconfinedWhy, { kind: "opted-out" | "external" }>,
): string {
  return why.kind === "unavailable" ? missingText(why.missing) : why.why;
}

/** An unconfined run, unless the caller promised or demanded a sandbox. */
function unconfined(
  s: RouteSurface,
  option: ParsedSandbox,
  f: RouteFacts & { readonly why: UnconfinedWhy },
): Route {
  const why = f.why;
  if (why.kind === "opted-out" || why.kind === "external")
    return { kind: "run", confinement: { kind: "unconfined", why } };
  const name = SURFACE_NAME[s.kind];
  if (option.kind === "strict")
    return { kind: "refuse", message: strictText(name, whyText(why)) };
  return f.expectSandbox
    ? { kind: "refuse", message: expectSandboxText(name, whyText(why)) }
    : { kind: "run", confinement: { kind: "unconfined", why } };
}

/**
 * Route one run. `option` is the caller's `sandbox` option, parsed at the
 * public door; the battery ignores it and has its own bypass.
 */
export function resolveRoute(
  s: RouteSurface,
  option: ParsedSandbox,
  f: RouteFacts,
): Route {
  if (option.kind === "external" && s.kind !== "battery")
    return resolveExternal(option.consent, f);
  const chosen = chosenUnconfined(s, option);
  if (chosen !== undefined) return unconfined(s, option, { ...f, why: chosen });
  return unnamedHostsRefusal(s, option) ?? onThisMachine(s, option, f);
}

/** Route a run with no opt-out by whether this machine's sandbox is usable. */
function onThisMachine(
  s: RouteSurface,
  option: ParsedSandbox,
  f: RouteFacts,
): Route {
  const a = f.availability;
  if (a.kind === "usable")
    return {
      kind: "run",
      confinement: {
        kind: "confined",
        ...target(s),
        processes: processesOn(f.platform),
      },
    };
  if (option.kind === "strict" || mustConfine(s))
    return refuseUnusable(s, option, { ...f, missing: a.missing });
  return unconfined(s, option, {
    ...f,
    why: { kind: "unavailable", missing: a.missing },
  });
}
