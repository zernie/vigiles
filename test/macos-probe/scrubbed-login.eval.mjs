// .mjs, not .ts: `testbud eval` on the macOS probe runner loads it with plain Node 22, and every
// eval in this repo imports the built `dist/` the same way.
/**
 * A scrubbed local run reaches the model (testbud#922). Run by the macOS probe workflow on
 * dispatch, never by push or PR CI: it is one paid trial on the cheapest model.
 *
 *   node dist/cli.js eval test/macos-probe/scrubbed-login.eval.mjs
 *
 * With a login route the scrubbed run keeps (`ANTHROPIC_API_KEY` here), the macOS preflight lets
 * it through and the one trial answers. Without one, the preflight stops the run before trial 1
 * with the `claude setup-token` cure, so the assert below is never reached.
 */
import { defineEval } from "../../dist/entries/index.js";

const WORD = "TESTBUD-PONG";

export default defineEval({
  runEval: {
    name: "macos-probe: a scrubbed local run logs in and reaches the model",
    env: { kind: "local", inherit: "none" },
    task: `Reply with exactly the word ${WORD} and nothing else. Do not use any tool.`,
    measure: (ctx) => ({
      // Guards: output tokens are billed only for a model reply; "Not logged in" ends with none.
      replied: ctx.usage.outputTokens > 0,
      // Guards: the reply carries the word, so the tokens came from this task's answer.
      answered: ctx.stdout.includes(WORD),
    }),
    trials: 1,
    model: "haiku",
  },
  assert: (report) => {
    const arm = report.arms.default;
    if (arm === undefined) throw new Error("no default arm in the report");
    for (const key of ["replied", "answered"]) {
      if (arm.metrics[key] !== 1)
        throw new Error(
          `${key} = ${String(arm.metrics[key])}: the model did not answer`,
        );
    }
    console.log(`✓ the model answered ${WORD} in a scrubbed run`);
  },
});
