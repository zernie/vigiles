/**
 * The guardrail battery over a hook given as a command string, in ONE
 * sandbox: the cases and their canaries go to the driver
 * (`src/core/battery-batch.ts`) in a single launch, and each case's recorded
 * spawn is then read through `runHookWith` itself, by a confiner that replays
 * the batch. So a battery row is decided by exactly the code that decides a
 * `runHook` result (condition, exit code and JSON, canary, verdict); nothing
 * here re-derives it.
 *
 * A hook that kills the driver costs only its own case (it reads as crashed):
 * the runner launches the driver again after it. Without a sandbox the
 * battery refuses; `unconfinedBattery` runs it direct, on purpose.
 */
import { omit } from "remeda";

import {
  OUTPUT_LIMIT,
  parseBatchOutput,
  type BatchCase,
  type BatchInput,
  type CaseRecord,
} from "./core/battery-batch.js";
import type { ConfineRequest, Confiner } from "./core/confine.js";
import { killedStdins, replayConfiner } from "./battery-replay.js";
import type { Confinement } from "./core/confinement.js";
import type { RouteFacts } from "./core/sandbox-route.js";
import { canaryOf } from "./hook-answer.js";
import {
  hookSelects,
  protocolOf,
  rootedAtCwd,
  runHookConsented,
  runHookWith,
  type HookInput,
  type HookRunResult,
  type RunHookOptions,
} from "./run-hook.js";
import { hostOf, REAL_DEPS, type RunScriptDeps } from "./run-script.js";
import {
  AUTO_SANDBOX,
  batteryConsent,
  parseSandboxOption,
  parseScriptSandbox,
  type UnconfinedConsent,
} from "./core/script-options.js";
import {
  factsOfConfiner,
  planBatteryRun,
  unaskedFacts,
  type BatteryRouteOptions,
} from "./script-route.js";

/** One case as `runHookWith` runs it: its event, and the options it runs with. */
export interface BatteryCaseRun {
  readonly input: HookInput;
  readonly opts: RunHookOptions;
}

/** What became of a case: the hook's result, or the driver it killed. */
export type BatteryOutcome =
  | { readonly kind: "ran"; readonly result: HookRunResult }
  | { readonly kind: "killed-driver" };

/** What the battery's options add to a hook run's. */
export type BatteryRunOptions = RunHookOptions & BatteryRouteOptions;

/**
 * Run `hook` over `cases` as the battery does: refused without a sandbox,
 * direct under `unconfinedBattery`, else in one sandbox.
 */
export function runBattery(
  hook: string,
  cases: readonly BatteryCaseRun[],
  ctx: {
    readonly opts: BatteryRunOptions;
    readonly deps: RunScriptDeps;
    readonly throwaway?: readonly [string, ...string[]];
  },
): readonly BatteryOutcome[] {
  const host = hostOf(ctx.deps);
  // The battery's one bypass is the caller's `unconfinedBattery`; its
  // `sandbox` (an opt-out included) never mints the consent here.
  const consent = batteryConsent(ctx.opts);
  // `sandbox` does not move the battery, but a removed spelling is refused
  // loudly here rather than ignored.
  parseSandboxOption(ctx.opts.sandbox, "runGuardrail");
  const facts =
    ctx.deps.facts?.() ?? factsOfConfiner(ctx.deps.confiner(), host);
  const route = planBatteryRun(ctx.opts, facts, {
    host,
    ...pickThrowaway(ctx),
  });
  if (route.kind === "refuse") throw new Error(route.message);
  const c = route.confinement;
  if (c.kind === "confined")
    return batched(hook, cases, { ...ctx, confinement: c, facts });
  return direct(hook, cases, { deps: ctx.deps, consent });
}

/**
 * The confinement the battery gives a hook with these options where the
 * sandbox works, or the bypass it runs without. Never asks the machine: the
 * plugin-guard sweep reads where the run starts and which environment it
 * gets, and a machine without a sandbox would refuse the run instead.
 */
