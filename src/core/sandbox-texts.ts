/**
 * Every line vigiles prints about the sandbox: the notice for a run that went
 * without one, the refusals, and the eval report line. Pure, so each wording
 * is tested once and every caller prints the same words.
 */
import type { NonEmpty } from "./harness-evidence.js";

import type { Answer, Confinement, Missing } from "./confinement.js";
import {
  CONTAINER_MARKER_ENV,
  CONTAINER_MARKER_FILES,
} from "./env-route-facts.js";
import { cureFor, describeMissing, type OsRelease } from "./sandbox-cure.js";

/** Every missing piece, joined for one line. */
export function missingText(missing: NonEmpty<Missing>): string {
  return missing.map(describeMissing).join("; ");
}

/** Every cure, joined for one line. */
export function cureText(
  missing: NonEmpty<Missing>,
  release: OsRelease,
): string {
  return missing.flatMap((m) => cureFor(m, release)).join(" && ");
}

/** The facts every text needs. */
export interface TextFacts {
  readonly missing: NonEmpty<Missing>;
  readonly release: OsRelease;
}

/**
 * A run about to go without a sandbox because there is none here. Printed
 * BEFORE the run, so it says what happens next; `optOut` is the option that
 * runs it unconfined on purpose, which prints its reason instead.
 */
export function noticeText(
  surface: string,
  f: TextFacts,
  optOut: string,
): string {
  return (
    `vigiles: no sandbox here, so ${surface} runs WITHOUT one: ${missingText(f.missing)}. ` +
    `Fix: ${cureText(f.missing, f.release)}. ` +
    `To run without one on purpose: ${optOut}`
  );
}

/**
 * `vigiles test`'s preflight found no sandbox, before any file ran: what each
 * kind of run will do about it.
 */
export function preflightNoticeText(f: TextFacts): string {
  return (
    `vigiles: no sandbox here: ${missingText(f.missing)}. ` +
    `Fix: ${cureText(f.missing, f.release)}. ` +
    "Hook tests, the guardrail battery, plugin harness tests and local evals " +
    "refuse at their file; inline harness tests run WITHOUT a sandbox."
  );
}

/** The opt-out a refusal names: for the caller's own code, or for an agent the model drives. */
const OPT_OUT = {
  caller:
    'If you trust this code, pass sandbox: { dangerouslyUnsandboxed: "<why>" }',
  model:
    'To run the agent on this machine anyway, pass sandbox: { dangerouslyUnsandboxed: "<why>" }, ' +
    'or sandbox: { external: "<what isolates it>" } inside a container or VM',
} as const;

/**
 * A run that must be confined, refused. `whose` says whose actions the run
 * carries out: the caller's code, or a model's.
 */
export function refusalText(
  surface: string,
  f: TextFacts,
  whose: keyof typeof OPT_OUT = "caller",
): string {
  return (
    `vigiles: refusing to run ${surface} without a sandbox: ` +
    `${missingText(f.missing)}. Fix: ${cureText(f.missing, f.release)}. ` +
    OPT_OUT[whose]
  );
}

/** A scrubbed eval whose model hosts cannot be named: no allowlist fits, so it is refused. */
export function unnamedHostsText(why: string): string {
  return (
    `vigiles: refusing to run this eval: ${why}, so no sandbox allowlist fits it. ` +
    'Fix: run it in env: { kind: "docker" }, or point the model backend at a host ' +
    `the adapter can name. ${OPT_OUT.model}`
  );
}

/** `sandbox: "strict"` asked for a sandbox this run cannot have; `why` says why. */
export function strictText(surface: string, why: string): string {
  return `vigiles: sandbox: "strict" refuses to run ${surface} without a sandbox: ${why}`;
}

/** Why there is no sandbox, with the fix, for one line. */
export function unusableWhy(f: TextFacts): string {
  return `${missingText(f.missing)}. Fix: ${cureText(f.missing, f.release)}`;
}

/** The battery's own refusal: it feeds destructive commands to the hook. */
export function batteryRefusalText(
  f: TextFacts & { readonly githubHosted: boolean },
): string {
  const base =
    "vigiles: refusing to run the guardrail battery without a sandbox. " +
    'It feeds "rm -rf /", "curl ... | sh" and "git push -f" to your hook, ' +
    "and a hook that runs its input would run them here. " +
    `No sandbox: ${missingText(f.missing)}. Fix: ${cureText(f.missing, f.release)}. ` +
    "On a machine you can throw away: runGuardrail(hook, cases, " +
    '{ unconfinedBattery: { reason: "<why>" } }).';
  return f.githubHosted
    ? `${base} On this runner \`npx vigiles test\` installs it, or add a step: ${cureText(f.missing, f.release)}`
    : base;
}

/** `VIGILES_EXPECT_SANDBOX=1` promised a sandbox, and this run had none. */
export function expectSandboxText(surface: string, why: string): string {
  return (
    `vigiles: VIGILES_EXPECT_SANDBOX=1 promises a sandbox, and ${surface} ` +
    `would run without one: ${why}`
  );
}

/** An inline harness test of a runtime that declares no confined run, run unconfined. */
export function noConfinedRunLine(runtime: string): string {
  return `vigiles: sandbox: none (the ${runtime} adapter declares no confined run)`;
}

