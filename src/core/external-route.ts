/**
 * The route of `sandbox: { external }`: the caller says something else
 * isolates the run (a container, a throwaway VM, a CI runner). Read from the
 * env's facts alone, never a probe, so a run on a machine with no sandbox
 * installed is routed the same as one with it.
 */
import type { Confinement } from "./confinement.js";
import type { EnvRouteFacts } from "./env-route-facts.js";
import { externalUnconfirmedRefusal } from "./sandbox-texts.js";

/** The route of a caller's opt-out: unconfined with its why, or refused. */
export type OptOutRoute =
  | {
      readonly kind: "run";
      readonly confinement: Extract<Confinement, { kind: "unconfined" }>;
    }
  | { readonly kind: "refuse"; readonly message: string };

/**
 * `sandbox: { external }`, routed on the env's facts alone (no probe): it
 * runs without srt, confirmed or not, except that `TESTBUD_EXPECT_SANDBOX=1`
 * needs a container marker or a GitHub-hosted runner to confirm it. The
 * battery has its own bypass and never reads `sandbox`.
 */
export function resolveExternal(reason: string, f: EnvRouteFacts): OptOutRoute {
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
