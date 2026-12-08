/**
 * audit read-vs-run decision tests — the pure `decideExecute` that makes a plain
 * `audit` a deterministic READ and gates ALL execution (safety battery + live MCP
 * + trigger-rate) behind one consent: ask at a TTY on every run (only a no is
 * remembered), headless stays a read + a loud nudge. Plus the prompts
 * scaffold. The model-access helpers moved out with the Claude Code env vars
 * they read — `src/adapters/claude-code/model-access.test.ts`.
 */
import { describe, it, expect } from "vitest";
import {
  decideExecute,
  formatExecuteSkip,
  scaffoldTriggerPrompts,
  staleMeasureWarning,
  type ExecuteEnv,
} from "./scan-trigger-suggest.js";

describe("decideExecute", () => {
  // The default: an interactive human, something executable present, no sticky.
  const base: ExecuteEnv = {
    hasExecutable: true,
    isTTY: true,
    json: false,
    noInteractive: false,
    declined: false,
  };

  it("ASKS at a TTY when there's something to run and no remembered no", () => {
    // Guards: the interactive default is a question, never a run.
    expect(decideExecute(base)).toEqual({ kind: "ask" });
  });

  it("nothing executable → skip 'nothing' (a clean read, no nudge)", () => {
    expect(decideExecute({ ...base, hasExecutable: false })).toEqual({
      kind: "skip",
      reason: "nothing",
    });
  });

  it("headless (non-TTY / --json / --no-interactive) stays a read → skip 'headless'", () => {
    expect(decideExecute({ ...base, isTTY: false })).toEqual({
      kind: "skip",
      reason: "headless",
    });
    expect(decideExecute({ ...base, json: true })).toEqual({
      kind: "skip",
      reason: "headless",
    });
    expect(decideExecute({ ...base, noInteractive: true })).toEqual({
      kind: "skip",
      reason: "headless",
    });
  });

  it("headless never executes, and a declined config changes nothing there", () => {
    // Guards: headless is decided before any remembered choice is read.
    expect(decideExecute({ ...base, isTTY: false, declined: true })).toEqual({
      kind: "skip",
      reason: "headless",
    });
  });

  it("a remembered no is honoured, and nothing ever runs without a fresh yes", () => {
    // Guards: a no stays sticky, so a declined human is not re-asked.
    expect(decideExecute({ ...base, declined: true })).toEqual({
      kind: "skip",
      reason: "remembered-no",
    });
    // Guards: no input makes the audit execute without asking (a yes is never remembered).
    for (const declined of [false, true])
      for (const isTTY of [false, true])
        expect(decideExecute({ ...base, declined, isTTY }).kind).not.toBe(
          "run",
        );
  });
});

describe("staleMeasureWarning", () => {
  it("warns in one line when the config still says yes", () => {
    const w = staleMeasureWarning(true);
    // Guards: a stale `audit.measure: true` is named, and the warning is one line.
    expect(w).toContain("audit.measure");
    expect(w?.trim().split("\n")).toHaveLength(1);
  });

  it("is silent for a no or no setting", () => {
    // Guards: only the ignored value draws the warning.
    expect(staleMeasureWarning(false)).toBeNull();
    expect(staleMeasureWarning(undefined)).toBeNull();
  });
});

describe("formatExecuteSkip", () => {
  it("'nothing' → no nudge (a clean read)", () => {
    expect(formatExecuteSkip("nothing")).toBeNull();
  });

  it("headless points at interactive + the testing API (no execution flag exists)", () => {
    const note = formatExecuteSkip("headless");
    expect(note).toContain("skipped");
    expect(note).toContain("interactively");
    expect(note).toContain("`vigiles` testing API");
    expect(note).not.toContain("--measure");
  });

  it("remembered-no points at the config, not a flag", () => {
    const note = formatExecuteSkip("remembered-no");
    expect(note).toContain("audit.measure");
    expect(note).not.toContain("--measure`");
  });
});

describe("scaffoldTriggerPrompts", () => {
  it("emits the real TriggerPromptSet shape (name → {prompts, irrelevant})", () => {
    const json = scaffoldTriggerPrompts(["alpha", "beta"]);
    const parsed = JSON.parse(json) as Record<
      string,
      { prompts: string[]; irrelevant: string[] }
    >;
    expect(Object.keys(parsed)).toEqual(["alpha", "beta"]);
    expect(Array.isArray(parsed.alpha.prompts)).toBe(true);
    expect(parsed.alpha.prompts.length).toBeGreaterThan(0);
    expect(Array.isArray(parsed.alpha.irrelevant)).toBe(true);
    expect(parsed.beta.prompts[0]).toContain("beta");
  });
});
