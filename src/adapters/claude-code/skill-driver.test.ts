/**
 * Tests for the generator skill driver: branching, loops, gating, and
 * short-circuit — the control flow the declarative steps form can't express.
 * The model is a scripted mock; gates use `true`/`false` for determinism.
 */
import { test } from "vitest";
import * as Result from "effect/Result";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { GateOutcome } from "./skill-runtime.js";
import { cmd, file, project } from "../../core/spec.js";
import {
  driveSkill,
  act,
  checkpoint,
  finish,
  type SkillProgram,
  type DriveReport,
} from "./skill-driver.js";

const traceOf = (r: DriveReport) =>
  (Result.isSuccess(r) ? r.success : r.failure).trace;
const passed = (o: GateOutcome | undefined) =>
  o !== undefined && Result.isSuccess(o);
const blockedAtOf = (r: DriveReport) =>
  Result.isFailure(r) ? r.failure.blockedAt : null;

test("driveSkill takes the branch the model's answer selects", () => {
  const prog: SkillProgram = function* () {
    const lang = yield act("Detect the language");
    if (lang === "python") yield checkpoint(cmd("true"));
    else yield checkpoint(cmd("false"));
    yield finish(cmd("true"));
  };

  const py = driveSkill(prog, process.cwd(), () => "python");
  assert.equal(Result.isSuccess(py), true);
  assert.equal(
    passed(traceOf(py).find((t) => t.effect.kind === "gate")?.outcome),
    true,
  );

  const js = driveSkill(prog, process.cwd(), () => "js");
  assert.equal(Result.isSuccess(js), false); // js branch gate `false` fails
});

test("driveSkill runs a real loop until the model signals done", () => {
  const answers = ["no", "no", "ok"];
  let i = 0;
  const prog: SkillProgram = function* () {
    for (;;) {
      const r = yield act("Fix the failing test");
      if (r === "ok") break;
    }
    yield finish(cmd("true"));
  };

  const report = driveSkill(prog, process.cwd(), () => answers[i++]);
  assert.equal(Result.isSuccess(report), true);
  assert.equal(
    traceOf(report).filter((t) => t.effect.kind === "act").length,
    3,
  );
});

test("driveSkill short-circuits at the first failing gate", () => {
  const prog: SkillProgram = function* () {
    yield act("step one");
    yield checkpoint(cmd("false")); // fails
    yield act("never reached");
    yield finish(cmd("true"));
  };

  let calls = 0;
  const report = driveSkill(prog, process.cwd(), () => {
    calls++;
    return "";
  });
  assert.equal(Result.isSuccess(report), false);
  assert.equal(blockedAtOf(report), 1); // trace[1] is the failing gate
  assert.equal(calls, 1); // the act after the failing gate never ran
});

test("driveSkill reaches the result gate when all gates pass", () => {
  const prog: SkillProgram = function* () {
    yield act("do the thing");
    yield checkpoint(cmd("true"));
    yield finish(cmd("true"));
  };
  const report = driveSkill(prog, process.cwd(), () => "");
  assert.equal(Result.isSuccess(report), true);
  assert.equal(traceOf(report).at(-1)?.effect.kind, "result");
});

test("driveSkill records the model answer and gate outcome in the trace", () => {
  const prog: SkillProgram = function* () {
    const kind = yield act("Classify the rule");
    if (kind === "enforce") yield checkpoint(cmd("true"));
    yield finish(cmd("true"));
  };
  const report = driveSkill(prog, process.cwd(), () => "enforce");
  // the act's answer is threaded in AND recorded
  assert.equal(traceOf(report)[0].effect.kind, "act");
  assert.equal(traceOf(report)[0].answer, "enforce");
  // the enforce-branch gate ran and its outcome is attached
  assert.equal(traceOf(report)[1].effect.kind, "gate");
  assert.equal(passed(traceOf(report)[1].outcome), true);
});

test("driveSkill blocks at a failing result gate (not just step gates)", () => {
  const prog: SkillProgram = function* () {
    yield act("do");
    yield finish(cmd("false"));
  };
  const report = driveSkill(prog, process.cwd(), () => "");
  assert.equal(Result.isSuccess(report), false);
  assert.equal(blockedAtOf(report), 1);
  assert.equal(traceOf(report).at(-1)?.effect.kind, "result");
  assert.equal(passed(traceOf(report).at(-1)?.outcome), false);
});

test("driveSkill runs non-cmd gates (file, role) through the converter", () => {
  // file gate: package.json exists at the repo root → passes.
  const fileProg: SkillProgram = function* () {
    yield checkpoint(file("package.json"));
    yield finish(file("package.json"));
  };
  const fileReport = driveSkill(fileProg, process.cwd(), () => "");
  assert.equal(Result.isSuccess(fileReport), true);
  assert.equal(passed(traceOf(fileReport)[0].outcome), true);

  // role gate in a project with no detectable command → fails (not silent pass).
  const tmp = mkdtempSync(join(tmpdir(), "vigiles-drv-"));
  const roleProg: SkillProgram = function* () {
    yield finish(project("test"));
  };
  const roleReport = driveSkill(roleProg, tmp, () => "");
  assert.equal(Result.isSuccess(roleReport), false);
  rmSync(tmp, { recursive: true, force: true });
});

test("driveSkill handles a degenerate program (result only)", () => {
  const prog: SkillProgram = function* () {
    yield finish(cmd("true"));
  };
  const report = driveSkill(prog, process.cwd(), () => "");
  assert.equal(Result.isSuccess(report), true);
  assert.equal(traceOf(report).length, 1);
  assert.equal(traceOf(report)[0].effect.kind, "result");
});
