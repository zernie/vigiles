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
import type { Confiner } from "./core/confine.js";
import {
  resolveRoute,
  type Route,
  type RouteFacts,
  type RouteSurface,
} from "./core/sandbox-route.js";
import { sandboxLines } from "./core/sandbox-texts.js";
import {
  AUTO_SANDBOX,
  parseScriptSandbox,
  type ParsedSandbox,
  type ScriptHost,
  type ScriptSandboxPlan,
  type UnconfinedConsent,
} from "./core/script-options.js";
import type { RunScriptOptions } from "./run-script.js";

export type { ScriptHost };

/** The options that decide a run's route, beside its parsed `sandbox`. */
export type RouteOptions = Pick<
  RunScriptOptions,
  "egress" | "trusted" | "recordEgress" | "cwd" | "writable"
>;

/**
 * The route a run with these options takes on this machine.
 *
 * Throws a `TypeError` for options that cannot mean anything (see
 * `src/core/script-options.ts`).
 */
export function planScriptRun(
  opts: RouteOptions,
  sandbox: ParsedSandbox,
  machine: { readonly facts: RouteFacts; readonly host: ScriptHost },
): { readonly route: Route; readonly plan: ScriptSandboxPlan } {
  const { facts, host } = machine;
  const plan = parseScriptSandbox(opts, sandbox, host);
  const surface: RouteSurface = {
    kind: "script",
    trusted: opts.trusted !== false,
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    network: plan.network,
    startDir: host.cwd,
  };
  return { route: resolveRoute(surface, sandbox, facts), plan };
}

/** The options that decide the guardrail battery's route. */
export interface BatteryRouteOptions {
  readonly cwd?: string;
  readonly trusted?: boolean;
}

/**
 * The route the guardrail battery takes over a hook given as a command
 * string: one guarded sandbox for the whole set (isolated for `trusted:
 * false`), the cross-repo set's repos as its throwaway dirs, and a refusal
 * where there is no sandbox. `sandbox` does not move it: `unconfinedBattery`
 * is its only bypass, and it arrives here as `ctx.bypass`, the consent the
 * public door minted from it, never as a key of the options.
 */
export function planBatteryRun(
  opts: BatteryRouteOptions,
  facts: RouteFacts,
  ctx: {
    readonly host: ScriptHost;
    readonly throwaway?: readonly [string, ...string[]];
    readonly bypass?: UnconfinedConsent;
  },
): Route {
  const surface: RouteSurface = {
    kind: "battery",
    startDir: opts.cwd ?? ctx.host.cwd,
    trusted: opts.trusted !== false,
    ...(ctx.throwaway === undefined ? {} : { throwaway: ctx.throwaway }),
    ...(ctx.bypass === undefined ? {} : { bypass: ctx.bypass }),
  };
  return resolveRoute(surface, AUTO_SANDBOX, facts);
}

/**
 * The facts a route reads without asking the machine: a usable sandbox, and
 * the env's own facts (read without the probe). For an opt-out, which reads
 * only the env facts (`{ external }` under `VIGILES_EXPECT_SANDBOX=1`), and
 * for a plan made before any run.
 */
export function unaskedFacts(host: ScriptHost): RouteFacts {
  return {
    availability: { kind: "usable" },
    platform: host.platform,
    release: { os: "other", name: host.platform },
    ...host.env,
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
 * What a run says on stderr about its sandbox, before it starts: for a run
 * without the sandbox on the caller's own opt-out, the sandbox line with the
 * caller's statement (and the unconfirmed line for an `external` nothing here
 * confirms). A run never goes unconfined for want of a sandbox (it refuses),
 * so there is no "ran without one" notice.
 */
export function announceLines(route: Route): readonly string[] {
  if (route.kind === "refuse" || route.confinement.kind === "confined")
    return [];
  return sandboxLines(route.confinement).map((l) =>
    l.startsWith("vigiles: ") ? l : `vigiles: ${l}`,
  );
}
