/**
 * audit → the ONE read-vs-run decision. `audit` is a Lighthouse-style LOCAL
 * report: a deterministic READ by default — safe + identical on every OS, nothing
 * executes — NOT a CI step (CI uses `testbud lint`, the deterministic gate). The
 * executing checks (safety battery, live MCP resolution, skill-firing trigger-rate)
 * run ONLY when there's a human to consent: at a TTY `audit` ASKS on every run
 * (only a no is remembered, in `.testbudrc.json` `audit.measure`, because a
 * remembered yes would run the next audit with nobody asked); headless (an agent / `--json` /
 * `--no-interactive` / a pipe) it stays a read + a one-line nudge — never hangs,
 * never silently executes. There is deliberately NO execution flag: automation
 * tests the harness through the `testbud` testing API + skills (the layered tiers),
 * not through the report verb. The IO (prompt / run / remember) lives in the CLI;
 * this is the pure decision + helpers.
 */

// 🔴 `ModelEnv` / `hasModelAccess` / `isMeteredAccess` USED TO LIVE HERE, and
// their whole body was ONE harness's environment variables (`ANTHROPIC_API_KEY`,
// `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`) sitting in the module named for the
// harness-AGNOSTIC read-vs-run decision. They now live in
// `src/adapters/claude-code/model-access.ts` and are reached through
// `HarnessLiveDriver.access`, which every harness answers in its own terms.
//
// `local/no-harness-names` refuses `ANTHROPIC_` in any file outside the Claude
// Code adapter, so they cannot come back.

/** Why the executing checks were skipped (drives the "not run" nudge). */
export type ExecuteSkipReason =
  | "nothing" // no executable surface at all (no hooks / MCP / skills) — no nudge
  | "headless" // an agent / --json / non-interactive / a pipe — no human to consent
  | "remembered-no"; // a sticky .testbudrc choice said no

/**
 * What `audit` should do about the EXECUTING checks (battery + live MCP +
 * trigger-rate), as ONE bundle:
 * - `ask`  — interactive human + something to run + no remembered no: ask on
 *            this run. There is no `run`: a yes is never remembered.
 * - `skip` — stay a deterministic read; the `reason` drives a one-line nudge.
 */
export type ExecuteDecision =
  | { readonly kind: "ask" }
  | { readonly kind: "skip"; readonly reason: ExecuteSkipReason };

export interface ExecuteEnv {
  /** Is there ANY executable surface — runnable hooks, an own-repo MCP server, or
   *  a model-invocable skill? Nothing to run → never ask, never nudge. */
  readonly hasExecutable: boolean;
  /** Both stdin AND stdout are a terminal (a human who can answer + wait). */
  readonly isTTY: boolean;
  /** `--json` — machine output; stays a read even at a TTY (never prompt). */
  readonly json: boolean;
  /** `--no-interactive` / `--yes` — explicit agent/CI mode (never prompt). */
  readonly noInteractive: boolean;
  /** `.testbudrc.json` says `audit.measure: false`: the human declined before.
   *  A `true` there is not an input — see `staleMeasureWarning`. */
  readonly declined: boolean;
}

/**
 * Decide what `audit` does with the executing checks. Total + pure; the first
 * matching rule wins. There is NO execution flag — `audit` is a local report, so
 * the executing checks need a human to consent:
 *  1. nothing executable → skip "nothing" (a clean read; no nudge)
 *  2. headless (`--json` / `--no-interactive` / non-TTY — an agent, a pipe, CI) →
 *     skip "headless" (no one to ask; automation uses the `testbud` testing API)
 *  3. remembered no → skip "remembered-no"
 *  4. interactive human → ask (a no is remembered, a yes is not)
 */
export function decideExecute(o: ExecuteEnv): ExecuteDecision {
  if (!o.hasExecutable) return { kind: "skip", reason: "nothing" };
  if (o.json || o.noInteractive || !o.isTTY)
    return { kind: "skip", reason: "headless" };
  if (o.declined) return { kind: "skip", reason: "remembered-no" };
  return { kind: "ask" };
}

/**
 * The one-line warning for a config that still says `audit.measure: true`.
 * Older versions wrote it after a yes; it is read without error and ignored,
 * because a remembered yes would run the next audit with nobody asked.
 * Null when there is nothing to warn about.
 */
export function staleMeasureWarning(
  measure: boolean | undefined,
): string | null {
  return measure === true
    ? "⚠ .testbudrc.json `audit.measure: true` is ignored: audit asks at a terminal on every run (delete the key to silence this)."
    : null;
}

/**
 * The one-line "executing checks not run" nudge for a skipped read (the
 * no-silent-skips corollary). Returns null for `nothing` (nothing to run — not a
 * gap). There is no flag to point at — `audit` runs them only interactively, and
 * automation uses the `testbud` testing API.
 */
export function formatExecuteSkip(reason: ExecuteSkipReason): string | null {
  switch (reason) {
    case "nothing":
      return null;
    case "headless":
      return (
        "\nℹ Executing checks (safety battery · live MCP · skill firing) skipped — " +
        "`audit` runs them only interactively (a terminal). For automation, test the " +
        "harness with the `testbud` testing API."
      );
    case "remembered-no":
      return (
        "\nℹ Executing checks not run (you disabled them — edit .testbudrc.json " +
        "`audit.measure` to re-enable)."
      );
  }
}

/**
 * A starter `--prompts` file (the real `TriggerPromptSet` shape: bare skill name
 * → `{ prompts, irrelevant }`). One entry per triggerable skill, with TODO
 * placeholders the user replaces with real requests.
 */
export function scaffoldTriggerPrompts(skillNames: readonly string[]): string {
  const obj: Record<string, { prompts: string[]; irrelevant: string[] }> = {};
  for (const name of skillNames) {
    obj[name] = {
      prompts: [
        `TODO: a request that SHOULD trigger "${name}"`,
        `TODO: a differently-phrased request that should also trigger it`,
      ],
      irrelevant: [
        `TODO: an unrelated request that should NOT trigger "${name}"`,
      ],
    };
  }
  return JSON.stringify(obj, null, 2) + "\n";
}
