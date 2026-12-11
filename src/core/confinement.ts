/**
 * What a run's sandbox was, how the run ended, and whether its result may be
 * read as the hook's own decision. Pure types and two pure functions; the
 * routing that picks a confinement is `src/core/sandbox-route.ts`.
 *
 * 🔴 A DENY INSIDE THE SANDBOX IS NOT YET A DECISION. A fail-closed guard that
 * cannot write its log, or cannot reach its policy server, denies everything
 * under confinement while it allows the same command without one. So a confined
 * deny counts only when the same hook, under the same confinement, lets a
 * harmless canary through (`src/core/canary.ts`). Exit codes and stderr text
 * are never read as that evidence.
 */
import type { NonEmpty } from "./harness-evidence.js";

import type { ConfineNetwork } from "./confine.js";

/**
 * The caller's `sandbox` option, one shape for every runner. `"auto"` (the
 * default) confines where it can and decides by provenance where it cannot;
 * `"strict"` refuses wherever it cannot confine. The two object members run
 * without the testbud sandbox, each with the caller's own statement:
 * `external` says what else isolates the run (a devcontainer, a throwaway
 * VM, a CI runner), `dangerouslyUnsandboxed` says why it may run on this
 * machine as it is. Each member rules out the other's key, so writing both
 * does not compile.
 *
 * @public
 */
export type SandboxOption =
  | "auto"
  | "strict"
  | { readonly external: string; readonly dangerouslyUnsandboxed?: never }
  | { readonly dangerouslyUnsandboxed: string; readonly external?: never };

/**
 * A program the Linux sandbox needs on PATH: bubblewrap and socat, the shell
 * it runs the command in, `which` (the sandbox looks every other one up with
 * it), and ripgrep (testbud's own pinned copy, else the PATH's).
 *
 * @public
 */
export type SandboxTool = "bwrap" | "socat" | "bash" | "which" | "ripgrep";

/**
 * One reason the sandbox cannot run on this machine.
 *
 * @public
 */
export type Missing =
  | { readonly kind: "unsupported-os"; readonly os: string }
  | {
      readonly kind: "packages";
      readonly names: NonEmpty<SandboxTool>;
    }
  | {
      readonly kind: "userns-sysctl";
      readonly knob:
        | "user.max_user_namespaces"
        | "kernel.unprivileged_userns_clone";
    }
  | { readonly kind: "userns-apparmor" }
  | { readonly kind: "container-forbids-userns" }
  /** In a container: the host's AppArmor refuses the nested namespace the sandbox's helper makes. */
  | { readonly kind: "host-apparmor-userns" }
  /** The backend's own stderr, shown verbatim and never parsed. */
  | { readonly kind: "probe-failed"; readonly detail: string };

/**
 * Whether the sandbox can run here, and if not, everything that is missing.
 *
 * @public
 */
export type SandboxAvailability =
  | { readonly kind: "usable" }
  | { readonly kind: "unusable"; readonly missing: NonEmpty<Missing> };

/**
 * Where a confined run may write. The sandbox process itself always starts in
 * a scratch directory, so its own protections never land in the user's tree.
 *
 * @public
 */
export type Writable =
  /** Only scratch; the command starts in `startDir`, which it may read but not write. */
  | { readonly kind: "scratch-only"; readonly startDir: string }
  /** The caller's `cwd` too, minus its existing dangerous paths (git hooks, shell rc files). */
  | { readonly kind: "caller-dir"; readonly dir: string }
  /** A fresh empty start dir, writable, deleted after the run. */
  | { readonly kind: "fresh" }
  /** Directories testbud made and deletes; no dangerous-path denies. */
  | { readonly kind: "throwaway"; readonly dirs: NonEmpty<string> };

/**
 * Why a run went without a sandbox.
 *
 * @public
 */
export type UnconfinedWhy =
  | { readonly kind: "opted-out"; readonly reason: string }
  /**
   * `sandbox: { external }`: something else isolates the run, as `reason`
   * says. `confirmed`: a container marker or a GitHub-hosted runner was found.
   */
  | {
      readonly kind: "external";
      readonly reason: string;
      readonly confirmed: boolean;
    }
  | { readonly kind: "unavailable"; readonly missing: NonEmpty<Missing> }
  /**
   * Evals only: the model backend's hosts could not be named, so no allowlist
   * fit. No longer produced (such a run is refused); a report recorded before
   * still reads back with it.
   */
  | { readonly kind: "model-hosts-unknown"; readonly why: string };

