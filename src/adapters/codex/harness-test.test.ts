/**
 * Codex pillar-2 harness-test validation — proves the adapter-driven
 * `runHarnessTest` drives REAL `codex exec` (not just Claude Code) through the
 * public API. The runner picks codex's `HarnessTestDriver` off `codexAdapter`
 * (no sibling-adapter import), points real codex at the proven OpenAI-Responses
 * mock via the keyless `wireMock` flag recipe, and the scripted reply lands in
 * `r.output`.
 *
 * Pure unit coverage of the driver's arg/parse seams runs always; the real-codex
 * turn runs when `codex` is on PATH (installed in CI), skips otherwise.
 */
import { test, expect } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHarnessTest } from "../../entries/index.js";
import { codexAdapter } from "./adapter.js";
import { buildCodexArgs, codexTurnOf, parseCodexRun } from "./driver.js";
import { codexRuntime } from "./runtime.js";
import { testWithBinary } from "../../testing/binaries.test-support.js";

test("buildCodexArgs: exec flags, mock flags after exec, prompt last", () => {
  const args = buildCodexArgs({
    prompt: "do it",
    cwd: "/tmp/x",
    extensions: [],
    mockArgs: ["-c", "model_provider=mock"],
  });
  expect(args[0]).toBe("exec");
  // The mock-wiring flags MUST come AFTER exec (else codex ignores them).
  const execIdx = args.indexOf("exec");
  const mockIdx = args.indexOf("model_provider=mock");
  expect(mockIdx).toBeGreaterThan(execIdx);
  // The prompt is the trailing positional.
  expect(args[args.length - 1]).toBe("do it");
  expect(args).toContain("--dangerously-bypass-approvals-and-sandbox");
});

test("buildCodexArgs: the run leaves no session behind and runs outside a git repo", () => {
  const args = buildCodexArgs({
    prompt: "do it",
    cwd: "/tmp/x",
    extensions: [],
    mockArgs: [],
  });
  // Guards: without --ephemeral each test run writes a session into the
  // run's CODEX_HOME history; without --skip-git-repo-check codex refuses the
  // bare temp copy a harness test runs in.
  expect(args).toContain("--ephemeral");
  expect(args).toContain("--skip-git-repo-check");
});

// Codex runs with approvals bypassed, so an allowedTools list would change
// nothing: a "this tool is not approved" test would pass over an approved call.
// The runner refuses it at the boundary (`toolApproval: false`); the driver
// refuses it too, for a caller that reaches it directly.
test("buildCodexArgs refuses allowedTools, naming why", () => {
  const ctx = {
    prompt: "do it",
    cwd: "/tmp/x",
    extensions: [],
    mockArgs: ["-c", "model_provider=mock"],
  };
  // Guards: an approval list is never silently dropped from the argv.
  expect(() => buildCodexArgs({ ...ctx, allowedTools: ["Bash"] })).toThrow(
    /allowedTools is not supported for codex: .*approv/,
  );
});

// Codex has no per-run tool availability. A `tools` list that did nothing would
// make a "this tool is withheld" test pass over a run where nothing was
// withheld, so the driver refuses it.
test("buildCodexArgs refuses tools", () => {
  expect(() =>
    buildCodexArgs({
      prompt: "do it",
      cwd: "/tmp/x",
      extensions: [],
      mockArgs: [],
      tools: ["Read"],
    }),
  ).toThrow(/tools is not supported for codex/);
});

test("runHarnessTest refuses tools on Codex and leaves no temp dir behind", async () => {
  const before = process.env.TMPDIR;
  const tmp = mkdtempSync(join(tmpdir(), "codex-tools-refusal-"));
  process.env.TMPDIR = tmp;
  try {
    await expect(
      runHarnessTest(codexAdapter, {
        project: { files: {} },
        sandbox: false,
        // Guards: the type refuses `tools` on Codex; the runtime refusal below holds for untyped callers.
        // @ts-expect-error tools: a harness this spec runs on has no tool selection
        tools: ["Read"],
        model: [{ text: "done" }],
      }),
    ).rejects.toThrow(/tools: codex has no per-run tool selection/);
    // Guards: a refused spec leaves nothing behind in the temp root.
    expect(readdirSync(tmp)).toEqual([]);
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseCodexRun: returns trimmed stdout as the output, no tool calls", () => {
  const r = parseCodexRun("  HELLO_CODEX\n");
  expect(r.output).toBe("HELLO_CODEX");
  expect(r.toolCalls).toEqual([]);
});

test("codexTurnOf: a turn that names a tool is a tool turn, any other is text", () => {
  // Guards: a scripted tool turn reaches the Codex mock as a call; the old
  // driver mapped every turn to `{ text }` and dropped the call silently.
  expect(codexTurnOf({ tool: "shell", input: { command: "ls" } })).toEqual({
    tool: "shell",
    input: { command: "ls" },
  });
  // Guards: a tool turn without input is served with none.
  expect(codexTurnOf({ tool: "shell" })).toEqual({ tool: "shell", input: {} });
  expect(codexTurnOf({ text: "hi" })).toEqual({ text: "hi" });
});

// Guards: vigiles#984 — where CI requires codex, a missing or broken codex
// fails these tests by name instead of skipping them.
const maybe = testWithBinary(codexRuntime.agentBinary);

maybe(
  "a scripted shell call runs on real codex and the run records it",
  async () => {
    const r = await runHarnessTest(codexAdapter, {
      project: { files: {} },
      model: [
        { tool: "shell", input: { command: "printf RAN > ran.txt; echo out" } },
        { text: "done" },
      ],
      sandbox: false,
      timeoutMs: 60_000,
    });
    try {
      expect(r.file("ran.txt")).toBe("RAN");
      expect(r.turns).toBe(2);
      // Guards: the call is reported in the script's vocabulary, with the
      // command as its shell fact and the output codex sent the model.
      expect(r.toolCalls).toHaveLength(1);
      expect(r.toolCalls[0]).toMatchObject({
        name: "shell",
        shell: "printf RAN > ran.txt; echo out",
        isError: false,
      });
      expect(r.toolCalls[0]?.resultText).toMatch(/Output:\nout\n/);
      expect(r.output).toBe("done");
    } finally {
      r.cleanup();
    }
  },
  90_000,
);

maybe(
  "runHarnessTest drives real codex via codexAdapter",
  async () => {
    const r = await runHarnessTest(codexAdapter, {
      project: { files: {} },
      prompt: "say exactly HELLO_CODEX and nothing else",
      model: [{ text: "HELLO_CODEX" }],
      // Codex has no confined path; an inline-only spec is trusted so the
      // default "auto" runs direct — pass false to be explicit.
      sandbox: false,
      timeoutMs: 60_000,
    });
    try {
      // The scripted reply reached the agent's output...
      expect(r.output).toContain("HELLO_CODEX");
      expect(r.stdout).toContain("HELLO_CODEX");
      expect(r.exitCode).toBe(0);
      // ...and the mock recorded the request (the prompt reached the model).
      expect(r.modelRequests.length).toBeGreaterThanOrEqual(1);
      const sent = r.modelRequests
        .flatMap((req) => req.messages.map((m) => m.text))
        .join("\n");
      expect(sent).toContain("HELLO_CODEX");
    } finally {
      r.cleanup();
    }
  },
  90_000,
);
