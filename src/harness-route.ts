/**
 * Where a `runHarnessTest` run goes: confined, direct, or refused. The route
 * is the one router every run surface shares (`resolveRoute` over the harness
 * surface, `src/core/sandbox-route.ts`); this module adds the one fact only the
 * harness tier has, whether the adapter's runtime can run inside the confiner
 * at all (`HarnessRuntime.confinedRun`).
 *
 * Your own inline world is confined like a foreign plugin's: it gets the
 * isolated profile, a built env, and a network that reaches only the mock.
 * Where no sandbox works, an inline run goes unconfined with one line and a
 * plugin run refuses. A runtime that declares no confined run is never
 * launched in the sandbox: an inline run goes unconfined with one line, and a
 * plugin run, `sandbox: "strict"` or `TESTBUD_EXPECT_SANDBOX=1` refuses.
 *
 * Opting out of the sandbox takes the caller's own statement, for an inline
 * world and an extension alike: `sandbox: { dangerouslyUnsandboxed: "<why>" }`
 * runs direct and prints the reason, and `sandbox: { external: "<what
 * isolates it>" }` runs direct where `TESTBUD_EXPECT_SANDBOX=1` does not ask
 * for a marker the machine lacks.
 */
import type { Confiner } from "./core/confine.js";
import type { UnconfinedWhy } from "./core/confinement.js";
import type { EnvRouteFacts } from "./core/env-route-facts.js";
import type { NonEmpty } from "./core/harness-evidence.js";
import type { HarnessRuntime } from "./core/runtime.js";
import { resolveRoute, type RouteFacts } from "./core/sandbox-route.js";
import { resolveExternal, type OptOutRoute } from "./core/external-route.js";
import type { ParsedSandbox } from "./core/script-options.js";
import {
  evalSandboxLine,
  expectSandboxText,
  EXTERNAL_UNCONFIRMED_LINE,
  noConfinedRunLine,
  noConfinedRunRefusal,
  noConfinedRunWhy,
  noticeText,
} from "./core/sandbox-texts.js";

/** A confiner that can run here. */
export type UsableConfiner = Extract<Confiner, { kind: "usable" }>;

/** How one run executes, or why it may not. */
export type Execution =
  /** Unconfined; each of `lines` is printed first. */
  | { readonly kind: "direct"; readonly lines: readonly string[] }
  | { readonly kind: "confined"; readonly confiner: UsableConfiner }
  | { readonly kind: "refuse"; readonly reason: string };

/** What the route of one run reads. */
export interface HarnessRun {
  /** A foreign plugin is loaded: it must be confined or refused. */
  readonly extension: boolean;
  /** The `sandbox` option, parsed at the door. */
  readonly mode: ParsedSandbox;
  readonly runtime: HarnessRuntime;
  /** The run's own directory, the only one it may write. */
  readonly runDir: string;
}

/** The machine, probed only when the run is not an opt-out. */
export interface HarnessRouteHost {
  readonly confiner: () => Confiner;
  /** The machine's route facts; absent, they are read off the confiner. */
  readonly routeFacts?: () => RouteFacts;
  /** The env's own facts, read without the probe: what an opt-out routes on. */
  readonly envFacts: () => EnvRouteFacts;
}

/**
 * Route one run. An opt-out never probes the machine; anything else asks the
 * shared router, then the runtime's capability.
 */
export function harnessExecution(
  run: HarnessRun,
  host: HarnessRouteHost,
): Execution {
  const option = run.mode;
  if (option.kind === "external" || option.kind === "unsandboxed")
    return optedOut(option, host);
  const confiner = host.confiner();
  const facts = factsOf(confiner, host.routeFacts?.() ?? noFacts(host));
  const dirs: NonEmpty<string> = [run.runDir];
  const route = resolveRoute(
    { kind: "harness", extension: run.extension, network: MOCK_ONLY, dirs },
    option,
    facts,
  );
  if (route.kind === "refuse") return { kind: "refuse", reason: route.message };
  if (route.confinement.kind === "unconfined")
    return {
      kind: "direct",
      lines: unconfinedLines(route.confinement.why, facts.release),
    };
  return confinedOn(run, confiner, facts);
}

