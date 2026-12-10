/**
 * The exit codes `src/eval-run.ts` answers with, and what its preflight
 * refuses before `skipIf`. The run itself is exercised through child
 * processes in `entries/eval.test.ts` and `eval-entry.test.ts`.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { EXIT, exitCodeFor } from "./core/exit-code.js";

import {
  UNANSWERED_STUB_EXIT_CODE,
  UNANSWERED_STUB_VERB_EXIT,
} from "./eval-entry.js";
import { EVAL_DEFINITION } from "./eval-define.js";
import { diskView } from "./host/disk-view.io.js";
import {
  exitCodeOf,
  publicExitCodeOf,
  runDefinition,
  type EvalOutcome,
} from "./eval-run.js";

const failedWith = (code: number): EvalOutcome => ({
  kind: "failed",
  code,
  message: "m",
  report: undefined,
});

test("publicExitCodeOf gives the code `testbud eval` exits with, not the child's sentinel", () => {
  // Guards: Codex finding on #587 — `paid_runEval` exited 78 on an unanswered
  // stub where `testbud eval` exits 2 for the same eval.
  assert.equal(
    exitCodeOf(failedWith(UNANSWERED_STUB_EXIT_CODE)),
    UNANSWERED_STUB_EXIT_CODE,
  );
  assert.equal(
    publicExitCodeOf(failedWith(UNANSWERED_STUB_EXIT_CODE)),
    UNANSWERED_STUB_VERB_EXIT,
  );
  // Guards: `testbud eval` stops with EXIT.cannotRun and prints this constant as its code.
  assert.equal(UNANSWERED_STUB_VERB_EXIT, exitCodeFor(EXIT.cannotRun));
  // The quiet half: every other code passes through unchanged.
  assert.equal(publicExitCodeOf(failedWith(1)), 1);
  assert.equal(publicExitCodeOf({ kind: "refused", message: "m" }), 1);
  assert.equal(publicExitCodeOf({ kind: "skipped", reason: "r" }), 77);
});

test("a malformed case list is refused before skipIf runs", async () => {
  const skips: string[] = [];
  const definition = {
    [EVAL_DEFINITION]: true,
    runEval: {
      env: { kind: "local", inherit: "all", reason: "unit test" },
      experimental_regressionCases: [{ id: "no-repo" }],
    },
    skipIf: () => {
      skips.push("asked");
      return "no agent binary here";
    },
  };
  const outcome = await runDefinition(definition, {
    label: "cases.eval.mjs",
    trials: undefined,
    host: undefined,
    viewOf: diskView,
  });
  // Guards: a file that skips on this machine still shows its broken case list.
  assert.equal(outcome.kind, "refused");
  assert.deepEqual(skips, []);
});

test("a description with no `assert` ends `measured`, not `passed`, exit 0", async () => {
  const fired = {
    turns: 1,
    output: "",
    replies: { observable: true, items: [] },
    toolCalls: [],
    hooks: { observable: true, declared: [], fired: [] },
    subagents: [],
    usage: {
      costUsd: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
    },
  } as const;
  const definition = (assert?: () => void) => ({
    [EVAL_DEFINITION]: true,
    measureTriggerRate: {
      pluginDir: "/p",
      stubSkillBodies: false,
      prompts: ["x one"],
      minPrompts: 1,
      minDistance: 0,
      fired: () => false,
      trials: 1,
      spacingSec: 0,
      sandbox: { dangerouslyUnsandboxed: "unit test: a fake runner" },
    },
    evalDriver: {
      runner: () => Promise.resolve({ code: 0, stdout: "" }),
      parse: () => fired,
    },
    ...(assert === undefined ? {} : { assert }),
  });
  const run = (def: object) =>
    runDefinition(def, {
      label: "t.eval.mjs",
      trials: undefined,
      host: undefined,
      viewOf: diskView,
    });
  // Guards: #422 — an eval that cannot fail is not reported as one that passed.
  const ungated = await run(definition());
  assert.equal(ungated.kind, "measured");
  assert.equal(exitCodeOf(ungated), 0);
  // The quiet half: with an `assert` that holds, it passed.
  assert.equal((await run(definition(() => undefined))).kind, "passed");
});
