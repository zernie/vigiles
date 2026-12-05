/**
 * codexAdapter's declared type: `CodexAdapter` keeps the literal capability
 * flags `runHarnessTest` reads the spec's type from, so a spec Codex cannot
 * honour still fails to compile after the object was given a named type.
 * Type-level only: the runs below are built as functions and never called.
 */
import { expect, expectTypeOf, test } from "vitest";

import { runHarnessTest } from "../../entries/index.js";
import type { TestableAdapter } from "../../core/harness-test-spec.js";
import { codexAdapter, type CodexAdapter } from "./adapter.js";

test("CodexAdapter is a testable adapter with literal capability flags", () => {
  // Guards: the annotation did not widen the flags to `boolean`, which would open the spec.
  expectTypeOf<
    CodexAdapter["harnessTest"]["scriptedToolCalls"]
  >().toEqualTypeOf<true>();
  expectTypeOf<
    CodexAdapter["harnessTest"]["toolSelection"]
  >().toEqualTypeOf<false>();
  expectTypeOf<
    CodexAdapter["harnessTest"]["toolApproval"]
  >().toEqualTypeOf<false>();
  expectTypeOf<
    CodexAdapter["harnessTest"]["extensionKinds"][number]
  >().toBeNever();
  // Guards: the named type still reaches the runner's `TestableAdapter` bound.
  expectTypeOf(codexAdapter).toExtend<TestableAdapter>();
});

test("a tools list on codexAdapter does not compile; a tool turn does", () => {
  const run = () =>
    runHarnessTest(codexAdapter, {
      project: { files: {} },
      sandbox: false,
      // Guards: Codex has no tool selection, and the named type still says so.
      // @ts-expect-error a tools list on a harness with no tool selection
      tools: ["Read"],
      model: [{ text: "done" }],
    });
  const toolTurn = () =>
    runHarnessTest(codexAdapter, {
      project: { files: {} },
      sandbox: false,
      model: [{ tool: "Read", input: { file_path: "a.txt" } }],
    });
  const approve = () =>
    runHarnessTest(codexAdapter, {
      project: { files: {} },
      sandbox: false,
      // Guards: Codex runs with every tool approved, and the named type says so.
      // @ts-expect-error an allowedTools list on a harness with no tool approval
      allowedTools: ["Read"],
      model: [{ text: "done" }],
    });
  // Guards: the control: the same call shape compiles without the tools list,
  // and the Responses mock's scripted tool turn is open on the named type.
  expect(typeof run).toBe("function");
  expect(typeof approve).toBe("function");
  expect(typeof toolTurn).toBe("function");
});
