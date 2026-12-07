/**
 * Where a hook or script run goes, decided from its options and the facts of
 * the machine: confined (and how), unconfined (and why), or refused, plus
 * the lines the run prints about it before it starts.
 *
 * 🔴 THE ONE PLACE THAT DECIDES, because a SECOND place that decided the same
 * thing got it wrong. `experimental_runPluginGuards` must know where a run
 * starts and which environment it gets BEFORE it runs anything. It once
 * answered with its own copy of the mode expression, and the copy did not know
 * that `recordEgress` confines. So it asks the same {@link planScriptRun} the
 * runner dispatches on.
 *
 * Pure: the machine (its sandbox, its platform, the caller's directory and
 * home) comes in as values, read by the host layer.
 */
import { omit } from "remeda";

import type { Confiner } from "./core/confine.js";
import {
  resolveRoute,
  type Route,
  type RouteFacts,
  type RouteSurface,
} from "./core/sandbox-route.js";
import {
  parseScriptSandbox,
  SANDBOX_FALSE_DEPRECATION,
  type ScriptHost,
  type ScriptSandboxPlan,
  type UnconfinedConsent,
} from "./core/script-options.js";
import type { RunScriptOptions } from "./run-script.js";

export type { ScriptHost };

/** The options that decide a run's route. */
export type RouteOptions = Pick<
  RunScriptOptions,
  "egress" | "sandbox" | "trusted" | "recordEgress" | "cwd" | "writable"
>;

/**
 * The route a run with these options takes on this machine.
 *
 * Throws a `TypeError` for options that cannot mean anything (see
 * `src/core/script-options.ts`).
 */
export function planScriptRun(
  opts: RouteOptions,
  facts: RouteFacts,
  host: ScriptHost,
): { readonly route: Route; readonly plan: ScriptSandboxPlan } {
  const plan = parseScriptSandbox(opts, host.home);
  const surface: RouteSurface = {
    kind: "script",
    trusted: opts.trusted !== false,
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    network: plan.network,
    startDir: host.cwd,
  };
  return { route: resolveRoute(surface, plan.option, facts), plan };
}

/** The options that decide the guardrail battery's route. */
export interface BatteryRouteOptions {
  readonly cwd?: string;
  readonly trusted?: boolean;
  readonly unconfinedBattery?: { readonly reason: string };
}

/**
 * The route the guardrail battery takes over a hook given as a command
 * string: one guarded sandbox for the whole set (isolated for `trusted:
 * false`), the cross-repo set's repos as its throwaway dirs, and a refusal
 * where there is no sandbox. `sandbox` does not move it: `unconfinedBattery`
 * is its only bypass.
 */
export function planBatteryRun(
  opts: BatteryRouteOptions,
  facts: RouteFacts,
  ctx: {
    readonly host: ScriptHost;
    readonly throwaway?: readonly [string, ...string[]];
  },
): Route {
  const surface: RouteSurface = {
    kind: "battery",
    startDir: opts.cwd ?? ctx.host.cwd,
    trusted: opts.trusted !== false,
    ...(ctx.throwaway === undefined ? {} : { throwaway: ctx.throwaway }),
    ...(opts.unconfinedBattery === undefined
      ? {}
      : { unconfinedBattery: opts.unconfinedBattery }),
  };
  return resolveRoute(surface, undefined, facts);
}

/**
 * The facts a route reads without asking the machine: a usable sandbox. For
 * an opt-out, which never reads them, and for a plan made before any run.
 */
export function unaskedFacts(host: ScriptHost): RouteFacts {
  return {
    availability: { kind: "usable" },
    platform: host.platform,
    release: { os: "other", name: host.platform },
    expectSandbox: false,
    githubHosted: false,
  };
}

/** The facts of a fake or a third-party confiner, read off the confiner alone. */
export function factsOfConfiner(
  c: Readonly<Confiner>,
  host: ScriptHost,
): RouteFacts {
  return {
    ...unaskedFacts(host),
    availability:
      c.kind === "usable"
        ? { kind: "usable" }
        : {
            kind: "unusable",
            missing: [{ kind: "probe-failed", detail: c.reason }],
          },
  };
}

/**
 * The options a run's route reads: an opt-out comes from the caller's minted
 * consent alone. Options that carry `{ off }` without one (vigiles's own
 * options, never the caller's) lose it, so they are confined, or refused
 * where there is no sandbox; a consent from `unconfinedBattery` opts out.
 */
export function routedOptions(
  opts: RunScriptOptions,
  consent: UnconfinedConsent | undefined,
): RunScriptOptions {
  if (consent === undefined)
    return isOptOut(opts.sandbox) ? omit(opts, ["sandbox"]) : opts;
  return isOptOut(opts.sandbox) ? opts : { ...opts, sandbox: { off: consent } };
}

/** Whether the `sandbox` option opts out (`{ off }`, or the deprecated `false`). */
export function isOptOut(option: RunScriptOptions["sandbox"]): boolean {
  return option === false || typeof option === "object";
}

/**
 * What a run says on stderr about its sandbox, before it starts: the
 * deprecation line for `sandbox: false`. A run never goes unconfined for want
 * of a sandbox (it refuses), so there is no "ran without one" notice.
 */
export function announceLines(plan: ScriptSandboxPlan): readonly string[] {
  return plan.deprecatedFalse ? [SANDBOX_FALSE_DEPRECATION] : [];
}
