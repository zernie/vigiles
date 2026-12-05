/**
 * codexDriver — the Codex `HarnessTestDriver`. Lets the adapter-driven
 * `runHarnessTest` drive real `codex exec` against the proven OpenAI-Responses
 * mock (`startCodexMock`), keylessly, via the `wireMock` flag recipe in
 * `runtime.ts`. The Codex-side analogue of `claudeCodeDriver`.
 *
 * Scope: pillar-2 deterministic harness testing — codex's non-interactive
 * `exec` runs the scripted mock to completion in plain mode, so the final
 * assistant text lands in `parseRun().output` and the hook status lines land on
 * stderr, where `observeHooks` reads them (`./harness-world.ts`). Plain mode
 * prints a tool call only as prose, so the calls come from the mock: each
 * scripted call joined with the result codex sent back for it
 * (`HarnessMockHandle.toolCalls`, built in `./tool-turns.ts`). `--json` is
 * not the way to them: measured on 0.153.0, it prints no hook status lines and
 * no item for a call a PreToolUse hook blocked.
 */
import { spawnSync } from "node:child_process";

import type {
  HarnessDriverContext,
  ModelTurn,
  ParsedRun,
} from "../../core/harness-driver.js";
import type {
  HarnessMockHandle,
  HarnessTestDriver,
} from "../../entries/harness/kit.js";
import {
  declaredExtensions,
  loadFacts,
  observeHooks,
  prepareWorld,
} from "./harness-world.js";
import { codexRuntime } from "./runtime.js";
import { startCodexMock, type CodexTurn } from "./mock-model.js";

/**
 * The non-interactive `codex exec` argv. The mock-wiring `-c` flags
 * (`ctx.mockArgs`, from `runtime.wireMock`) MUST follow `exec` — placed before
 * `exec` they're parsed as global flags and ignored (codex falls back to the
 * real OpenAI provider). `--ephemeral` +
 * `--dangerously-bypass-approvals-and-sandbox` make it run unattended;
 * `--skip-git-repo-check` lets it run in a bare temp dir. The user config is
 * READ, never ignored: it is the run's throwaway `CODEX_HOME`, whose trust
 * entry is what lets the copy's hooks run (measured on 0.153.0: with
 * `--ignore-user-config` no project hook fires). `--dangerously-bypass-hook-trust`
 * runs the copy's hooks without a per-hash approval. The host's `~/.codex` is
 * out because HOME and `CODEX_HOME` are the run's own. The prompt is the
 * trailing positional.
 * `ctx.tools` and `ctx.allowedTools` are refused (throw), each naming why:
 * Codex has no per-run tool availability, and `codex exec` runs with approvals
 * bypassed, so every tool is already approved. The runner refuses both at its
 * boundary first (`harnessTest.toolSelection` and `toolApproval` are false);
 * these throws are for a caller that reaches the driver directly.
 * Pure, so the arg shape is unit-tested.
 */
export function buildCodexArgs(ctx: HarnessDriverContext): string[] {
  if (ctx.tools !== undefined) {
    throw new Error(
      "tools is not supported for codex: it has no per-run tool availability, and a list that withheld nothing would let a test pass over a run where nothing was withheld. Drop tools, or assert on what the agent did.",
    );
  }
  if (ctx.allowedTools !== undefined) {
    throw new Error(
      "allowedTools is not supported for codex: `codex exec` runs with every tool already approved, so a list that approved less would let a test pass over a call that was allowed. Drop allowedTools, or assert on what the agent did.",
    );
  }
  return [
    "exec",
    "--skip-git-repo-check",
    "--dangerously-bypass-hook-trust",
    "--ephemeral",
    "--dangerously-bypass-approvals-and-sandbox",
    ...ctx.mockArgs,
    "-c",
    'model="gpt-5-codex"',
    ctx.prompt,
  ];
}

/**
 * Extract the final assistant text from codex stdout. Codex `exec` prints the
 * assistant message as plain text (no `--json` here); we return the trimmed
 * stdout as the output. Its `toolCalls` are empty: plain stdout carries none,
 * and `runHarnessTest` reads them off the mock instead. Pure, so it's
 * unit-tested without spawning codex.
 *
 * @public
 */
export function parseCodexRun(stdout: string): ParsedRun {
  return {
    toolCalls: [],
    output: stdout.trim(),
    loaded: loadFacts(),
    replies: {
      observable: false,
      harness: "codex",
      why: "plain-text `codex exec` output does not mark which message ended a turn",
    },
    // Plain-text `exec` carries no command, so the fact is honestly unknown —
    // never "no skill fired". The eval tier (`--json`) observes it.
    skills: {
      observable: false,
      harness: "codex",
      why: "the harness tier runs `codex exec` without `--json`, so its output carries no command — measure skill firing on the eval tier",
    },
  };
}

/** A runner turn as a Codex mock turn: a tool call when it names a tool, else text. */
export const codexTurnOf = (t: ModelTurn): CodexTurn =>
  t.tool === undefined
    ? { text: t.text ?? "" }
    : { tool: t.tool, input: t.input ?? {} };

/* v8 ignore start -- spawns the real codex CLI; exercised by the gated
   codex-backed suite, the pure helpers above carry the testable logic. */
function codexAvailable(): boolean {
  try {
    return (
      // vigiles:free-tier — availability probe; `--version` prints and exits.
      spawnSync(codexRuntime.agentBinary, ["--version"], {
        stdio: "ignore",
      }).status === 0
    );
  } catch {
    return false;
  }
}

async function startCodexMockHandle(
  script: readonly ModelTurn[],
): Promise<HarnessMockHandle> {
  const mock = await startCodexMock(script.map(codexTurnOf));
  return {
    url: mock.url,
    get toolCalls() {
      return mock.toolCalls;
    },
    get requests() {
      // Codex requests carry the flattened prompt and the offered tool names;
      // adapt to ModelRequest.
      return mock.requests.map((r) => ({
        system: "",
        messages: [{ role: "user", text: r.prompt }],
        tools: r.toolNames,
      }));
    },
    get count() {
      // Turns SERVED: a request past the end of the script gets a 400.
      return Math.min(mock.requests.length, script.length);
    },
    close: () => mock.close(),
  };
}

export const codexDriver: HarnessTestDriver = {
  runtime: codexRuntime,
  buildArgs: buildCodexArgs,
  startMock: startCodexMockHandle,
  parseRun: parseCodexRun,
  observeHooks,
  prepareWorld,
  declaredExtensions,
  available: codexAvailable,
};
/* v8 ignore stop */
