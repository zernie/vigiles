/**
 * The adapter-typed harness-test spec, checked twice from one capability
 * record: by tsc (each misuse line sits under `@ts-expect-error`, so a misuse
 * that starts compiling fails `tsc --noEmit`) and by the run-time schema, which
 * must refuse the same misuses for a JS caller and a widened adapter.
 */
import * as Result from "effect/Result";
import { test } from "vitest";
import assert from "node:assert/strict";

import type { HarnessTestCaps } from "./adapter.js";
import {
  parseHarnessTestSpec,
  type HarnessTestSpec,
  type TestableAdapter,
} from "./harness-test-spec.js";

// Stand-ins with the shipped adapters' literal capability records: the type
// only reads `harnessTest`, and importing the adapters would cross the
// core ⊄ adapter boundary.
type Cc = TestableAdapter & {
  readonly harnessTest: {
    readonly extensionKinds: readonly ["plugin"];
    readonly toolSelection: true;
    readonly scriptedToolCalls: true;
  };
};
type Tx = TestableAdapter & {
  readonly harnessTest: {
    readonly extensionKinds: readonly [];
    readonly toolSelection: false;
    readonly scriptedToolCalls: false;
  };
};

const CC: HarnessTestCaps = {
  extensionKinds: ["plugin"],
  toolSelection: true,
  scriptedToolCalls: true,
};
const TEXT_ONLY: HarnessTestCaps = {
  extensionKinds: [],
  toolSelection: false,
  scriptedToolCalls: false,
};

const p = { dir: "." };

// ---------------------------------------------------------------- tsc half
// Valid calls: each must compile.
export const ok1: HarnessTestSpec<Cc> = {
  project: p,
  extensions: [{ kind: "plugin", dir: "./" }],
  model: [{ tool: "Bash", input: { command: "ls" } }, { text: "done" }],
  tools: ["Bash"],
};
export const ok2: HarnessTestSpec<Tx> = {
  project: { files: { "a.txt": "x" } },
  model: [{ text: "ok" }],
};
export const ok3: HarnessTestSpec<Cc | Tx> = {
  project: p,
  model: [{ text: "ok" }],
};
// A widened adapter gets the OPEN type: tool turns, tools and any kind compile.
export const okWide: HarnessTestSpec = {
  project: p,
  extensions: [{ kind: "bundle", dir: "./b" }],
  model: [{ tool: "Bash", input: {} }],
  tools: ["Bash"],
};

export const bad1: HarnessTestSpec<Tx> = {
  project: p,
  // @ts-expect-error — no extension on a harness that loads none per run
  extensions: [{ kind: "plugin", dir: "./" }],
  model: [{ text: "ok" }],
};
export const bad2: HarnessTestSpec<Tx> = {
  project: p,
  model: [{ text: "ok" }],
  // @ts-expect-error — no tool selection on this harness
  tools: ["Bash"],
};
export const bad3: HarnessTestSpec<Tx> = {
  project: p,
  model: [{ text: "ok" }],
  // @ts-expect-error — the reason string is not a value either
  tools: "tools: a harness this spec runs on has no tool selection",
};
export const bad4: HarnessTestSpec<Tx> = {
  project: p,
  // @ts-expect-error — a scripted tool turn on a text-only mock
  model: [{ tool: "Bash", input: {} }],
};
export const bad5: HarnessTestSpec<Cc | Tx> = {
  project: p,
  // @ts-expect-error — one spec on both: the kind intersects to never
  extensions: [{ kind: "plugin", dir: "./" }],
  model: [{ text: "ok" }],
};
export const bad6: HarnessTestSpec<Cc> = {
  // @ts-expect-error — a raw path is not a project: write { dir: "." }
  project: ".",
  model: [{ text: "ok" }],
};
export const bad7: HarnessTestSpec<Cc> = {
  project: p,
  // @ts-expect-error — a kind the adapter does not list
  extensions: [{ kind: "skills", dir: "./" }],
  model: [{ text: "ok" }],
};
export const bad8: HarnessTestSpec<Cc> = {
  project: p,
  model: [{ text: "ok" }],
  // @ts-expect-error — the old key is gone
  plugin: "./",
};

