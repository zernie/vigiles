/**
 * The battery's replay: a confiner that answers each case's spawn from the
 * driver's records (`src/core/battery-batch.ts`), so `runHookWith` reads a
 * battery case exactly as it reads a `runHook` run. A request the batch did
 * not hold goes to the real sandbox, never to an unconfined spawn.
 */
import type { BatchCase, CaseRecord } from "./core/battery-batch.js";
import type { ConfineResult, Confiner } from "./core/confine.js";

/** The stdins of the cases whose hook killed the driver, by their records. */
export function killedStdins(
  own: readonly BatchCase[],
  records: readonly CaseRecord[],
): ReadonlySet<string> {
  return new Set(
    own.flatMap((b, i) =>
      records[i]?.kind === "killed-driver" ? [b.stdin] : [],
    ),
  );
}

/**
 * A confiner that answers each request from the batch, by its stdin. A
 * request the batch did not hold (a canary built differently) is run for
 * real, so a miss costs a launch and never a wrong answer.
 */
export function replayConfiner(
  batch: readonly BatchCase[],
  records: readonly CaseRecord[],
  real: () => Confiner,
): Confiner {
  const byStdin = new Map(
    batch.flatMap((b, i) => {
      const r = records[i];
      return r?.kind === "done" ? [[b.stdin, r] as const] : [];
    }),
  );
  return {
    kind: "usable",
    name: "battery replay",
    runSync: (req) => {
      const r = byStdin.get(req.stdin);
      if (r !== undefined) return replayed(r);
      const c = real();
      if (c.kind === "unusable") return { launched: false, stderr: c.reason };
      return c.runSync(req);
    },
    run: () => Promise.reject(new Error("the battery is synchronous")),
  };
}

/** A driver record as the confiner's result. */
function replayed(r: Extract<CaseRecord, { kind: "done" }>): ConfineResult {
  return {
    launched: true,
    status: r.status,
    signal: r.signal,
    stdout: r.stdout,
    stderr: r.stderr,
    filesWritten: [],
    createdDangerous: [],
    timedOut: r.timedOut,
    egress: [],
  };
}
