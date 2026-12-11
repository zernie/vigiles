/**
 * The pure edit-hook decisions behind `hook-entry.ts`: what stdin is read as,
 * which post-edit steps answer an edit, the pre-edit gate on a compiled file,
 * and the ONE JSON line a decision becomes. No process, no harness: a fake
 * protocol stands in for an adapter's, so the protocol check itself is tested.
 */
import { describe, expect, test } from "vitest";
import type { HookProtocol } from "./hook-protocol.js";
import {
  compiledArtifactDenial,
  decisionJson,
  mergeNudges,
  parseEditEvent,
  postEditSteps,
  usesTestbud,
  type PostEditStep,
} from "./edit-hook.js";

const protocol = (denyDecisionValues: readonly string[]): HookProtocol => ({
  name: "fake",
  blockExitCode: 2,
  denyDecisionValues,
  eventEnvVars: [],
  registration: () => ({ hooks: {} }),
  mergeRegistrations: (existing) => existing,
  injectableEvents: [],
});

const BOTH = protocol(["block", "deny"]);
const ALL: readonly PostEditStep[] = [
  "compile",
  "generate-types",
  "refs",
  "eval-lock-nudge",
];
const STAMP =
  "<!-- testbud:sha256:0123abcd compiled from CLAUDE.md.spec.ts -->";

describe("parseEditEvent", () => {
  test("reads the file path and the event cwd", () => {
    const e = parseEditEvent(
      JSON.stringify({ cwd: "/r", tool_input: { file_path: "a.md" } }),
    );
    // Guards: the one parse yields the two fields every kind reads.
    expect(e).toEqual({ kind: "event", filePath: "a.md", cwd: "/r" });
  });

  test("an event with no file path is still an event", () => {
    // Guards: a tool without a path (Bash) is a no-op, not a failure.
    expect(parseEditEvent("{}")).toMatchObject({
      kind: "event",
      filePath: undefined,
    });
  });

  test.each(["", "not json", "[1]", "null"])(
    "%j is malformed, not an event",
    (raw) => {
      // Guards: unreadable stdin is the entry's own failure (exit 1).
      expect(parseEditEvent(raw).kind).toBe("malformed");
    },
  );
});

describe("usesTestbud", () => {
  test.each([
    [JSON.stringify({ name: "testbud" }), true],
    [JSON.stringify({ devDependencies: { testbud: "1" } }), true],
    [JSON.stringify({ dependencies: { other: "1" } }), false],
    ["{ broken", false],
    [undefined, false],
  ])("%j → %s", (text, expected) => {
    // Guards: the session summary runs only in a project that uses testbud.
    expect(usesTestbud(text)).toBe(expected);
  });
});

describe("postEditSteps", () => {
  const node = { nodeProject: true, evalInput: false };

  test("a spec edit compiles in a Node project, never outside one", () => {
    // Guards: compile is chosen by the file, and only where the CLI can run.
    expect(postEditSteps(ALL, "x.md.spec.ts", node).has("compile")).toBe(true);
    expect(
      postEditSteps(ALL, "x.md.spec.ts", { ...node, nodeProject: false }).size,
    ).toBe(0);
  });

  test.each(["e2e/login.spec.ts", "src/math.spec.ts"])(
    "a test file named *.spec.ts (%s) does not compile",
    (file) => {
      // Guards: a Playwright or Jest edit ran a whole-repo compile.
      expect(postEditSteps(ALL, file, node).has("compile")).toBe(false);
    },
  );

  test("an undeclared step never runs, whatever the file", () => {
    const nudges: readonly PostEditStep[] = ["refs", "eval-lock-nudge"];
    // Guards: a harness without compile-on-edit never compiles.
    expect([...postEditSteps(nudges, "x.md.spec.ts", node)]).toEqual([]);
    expect([...postEditSteps(nudges, "eslint.config.mjs", node)]).toEqual([]);
  });

  test("an instruction file answers refs and the reminders", () => {
    // Guards: the refs check is wanted exactly on instruction files.
    expect(postEditSteps(ALL, "a/SKILL.md", node)).toEqual(
      new Set(["refs", "eval-lock-nudge"]),
    );
  });

  test("a file no step answers selects nothing", () => {
    // Guards: a non-matching edit loads no check at all.
    expect(postEditSteps(ALL, "src/x.ts", node).size).toBe(0);
  });

  test("an eval input answers the reminders even when it is not markdown", () => {
    // Guards: the lock reminder still fires on an eval script edit.
    expect([
      ...postEditSteps(ALL, "x.eval.mjs", { ...node, evalInput: true }),
    ]).toEqual(["eval-lock-nudge"]);
  });
});