/**
 * An opt-out's execution, decided on the env's facts alone (no probe):
 * `dangerouslyUnsandboxed` runs direct; `external` runs direct unless
 * `TESTBUD_EXPECT_SANDBOX=1` finds nothing to confirm it. Either prints the
 * caller's statement.
 */
function optedOut(
  mode: Extract<ParsedSandbox, { kind: "external" | "unsandboxed" }>,
  host: HarnessRouteHost,
): Execution {
  const route: OptOutRoute =
    mode.kind === "external"
      ? resolveExternal(mode.consent, host.envFacts())
      : {
          kind: "run",
          confinement: {
            kind: "unconfined",
            why: { kind: "opted-out", reason: mode.consent },
          },
        };
  return route.kind === "refuse"
    ? { kind: "refuse", reason: route.message }
    : {
        kind: "direct",
        lines: unconfinedLines(route.confinement.why, NO_RELEASE),
      };
}

const NO_RELEASE: RouteFacts["release"] = { os: "other", name: "" };

/** The network the route names: the mock's host is known only once it starts. */
const MOCK_ONLY = { kind: "allow", hosts: ["the mock model"] } as const;

/**
 * The confined execution, if the runtime declares it can run there. Without
 * that capability only an inline run with nothing promised goes direct: a
 * plugin, `sandbox: "strict"` and `TESTBUD_EXPECT_SANDBOX=1` refuse, as they
 * do where the machine has no sandbox.
 */
function confinedOn(
  run: HarnessRun,
  confiner: Confiner,
  facts: RouteFacts,
): Execution {
  /* v8 ignore start -- the route said confined only on a usable sandbox */
  if (confiner.kind === "unusable")
    return { kind: "refuse", reason: confiner.reason };
  /* v8 ignore stop */
  if (run.runtime.confinedRun === true) return { kind: "confined", confiner };
  const name = run.runtime.name;
  if (run.extension || run.mode.kind === "strict")
    return { kind: "refuse", reason: noConfinedRunRefusal(name) };
  return facts.expectSandbox
    ? {
        kind: "refuse",
        reason: expectSandboxText("this harness test", noConfinedRunWhy(name)),
      }
    : { kind: "direct", lines: [noConfinedRunLine(name)] };
}

/** The lines an unconfined harness run prints first, by why it is unconfined. */
function unconfinedLines(
  why: UnconfinedWhy,
  release: RouteFacts["release"],
): readonly string[] {
  switch (why.kind) {
    case "unavailable":
      return [
        noticeText(
          "this harness test",
          { missing: why.missing, release },
          'sandbox: { dangerouslyUnsandboxed: "<why>" }',
        ),
      ];
    case "external":
      return why.confirmed
        ? [sandboxLine(why)]
        : [sandboxLine(why), EXTERNAL_UNCONFIRMED_LINE];
    case "opted-out":
    case "model-hosts-unknown":
      return [sandboxLine(why)];
  }
}

/** `testbud: sandbox: …` for an unconfined run. */
function sandboxLine(why: UnconfinedWhy): string {
  return `testbud: ${evalSandboxLine({ kind: "unconfined", why })}`;
}

/**
 * The facts a run routes on when the machine has none to give (a fake's, or
 * a third party's): the env's own facts, and the confiner decides
 * availability.
 */
function noFacts(host: HarnessRouteHost): RouteFacts {
  return {
    availability: { kind: "usable" },
    platform: "",
    release: NO_RELEASE,
    ...host.envFacts(),
  };
}

/**
 * The route facts, with the confiner deciding availability: a test's fake or
 * a third party's backend is what runs, so its word wins. The machine's own
 * facts add the OS (for the cure), `TESTBUD_EXPECT_SANDBOX`, and the precise
 * missing pieces when both agree there is no sandbox.
 */
function factsOf(c: Confiner, base: RouteFacts): RouteFacts {
  if (c.kind === "usable") return { ...base, availability: { kind: "usable" } };
  return base.availability.kind === "unusable"
    ? base
    : {
        ...base,
        availability: {
          kind: "unusable",
          missing: [{ kind: "probe-failed", detail: c.reason }],
        },
      };
}