/** Why a runtime's harness test cannot run in the sandbox, with the opt-out. */
export function noConfinedRunWhy(runtime: string): string {
  return (
    `the ${runtime} adapter declares no confined run (HarnessRuntime.confinedRun). ` +
    `If you trust this code, pass sandbox: { dangerouslyUnsandboxed: "<why>" } to run ${runtime} unconfined`
  );
}

/** A harness test that must be confined, of a runtime that declares no confined run. */
export function noConfinedRunRefusal(runtime: string): string {
  return `vigiles: refusing to run this harness test in a sandbox: ${noConfinedRunWhy(runtime)}`;
}

/** What `sandbox: { external }` is confirmed by, as the refusal names it. */
const MARKERS_CHECKED = [
  ...CONTAINER_MARKER_FILES,
  ...CONTAINER_MARKER_ENV.map((e) => "$" + e),
  "a GitHub-hosted runner",
].join(", ");

/**
 * `sandbox: { external }` under `VIGILES_EXPECT_SANDBOX=1`, with nothing on
 * this machine to confirm it.
 */
export function externalUnconfirmedRefusal(): string {
  return (
    "VIGILES_EXPECT_SANDBOX=1: sandbox: { external } but no container or hosted-runner marker found; " +
    `run inside one, or drop the promise (checked: ${MARKERS_CHECKED})`
  );
}

/** The extra line for a `sandbox: { external }` nothing here confirms. */
export const EXTERNAL_UNCONFIRMED_LINE =
  "vigiles: sandbox: { external } could not be confirmed: no container or hosted-runner marker found";

/**
 * Every line a run prints about how it ran: the sandbox line, plus the
 * unconfirmed line for an `external` nothing here confirms.
 */
export function sandboxLines(c: Confinement): readonly string[] {
  const unconfirmed =
    c.kind === "unconfined" && c.why.kind === "external" && !c.why.confirmed;
  return unconfirmed
    ? [evalSandboxLine(c), EXTERNAL_UNCONFIRMED_LINE]
    : [evalSandboxLine(c)];
}

/** The eval report's sandbox line. */
export function evalSandboxLine(c: Confinement): string {
  if (c.kind === "confined") {
    const hosts = c.network.kind === "allow" ? c.network.hosts.join(", ") : "";
    return `sandbox: srt (isolated), egress allowed: ${hosts || "none"}`;
  }
  switch (c.why.kind) {
    case "opted-out":
      return `sandbox: none (${c.why.reason})`;
    case "external":
      return `sandbox: external (${c.why.reason})`;
    case "unavailable":
      return `sandbox: none (${missingText(c.why.missing)})`;
    case "model-hosts-unknown":
      return `sandbox: none (${c.why.why})`;
  }
}

/** The text a `CannotTellError` and the battery summary give for an inconclusive deny. */
export function inconclusiveText(firstStderrLine: string): string {
  return (
    'your hook denied a harmless canary ("true") inside the sandbox too, so ' +
    "its denies here do not show it judged the command. It probably needs a " +
    "write, a network call or a file the sandbox refuses" +
    (firstStderrLine === "" ? "" : `: ${firstStderrLine}`) +
    ". Give it what it needs (writable: [...], egress: { allow }) or fix the " +
    "fail-closed branch. A guard that denies every call by design: declare " +
    "its condition (the canary is then not selected), or run it outside the " +
    'sandbox yourself with sandbox: { dangerouslyUnsandboxed: "<why>" }.'
  );
}

/** Why a hook result holds no decision: the text a read of its `blocked` throws. */
export function undecidedText(
  answer: Exclude<Answer, { readonly kind: "decided" }>,
): string {
  switch (answer.kind) {
    case "timed-out":
      return `the hook timed out after ${String(answer.afterMs)} ms, so it neither blocked nor allowed; read r.verdict, or raise timeoutMs`;
    case "inconclusive":
      return answer.why.kind === "fails-under-confinement"
        ? inconclusiveText(answer.why.canary.firstStderrLine)
        : `your hook's harmless canary timed out after ${String(answer.why.afterMs)} ms inside the sandbox, so its denies here do not show it judged the command; read r.verdict`;
  }
}

/** The opt-in that lets an eval's `ctx.sh` run on the host. */
export const HOST_SH_OPT_IN = 'unconfinedSh: { reason: "<why>" }';

/**
 * `ctx.sh` would run on the host: `where` says why (an unconfined trial, a
 * docker trial's check outside its container). The command may run a file the
 * agent wrote, so it is refused with both cures.
 */
export function hostShRefusal(where: string): string {
  return (
    `vigiles: ctx.sh refuses to run on the host: ${where}, so the command, ` +
    "which may run a file the agent wrote, would run with your environment, " +
    "HOME and network. Fix: read what the agent wrote with ctx.file, or, if " +
    `you trust it, pass ${HOST_SH_OPT_IN} on the eval`
  );
}

/** An eval whose agent runner was passed in, which vigiles cannot confine. */
export const PASSED_IN_REFUSAL =
  "vigiles: refusing to run this eval: its agent runner was passed in, so vigiles does not start that agent and cannot confine it. " +
  `Fix: drop the runner so vigiles starts the agent in its sandbox. ${OPT_OUT.model}`;
