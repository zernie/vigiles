/**
 * The two exactly-one choices of an eval spec — `arms` or none, `checks` or
 * `measure` — refused at run time in the shapes the type forbids, because most
 * eval files are plain `.mjs` and nothing type-checks them. Every case runs
 * through `runEvalWith` with a runner that must never be reached: a refusal
 * that lands after the first trial has already spent.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { check, judged } from "./check.js";
import { runEvalWith, type AgentRunner, type EvalSpec } from "./eval.js";
import { DEFAULT_ARM, shapeEvalSpec } from "./eval-spec-shape.js";

const INHERIT = {
  kind: "local",
  inherit: "all",
  reason: "unit test: never run",
} as const;

/** One plugin extension; nothing here reads its directory. */
const EXT = [{ kind: "plugin", dir: "/p" }] as const;

const neverRuns: AgentRunner = () => {
  throw new Error("the runner must not be reached");
};

/** A spec as a plain-JS eval file can write it, whatever the type says. */
const loose = (spec: Readonly<Record<string, unknown>>): EvalSpec =>
  asSpec({ env: INHERIT, task: "t", ...spec });

const asSpec = (spec: unknown): EvalSpec =>
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the shapes under test are exactly the ones the type rules out
  spec as EvalSpec;

const refused = (spec: Readonly<Record<string, unknown>>, why: RegExp) =>
  assert.rejects(runEvalWith(loose(spec), neverRuns), why);

test("scoring is exactly one of `checks`, `measure` and the cases: two, and none, are refused with the rewrite", async () => {
  await refused(
    { checks: [check.tool("Bash")], measure: () => ({}) },
    /runEval: score each trial with exactly ONE of `checks`, `measure` or `experimental_regressionCases` — this spec has `checks` and `measure`:\n {2}checks: \[check\.tool/,
  );
  await refused({}, /this spec has none:/);
});

test("a malformed scoring is refused by its field, not run", async () => {
  await refused(
    { measure: { ok: true } },
    /`measure` is a function of the run/,
  );
  await refused({ checks: [] }, /`checks` is a non-empty list/);
  await refused({ checks: check.tool("Bash") }, /`checks` is a non-empty list/);
  await refused(
    { checks: [check.tool("Bash"), "tool(Read)"] },
    /`checks\[1\]` is not a check/,
  );
});

test("the one-arm fields beside `arms` are refused: which arm would they configure?", async () => {
  await refused(
    { arms: { a: {} }, extensions: EXT, checks: [check.tool("Bash")] },
    /`extensions` configure the one arm of an eval with no `arms`\. This spec has `arms`: set it on each arm instead\./,
  );
  await refused(
    {
      arms: { a: {} },
      settings: {},
      interceptTools: [],
      checks: [check.tool("Bash")],
    },
    /`settings`, `interceptTools` configure .* set them on each arm instead/,
  );
  await refused(
    { arms: [{}], checks: [check.tool("Bash")] },
    /`arms` maps each arm's name to its configuration/,
  );
});

test("no `arms` is one arm named `default`, carrying exactly the top-level fields that were set", () => {
  const shape = shapeEvalSpec(
    loose({ extensions: EXT, checks: [check.tool("Bash")] }),
  );
  assert.equal(DEFAULT_ARM, "default");
  assert.deepEqual(shape.arms, { default: { extensions: EXT } });
  assert.deepEqual(shape.checks, {
    "tool(Bash)": { kind: "tool", name: "Bash" },
  });
  // `measure` is passed through, and its report carries no `checks`.
  const measured = shapeEvalSpec(
    loose({ arms: { on: {} }, measure: () => ({ ok: true }) }),
  );
  assert.deepEqual(measured.arms, { on: {} });
  assert.equal(measured.checks, undefined);
});

test("a checks-scored trial is scored 0/1 per check, keyed by label", () => {
  const shape = shapeEvalSpec(
    loose({ checks: [check.output("done"), check.turns({ max: 0 })] }),
  );
  assert.equal(shape.kind, "trial");
  if (shape.kind !== "trial") return;
  const { measure } = shape;
  // The two fields these checks read; a run's full context is not needed.
  const ctx = { output: "all done", turns: 1, toolCalls: [] };
  assert.deepEqual(Reflect.apply(measure, undefined, [ctx]), {
    "output(done)": true,
    turns: false,
  });
});

test("stubSkillBodies with nothing to stub, or beside a judged check, is refused", async () => {
  await refused(
    { arms: { a: {}, b: {} }, stubSkillBodies: true, measure: () => ({}) },
    /`stubSkillBodies` requires `extensions` — on the spec, or on at least one arm/,
  );
  await refused(
    {
      extensions: EXT,
      stubSkillBodies: true,
      checks: [check.skill("x:y"), judged("is it good")],
    },
    /`stubSkillBodies` is for firing/,
  );
});

test("a spec that is not an object is refused by the schema, not read as an empty one", () => {
  assert.throws(
    () => shapeEvalSpec(asSpec("a task string")),
    /^Error: runEval: .*this spec has none:/s,
  );
});

test("`baseline` names one of the spec's `arms`; beside one arm, or naming no arm, it is refused", async () => {
  const arms = { off: {}, on: {} };
  const scored = { checks: [check.tool("Bash")] };
  // Guards: #923 — a typo'd baseline would print no verdict line, silently.
  await refused(
    { arms, baseline: "of", ...scored },
    /`baseline` names an arm to compare the others against: "of" is not one of off, on/,
  );
  await refused(
    { baseline: "off", ...scored },
    /`baseline` names an arm to compare the others against — this spec has no `arms`/,
  );
  // The quiet half: a baseline that names an arm passes the boundary.
  assert.doesNotThrow(() =>
    shapeEvalSpec(loose({ arms, baseline: "off", ...scored })),
  );
});
