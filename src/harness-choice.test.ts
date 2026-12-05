/**
 * `audit`'s one harness question and its one write (#1025), driven through the
 * injected IO: who is asked, where the answer is written, and that declining
 * or auditing another directory writes nothing (v1 R#1).
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  adapterForInstructionFile,
  resolveHarnessSelection,
  type NeedsChoice,
} from "./adapter-registry.js";
import {
  chooseHarness,
  decideHarnessPrompt,
  withHarnessDeclared,
  type HarnessChoiceIo,
  type HarnessPromptContext,
} from "./harness-choice.js";
import { cleanupTmpDir, makeTmpDir } from "./core/test-utils.js";

/** The selection an AGENTS.md-only repo gives: needs a choice. */
function sharedOnlySelection(): NeedsChoice {
  const dir = makeTmpDir();
  try {
    writeFileSync(join(dir, "AGENTS.md"), "# x\n");
    const sel = resolveHarnessSelection({ root: dir });
    assert.equal(sel.kind, "needs-choice");
    if (sel.kind !== "needs-choice") throw new Error("unreachable");
    return sel;
  } finally {
    cleanupTmpDir(dir);
  }
}

/** IO that answers `answer` and records every question and write. */
function recordingIo(answer: string): HarnessChoiceIo & {
  readonly asked: string[];
  readonly written: [string, string][];
} {
  const asked: string[] = [];
  const written: [string, string][] = [];
  return {
    asked,
    written,
    ask: (q) => {
      asked.push(q);
      return Promise.resolve(answer);
    },
    remember: (dir, harness) => {
      written.push([dir, harness]);
    },
  };
}

const here = "/repo";
const atTerminal: HarnessPromptContext = {
  isTTY: true,
  quiet: false,
  noInteractive: false,
  target: here,
  cwd: here,
};

const agentsReader = adapterForInstructionFile("AGENTS.md");

test("a person at a terminal auditing the cwd is asked once, and the answer is written to the cwd's config", async () => {
  assert.ok(agentsReader);
  const io = recordingIo(agentsReader.name);
  const choice = await chooseHarness(sharedOnlySelection(), atTerminal, io);
  assert.equal(choice.kind, "chosen");
  assert.equal(choice.kind === "chosen" && choice.adapter, agentsReader);
  assert.equal(io.asked.length, 1);
  assert.match(io.asked[0] ?? "", /AGENTS\.md/);
  // Guards: the answer lands in the config the next run reads — the cwd's.
  assert.deepEqual(io.written, [[here, agentsReader.name]]);
});

test("declining (Enter, or a name that is no candidate) writes nothing and refuses with the fix", async () => {
  for (const answer of ["", "not-a-harness"]) {
    const io = recordingIo(answer);
    const choice = await chooseHarness(sharedOnlySelection(), atTerminal, io);
    assert.equal(choice.kind, "refused", answer);
    assert.match(choice.kind === "refused" ? choice.message : "", /--harness=/);
    assert.deepEqual(io.written, [], answer);
  }
});

test("auditing ANOTHER directory never asks and never writes — the fix says to run from there (v1 R#1)", async () => {
  const io = recordingIo(agentsReader?.name ?? "");
  const choice = await chooseHarness(
    sharedOnlySelection(),
    { ...atTerminal, target: "/other" },
    io,
  );
  // Guards: an answer about ../other written to the cwd's config would decide this repo's harness for good.
  assert.equal(choice.kind, "refused");
  assert.match(
    choice.kind === "refused" ? choice.message : "",
    /run vigiles from \/other/,
  );
  assert.deepEqual(io.asked, []);
  assert.deepEqual(io.written, []);
});

test("headless, --json/--md, and --no-interactive never ask", () => {
  for (const ctx of [
    { ...atTerminal, isTTY: false },
    { ...atTerminal, quiet: true },
    { ...atTerminal, noInteractive: true },
  ])
    assert.equal(decideHarnessPrompt(ctx), "refuse");
  assert.equal(decideHarnessPrompt(atTerminal), "ask");
});

test("withHarnessDeclared adds the one key and keeps every other", () => {
  const before = { audit: { measure: true }, exclude: ["x"] };
  assert.deepEqual(withHarnessDeclared(before, "h"), {
    ...before,
    harnesses: { h: {} },
  });
});
