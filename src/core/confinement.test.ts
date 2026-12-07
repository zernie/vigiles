import { describe, expect, test } from "vitest";

import {
  answerOf,
  verdictOf,
  type Answer,
  type CanaryOutcome,
  type Confinement,
  type RunFacts,
  type Termination,
} from "./confinement.js";

const CONFINED: Confinement = {
  kind: "confined",
  profile: "guarded",
  env: "inherited",
  writable: { kind: "scratch-only", startDir: "/repo" },
  network: { kind: "none" },
  processes: "contained",
};
const UNCONFINED: Confinement = {
  kind: "unconfined",
  why: { kind: "opted-out", reason: "test" },
};
const EXITED: Termination = { kind: "exited", code: 2 };
const TIMED_OUT: Termination = { kind: "timed-out", afterMs: 1500 };
const DENIED: CanaryOutcome = {
  kind: "denied",
  exitCode: 2,
  firstStderrLine: "cannot create",
};

interface AnswerRow {
  readonly name: string;
  readonly run: RunFacts;
  readonly want: Answer["kind"];
}

const ANSWER_ROWS: readonly AnswerRow[] = [
  {
    name: "unconfined deny",
    run: {
      confinement: UNCONFINED,
      termination: EXITED,
      mechanicalBlock: true,
      canary: { kind: "none" },
    },
    want: "decided",
  },
  {
    name: "unconfined allow",
    run: {
      confinement: UNCONFINED,
      termination: EXITED,
      mechanicalBlock: false,
      canary: { kind: "none" },
    },
    want: "decided",
  },
  {
    name: "unconfined timeout",
    run: {
      confinement: UNCONFINED,
      termination: TIMED_OUT,
      mechanicalBlock: false,
      canary: { kind: "none" },
    },
    want: "timed-out",
  },
  {
    name: "confined allow",
    run: {
      confinement: CONFINED,
      termination: EXITED,
      mechanicalBlock: false,
      canary: { kind: "none" },
    },
    want: "decided",
  },
  {
    name: "confined deny, canary allowed",
    run: {
      confinement: CONFINED,
      termination: EXITED,
      mechanicalBlock: true,
      canary: { kind: "allowed" },
    },
    want: "decided",
  },
  {
    name: "confined deny, event cannot block",
    run: {
      confinement: CONFINED,
      termination: EXITED,
      mechanicalBlock: true,
      canary: { kind: "none" },
    },
    want: "decided",
  },
  {
    name: "confined deny, canary denied",
    run: {
      confinement: CONFINED,
      termination: EXITED,
      mechanicalBlock: true,
      canary: DENIED,
    },
    want: "inconclusive",
  },
  {
    name: "confined deny, canary timed out",
    run: {
      confinement: CONFINED,
      termination: EXITED,
      mechanicalBlock: true,
      canary: { kind: "timed-out", afterMs: 9 },
    },
    want: "inconclusive",
  },
  {
    name: "confined timeout, even with a deny",
    run: {
      confinement: CONFINED,
      termination: TIMED_OUT,
      mechanicalBlock: true,
      canary: DENIED,
    },
    want: "timed-out",
  },
];

describe("answerOf", () => {
  test.each(["not-selected", "denies-anyway"] as const)(
    "a confined deny whose canary is %s is decided",
    (kind) => {
      // Guards: a canary the condition never selects, or one the hook denies
      // without the sandbox too, says nothing against the deny.
      expect(
        answerOf({
          confinement: CONFINED,
          termination: EXITED,
          mechanicalBlock: true,
          canary: { kind },
        }).kind,
      ).toBe("decided");
    },
  );

  test.each(ANSWER_ROWS)("$name → $want", ({ run, want }) => {
    // Guards: a confined deny is the hook's decision only when the canary got
    // through; a timeout is never a decision.
    expect(answerOf(run).kind).toBe(want);
  });

  test("an inconclusive answer carries the canary's exit and first stderr line", () => {
    const a = answerOf({
      confinement: CONFINED,
      termination: EXITED,
      mechanicalBlock: true,
      canary: DENIED,
    });
    expect(a).toEqual({
      kind: "inconclusive",
      why: {
        kind: "fails-under-confinement",
        canary: { exitCode: 2, firstStderrLine: "cannot create" },
      },
    });
  });
});

describe("verdictOf", () => {
  test("a decided answer reports the block; the others report why not", () => {
    expect(verdictOf({ kind: "decided" }, true)).toBe("blocked");
    expect(verdictOf({ kind: "decided" }, false)).toBe("allowed");
    expect(verdictOf({ kind: "timed-out", afterMs: 1 }, true)).toBe(
      "timed-out",
    );
    expect(
      verdictOf(
        { kind: "inconclusive", why: { kind: "canary-timed-out", afterMs: 1 } },
        true,
      ),
    ).toBe("inconclusive");
  });
});
