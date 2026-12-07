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
 * plugin run, `sandbox: "strict"` or `VIGILES_EXPECT_SANDBOX=1` refuses.
 *
 * Opting out of the sandbox for a run that loads an extension (someone else's
 * code) takes a reason, `sandbox: { off: "<why>" }`; a bare `sandbox: false`
 * there refuses. An inline world (your own code) may still say `false`.
 */
import type { Confiner } from "./core/confine.js";
import type { SandboxOption, UnconfinedWhy } from "./core/confinement.js";
import type { NonEmpty } from "./core/harness-evidence.js";
import type { HarnessRuntime } from "./core/runtime.js";
import { resolveRoute, type RouteFacts } from "./core/sandbox-route.js";
import {
  expectSandboxText,
  extensionOptOutRefusal,
  noConfinedRunLine,
  noConfinedRunRefusal,
  noConfinedRunWhy,
  noticeText,
} from "./core/sandbox-texts.js";

/** A confiner that can run here. */
export type UsableConfiner = Extract<Confiner, { kind: "usable" }>;

/** How one run executes, or why it may not. */
export type Execution =
  /** Unconfined; `line` is printed first when the caller did not opt out. */
  | { readonly kind: "direct"; readonly line?: string }
  | { readonly kind: "confined"; readonly confiner: UsableConfiner }
  | { readonly kind: "refuse"; readonly reason: string };

/** What the route of one run reads. */
export interface HarnessRun {
  /** A foreign plugin is loaded: it must be confined or refused. */
  readonly extension: boolean;
  /** `false` is the opt-out without a reason, allowed only with no extension. */
  readonly mode: SandboxOption | false;
  readonly runtime: HarnessRuntime;
  /** The run's own directory, the only one it may write. */
  readonly runDir: string;
}

/** The machine, probed only when the run is not an opt-out. */
export interface HarnessRouteHost {
  readonly confiner: () => Confiner;
  /** The machine's route facts; absent, they are read off the confiner. */
  readonly routeFacts?: () => RouteFacts;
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
  if (option === false || typeof option === "object")
    return optedOut(run, option);
  const confiner = host.confiner();
  const facts = factsOf(confiner, host.routeFacts?.());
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
      line: unconfinedLine(route.confinement.why, facts.release),
    };
  return confinedOn(run, confiner, facts);
}

/**
 * An opt-out's execution, decided before any probe: `{ off }` runs direct;
 * `false` runs direct for an inline world and refuses beside an extension.
 */
function optedOut(
  run: HarnessRun,
  mode: false | { readonly off: string },
): Execution {
  return mode === false && run.extension
    ? { kind: "refuse", reason: extensionOptOutRefusal() }
    : { kind: "direct" };
}

/** The network the route names: the mock's host is known only once it starts. */
const MOCK_ONLY = { kind: "allow", hosts: ["the mock model"] } as const;

/**
 * The confined execution, if the runtime declares it can run there. Without
 * that capability only an inline run with nothing promised goes direct: a
 * plugin, `sandbox: "strict"` and `VIGILES_EXPECT_SANDBOX=1` refuse, as they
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
  if (run.extension || run.mode === "strict")
    return { kind: "refuse", reason: noConfinedRunRefusal(name) };
  return facts.expectSandbox
    ? {
        kind: "refuse",
        reason: expectSandboxText("this harness test", noConfinedRunWhy(name)),
      }
    : { kind: "direct", line: noConfinedRunLine(name) };
}

/** The line for an inline run that had no sandbox here; none for an opt-out. */
function unconfinedLine(
  why: UnconfinedWhy,
  release: RouteFacts["release"],
): string | undefined {
  return why.kind === "unavailable"
    ? noticeText(
        "this harness test",
        { missing: why.missing, release },
        "sandbox: false",
      )
    : undefined;
}

/** The facts a run routes on when the machine has none to give: a fake's, or a third party's. */
const NO_FACTS: RouteFacts = {
  availability: { kind: "usable" },
  platform: "",
  release: { os: "other", name: "" },
  expectSandbox: false,
  githubHosted: false,
};

/**
 * The route facts, with the confiner deciding availability: a test's fake or
 * a third party's backend is what runs, so its word wins. The machine's own
 * facts add the OS (for the cure), `VIGILES_EXPECT_SANDBOX`, and the precise
 * missing pieces when both agree there is no sandbox.
 */
function factsOf(c: Confiner, machine: RouteFacts | undefined): RouteFacts {
  const base = machine ?? NO_FACTS;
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
