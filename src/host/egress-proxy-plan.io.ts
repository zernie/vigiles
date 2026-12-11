/**
 * What the egress proxy process is told to do, read from its argv
 * (`egress-proxy-server.io.ts`): allow a list of hosts, or stand in for the
 * model host (`mock-model`), and the config each plan builds.
 *
 * A malformed plan, or a stand-in that could not be built (its certificate,
 * or the run's trust bundle), stops the proxy BEFORE it writes its port file:
 * one line in `<port-file>.failed` for the spawner, one on stderr, exit 2. The
 * spawner then refuses the run; nothing is let through unfiltered.
 */
/* v8 ignore start -- runs inside the proxy subprocess; exercised through
   `egress-proxy.io.ts` by its own tests, not the unit gate. */
import { writeFileSync } from "node:fs";
import { z } from "zod";
import type { EgressFailure } from "../core/confine.js";
import {
  MockModelPlan,
  standIn,
  type Impersonation,
} from "./egress-stand-in.io.js";

const AllowList = z.array(z.string().min(1));

/** The plan: an allow list as a JSON array, or `{"mockModel": {...}}`. */
const PlanSchema = z.union([
  AllowList.transform((allow) => ({ kind: "allow" as const, allow })),
  z
    .object({ mockModel: MockModelPlan })
    .strict()
    .transform((p) => ({ kind: "mock-model" as const, ...p.mockModel })),
]);
export type Plan = z.output<typeof PlanSchema>;

/** What a plan gives the proxy: the hosts it allows, and the host it answers as. */
export interface Planned {
  readonly allow: ReadonlySet<string>;
  /** Mock-model mode only; `allow` is empty then. */
  readonly impersonate?: Impersonation;
}

/** Where a refusal is written, and where a dead mock is recorded. */
export interface PlanSinks {
  readonly portPath: string;
  readonly failed: (
    at: Readonly<{ host: string; port: number }>,
    f: EgressFailure,
  ) => void;
}

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** Parse the plan, or exit 2 with one line: a caller waiting on the port file fails loudly. */
export function loadPlan(json: string): Readonly<Plan> {
  try {
    return PlanSchema.parse(JSON.parse(json));
  } catch (e) {
    process.stderr.write(
      `testbud egress proxy: the plan must be an allow list (a JSON array of "host" or "host:port" strings) or {"mockModel": {host, mockUrl, caBundle}} (${messageOf(e)})\n`,
    );
    return process.exit(2);
  }
}

/** Refuse to start: one line where the spawner looks, one on stderr, exit 2, no port file. */
function refuseStart(portPath: string, e: unknown): never {
  const line = `testbud egress proxy could not stand in for the model host: ${messageOf(e)}`;
  try {
    writeFileSync(`${portPath}.failed`, `${line}\n`);
  } catch {
    /* stderr below still says it */
  }
  process.stderr.write(`${line}\n`);
  return process.exit(2);
}

/** What `plan` gives the proxy; mock-model mode allows nothing else. */
export async function planned(
  plan: Readonly<Plan>,
  sinks: PlanSinks,
): Promise<Planned> {
  switch (plan.kind) {
    case "allow":
      return { allow: new Set(plan.allow) };
    case "mock-model":
      try {
        const failed = (detail: string): void => {
          sinks.failed(
            { host: plan.host, port: 443 },
            { hop: "target", detail },
          );
        };
        return { allow: new Set(), impersonate: await standIn(plan, failed) };
      } catch (e) {
        return refuseStart(sinks.portPath, e);
      }
  }
}
/* v8 ignore stop */
