import { describe, it, expect } from "vitest";
import { budgetShrinkViolations } from "./budget-shrink.mjs";

/**
 * The shrink-only rule of `api-surface/budget.json`, judged against the base
 * branch's copy. Each case has both halves: the planted growth fails, and the
 * legitimate change next to it passes.
 */

const base = {
  entries: {
    ".": { ceiling: 33, grandfathered: ["a", "b"] },
    "./eval": { ceiling: 12, grandfathered: [] },
  },
};

describe("budgetShrinkViolations", () => {
  it("fails when a PR adds an export AND grandfathers it (the count alone cannot see this)", () => {
    const head = {
      entries: {
        ...base.entries,
        ".": { ceiling: 33, grandfathered: ["a", "b", "c"] },
      },
    };
    expect(budgetShrinkViolations(base, head)).toEqual([
      ".: grandfathered may only shrink, but c was added",
    ]);
  });

  it("passes when a grandfathered name is removed", () => {
    const head = {
      entries: { ...base.entries, ".": { ceiling: 33, grandfathered: ["a"] } },
    };
    expect(budgetShrinkViolations(base, head)).toEqual([]);
  });

  it("fails when a ceiling rises, passes when it falls", () => {
    const up = {
      entries: {
        ...base.entries,
        "./eval": { ceiling: 13, grandfathered: [] },
      },
    };
    const down = {
      entries: {
        ...base.entries,
        "./eval": { ceiling: 11, grandfathered: [] },
      },
    };
    expect(budgetShrinkViolations(base, up)).toEqual([
      './eval: ceiling rose from 12 to 13; record it on the row as "raise": { "from": 12, "to": 13, "reason": "..." }',
    ]);
    expect(budgetShrinkViolations(base, down)).toEqual([]);
  });

  describe("a recorded raise", () => {
    const raised = (raise: unknown) => ({
      entries: {
        ...base.entries,
        "./eval": { ceiling: 13, grandfathered: [], raise },
      },
    });

    it("passes when the row records the raise it makes, with a reason", () => {
      // Guards: a deliberate move between entries can land with its reason in the diff.
      expect(
        budgetShrinkViolations(
          base,
          raised({ from: 12, to: 13, reason: "moved from the root" }),
        ),
      ).toEqual([]);
    });

    it("fails when the record does not match the raise, naming the record to write", () => {
      expect(
        budgetShrinkViolations(
          base,
          raised({ from: 11, to: 13, reason: "stale record" }),
        ),
      ).toEqual([
        './eval: ceiling rose from 12 to 13; record it on the row as "raise": { "from": 12, "to": 13, "reason": "..." }',
      ]);
    });

    it("refuses a record with an empty reason", () => {
      expect(() =>
        budgetShrinkViolations(base, raised({ from: 12, to: 13, reason: "" })),
      ).toThrow(/reason/);
    });

    it("does not let a record excuse a grandfathered name", () => {
      const head = {
        entries: {
          ...base.entries,
          ".": {
            ceiling: 33,
            grandfathered: ["a", "b", "c"],
            raise: { from: 33, to: 33, reason: "no" },
          },
        },
      };
      expect(budgetShrinkViolations(base, head)).toEqual([
        ".: grandfathered may only shrink, but c was added",
      ]);
    });
  });

  it("lets a new entry in only with an empty grandfather list", () => {
    const clean = {
      entries: { ...base.entries, "./new": { ceiling: 2, grandfathered: [] } },
    };
    const indebted = {
      entries: {
        ...base.entries,
        "./new": { ceiling: 2, grandfathered: ["x"] },
      },
    };
    expect(budgetShrinkViolations(base, clean)).toEqual([]);
    expect(budgetShrinkViolations(base, indebted)).toEqual([
      "./new: a new entry starts with no grandfathered names (got x)",
    ]);
  });

  it("is silent when nothing changed", () => {
    expect(budgetShrinkViolations(base, base)).toEqual([]);
  });

  describe("renamed entries (v51)", () => {
    const renamedBase = {
      entries: {
        "./claude-code": { ceiling: 10, grandfathered: ["a", "b"] },
        "./adapter": { ceiling: 8, grandfathered: [] },
      },
    };

    it("compares a renamed entry against its old row, so its grandfathered names carry over", () => {
      const head = {
        entries: {
          "./harness/claude-code": { ceiling: 10, grandfathered: ["a", "b"] },
          "./harness/kit": { ceiling: 8, grandfathered: [] },
        },
      };
      expect(budgetShrinkViolations(renamedBase, head)).toEqual([]);
    });

    it("still fails a renamed entry that adds a grandfathered name or raises its ceiling", () => {
      const head = {
        entries: {
          "./harness/claude-code": {
            ceiling: 11,
            grandfathered: ["a", "b", "c"],
          },
        },
      };
      expect(budgetShrinkViolations(renamedBase, head)).toEqual([
        "./harness/claude-code: grandfathered may only shrink, but c was added",
        './harness/claude-code: ceiling rose from 10 to 11; record it on the row as "raise": { "from": 10, "to": 11, "reason": "..." }',
      ]);
    });

    it("still fails a brand-new entry with grandfathered names (only listed renames are mapped)", () => {
      const head = {
        entries: {
          "./hook/testing": { ceiling: 13, grandfathered: ["x"] },
        },
      };
      expect(budgetShrinkViolations(renamedBase, head)).toEqual([
        "./hook/testing: a new entry starts with no grandfathered names (got x)",
      ]);
    });
  });

  describe("unnameable: types a signature uses but no entry exports", () => {
    const withCount = (n: number | undefined) => ({
      entries: {
        ...base.entries,
        "./eval": { ceiling: 12, grandfathered: [], unnameable: n },
      },
    });

    it("fails when the count rises, passes when it holds or falls", () => {
      // Guards: a PR that hides a type a kept signature still uses is refused.
      expect(budgetShrinkViolations(withCount(5), withCount(6))).toEqual([
        expect.stringMatching(/^\.\/eval: unnameable/),
      ]);
      expect(budgetShrinkViolations(withCount(5), withCount(5))).toEqual([]);
      expect(budgetShrinkViolations(withCount(5), withCount(3))).toEqual([]);
    });

    it("fails when the count is dropped from a row that had it", () => {
      // Guards: deleting the field is not a way around the ratchet.
      expect(
        budgetShrinkViolations(withCount(5), withCount(undefined)),
      ).toEqual([expect.stringMatching(/^\.\/eval: "unnameable"/)]);
    });

    it("passes when the base has no count yet (the PR that introduces it)", () => {
      expect(budgetShrinkViolations(base, withCount(9))).toEqual([]);
    });

    const raised = (raise: { from: number; to: number }) => ({
      entries: {
        ...base.entries,
        "./eval": {
          ceiling: 12,
          grandfathered: [],
          unnameable: 6,
          unnameableRaise: { ...raise, reason: "another entry owns the type" },
        },
      },
    });

    it("passes a rise recorded on the row with its exact from and to", () => {
      // Guards: a type another entry owns can be named, with its reason in the diff.
      expect(
        budgetShrinkViolations(withCount(5), raised({ from: 5, to: 6 })),
      ).toEqual([]);
    });

    it("fails a rise without a record, and names the record", () => {
      // Guards: the refusal tells the author the one way through.
      expect(budgetShrinkViolations(withCount(5), withCount(6))).toEqual([
        expect.stringContaining(
          '"unnameableRaise": { "from": 5, "to": 6, "reason": "..." }',
        ),
      ]);
    });

    it("fails a rise whose record has the wrong from or to", () => {
      // Guards: a stale record from an earlier raise cannot excuse a new one.
      for (const raise of [
        { from: 4, to: 6 },
        { from: 5, to: 7 },
      ])
        expect(budgetShrinkViolations(withCount(5), raised(raise))).toEqual([
          expect.stringMatching(/^\.\/eval: unnameable/),
        ]);
    });
  });
});
