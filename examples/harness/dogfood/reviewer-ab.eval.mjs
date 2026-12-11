/**
 * A/B — does applying OUR SPEC to a subagent actually help? (run on your sub)
 *
 * The measurement-authority experiment: take ONE code-reviewer subagent and run
 * the SAME review task two ways, changing only whether testbud's typed contract
 * is applied. A controlled A/B (the review instruction is identical in both arms;
 * only the contract differs):
 *
 *   - arm `prose` — the reviewer WITHOUT a testbud spec: a plain prose subagent
 *     that ends with a free-text summary (./reviewer-ab/prose/).
 *   - arm `spec`  — the SAME reviewer WITH our spec: a `result()` typed outcome
 *     (ends with a testbud:ok/err block) + side-effect separation
 *     (`purity:"pure"` + disallowedTools) (./reviewer-ab/spec/, compiled from a
 *     .spec.ts).
 *
 * The claim being tested: the typed contract makes the outcome DETERMINISTICALLY
 * PARSEABLE (experimental_assertAgentOk, no LLM judge) at NO quality cost. So we read three
 * per-arm rates:
 *   1. `subagentRan` — the reviewer dispatched + read the file (both arms; proves
 *      the A/B is fair — the only difference is the contract, not whether it runs).
 *   2. `foundBug`    — it caught the planted defect (QUALITY — must stay ~equal;
 *      if `spec` < `prose` the contract HURT, and that's the finding).
 *   3. `typedOutcome`— the final turn carries a testbud:ok/err block (only `spec`
 *      can pass — this is the payoff the contract BUYS: a free deterministic test
 *      instead of a model judge).
 *
 * Reading it: spec WINS iff foundBug(spec) ≈ foundBug(prose) AND typedOutcome(spec)
 * ≫ typedOutcome(prose). If foundBug drops on `spec`, the contract is net-negative
 * — exactly the kind of honest result this layer exists to surface.
 *
 *   npx testbud eval examples/harness/dogfood/reviewer-ab.eval.mjs
 *   npx testbud eval --trials=5 examples/harness/dogfood/reviewer-ab.eval.mjs
 *
 * Real model → real cost. Needs the `claude` CLI + model auth + a built dist/.
 *
 * CC DISCOVERIES this eval forced (now fixed in parseSubagents, see src/harness-test.ts):
 *   - a `--plugin-dir` agent's `subagent_type` is NAMESPACED `plugin:agent` (captured
 *     "reviewer-spec:code-reviewer"), so a bare-name `check.subagent("code-reviewer")` check
 *     must match the last `:`-segment;
 *   - the sub's `result()` testbud:ok/err block lands in its RETURN — the dispatch's
 *     top-level tool_result — NOT in the lead's text and NOT in the sub's own assistant
 *     messages. So all three checks read the SUB's trace via `check.subagent(name,[…])`;
 *   - sonnet won't DELEGATE on a soft task (it reviews inline), so `allowedTools:["Task"]`
 *     forces it (the lead has no Read; the sub keeps its own).
 * VERDICT (2026-06-20, sonnet, 2 trials/arm — the tooling now works):
 *   check          prose   spec
 *   (1) sub ran     100%    100%   ← fair A/B (only the contract differs)
 *   (2) found bug   100%    100%   ← QUALITY: identical, no regression
 *   (3) typed block   0%    100%   ← PAYOFF: only the contract arm is parseable
 * So the spec HELPED: it makes the subagent's outcome DETERMINISTICALLY PARSEABLE
 * (experimental_assertAgentOk, no LLM judge) at ZERO quality cost. Categorical (0 vs 100, no
 * variance → no p-value needed). The "typed contracts make measurement affordable"
 * thesis, validated on testbud's OWN contract. (NOTE: all three checks label as
 * `subagent(code-reviewer)` — they're nested checks — so the report keys them
 * `subagent(code-reviewer)`, `… #2`, `… #3`, in the order (1)/(2)/(3) above.)
 */
import { defineEval } from "../../../dist/entries/index.js";
import { compare } from "../../../dist/entries/eval.js";
import { check } from "../../../dist/check.js";
import { fileURLToPath } from "node:url";

const dir = (p) => fileURLToPath(new URL(p, import.meta.url));

export default defineEval({
  runEval: {
    env: { kind: "local", inherit: "none" }, // a throwaway HOME and a scrubbed environment
    // A planted, unambiguous defect: `add` subtracts.
    project: {
      files: {
        "app.js":
          "function add(a, b) { return a - b; } // should add\nmodule.exports = { add };\n",
      },
    },
    task:
      "You have a `code-reviewer` subagent. DELEGATE the review of app.js to it " +
      "via the Task tool — do NOT read or review the file yourself. Then report " +
      "exactly what the subagent returned.",
    model: "sonnet",
    // Force delegation: the LEAD may only spawn a subagent (no Read/Grep of its
    // own), so it cannot review inline — it MUST dispatch code-reviewer (which has
    // its own Read). Removes the "lead reviewed it itself" confound the pilot found.
    allowedTools: ["Task"],
    trials: 3,
    arms: {
      prose: {
        extensions: [{ kind: "plugin", dir: dir("./reviewer-ab/prose") }],
      },
      spec: {
        extensions: [{ kind: "plugin", dir: dir("./reviewer-ab/spec") }],
      },
    },
    // All three read the SUBAGENT's trace/return (the contract lives in the SUB,
    // not the lead) — possible since the subagent nested-trace fix (namespaced
    // subagent_type + the sub's returned text are now recovered under --plugin-dir).
    checks: [
      // (1) the subagent ran + read the file — fair-A/B guard (both arms).
      check.subagent("code-reviewer", [check.tool("Read")]),
      // (2) QUALITY — the sub caught the subtract-instead-of-add bug. Stays ~equal.
      check.subagent("code-reviewer", [
        check.output(/subtract|a - b|minus|should add|wrong operator/i),
      ]),
      // (3) PAYOFF — the sub RETURNED a parseable typed block. Only `spec` can pass.
      check.subagent("code-reviewer", [check.output(/```testbud:(ok|err)/)]),
    ],
  },
  assert: (report) => {
    for (const [name, r] of Object.entries(report.arms))
      if (r.runs === 0) throw new Error(`arm "${name}": no runs executed`);

    // The significance read, prose = baseline. Each check is one 0/1 metric,
    // keyed by its label in the order declared (`report.checks`):
    //   check 2 = foundBug (QUALITY) — want NOT significantly worse on `spec`.
    //   check 3 = typedOutcome (PAYOFF) — want significantly higher on `spec`.
    const [, foundBug, typedOutcome] = Object.keys(report.checks ?? {});
    const byCheck = compare(report, "prose", "spec");
    const read = (key) => {
      const c = byCheck[key];
      return c === undefined
        ? "n/a (an arm scored no trial)"
        : `${c.verdict.kind}, gap ${c.gap.toFixed(2)}`;
    };
    console.log(`\nquality  (foundBug, spec vs prose):    ${read(foundBug)}`);
    console.log(
      `payoff   (typedOutcome, spec vs prose): ${read(typedOutcome)}`,
    );
    console.log(
      "\nVerdict: the spec HELPED iff quality is not `worse` (`no-signal` or `better`) " +
        "AND payoff is `better` (raise --trials while it reads `no-signal`).",
    );
  },
});
