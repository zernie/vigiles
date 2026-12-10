/**
 * The Codex eval gate: refused by default because `codex exec` runs with
 * Codex's own sandbox off and outside srt; an explicit opt-out runs, except
 * under `TESTBUD_EXPECT_SANDBOX=1`.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { makeTmpDir, cleanupTmpDir } from "../../core/test-utils.js";

import { CODEX_EVAL_UNCONFINED_ENV, codexEvalGate } from "./eval-gate.io.js";

const reason = (g: ReturnType<typeof codexEvalGate>): string =>
  g.kind === "refuse" ? g.reason : "";

test("a Codex eval is refused by default, naming why and the opt-out", () => {
  const gate = codexEvalGate({});
  // Guards: no opt-out, no run.
  assert.equal(gate.kind, "refuse");
  // Guards: the one line names why (no sandbox) and both cures.
  assert.match(reason(gate), /sandbox off and outside srt/);
  assert.match(reason(gate), /run the eval on Claude Code/);
  assert.ok(reason(gate).includes(`${CODEX_EVAL_UNCONFINED_ENV}="<why>"`));
  // Guards: a blank reason is no opt-out.
  assert.equal(
    codexEvalGate({ [CODEX_EVAL_UNCONFINED_ENV]: "  " }).kind,
    "refuse",
  );
});

test("an explicit opt-out runs, and its line carries the reason", () => {
  // Guards: the opt-out still runs, and says so with the caller's reason.
  assert.deepEqual(codexEvalGate({ [CODEX_EVAL_UNCONFINED_ENV]: "a VM" }), {
    kind: "run",
    line: "testbud: sandbox: none (Codex eval, a VM)",
  });
});

test("TESTBUD_EXPECT_SANDBOX=1 refuses even with the opt-out", () => {
  const gate = codexEvalGate({
    [CODEX_EVAL_UNCONFINED_ENV]: "a VM",
    TESTBUD_EXPECT_SANDBOX: "1",
  });
  // Guards: the promise that nothing runs unconfined beats the opt-out.
  assert.equal(gate.kind, "refuse");
  assert.match(reason(gate), /TESTBUD_EXPECT_SANDBOX=1/);
});

const DIST = resolve(import.meta.dirname, "..", "..", "..", "dist");
const EVAL = join(DIST, "adapters", "codex", "eval.js");
const RUNNER = join(DIST, "core", "eval-load-phase.js");

/**
 * Call the real driver's runner inside a testbud runner, in a node child with
 * an EMPTY PATH: if the gate ever lets it through, there is no `codex` to find.
 */
function callRunner(optIn: string): string {
  const dir = makeTmpDir("codex-eval-gate");
  try {
    const file = join(dir, "call.mjs");
    writeFileSync(
      file,
      `import { paid_codexEvalDriver as d } from ${JSON.stringify(EVAL)};\n` +
        `import { withTestbudRunner } from ${JSON.stringify(RUNNER)};\n` +
        optIn +
        `let err = "";\n` +
        `await withTestbudRunner("eval-programmatic", async () => {\n` +
        `  try { await d.runner({ task: "t", cwd: ".", timeoutMs: 1000 }); }\n` +
        `  catch (e) { err = String(e); }\n` +
        `});\n` +
        `console.log(err === "" ? "RAN" : err);\n`,
    );
    const r = spawnSync(process.execPath, [file], {
      cwd: dir,
      encoding: "utf-8",
      timeout: 60000,
      env: { PATH: "" },
    });
    return `${r.stdout}\n${r.stderr}`;
  } finally {
    cleanupTmpDir(dir);
  }
}

test.skipIf(!existsSync(EVAL))(
  "the real Codex runner refuses by default and runs on the opt-out",
  () => {
    const refused = callRunner("");
    // Guards: the call site refuses before spawning, naming the opt-out.
    assert.match(refused, /sandbox off and outside srt/, refused);
    assert.ok(refused.includes(`${CODEX_EVAL_UNCONFINED_ENV}="<why>"`));
    const opted = callRunner(
      `process.env.${CODEX_EVAL_UNCONFINED_ENV} = "a VM";\n`,
    );
    // Guards: the explicit opt-out gets past the gate, and says so once.
    assert.match(opted, /RAN/, opted);
    assert.match(opted, /sandbox: none \(Codex eval, a VM\)/);
  },
);
