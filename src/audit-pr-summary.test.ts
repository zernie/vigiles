/**
 * The PR-comment audit section (#474), rendered from the versioned AuditReport
 * and never from terminal text. Pure: a hand-built report in, markdown out.
 *
 * What is held here is the CONTRACT the Action relies on: the marker it looks
 * for, the four graded rings, the advisory rings marked as such, the top fixes
 * ranked by the points the verdict engine computed, the per-ring change against
 * the PR base, and the line saying what this headless read did not run.
 */
import { it, expect } from "vitest";
import {
  AUDIT_SUMMARY_MARKER,
  AUDIT_SUMMARY_MAX_CHARS,
  parseBaseAudit,
  renderAuditPrSummary,
  type BaseAudit,
} from "./audit-pr-summary.js";
import {
  AUDIT_SCHEMA_VERSION,
  buildAuditReport,
  type AuditReport,
} from "./audit-report.js";
import type { CategoryScore } from "./audit-score.js";
import { groupLine } from "./core/finding-groups.js";
import type { Recommendation } from "./optimize.js";
import { scanPlugin } from "./scan.js";
import type { HarnessAdapter } from "./core/adapter.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applyRules } from "./core/apply-rules.js";
import { defaultSeverities } from "./core/rule.js";
import { ruleResolver } from "./overrides.js";
import { RULES, RULE_GROUPS } from "./rules/index.js";
import { diskView } from "./host/disk-view.io.js";

