/**
 * The ONE answer to "does this `enforce()` reference fail?" (#780).
 *
 * `lint` (inline and frontmatter references), `compile` (a spec's `enforce()`)
 * and the adoptability preview each used to ask it themselves, and each failed
 * only on `disabled`, so a rule that exists but that no block of a config read
 * whole sets (ESLint runs it nowhere) passed. One pure function, so the three
 * cannot drift (the "One Detector No Drift" rule).
 *
 * Two halves of one contract: no evidence is never a pass, and a correct setup
 * is never red. So exactly two states fail besides a missing rule — `disabled`
 * and `unconfigured`, each read from a config vigiles saw — and every state
 * that means "could not see" (`no-config`, `unknown`) is `unchecked`: printed,
 * never a check mark, never a failure.
 */
import type { ConfigEnabledStatus } from "./linter-adapter.js";

/** What the linter check established, as `checkLinterRule` returns it. */
export interface GateInput {
  readonly exists: boolean;
  readonly enabled: ConfigEnabledStatus;
  readonly linter: string;
  readonly rule: string;
  readonly error?: string;
}

/** The verdict on one reference. `message` is one line, ready to print. */
export type EnforceGate =
  | { readonly kind: "pass" }
  | { readonly kind: "fail"; readonly message: string }
  | { readonly kind: "unchecked"; readonly message: string };

/** The reference a message is about, and where its config was looked up from. */
interface Subject {
  readonly ref: string;
  readonly linter: string;
  readonly basePath: string;
}

/** Why a rule that exists fails: set to off, or set by no block of a config read whole. */
function failMessage(
  { ref, linter, basePath }: Subject,
  state: "disabled" | "unconfigured",
): string {
  return state === "disabled"
    ? `Rule "${ref}" exists but is disabled in ${linter} config`
    : `Rule "${ref}" exists but is not enabled: no block of the ${linter} config found from ${basePath} sets it, so it runs nowhere`;
}

/** What vigiles could not see: no config from here, or a config it could not read. */
function uncheckedMessage(
  { ref, linter, basePath }: Subject,
  state: "no-config" | "unknown",
): string {
  return state === "no-config"
    ? `could not check whether "${ref}" is enabled: no ${linter} config found from ${basePath}`
    : `could not check whether "${ref}" is enabled in the ${linter} config`;
}

/** The verdict for a rule that exists, by its enabled state. */
function gateForState(
  subject: Subject,
  enabled: ConfigEnabledStatus,
): EnforceGate {
  switch (enabled) {
    case "enabled":
      return { kind: "pass" };
    case "disabled":
    case "unconfigured":
      return { kind: "fail", message: failMessage(subject, enabled) };
    case "no-config":
    case "unknown":
      return { kind: "unchecked", message: uncheckedMessage(subject, enabled) };
  }
}

/**
 * Decide one reference. `basePath` is the directory the config was looked up
 * from, named in the message so the user knows where vigiles looked.
 */
export function enforceGate(
  ref: string,
  result: GateInput,
  basePath: string,
): EnforceGate {
  if (!result.exists) {
    return {
      kind: "fail",
      message: result.error ?? `Rule "${ref}" not found in ${result.linter}`,
    };
  }
  return gateForState({ ref, linter: result.linter, basePath }, result.enabled);
}
