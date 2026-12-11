/**
 * The purity contract a skill or agent spec meets at compile time, beyond the
 * per-tool floor (`purityViolations`): every unit testbud compiles to a file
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
      /** Which tool pool it runs with, read the way the scan reads it. */
      readonly runs: SkillRuns;
    }
  | {
      readonly kind: "agent";
      readonly tools?: readonly string[];
      readonly disallowedTools?: readonly string[];
    };

/**
 * Which tool pool a skill runs with, as the scan grades it:
 * - `inline`: the session's tools, bounded only by its own `disallowedTools`.
 *   A fork that names no agent is inline too: it starts the default agent,
 *   which holds the session's tools, and the scan grades it as unforked.
 * - `fenced`: the companion agent compile writes beside it; that agent's own
 *   purity is checked when it compiles, so the skill adds nothing here.
 * - `user-invoked`: only a person starts it, so no attacker content selects
 *   it; the scan reports no trifecta for it.
 * - `fork-unread`: a fork into an agent compile does not write. The scan reads
 *   that agent from disk, and reports an ineffective fence when it is built-in,
 *   missing or ambiguous, so compile cannot prove a level for it.
 */
export type SkillRuns =
  | { readonly kind: "inline" }
  | { readonly kind: "fenced" }
  | { readonly kind: "user-invoked" }
  | { readonly kind: "fork-unread"; readonly agent: string };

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
 * tool list; each returns null when a whole leg is closed. `gradesSkillPools`
 * is the dialect fact both skill gradings start from.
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
  /** Whether the scan grades a skill's tool pool on this dialect at all. */
  readonly gradesSkillPools: (dialect: HarnessDialect) => boolean;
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

/**
 * The cure both skill refusals name: a fence compile writes. A bare
 * `context: "fork"` is no cure, since a fork naming no agent keeps the
 * session's tools.
 */
const FENCE_CURE =
  "Fence it with `harnesses`, so compile writes the agent its fork runs as";

/** The trifecta a skill's tool pool holds, read the way the scan reads it. */
function skillTrifecta(
  unit: Extract<PurityUnit, { kind: "skill" }>,
  dialect: HarnessDialect,
  detectors: TrifectaDetectors,
): string | null {
  switch (unit.runs.kind) {
    case "fenced":
    case "user-invoked":
      return null;
    case "fork-unread":
      // A harness with no skill fence grades no skill's pool, forked or not.
      if (!detectors.gradesSkillPools(dialect)) return null;
      return (
        `it forks into agent "${unit.runs.agent}", which compile does not write, ` +
        `so its tools are unbounded here. ${FENCE_CURE}, or declare ` +
        UNRESTRICTED_PURITY_LINE
      );
    case "inline":
      return inlineSkillTrifecta(unit, dialect, detectors);
  }
}

/** The trifecta an inline skill holds with the session's tools. */
function inlineSkillTrifecta(
  unit: Extract<PurityUnit, { kind: "skill" }>,
  dialect: HarnessDialect,
  detectors: TrifectaDetectors,
): string | null {
  const found = detectors.skill(unit.disallowedTools ?? null, dialect, {
    preApproved: unit.tools,
  });
  return found
    ? "it runs with the session's tools (inline, or forked with no `agent`), " +
        `and ${found.problem}. ` +
        `${FENCE_CURE}, ${found.edit}, or declare ` +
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

/**
 * The refusal for a unit compiled to a file without `purity` (#1161).
 *
 * 🔴 THE ATTESTATION IS NOT THE EASY FIX. The narrowest level that compiles, or
 * a way to keep the file hand-written, comes first; `dangerously-unrestricted`
 * comes last, named as the owner's own attestation, so an agent reading this
 * asks instead of pasting the one line that always compiles.
 */
export function purityRequiredMessage(
  unit: PurityUnit,
  context: PurityContext,
): string {
  const narrow = narrowestPurity(unit, context);
  const first =
    narrow === null
      ? `No narrower level compiles with its tools: narrow its \`tools\`, or keep the ` +
        `${unit.kind} hand-written (delete this spec; \`lint\` still checks the file).`
      : `Its declared tools fit this level, the narrowest that compiles:\n` +
        `  purity: "${narrow}",`;
  return (
    `A ${unit.kind} compiled to a file must declare \`purity\`; testbud never ` +
    `chooses it for you.\n${first}\n` +
    `Keeping how it runs today is an attestation only the ${unit.kind}'s owner ` +
    `makes (an agent asks them first):\n  ${UNRESTRICTED_PURITY_LINE}`
  );
}
