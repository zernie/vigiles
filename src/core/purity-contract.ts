/**
 * The purity contract a skill or agent spec meets at compile time, beyond the
 * per-tool floor (`purityViolations`): every unit vigiles compiles to a file
 * ends up finding-free under `lint` and `audit`, carries its author's stamped
 * `dangerously-unrestricted` opt-out, or is refused here.
 *
 * - **required** — a unit compiled to a file must declare `purity`. The refusal
 *   prints the line that keeps today's behaviour and, as a suggestion only, the
 *   narrowest level its declared tools would compile at.
 * - **trifecta** — a declared `pure`/`bounded` level that still leaves all three
 *   trifecta legs standing is refused: an inline skill whose `disallowedTools`
 *   closes no leg (it runs with the session's tools), and a `bounded` agent
 *   whose own tools name all three.
 *
 * The trifecta half reads the SAME detectors the scan runs, handed in by the
 * composition root ({@link TrifectaDetectors}), the way the stamp check is
 * injected into the scan: compile then refuses exactly what lint would report,
 * on each harness's dialect, and no second detector exists to drift.
 */
import type { HarnessDialect } from "./dialect.js";
import type { AuthoredPurity } from "./spec.js";
import { purityViolations } from "./effects.js";

/** What the purity contract reads off a skill or agent spec. */
export type PurityUnit =
  | {
      readonly kind: "skill";
      readonly tools?: readonly string[];
      readonly disallowedTools?: readonly string[];
      /**
       * Whether the model can run it inline with the session's tools. `forked`:
       * it runs in a subagent's own pool. `user-invoked`: only a person starts
       * it, so no attacker content selects it. The scan reports no trifecta
       * for either, and compile refuses only what the scan would report.
       */
      readonly runs: "inline" | "forked" | "user-invoked";
    }
  | {
      readonly kind: "agent";
      readonly tools?: readonly string[];
      readonly disallowedTools?: readonly string[];
    };

/** What the contract reads off a detector's finding. */
export interface TrifectaVerdict {
  readonly severity: string;
  /** What is wrong, as a person reads it. */
  readonly problem: string;
  /** The one edit that closes it. */
  readonly edit: string;
}

/**
 * The scan's trifecta detectors, injected by the composition root. `skill`
 * reads a skill's fence against the session's tools; `unit` reads a unit's own
 * tool list. Each returns null when a whole leg is closed.
 */
export interface TrifectaDetectors {
  readonly skill: (
    disallowed: readonly string[] | null,
    dialect: HarnessDialect,
    ctx: { readonly preApproved?: readonly string[] | null },
  ) => TrifectaVerdict | null;
  readonly unit: (
    tools: readonly string[],
    dialect: HarnessDialect,
    ctx: { readonly disallowed?: readonly string[] },
  ) => TrifectaVerdict | null;
}

/** What the contract needs besides the unit. */
export interface PurityContext {
  readonly dialect: HarnessDialect;
  /** Absent, no trifecta is read: only the purity requirement applies. */
  readonly detectors?: TrifectaDetectors;
}

/** The levels a suggestion may name, narrowest first. */
const NARROW_LEVELS = ["pure", "bounded"] as const;

/** The line that declares the opt-out, exactly as the author writes it. */
export const UNRESTRICTED_PURITY_LINE = 'purity: "dangerously-unrestricted",';

/** The trifecta a skill holds with its own fence, when it runs inline. */
function skillTrifecta(
  unit: Extract<PurityUnit, { kind: "skill" }>,
  dialect: HarnessDialect,
  detectors: TrifectaDetectors,
): string | null {
  if (unit.runs !== "inline") return null;
  const found = detectors.skill(unit.disallowedTools ?? null, dialect, {
    preApproved: unit.tools,
  });
  return found
    ? `an inline skill runs with the session's tools, and ${found.problem}. ` +
        `Run it in a fork (context: "fork"), ${found.edit}, or declare ` +
        UNRESTRICTED_PURITY_LINE
    : null;
}

/** The trifecta a `bounded` agent's own tools name. */
function agentTrifecta(
  unit: Extract<PurityUnit, { kind: "agent" }>,
  dialect: HarnessDialect,
  detectors: TrifectaDetectors,
): string | null {
  if (unit.tools === undefined) return null;
  const found = detectors.unit(unit.tools, dialect, {
    disallowed: unit.disallowedTools,
  });
  return found?.severity === "hard"
    ? `its tools hold all three trifecta legs (${found.problem}). ` +
        `Drop a leg (${found.edit}) or declare ${UNRESTRICTED_PURITY_LINE}`
    : null;
}

/**
 * Why a declared level is refused for the trifecta it leaves standing, or
 * null. `pure` cannot hold a full trifecta on an agent (its floor admits no
 * network tool), so only `bounded` is read there.
 */
export function purityTrifectaRefusal(
  unit: PurityUnit,
  purity: AuthoredPurity,
  { dialect, detectors }: PurityContext,
): string | null {
  if (purity === "dangerously-unrestricted" || detectors === undefined) {
    return null;
  }
  switch (unit.kind) {
    case "skill":
      return skillTrifecta(unit, dialect, detectors);
    case "agent":
      return purity === "bounded"
        ? agentTrifecta(unit, dialect, detectors)
        : null;
  }
}

/** The narrowest level this unit would compile at, or null when none would. */
export function narrowestPurity(
  unit: PurityUnit,
  context: PurityContext,
): (typeof NARROW_LEVELS)[number] | null {
  return (
    NARROW_LEVELS.find(
      (level) =>
        purityViolations(unit.tools ?? ["*"], context.dialect, level).length ===
          0 && purityTrifectaRefusal(unit, level, context) === null,
    ) ?? null
  );
}

/** The refusal for a unit compiled to a file without `purity`. */
export function purityRequiredMessage(
  unit: PurityUnit,
  context: PurityContext,
): string {
  const narrow = narrowestPurity(unit, context);
  const suggestion =
    narrow === null
      ? ""
      : `\nIts declared tools also fit a narrower level:\n  purity: "${narrow}",`;
  return (
    `A ${unit.kind} compiled to a file must declare \`purity\`. To keep how it ` +
    `runs today, add to the spec:\n  ${UNRESTRICTED_PURITY_LINE}${suggestion}`
  );
}
