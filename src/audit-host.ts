/**
 * The audit's host line: can this machine run the repo's hook tests and evals
 * in the sandbox? Pure: the CLI reads the facts and, only on the audit's one
 * consent, runs the probe.
 *
 * Host state, not repo state, so it is printed after the rings and carried in
 * `meta.host.sandbox`, never scored. A plain audit executes nothing, so
 * without consent the line says what the READS decided (a missing package, a
 * user-namespace switch that is off, an OS with no backend) and calls the
 * rest `not-probed` rather than guessing.
 */
import { hasAtLeast } from "remeda";

import type { Missing, SandboxAvailability } from "./core/confinement.js";
import {
  cureFor,
  describeMissing,
  type OsRelease,
} from "./core/sandbox-cure.js";
import type {
  AuditHost,
  AuditHostSandbox,
  AuditReport,
} from "./audit-report.js";

/** What the repo ships that would run in the sandbox. */
export interface ConfinedSurfaces {
  readonly hooks: number;
  readonly skills: number;
  readonly agents: number;
}

/** Whether anything in the repo would run confined, so the host line matters. */
export function hasConfinedSurface(s: ConfinedSurfaces): boolean {
  return s.hooks + s.skills + s.agents > 0;
}

function unusable(
  missing: readonly [Missing, ...Missing[]],
  release: OsRelease,
): AuditHostSandbox {
  return {
    kind: "unusable",
    missing: missing.map((m) => ({ kind: m.kind, text: describeMissing(m) })),
    cure: missing.flatMap((m) => cureFor(m, release)),
  };
}

/**
 * The audit's sandbox answer: the reads' certain misses win; otherwise the
 * probe's answer when consent let it run; otherwise `not-probed`.
 */
export function auditHostSandbox(
  certain: readonly Missing[],
  probed: SandboxAvailability | undefined,
  release: OsRelease,
): AuditHost {
  if (hasAtLeast(certain, 1)) return { sandbox: unusable(certain, release) };
  if (probed === undefined) return { sandbox: { kind: "not-probed" } };
  return {
    sandbox:
      probed.kind === "usable"
        ? { kind: "usable" }
        : unusable(probed.missing, release),
  };
}

/** The one terminal line for the host's sandbox. */
export function formatHostSandboxLine(s: AuditHostSandbox): string {
  switch (s.kind) {
    case "usable":
      return "Sandbox (this machine, not scored): ✓ ready, hook tests and evals run confined";
    case "unusable":
      return (
        `Sandbox (this machine, not scored): ✗ ${s.missing.map((m) => m.text).join("; ")}. ` +
        `Fix: ${s.cure.join(" && ")}`
      );
    case "not-probed":
      return "Sandbox (this machine, not scored): not checked, it takes starting one; `npx testbud test` checks it before the tests";
  }
}

/**
 * The report with `meta.host` set. The host is known only after the audit's
 * consent (the probe executes), which comes after the report is built; the
 * score is already final then, so the host cannot move it.
 */
export function withAuditHost(
  report: AuditReport,
  host: AuditHost,
): AuditReport {
  return { ...report, meta: { ...report.meta, host } };
}
