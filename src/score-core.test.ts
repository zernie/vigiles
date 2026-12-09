/**
 * The per-class cap (#1100): one repeated root cause costs at most what one
 * class of breakage costs, so N copies of a finding cannot floor a repo the
 * way 80 copies of one retired tool name used to (−640, Structure 0).
 */
import { describe, it, expect } from "vitest";
import {
  CONFIDENT_BREAKAGE_CAP,
  SKILL_REFS_GRADED,
  W_CLASS_MAX,
  W_DANGLING_REF,
  computeIntegrityScore,
  deductionCost,
  headline,
  ringDeductions,
} from "./score-core.js";
import { FINDINGS, reportWith } from "./score-fixtures.test-support.js";

const structureScore = (n: number): number =>
  computeIntegrityScore(
    ringDeductions(reportWith([FINDINGS["dead-tool"](n)])).Structure,
  ).score;

describe("a finding class is charged at most W_CLASS_MAX", () => {
  it("one finding still costs its full weight", () => {
    // Guards: the cap must not soften a single real breakage.
    expect(structureScore(1)).toBe(100 - W_DANGLING_REF);
  });

  it("many findings of one class cost the class cap, not n × weight", () => {
    // Guards: 80 copies of one root cause flooring the ring at 0 (#1100).
    expect(structureScore(80)).toBe(100 - W_CLASS_MAX);
    expect(structureScore(80)).toBeGreaterThan(0);
  });

  it("the cap is per class: two classes in one ring still add up", () => {
    const rows = ringDeductions(
      reportWith([FINDINGS["dead-tool"](80), FINDINGS["hook-block"](80)]),
    ).Structure;
    // Guards: a global cap that would hide a second, independent breakage.
    expect(computeIntegrityScore(rows).score).toBe(100 - 2 * W_CLASS_MAX);
  });

  it("the cost the ranking reads is the capped cost", () => {
    const row = ringDeductions(reportWith([FINDINGS["dead-tool"](80)]))
      .Structure.filter((d) => d.id === "dead-tool")
      .at(0);
    // Guards: the verdict ranking and the score disagreeing about a row's cost.
    expect(row && deductionCost(row)).toBe(W_CLASS_MAX);
  });

  it("one wrong name copied into many agents is one root cause", () => {
    const sameName = reportWith([
      {
        agents: Array.from({ length: 80 }, (_, i) => ({
          name: `a${String(i)}`,
          path: `agents/a${String(i)}.md`,
          tools: ["Read", "LS"],
          toolIssues: [{ tool: "LS" }],
          mcpToolIssues: [],
          disallowedToolIssues: [],
        })),
      },
    ]);
    const rows = ringDeductions(sameName).Structure;
    // Guards: 80 copies of one name charged as 80 defects (#1100), while
    // 80 DISTINCT dead names (the test above) still cost the full class cap.
    expect(computeIntegrityScore(rows).score).toBe(100 - W_DANGLING_REF);
  });

  it("a dead surface still caps the headline below the healthy band", () => {
    const h = headline(reportWith([FINDINGS["dead-tool"](1)]));
    // Guards: the per-class cap loosening the confident-breakage cap.
    expect(h.overall).toBe(CONFIDENT_BREAKAGE_CAP);
  });
});

describe("a near-miss sibling-skill name is never scored (#1106)", () => {
  it("charges nothing however many there are, until its precision is measured", () => {
    const r = reportWith([FINDINGS["skill-ref"](13)]);
    // Guards: an unmeasured fuzzy match entering the grade (measured-before-it-counts).
    expect(SKILL_REFS_GRADED).toBe(false);
    expect(headline(r).overall).toBe(100);
  });
});

describe("an undeclared plain MCP server is advisory (#1107)", () => {
  it("charges nothing: the server may come from the user's or project's config", () => {
    const r = reportWith([]);
    const withMcp = reportWith([
      {
        agents: [
          {
            name: "a",
            path: "agents/a.md",
            tools: ["mcp__context7__get"],
            toolIssues: [],
            mcpToolIssues: [{ tool: "mcp__context7__get", server: "context7" }],
            disallowedToolIssues: [],
          },
        ],
      },
    ]);
    // Guards: a run-time-resolvable name scored as provably dead (#1107).
    expect(headline(withMcp).overall).toBe(headline(r).overall);
    expect(headline(withMcp).cap.kind).toBe("none");
  });
});

describe("the class cap on a row's own points", () => {
  it("caps a points override like any other cost", () => {
    // Guards: the cap holds for every way a row computes its cost, so a
    // future `points` row cannot cost more than one class may.
    expect(
      deductionCost({
        id: "unclaimed",
        n: 1,
        weight: 0,
        points: W_CLASS_MAX + 40,
        label: "x",
        caps: false,
      }),
    ).toBe(W_CLASS_MAX);
  });
});