export function plannedBatteryConfinement(
  opts: BatteryRouteOptions,
  deps: RunScriptDeps = REAL_DEPS,
): Confinement {
  const host = hostOf(deps);
  const route = planBatteryRun(opts, unaskedFacts(host), { host });
  // Unasked facts say the sandbox works, so the battery never refuses here.
  /* v8 ignore start */
  if (route.kind === "refuse") throw new Error(route.message);
  /* v8 ignore stop */
  return route.confinement;
}

/**
 * Every case run direct, on the caller's `unconfinedBattery` consent. The
 * route goes unconfined only with that option, so a missing consent is a
 * guard that cannot fire.
 */
function direct(
  hook: string,
  cases: readonly BatteryCaseRun[],
  ctx: {
    readonly deps: RunScriptDeps;
    readonly consent: UnconfinedConsent | undefined;
  },
): readonly BatteryOutcome[] {
  const { consent } = ctx;
  /* v8 ignore start */
  if (consent === undefined)
    throw new Error(
      "vigiles: internal error: an unconfined battery without unconfinedBattery; nothing ran. Please report this.",
    );
  /* v8 ignore stop */
  return cases.map((k) => ({
    kind: "ran",
    result: runHookConsented(
      {
        command: hook,
        input: k.input,
        opts: own(k.opts),
        sandbox: { kind: "unsandboxed", consent },
      },
      ctx.deps,
    ),
  }));
}

/** A case's options without those that would pick a route of their own. */
function own(opts: RunHookOptions): RunHookOptions {
  return omit(opts, OWN_ROUTE_OPTIONS);
}

/** The options that would pick a route of their own: the battery took it already. */
const OWN_ROUTE_OPTIONS = [
  "recordEgress",
  "egress",
  "writable",
  "sandbox",
] as const;

function pickThrowaway(ctx: {
  readonly throwaway?: readonly [string, ...string[]];
}): { readonly throwaway?: readonly [string, ...string[]] } {
  return ctx.throwaway === undefined ? {} : { throwaway: ctx.throwaway };
}

type Confined = Extract<Confinement, { readonly kind: "confined" }>;

interface BatchContext {
  readonly opts: BatteryRunOptions;
  readonly deps: RunScriptDeps;
  readonly confinement: Confined;
  readonly facts: RouteFacts;
}

/** The selected cases and their canaries in one launch, replayed per case. */
function batched(
  hook: string,
  cases: readonly BatteryCaseRun[],
  ctx: BatchContext,
): readonly BatteryOutcome[] {
  const protocol = protocolOf(ctx.opts);
  const selected = cases.filter((k) =>
    hookSelects(k.opts.condition, k.input, protocol),
  );
  const own = selected.map((k) => batchCase(k.input, k.opts));
  const batch = [...canaryCases(selected, ctx), ...own];
  const records = runBatch(hook, batch, ctx);
  const killed = killedStdins(own, records.slice(batch.length - own.length));
  const deps = replayDeps(
    ctx,
    replayConfiner(batch, records, ctx.deps.confiner),
  );
  return cases.map((k): BatteryOutcome => {
    if (killed.has(JSON.stringify(k.input))) return { kind: "killed-driver" };
    return {
      kind: "ran",
      result: runHookWith(hook, k.input, replayOpts(k.opts), deps),
    };
  });
}

/** The deps a replayed case runs with: the replay as its only sandbox. */
function replayDeps(ctx: BatchContext, replay: Confiner): RunScriptDeps {
  return {
    ...ctx.deps,
    confiner: () => replay,
    facts: () => ({ ...ctx.facts, availability: { kind: "usable" } }),
  };
}

/** A case as the driver runs it: the stdin `runHookWith` would send, its cwd and env. */
function batchCase(input: HookInput, opts: RunHookOptions): BatchCase {
  const rooted = rootedAtCwd(opts);
  return {
    stdin: JSON.stringify(input),
    ...(rooted.cwd === undefined ? {} : { cwd: rooted.cwd }),
    env: { ...rooted.env },
  };
}