/** A real report off a real scan of an empty directory; tests set what they read. */
function cleanReport(adapter: HarnessAdapter): AuditReport {
  const dir = mkdtempSync(join(tmpdir(), "vigiles-pr-summary-"));
  try {
    const { layout, dialect } = adapter;
    return buildAuditReport(
      applyRules(
        RULES,
        RULE_GROUPS,
        ruleResolver(defaultSeverities(RULES)),
        scanPlugin(diskView(dir), layout, dialect),
      ),
      { harness: layout.name, vigilesVersion: "0.0.0-test" },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ring = (
  key: CategoryScore["key"],
  score: number | null,
  extra: Partial<CategoryScore> = {},
): CategoryScore => ({ key, score, weight: 1, findings: [], ...extra });

const rec = (surface: string, fix: string): Recommendation => ({
  surface,
  action: "fix",
  rationale: `${surface} is broken`,
  fix,
  detector: "broken-ref",
  confidence: "likely",
});

/** Head: C · 74, Safety 82, four fixes worth 2 / 9 / 5 / 1 points. */
function headReport(adapter: HarnessAdapter): AuditReport {
  const base = cleanReport(adapter);
  return {
    ...base,
    score: {
      overall: 74,
      grade: "C",
      empty: false,
      instructionsOnly: false,
      categories: [
        ring("Truthfulness", 100),
        ring("Triggering", 90),
        ring("Structure", 70),
        ring("Safety", 82),
        ring("Tested", 40, { advisory: true }),
        ring("Evaluated", null, { advisory: true, notMeasured: true }),
      ],
    },
    recommendations: [
      rec("skills/alpha", "fix alpha"),
      rec("skills/bravo", "fix bravo"),
      rec("agents/charlie", "fix charlie"),
      rec("hooks/delta", "fix delta"),
    ],
    verdict: {
      ...base.verdict,
      grade: "C",
      perRecommendation: [
        { index: 0, pointsIfFixed: 2 },
        { index: 1, pointsIfFixed: 9 },
        { index: 2, pointsIfFixed: 5 },
        { index: 3, pointsIfFixed: 1 },
      ],
    },
  };
}

/** The PR base: B · 85, Safety 90, Structure 60 (so Structure improved). */
const BASE: BaseAudit = {
  kind: "report",
  score: {
    overall: 85,
    grade: "B",
    categories: [
      { key: "Truthfulness", score: 100 },
      { key: "Triggering", score: 90 },
      { key: "Structure", score: 60 },
      { key: "Safety", score: 90 },
      { key: "Tested", score: 40 },
      { key: "Evaluated", score: null },
    ],
  },
};

/** A ring's badge alt text: its plain value, as a reader without images sees it. */
const lineFor = (md: string, key: string): string =>
  new RegExp(`!\\[${key}[^\\]]*\\]`).exec(md)?.[0] ?? "";

sharedSuite("ring badges", (adapter) => {
  it("colours a graded ring by its band, an advisory one grey", () => {
    const md = renderAuditPrSummary(headReport(adapter), { kind: "none" });
    const url = (key: string): string =>
      new RegExp(`!\\[${key}[^\\]]*\\]\\(([^)]+)\\)`).exec(md)?.[1] ?? "";
    // Structure 70 is a C, Truthfulness 100 an A: different bands, different colours.
    expect(url("Structure").endsWith("-yellow")).toBe(true);
    expect(url("Truthfulness").endsWith("-brightgreen")).toBe(true);
    expect(url("Tested").endsWith("-lightgrey")).toBe(true);
    // A dash in the value would end the badge's label segment early.
    expect(url("Tested")).not.toMatch(/\(advisory\)/);
  });
});

sharedSuite("renderAuditPrSummary", (adapter) => {
  it("starts with the marker the Action looks for", () => {
    const md = renderAuditPrSummary(headReport(adapter), { kind: "none" });
    expect(md.startsWith(AUDIT_SUMMARY_MARKER)).toBe(true);
  });

  it("states the grade and the overall score", () => {
    const md = renderAuditPrSummary(headReport(adapter), { kind: "none" });
    expect(md).toContain("**C**");
    expect(md).toContain("74");
  });

  it("lists the four graded rings, and marks the two advisory ones", () => {
    const md = renderAuditPrSummary(headReport(adapter), { kind: "none" });
    for (const key of ["Truthfulness", "Triggering", "Structure", "Safety"]) {
      expect(lineFor(md, key)).not.toBe("");
      expect(lineFor(md, key)).not.toContain("advisory");
    }
    expect(lineFor(md, "Tested")).toContain("advisory");
    expect(lineFor(md, "Evaluated")).toContain("advisory");
    // A ring this run never measured is not printed as a number.
    expect(lineFor(md, "Evaluated")).toContain("not measured");
  });

  it("shows the three fixes worth the most points, best first", () => {
    const md = renderAuditPrSummary(headReport(adapter), { kind: "none" });
    const top = md.slice(0, md.indexOf("<details>"));
    const order = ["skills/bravo", "agents/charlie", "skills/alpha"].map((s) =>
      top.indexOf(s),
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(top).not.toContain("hooks/delta");
    expect(top).toContain("fix bravo");
    expect(top).toContain("+9");
  });

  it("keeps every fix in a collapsed list, so nothing is dropped", () => {
    const md = renderAuditPrSummary(headReport(adapter), { kind: "none" });
    const details = md.slice(md.indexOf("<details>"));
    for (const s of ["alpha", "bravo", "charlie", "delta"])
      expect(details).toContain(`fix ${s}`);
  });

  it("says this was the headless read and names what did not run", () => {
    const md = renderAuditPrSummary(headReport(adapter), { kind: "none" });
    expect(md).toContain("npx vigiles audit");
    expect(md).toMatch(/MCP/);
    expect(md).toMatch(/trigger rate/i);
    expect(md).toMatch(/ESLint/);
  });
});

sharedSuite("renderAuditPrSummary — the PR base", (adapter) => {
  it("with no base, says nothing about one", () => {
    const md = renderAuditPrSummary(headReport(adapter), { kind: "none" });
    expect(md).not.toMatch(/\bbase\b/i);
    expect(md).not.toMatch(/[▲▼]/);
  });

  it("with a base, shows each ring's change and the overall change", () => {
    const md = renderAuditPrSummary(headReport(adapter), BASE);
    expect(lineFor(md, "Safety")).toContain("90 → 82 ▼");
    expect(lineFor(md, "Structure")).toContain("60 → 70 ▲");
    expect(lineFor(md, "Truthfulness")).not.toMatch(/[▲▼]/);
    expect(md).toContain("85 → 74 ▼");
    expect(md).toContain("B → C");
  });

  it("with a base at the same grade and score, says it is unchanged, with no arrow", () => {
    const head = headReport(adapter);
    if (head.score.grade === null)
      throw new Error("the head fixture is graded");
    const md = renderAuditPrSummary(head, {
      kind: "report",
      score: {
        ...(BASE.kind === "report" ? BASE.score : { categories: [] }),
        overall: head.score.overall,
        grade: head.score.grade,
      },
    });
    const title = md.split("\n").find((l) => l.startsWith("###")) ?? "";
    expect(title).toMatch(/unchanged/);
    expect(title).not.toMatch(/[▲▼]/);
  });

  it("with a base that could not be audited, shows the current grade and why", () => {
    const md = renderAuditPrSummary(headReport(adapter), {
      kind: "unavailable",
      why: "the PR base has no harness to audit",
    });
    expect(md).toContain("**C**");
    expect(md).toContain("the PR base has no harness to audit");
    expect(md).not.toMatch(/[▲▼]/);
  });
});

sharedSuite("renderAuditPrSummary — what to fix", (adapter) => {
  it("with no fix list, lists the graded rings' own findings, worst ring first", () => {
    const head = headReport(adapter);
    const md = renderAuditPrSummary(
      {
        ...head,
        recommendations: [],
        verdict: { ...head.verdict, perRecommendation: [] },
        score: {
          ...head.score,
          categories: [
            ring("Structure", 90, { findings: ["structure finding"] }),
            ring("Safety", 60, { findings: ["safety finding"] }),
            ring("Tested", 10, {
              advisory: true,
              findings: ["advisory finding"],
            }),
          ],
        },
      },
      { kind: "none" },
    );
    const top = md.slice(0, md.indexOf("<details>"));
    expect(top.indexOf("safety finding")).toBeGreaterThan(-1);
    expect(top.indexOf("safety finding")).toBeLessThan(
      top.indexOf("structure finding"),
    );
    expect(md).not.toContain("advisory finding");
  });

  it("a clean report says there is nothing to fix", () => {
    const clean = cleanReport(adapter);
    const md = renderAuditPrSummary(clean, { kind: "none" });
    expect(md.startsWith(AUDIT_SUMMARY_MARKER)).toBe(true);
    expect(md).not.toContain("<details>");
  });
});

/** The head report with no fix list, so the section lists the rings' findings. */
function findingsOnly(
  adapter: HarnessAdapter,
  categories: readonly CategoryScore[],
): AuditReport {
  const head = headReport(adapter);
  return {
    ...head,
    recommendations: [],
    verdict: { ...head.verdict, perRecommendation: [] },
    score: { ...head.score, categories: [...categories] },
  };
}

sharedSuite("renderAuditPrSummary — finding groups", (adapter) => {
  it("shows each finding group once, its units with it, never also as a bullet", () => {
    const groups = ["one", "two"].map((k) => ({
      problem: `problem ${k}`,
      edit: `edit ${k}`,
      names: [`${k}-a`, `${k}-b`],
    }));
    const md = renderAuditPrSummary(
      findingsOnly(adapter, [
        ring("Safety", 60, {
          // A ring carries each group both ways: the parts, and the
          // one-line form for surfaces that print strings.
          findings: groups.map(groupLine),
          groups,
        }),
      ]),
      { kind: "none" },
    );
    for (const g of groups) {
      expect(md.split(g.problem)).toHaveLength(2);
      expect(md.split(g.edit)).toHaveLength(2);
      for (const n of g.names) expect(md.split(n)).toHaveLength(2);
      // Problem, fix and units sit in their own cells of one table row.
      const row = md.split("\n").find((l) => l.includes(g.problem)) ?? "";
      const cells = row
        .split("|")
        .map((c) => c.trim())
        .filter((c) => c !== "");
      expect(cells.indexOf(g.problem)).toBeGreaterThan(-1);
      expect(cells.indexOf(g.edit)).toBeGreaterThan(cells.indexOf(g.problem));
    }
  });

  it("folds findings past the first few, dropping none", () => {
    const groups = Array.from({ length: 12 }, (_, i) => ({
      problem: `problem ${String(i)}`,
      edit: `edit ${String(i)}`,
      names: [`unit${String(i)}`],
    }));
    const md = renderAuditPrSummary(
      findingsOnly(adapter, [
        ring("Safety", 60, { findings: groups.map(groupLine), groups }),
      ]),
      { kind: "none" },
    );
    const open = md.indexOf("<details>");
    expect(open).toBeGreaterThan(-1);
    for (const g of groups) expect(md).toContain(g.problem);
    expect(md.slice(0, open)).toContain(groups[0]?.problem ?? "∅");
    expect(md.slice(0, open)).not.toContain(groups[11]?.problem ?? "∅");
  });
});

sharedSuite("renderAuditPrSummary — group budget", (adapter) => {
  it("stays within its budget however many groups, and says how many it left out", () => {
    const groups = Array.from({ length: 1000 }, (_, i) => ({
      problem: `\`allowed-tools:\` pre-approves \`mcp__server_${String(i)}__tool\`, a trifecta leg`,
      edit: "drop the pre-approval",
      names: [`skill-${String(i)}`],
    }));
    const md = renderAuditPrSummary(
      findingsOnly(adapter, [
        ring("Safety", 40, { findings: groups.map(groupLine), groups }),
      ]),
      { kind: "none" },
    );
    expect(md.length).toBeLessThanOrEqual(AUDIT_SUMMARY_MAX_CHARS);
    expect(md).toMatch(/and \d+ more/);
    expect(md.trimEnd().split("\n").at(-1)).toContain("npx vigiles audit");
  });
});

sharedSuite(
  "renderAuditPrSummary — ring findings and short fix lists",
  (adapter) => {
    it("keeps a table row one row when a finding holds a pipe or a newline", () => {
      const groups = [{ problem: "a | b\nc", edit: "e", names: ["u"] }];
      const md = renderAuditPrSummary(
        findingsOnly(adapter, [
          ring("Safety", 60, { findings: groups.map(groupLine), groups }),
        ]),
        { kind: "none" },
      );
      const row = md.split("\n").find((l) => l.includes("a \\| b")) ?? "";
      expect(row).toContain("c");
      expect(row.endsWith("|")).toBe(true);
    });

    it("shows every finding of a ring, the first beside its name", () => {
      const md = renderAuditPrSummary(
        findingsOnly(adapter, [
          ring("Structure", 70, { findings: ["first", "second"] }),
        ]),
        { kind: "none" },
      );
      const lines = md.split("\n");
      const title = lines.find((l) => l.includes("**Structure**")) ?? "";
      expect(title).toContain("first");
      expect(lines.filter((l) => l.includes("second"))).toHaveLength(1);
      expect(title).not.toContain("second");
    });

    it("with no more fixes than the top shows, lists them once and folds nothing", () => {
      const head = headReport(adapter);
      const kept = head.recommendations.slice(0, 2);
      const md = renderAuditPrSummary(
        {
          ...head,
          recommendations: kept,
          verdict: {
            ...head.verdict,
            // Points are keyed by index into `recommendations`.
            perRecommendation: head.verdict.perRecommendation.filter(
              (p) => p.index < kept.length,
            ),
          },
        },
        { kind: "none" },
      );
      expect(md).not.toContain("<details>");
      for (const r of kept) expect(md.split(r.fix)).toHaveLength(2);
    });
  },
);

sharedSuite("parseBaseAudit", (adapter) => {
  // A real `audit --json` of an empty folder: not scored, so no base.
  const unscored = cleanReport(adapter);
  // A real report with a grade.
  const graded = headReport(adapter);

  it("reads a real audit --json report as the base", () => {
    expect(parseBaseAudit(JSON.stringify(graded)).kind).toBe("report");
  });

  it("a missing file is a base that could not be audited, not an error", () => {
    expect(parseBaseAudit(undefined).kind).toBe("unavailable");
  });

  it("text that is not JSON is unavailable, with a reason", () => {
    const base = parseBaseAudit("Detected harness: x\n");
    expect(base).toMatchObject({ kind: "unavailable" });
  });

  it("a report from another schema version is not compared", () => {
    const other = {
      ...graded,
      meta: { ...graded.meta, schemaVersion: AUDIT_SCHEMA_VERSION + 1 },
    };
    expect(parseBaseAudit(JSON.stringify(other)).kind).toBe("unavailable");
  });

  it("a base with nothing to audit is unavailable, and says so", () => {
    // Guards: an empty base compared as if it had been graded (#1098).
    const base = parseBaseAudit(JSON.stringify(unscored));
    expect(base.kind).toBe("unavailable");
    expect(base.kind === "unavailable" ? base.why : "").toMatch(/harness/);
  });

  it("a base with surfaces but nothing graded is unavailable too", () => {
    // An LSP-only plugin: not empty, yet no grade to compare against (#1098).
    const lspOnly = {
      ...unscored,
      score: {
        ...unscored.score,
        empty: false,
        notScored: { kind: "lsp-only" },
      },
    };
    // Guards: a null grade read as a number and compared as a base.
    expect(parseBaseAudit(JSON.stringify(lspOnly)).kind).toBe("unavailable");
  });
});

sharedSuite("renderAuditPrSummary — size", (adapter) => {
  // Codex on #480: GitHub refuses a comment over 65,536 characters, and this
  // section shares the sticky comment with the command's log. A repo with
  // thousands of findings must still get its grade on the PR.
  it("stays within its budget however many findings, and says how many it left out", () => {
    const head = headReport(adapter);
    const many = Array.from({ length: 2000 }, (_, i) =>
      rec(`skills/s${String(i)}`, `fix ${"x".repeat(400)} ${String(i)}`),
    );
    const md = renderAuditPrSummary(
      {
        ...head,
        recommendations: many,
        verdict: {
          ...head.verdict,
          perRecommendation: many.map((_, index) => ({
            index,
            pointsIfFixed: 1,
          })),
        },
      },
      { kind: "none" },
    );
    expect(md.length).toBeLessThanOrEqual(AUDIT_SUMMARY_MAX_CHARS);
    expect(md).toContain("**C**");
    // The closing line (how to see the rest locally) survives the cut.
    expect(md.trimEnd().split("\n").at(-1)).toContain("npx vigiles audit");
    expect(md).toMatch(/and \d+ more/);
  });
});