describe("compiledArtifactDenial", () => {
  test("a stamped markdown file is denied and names its spec", () => {
    const reason = compiledArtifactDenial(
      "CLAUDE.md",
      () => `${STAMP}\n\n# x\n`,
    );
    // Guards: the denial points at the file to edit instead.
    expect(reason).toContain("CLAUDE.md.spec.ts");
  });

  test("a header below frontmatter is found too", () => {
    const text = `---\nname: s\n---\n\n${STAMP}\n\nbody\n`;
    // Guards: a compiled SKILL.md (header after frontmatter) is gated.
    expect(compiledArtifactDenial("SKILL.md", () => text)).toBeDefined();
  });

  const allowed: readonly (readonly [string, () => string | undefined])[] = [
    ["README.md", () => "# plain\n"],
    ["NEW.md", () => undefined],
    ["x.ts", () => STAMP],
  ];
  test.each(allowed)("%s is allowed", (file, read) => {
    // Guards: only a stamped markdown file is gated.
    expect(compiledArtifactDenial(file, read)).toBeUndefined();
  });

  test("a non-markdown file is never read", () => {
    const read = (): string => {
      throw new Error("read");
    };
    // Guards: pre-edit does no I/O on a file it cannot gate.
    expect(compiledArtifactDenial("x.ts", read)).toBeUndefined();
  });
});

describe("mergeNudges", () => {
  test("a block wins and keeps both texts", () => {
    const merged = mergeNudges(
      { kind: "context", text: "A" },
      { kind: "block", reason: "B" },
    );
    // Guards: two steps' answers become ONE decision, the block kept.
    expect(merged.kind).toBe("block");
    expect(merged.kind === "block" && merged.reason).toContain("A");
  });

  test("nothing merged with an answer is that answer", () => {
    const a = { kind: "context", text: "A" } as const;
    // Guards: a silent step does not change the other's answer.
    expect(mergeNudges({ kind: "none" }, a)).toBe(a);
    expect(mergeNudges(a, { kind: "none" })).toBe(a);
  });
});

describe("decisionJson", () => {
  test("nothing to say prints nothing", () => {
    // Guards: an allow leaves stdout empty.
    expect(decisionJson("PreToolUse", { kind: "none" }, BOTH)).toBe("");
  });

  test("a PreToolUse block is one line of permissionDecision deny", () => {
    const out = decisionJson(
      "PreToolUse",
      { kind: "block", reason: "r" },
      BOTH,
    );
    // Guards: exactly one newline-terminated JSON value.
    expect(out.endsWith("\n")).toBe(true);
    expect(out.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(out)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });

  test("a PostToolUse block is the top-level decision block", () => {
    const out = decisionJson(
      "PostToolUse",
      { kind: "block", reason: "r" },
      BOTH,
    );
    // Guards: PostToolUse feedback uses the field that event honours.
    expect(JSON.parse(out)).toEqual({ decision: "block", reason: "r" });
  });

  test("context is additionalContext on the named event", () => {
    const out = decisionJson(
      "PostToolUse",
      { kind: "context", text: "t" },
      BOTH,
    );
    // Guards: a nudge never carries a decision field.
    expect(JSON.parse(out)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "t",
      },
    });
  });

  test("a protocol that does not accept the value is a failure, not a no-op line", () => {
    // Guards: a JSON that would silently block nothing is never printed.
    expect(() =>
      decisionJson("PreToolUse", { kind: "block", reason: "r" }, protocol([])),
    ).toThrow();
    expect(() =>
      decisionJson(
        "PostToolUse",
        { kind: "block", reason: "r" },
        protocol(["deny"]),
      ),
    ).toThrow();
  });
});