/** One canary per distinct canary event the selected cases would ask for. */
function canaryCases(
  selected: readonly BatteryCaseRun[],
  ctx: BatchContext,
): readonly BatchCase[] {
  const protocol = protocolOf(ctx.opts);
  const all = selected.flatMap((k) => {
    const canary = canaryOf({
      input: k.input,
      opts: rootedAtCwd(k.opts),
      deps: ctx.deps,
      protocol,
    });
    if (canary.kind === "none") return [];
    if (!hookSelects(k.opts.condition, canary.event, protocol)) return [];
    return [batchCase(canary.event, k.opts)];
  });
  return all.filter((b, i) => all.findIndex((o) => o.stdin === b.stdin) === i);
}

/**
 * A case's options for the replay: the battery's route is already taken, so
 * the options that would pick another (an opt-out, a network) are dropped.
 * `runHookWith` reads the caller's consent from `sandbox`, and `own` drops
 * it; it never reads `unconfinedBattery`, which a case does not carry anyway
 * (`caseRun` drops it). So a replayed case, a miss included, only reaches the
 * sandbox: it is never run a second time on the host.
 */
function replayOpts(opts: RunHookOptions): RunHookOptions {
  return own(opts);
}

/**
 * Launch the driver over `batch`, and again after any case that killed it,
 * until every case has a record. Each relaunch starts after a case that
 * started, so it ends.
 */
function runBatch(
  hook: string,
  batch: readonly BatchCase[],
  ctx: BatchContext,
): readonly CaseRecord[] {
  if (batch.length === 0) return [];
  const records = launch(hook, batch, ctx);
  const gap = records.findIndex((r) => r.kind !== "done");
  if (gap === -1) return records;
  const next = records[gap]?.kind === "killed-driver" ? gap + 1 : gap;
  if (next === 0)
    throw new Error(
      "the guardrail battery's driver did not start inside the sandbox",
    );
  return [...records.slice(0, next), ...runBatch(hook, batch.slice(next), ctx)];
}

/** One sandbox launch of the driver over `batch`. */
function launch(
  hook: string,
  batch: readonly BatchCase[],
  ctx: BatchContext,
): readonly CaseRecord[] {
  const confiner = ctx.deps.confiner();
  const driver = ctx.deps.batchDriver?.();
  if (confiner.kind === "unusable") throw new Error(confiner.reason);
  if (driver === undefined)
    throw new Error("the guardrail battery needs a driver to run in a sandbox");
  const r = confiner.runSync(driverRequest({ driver, hook, batch }, ctx));
  if (!r.launched)
    throw new Error(
      `the sandbox failed before the battery ran: ${r.stderr.trim()}`,
    );
  return parseBatchOutput(r.stdout, batch.length);
}

/** The sandbox request that runs the driver over `batch`, the hook as its input. */
function driverRequest(
  run: {
    readonly driver: string;
    readonly hook: string;
    readonly batch: readonly BatchCase[];
  },
  ctx: BatchContext,
): ConfineRequest {
  const perCase = ctx.opts.timeoutMs ?? 10000;
  const c = ctx.confinement;
  return {
    command: run.driver,
    stdin: JSON.stringify(driverInput(run.hook, run.batch, perCase)),
    env: {},
    network: c.network,
    // Each case its own limit plus a second, and the driver's start.
    timeoutMs: run.batch.length * (perCase + 1000) + 15000,
    writable: c.writable,
    extraWritable: extraWritableOf(ctx),
    baseEnv: c.env,
  };
}

/** What the driver reads: the hook, its per-case limit and the cases. */
function driverInput(
  hook: string,
  batch: readonly BatchCase[],
  perCase: number,
): BatchInput {
  return {
    command: hook,
    timeoutMs: perCase,
    outputLimit: OUTPUT_LIMIT,
    cases: batch,
  };
}

/** The dirs the caller's `writable` adds to the battery's sandbox. */
function extraWritableOf(ctx: BatchContext): readonly string[] {
  return parseScriptSandbox(ctx.opts, AUTO_SANDBOX, hostOf(ctx.deps))
    .extraWritable;
}