// ------------------------------------------------------------ schema half
const kindsOf = (caps: HarnessTestCaps, raw: unknown): readonly string[] => {
  const r = parseHarnessTestSpec(caps, "h", raw);
  return Result.isSuccess(r) ? [] : r.failure.map((i) => i.kind);
};

test("the schema accepts the valid specs tsc accepts", () => {
  // Guards: the boundary is not stricter than the type.
  assert.deepEqual(kindsOf(CC, ok1), []);
  assert.deepEqual(kindsOf(TEXT_ONLY, ok2), []);
  assert.deepEqual(kindsOf({ ...CC, extensionKinds: ["bundle"] }, okWide), []);
});

test("the schema refuses each misuse tsc refuses, with its refusal kind", () => {
  // Guards: a JS caller or a widened adapter gets the same refusal as a
  // literal adapter gets at tsc.
  const model = [{ text: "ok" }];
  const ext = (kind: string) => [{ kind, dir: "." }];
  const cases: readonly (readonly [HarnessTestCaps, unknown, string])[] = [
    [
      TEXT_ONLY,
      { project: p, model, extensions: ext("plugin") },
      "extension-not-supported",
    ],
    [TEXT_ONLY, { project: p, model, tools: ["Bash"] }, "tools-not-supported"],
    [
      TEXT_ONLY,
      { project: p, model: [{ tool: "Bash", input: {} }] },
      "tool-turn-not-supported",
    ],
    [CC, { project: ".", model }, "not-a-project"],
    [CC, { project: { dir: ".", files: {} }, model }, "not-a-project"],
    [CC, { project: {}, model }, "not-a-project"],
    [CC, { project: { files: { "../x": "" } }, model }, "not-a-project"],
    [
      CC,
      { project: { dir: ".", overlay: { "/x": "" } }, model },
      "not-a-project",
    ],
    [
      CC,
      { project: p, model, extensions: ext("skills") },
      "extension-not-supported",
    ],
    [CC, { project: p, model, plugin: "./" }, "retired-key"],
    [CC, { project: p, model, pluginDir: "./" }, "retired-key"],
    [CC, { project: p, model, skillsDir: "./" }, "retired-key"],
    [CC, { project: p, model, files: {} }, "retired-key"],
    [CC, { project: p, model, cwd: "." }, "retired-key"],
    [CC, { project: p, model, home: "inherit" }, "retired-key"],
    [CC, { project: p, model, settings: {} }, "retired-key"],
  ];
  for (const [caps, raw, want] of cases) {
    assert.ok(
      kindsOf(caps, raw).includes(want),
      `${JSON.stringify(raw)} → ${kindsOf(caps, raw).join(",")}`,
    );
  }
});

test("sandbox takes either statement and refuses a removed or blank one", () => {
  const spec = (sandbox: unknown): unknown => ({
    project: p,
    extensions: [{ kind: "plugin", dir: "./" }],
    model: [{ text: "done" }],
    sandbox,
  });
  // Guards: both statements are spellings the run-time schema accepts.
  for (const ok of [
    { dangerouslyUnsandboxed: "a VM I throw away" },
    { external: "the CI container" },
    "strict",
  ])
    assert.ok(Result.isSuccess(parseHarnessTestSpec(CC, "cc", spec(ok))));
  // Guards: a removed, blank or missing statement is not an opt-out.
  for (const bad of [
    false,
    { off: "a VM" },
    { dangerouslyUnsandboxed: "  " },
    {},
  ])
    assert.ok(Result.isFailure(parseHarnessTestSpec(CC, "cc", spec(bad))));
});

test("a harness test's `settings` is refused by its new name", () => {
  const r = parseHarnessTestSpec(CC, "cc", {
    project: p,
    model: [{ text: "done" }],
    settings: { model: "x" },
  });
  const messages = Result.isSuccess(r) ? [] : r.failure.map((i) => i.message);
  // Guards: a JS caller's old key names `userSettings`, never "unknown field".
  assert.ok(
    messages.some((m) => m.includes("userSettings")),
    messages.join("\n"),
  );
});
