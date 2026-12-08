/**
 * Whether a Codex eval may start on this machine. `codex exec` runs with
 * Codex's own sandbox bypassed (`--dangerously-bypass-approvals-and-sandbox`,
 * so a turn runs unattended), and vigiles has no srt profile for it yet: every
 * command the model chooses would run with the caller's rights. So an eval is
 * refused unless the caller names why it may run unconfined, and refused under
 * `VIGILES_EXPECT_SANDBOX=1` either way.
 *
 * The decision is pure ({@link codexEvalGate}); {@link refuseUnconfinedCodexEval}
 * reads this process's env and prints the one line an opted-out run gets.
 */

/** The variable whose value, the reason, lets a Codex eval run unconfined. */
export const CODEX_EVAL_UNCONFINED_ENV = "VIGILES_UNCONFINED_CODEX_EVAL";

/** A Codex eval may run (with the line it prints), or is refused (and why). */
export type CodexEvalGate =
  | { readonly kind: "run"; readonly line: string }
  | { readonly kind: "refuse"; readonly reason: string };

const REFUSED =
  "vigiles: refusing to run a Codex eval: `codex exec` runs with Codex's own " +
  "sandbox off and outside srt, so every command the model chooses runs with " +
  "your rights on this machine. Fix: run the eval on Claude Code, or, on a " +
  `machine you can throw away, set ${CODEX_EVAL_UNCONFINED_ENV}="<why>"`;

const PROMISED =
  "vigiles: VIGILES_EXPECT_SANDBOX=1 promises a sandbox, and this Codex eval " +
  `would run without one: ${CODEX_EVAL_UNCONFINED_ENV} runs it unconfined`;

/** The gate under `env`. Pure. */
export function codexEvalGate(
  env: Readonly<Record<string, string | undefined>>,
): CodexEvalGate {
  const why = (env[CODEX_EVAL_UNCONFINED_ENV] ?? "").trim();
  if (why === "") return { kind: "refuse", reason: REFUSED };
  if (env.VIGILES_EXPECT_SANDBOX === "1")
    return { kind: "refuse", reason: PROMISED };
  return { kind: "run", line: `vigiles: sandbox: none (Codex eval, ${why})` };
}

/** The lines this process already printed: one per reason, not one per trial. */
const printed = new Set<string>();

/** Throw the refusal, or print the opted-out run's line once and return. */
export function refuseUnconfinedCodexEval(): void {
  const gate = codexEvalGate(process.env);
  if (gate.kind === "refuse") throw new Error(gate.reason);
  if (printed.has(gate.line)) return;
  // eslint-disable-next-line functional/immutable-data -- the process-wide record of what was printed, private to this module.
  printed.add(gate.line);
  process.stderr.write(`${gate.line}\n`);
}