/**
 * The sandbox a run actually had.
 *
 * @public
 */
export type Confinement =
  | {
      readonly kind: "confined";
      /** `guarded`: your own code, your env. `isolated`: foreign code, a built env. */
      readonly profile: "guarded" | "isolated";
      readonly env: "inherited" | "built";
      readonly writable: Writable;
      readonly network: ConfineNetwork;
      /** macOS has no process namespace: a process that leaves its group can outlive the run. */
      readonly processes: "contained" | "may-outlive";
    }
  | { readonly kind: "unconfined"; readonly why: UnconfinedWhy };

/**
 * The fact a run result carries: how the run was confined, or why it was not.
 * A run-result type extends it, so a result type without `confinement` does
 * not compile. `C` widens it for a runner with a case `Confinement` has no
 * member for (the battery's in-process hook).
 *
 * @public
 */
export interface ConfinementFact<
  C extends { readonly kind: string } = Confinement,
> {
  /** How the run was confined, or why it was not. */
  readonly confinement: C;
}

/**
 * How the process ended. Set by testbud's own timer and the spawn result,
 * never inferred from the exit code: the sandbox exits 0 when it is stopped.
 *
 * @public
 */
export type Termination =
  | { readonly kind: "exited"; readonly code: number }
  | { readonly kind: "signalled"; readonly signal: string }
  | { readonly kind: "timed-out"; readonly afterMs: number };

/**
 * Whether a result may be read as the hook's own decision.
 *
 * @public
 */
export type Answer =
  | { readonly kind: "decided" }
  | { readonly kind: "timed-out"; readonly afterMs: number }
  | {
      readonly kind: "inconclusive";
      readonly why:
        | {
            readonly kind: "fails-under-confinement";
            readonly canary: {
              readonly exitCode: number;
              readonly firstStderrLine: string;
            };
          }
        | { readonly kind: "canary-timed-out"; readonly afterMs: number };
    };

/**
 * The one field to read off a hook result.
 *
 * @public
 */
export type HookVerdict = "blocked" | "allowed" | "timed-out" | "inconclusive";

/** What the canary run showed, or that none applies. */
export type CanaryOutcome =
  /** No canary for this run: unconfined, allowed, or an event that cannot block. */
  | { readonly kind: "none" }
  /**
   * The hook's declared condition does not select the canary, so the harness
   * would never spawn it there. Its body may deny everything by design (the
   * condition did the judging), so a deny of the canary would show nothing.
   */
  | { readonly kind: "not-selected" }
  | { readonly kind: "allowed" }
  | {
      readonly kind: "denied";
      readonly exitCode: number;
      readonly firstStderrLine: string;
    }
  | { readonly kind: "timed-out"; readonly afterMs: number };

/** The canary's part of the answer for a confined deny. */
function canaryAnswer(canary: CanaryOutcome): Answer {
  switch (canary.kind) {
    case "none":
    case "not-selected":
    case "allowed":
      return { kind: "decided" };
    case "denied":
      return {
        kind: "inconclusive",
        why: {
          kind: "fails-under-confinement",
          canary: {
            exitCode: canary.exitCode,
            firstStderrLine: canary.firstStderrLine,
          },
        },
      };
    case "timed-out":
      return {
        kind: "inconclusive",
        why: { kind: "canary-timed-out", afterMs: canary.afterMs },
      };
  }
}

/** One run's facts, as `answerOf` reads them. */
export interface RunFacts {
  readonly confinement: Confinement;
  readonly termination: Termination;
  /** Whether the hook's exit or output denied, read mechanically. */
  readonly mechanicalBlock: boolean;
  readonly canary: CanaryOutcome;
}

/**
 * Whether the run's result is the hook's decision. A timeout never is; an
 * unconfined run and a confined allow always are; a confined deny is only
 * when the canary got through.
 */
export function answerOf(run: RunFacts): Answer {
  if (run.termination.kind === "timed-out")
    return { kind: "timed-out", afterMs: run.termination.afterMs };
  if (run.confinement.kind === "unconfined" || !run.mechanicalBlock)
    return { kind: "decided" };
  return canaryAnswer(run.canary);
}

/** The verdict a result reports: its decision when decided, else why not. */
export function verdictOf(answer: Answer, blocked: boolean): HookVerdict {
  switch (answer.kind) {
    case "decided":
      return blocked ? "blocked" : "allowed";
    case "timed-out":
      return "timed-out";
    case "inconclusive":
      return "inconclusive";
  }
}
