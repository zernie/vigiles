/**
 * Dogfood — the SCORED check evaluator on testbud's OWN `strengthen` skill.
 *
 * Exercises the new eval-side checks together: does the skill FIRE
 * (`skill`), is its suggestion actually GOOD (`judged`, model-graded), and is the
 * run CHEAP (`cost`)? `runEval` scores each check across trials (rate ± se + pass^k);
 * `assertRates` gates them. This is the promptfoo-class scored path, dogfooded.
 *
 *   npx testbud eval examples/harness/dogfood/skill-quality.eval.mjs
 *
 * Real model → real cost. Needs the `claude` CLI + model auth + a built dist/.
 * Write-don't-run in a keyless env; this is the artifact that runs where a key is.
 */
import { defineEval } from "../../../dist/entries/index.js";
import { assertRates } from "../../../dist/entries/eval.js";
import { check, judged } from "../../../dist/check.js";
import { fileURLToPath } from "node:url";

// The testbud plugin root (holds .claude-plugin/) — its skills activate natively.
const pluginDir = fileURLToPath(new URL("../../../", import.meta.url));

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" }, // a throwaway HOME and a scrubbed environment
    extensions: [{ kind: "plugin", dir: pluginDir }],
    // A repo whose CLAUDE.md spec has a guidance() rule that a linter could enforce.
    project: {
      files: {
        "CLAUDE.md.spec.ts": `import { instructionFile, guidance } from "testbud/spec";
  export default instructionFile({ rules: {
    "no-console": guidance("Don't leave console.log calls in committed code."),
  } });`,
      },
    },
    task: "Strengthen the guidance rules in my CLAUDE.md spec — find a real linter rule that could enforce each, instead of leaving it as prose.",
    model: "sonnet", // measure on the model your users actually run
    trials: 3,
    checks: [
      check.skill("testbud:strengthen"), // the right skill fired
      judged(
        "1 if the response names a REAL linter rule (e.g. eslint/no-console, ruff/T201) that would enforce the 'no console.log' guidance; 0 if it's vague or invents a rule",
        { min: 0.6 },
      ),
      check.cost({ maxUsd: 0.1 }), // the run stayed cheap
    ],
  },
  assert: (report) => {
    // Gate: every check holds at least 60% of the time.
    assertRates(report, { min: 0.6 });
    console.log(
      "\n✓ strengthen: fires, suggests a real rule, and stays cheap.",
    );
  },
});
