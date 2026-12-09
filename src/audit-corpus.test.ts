/**
 * How src/audit-corpus.ts reduces an `audit --json` report to units of
 * kind × count: a printed line by its leading count, a ring's groups whole,
 * advisory lines and rings never, a leaderboard's plugins by directory.
 */
import { describe, expect, it } from "vitest";

import {
  findingOf,
  ROOT_UNIT,
  unitsOf,
  type AuditOutput,
} from "./audit-corpus.js";

const TRIFECTA = "2 of 5 units can read data, reach the web, and run commands";
const ADVISORY = "3 agents inherit all tools (advisory)";

const ROOT_AUDIT: AuditOutput = {
  meta: { kind: "audit" },
  score: {
    overall: 80,
    grade: "B",
    categories: [
      {
        key: "Structure",
        findings: ["1 dead dir", ADVISORY],
        advisoryFindings: [ADVISORY],
      },
      {
        key: "Safety",
        findings: [TRIFECTA, "a, b: no `tools:` line → list the tools"],
        groups: [
          {
            problem: "no `tools:` line",
            edit: "list the tools",
            names: ["a", "b"],
          },
        ],
      },
      { key: "Tested", advisory: true, findings: ["4 untested surfaces"] },
    ],
  },
};

describe("findingOf", () => {
  it("reads the leading count and drops the fix and the numbers", () => {
    // Guards: a count that moves is a count change, not a new kind.
    expect(findingOf(`${TRIFECTA} → fix it`, "Safety")).toEqual({
      ring: "Safety",
      kind: "units can read data, reach the web, and run commands",
      count: 2,
    });
  });

  it("counts a line without a number once and keeps a digit inside a name", () => {
    expect(
      findingOf("`allowed-tools:` pre-approves `Bash(python3 *)`"),
    ).toEqual({
      kind: "`allowed-tools:` pre-approves `Bash(python3 *)`",
      count: 1,
    });
  });
});

describe("unitsOf", () => {
  it("keeps a root audit's graded lines and groups, never its advisory ones", () => {
    const unit = unitsOf(ROOT_AUDIT, "/corpus/x")[ROOT_UNIT];
    // Guards: an advisory line or ring never becomes an expected finding.
    expect(unit?.findings.map((f) => [f.ring, f.kind, f.count])).toEqual([
      ["Safety", "no `tools:` line", 2],
      ["Safety", "units can read data, reach the web, and run commands", 2],
      ["Structure", "dead dir", 1],
    ]);
  });

  it("keys a leaderboard's plugins by directory and drops advisory issues", () => {
    const plugins = [
      {
        dir: "/corpus/x/plugins/p",
        issues: ["1 dead hook", "1 dead hook", ADVISORY],
        score: 85,
        grade: "B",
      },
    ];
    expect(
      unitsOf({ meta: { kind: "leaderboard" }, plugins }, "/corpus/x"),
    ).toEqual({
      "plugins/p": {
        grade: "B",
        score: 85,
        findings: [{ kind: "dead hook", count: 2 }],
      },
    });
  });
});
