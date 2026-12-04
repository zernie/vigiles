/**
 * Why a CLI run ended, and the one function that turns it into the process's
 * exit code.
 *
 * A bare `2` used to mean three different things — `lint` found an error, the
 * CLI could not do what was asked, and a `hook-runtime` gate refused a tool call
 * (the harness reads exit 2 as "block this"). They share a number today; the
 * reason keeps them apart, so re-pointing one never silently moves another.
 *
 * By construction: a verb names a {@link RunEndReason}; only `stopRun`/`failRun`
 * in the CLI turn it into a code, through {@link exitCodeFor}, and ESLint refuses
 * `process.exit`/`process.exitCode` everywhere else (`no-restricted-properties`).
 * The table in docs/cli.md#exit-codes describes this mapping.
 *
 * Zero imports: pure data and one total function.
 */

/**
 * Every reason a run can end for. Call sites name one as `EXIT.cannotRun`, so the
 * spelling lives here once.
 */
export const EXIT = {
  /** Clean. */
  ok: "ok",
  /** It ran, and what you asked about is bad: a failing test script, a stale `--check`, a capability widened. */
  problemFound: "problem-found",
  /** `lint` found a finding at `error` severity. */
  lintError: "lint-error",
  /** It could not do what you asked: an unknown flag or verb, bad usage, nothing to audit. */
  cannotRun: "cannot-run",
  /** A `hook-runtime` gate refused the tool call; exit 2 is the harness's block signal. */
  hookDeny: "hook-deny",
} as const;

/** Why a run ended: clean, or one of the {@link ExitReason}s. */
export type RunEndReason = (typeof EXIT)[keyof typeof EXIT];

/** Why a run did not end clean. */
export type ExitReason = Exclude<RunEndReason, "ok">;

/** Every exit code the CLI can end with. */
export type ExitCode = 0 | 1 | 2;

/** The exit code for a reason — the ONE place it is computed. */
export function exitCodeFor(reason: RunEndReason): ExitCode {
  switch (reason) {
    case EXIT.ok:
      return 0;
    case EXIT.problemFound:
      return 1;
    case EXIT.lintError:
    case EXIT.cannotRun:
    case EXIT.hookDeny:
      return 2;
  }
}
