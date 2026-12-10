/**
 * Category-scoring suite (vitest): pure over a hand-built ScanReport (no fs/model)
 * — each finding buckets into the right deterministic category, the overall
 * excludes n/a categories, an empty machine is empty (but an instruction-only
 * repo is NOT), and the formatter renders rings + the overall. Safety is fed by
 * the STATIC lethal-trifecta check (the EXECUTING disaster-battery is still not
 * an `audit` ring).
 *
 * Tested and Evaluated are two rings on purpose (defect #9): a harness and an
 * eval differ on cost, cadence and the question they answer, and `Evaluated` has
 * a THIRD state (`not measured`) that must stay distinguishable from a measured 0.
 */
import { describe, it, expect } from "vitest";
import {
  auditScore,
  categoryScoreLabel,
  formatAuditScore,
  gradedRingSum,
  ringBandScore,
  ringsAddUp,
} from "./audit-score.js";
import {
  CONFIDENT_BREAKAGE_CAP,
  headline,
  SKILL_REFS_GRADED,
} from "./score-core.js";
import {
  CLEAN_REPORT,
  FINDINGS,
  instructionsOnly,
  reportWith,
  scoringSweep,
} from "./score-fixtures.test-support.js";
import type { CategoryScore } from "./audit-score.js";
import type { ScanAgent, ScanReport } from "./scan.js";
import type { StampReading } from "./core/compiled-stamp.js";

/** One hand-written hook line, as the inventory records it. */
const HAND_WRITTEN_LINE = {
  harness: { name: "test-harness", pluginRootToken: "$ROOT" },
  source: "loaded",
  event: "Stop",
  command: "echo done",
  line: { kind: "hand-written" },
} as const;

/** A report whose only surface is that line (#199). */
const HOOKS_ONLY = makeReport({
  commands: 0,
  mcp: false,
  hookInventory: [HAND_WRITTEN_LINE],
});

/** A clean, loaded report; override fields per test. */
function makeReport(over: Partial<ScanReport> = {}): ScanReport {
  return {
    dir: "/x",
    instructions: null,
    // 🔴 ONE skill, not zero — and it is the fixture's whole point. `triggering()`
    // answers an empty `skills` list with `null` (#240: a score over nothing is not
    // a score), so a fixture with no skill could no longer assert "100 on every
    // category" without asserting the very lie that guard exists to stop. The skill
    // is `userInvoked` so `trifectaExposure` still counts 0 assessable surfaces and
    // the Safety ring stays n/a, which is what the assertion below reads.
    skills: [
      {
        name: "clean",
        hasDescription: true,
        allowedTools: [],
        userInvoked: true,
      },
    ] as unknown as ScanReport["skills"],
    agents: [],
    hooks: [],
    hookInventory: [],
    handWrittenHooks: [],
    staleHooks: [],
    commands: 1, // a surface, so it's not the empty machine
    mcp: false,
    hookEventIssues: [],
    frontmatterIssues: [],
    frontmatterValueIssues: [],
    skillMetaIssues: [],
    mcpIssues: [],
    mcpHookIssues: [],
    descriptionOverlaps: [],
    descriptionBudgetIssues: [],
    trifectaFindings: [],
    skillFenceIssues: [],
    instructionImportIssues: [],
    pluginLayoutIssues: [],
    unclaimedSurfaces: [],
    delegationTrifecta: [],
    hookBlockFindings: [],
    hookMatcherFindings: [],
    malformedFrontmatter: [],
    warnings: [],
    untested: 0,
    puritySummary: { pure: 0, bounded: 0, unrestricted: 0 },
    ...over,
  } as ScanReport;
}

const cat = (s: ReturnType<typeof auditScore>, key: string) =>
  s.categories.find((c) => c.key === key);

/** `cat`, but it fails loudly instead of yielding `undefined` — for assertions
 *  that pass the ring itself to a helper (no non-null assertions in tests). */
const ring = (s: ReturnType<typeof auditScore>, key: string): CategoryScore => {
  const c = cat(s, key);
  if (!c) throw new Error(`no ${key} ring`);
  return c;
};

describe("auditScore", () => {
  it("a clean report scores 100 on every (deterministic) category", () => {
    const s = auditScore(makeReport());
    expect(cat(s, "Truthfulness")?.score).toBe(100);
    expect(cat(s, "Triggering")?.score).toBe(100);
    expect(cat(s, "Structure")?.score).toBe(100);
    expect(cat(s, "Tested")?.score).toBe(100);
    // No tool-bearing surface (no agents, no model-invocable skills) → Safety n/a.
    expect(cat(s, "Safety")?.score).toBeNull();
    expect(s.overall).toBe(100);
    expect(s.grade).toBe("A");
  });

  it("has six rings — Safety fed by the static lethal-trifecta check, Tested and Evaluated split", () => {
    const keys = auditScore(makeReport()).categories.map((c) => c.key);
    expect(keys).toEqual([
      "Truthfulness",
      "Triggering",
      "Structure",
      "Safety",
      "Tested",
      "Evaluated",
    ]);
  });

  it("shows a skill naming a missing sibling on Truthfulness, as the switch grades it (#448)", () => {
    const s = auditScore(makeReport({ skillRefIssues: ["a names b"] }));
    const line = cat(s, "Truthfulness")?.findings.find((f) =>
      f.includes("sibling skill"),
    );
    // Guards: the decision taken on #448 staying taken — off, it is shown and
    // charged nowhere; on, it costs the same in the ring and the headline.
    if (SKILL_REFS_GRADED) {
      expect(cat(s, "Truthfulness")?.score).toBe(92);
      expect(s.overall).toBe(92);
    } else {
      expect(cat(s, "Truthfulness")?.score).toBe(100);
      expect(s.overall).toBe(100);
      expect(line?.endsWith("(experimental: precision not measured)")).toBe(
        true,
      );
    }
    expect(cat(s, "Structure")?.score).toBe(100);
  });

  it("buckets a description overlap + no-description into Triggering; overall summed", () => {
    const s = auditScore(
      makeReport({
        skills: [
          {
            name: "a",
            hasDescription: false,
            allowedTools: [],
            userInvoked: false,
          },
        ] as unknown as ScanReport["skills"],
        descriptionOverlaps: [
          { a: "x", b: "y", ncd: 0.1 },
        ] as unknown as ScanReport["descriptionOverlaps"],
      }),
    );
    // -10 (no-desc) -8 (overlap) = 82, in the ring AND the headline overall.
    expect(cat(s, "Triggering")?.score).toBe(82);
    expect(cat(s, "Triggering")?.findings.length).toBe(2);
    expect(s.overall).toBe(82);
  });

  it("the headline overall is SUMMED across categories, not the ring average", () => {
    // A plugin whose only issues are in Structure (three agents each naming a
    // different tool that doesn't exist, −8 apiece = −24) shows Structure 76 in
    // the breakdown AND overall 76 — averaging the four rings would dilute that
    // to ~94 and hide the real broken-contract problem.
    const agent = (tool: string) => ({
      name: tool,
      path: `agents/${tool}.md`,
      tools: [tool],
      toolIssues: [{ tool, suggestion: "Glob" }],
      mcpToolIssues: [],
      disallowedToolIssues: [],
      purity: "unrestricted" as const,
      effectBuckets: { readOnly: [], sideEffecting: [], unknown: [] },
    });
    const s = auditScore(
      makeReport({
        agents: ["Ghost", "Phantom", "Spectre"].map(
          agent,
        ) as unknown as ScanReport["agents"],
      }),
    );
    expect(cat(s, "Structure")?.score).toBe(76); // -3*8
    expect(cat(s, "Truthfulness")?.score).toBe(100);
    expect(cat(s, "Triggering")?.score).toBe(100);
    expect(s.overall).toBe(76); // summed, NOT averaged to ~94
    expect(s.grade).toBe("C");
  });

  it("a misplaced-plugin-dir deduction lands on the Structure ring (rings sum to the headline)", () => {
    // Regression: pluginLayoutIssues (e.g. `skills/` nested inside `.claude-plugin/`
    // where the harness can't load it) is graded in the overall but was attributed to
    // NO ring — so a real F could show Structure/Safety adding to less than the
    // headline, leaving an unexplained score (Codex P2 on the davila7 demo fixture).
    const s = auditScore(
      makeReport({
        pluginLayoutIssues: [
          { dir: "skills", message: "skills/ is inside .claude-plugin/" },
        ],
      }),
    );
    // −10 (W_NO_DESCRIPTION) shows on Structure and the ring sums to 90. A
    // functional dir misplaced inside `.claude-plugin/` is INVISIBLE to the
    // harness, i.e. a dead surface: the ring keeps its number and is marked,
    // and the headline is capped below the healthy band.
    // Guards: the misplaced dir is charged on its ring and caps only the headline.
    expect(cat(s, "Structure")?.score).toBe(90);
    expect(cat(s, "Structure")?.deadSurface).toBe(true);
    expect(cat(s, "Structure")?.findings.some((f) => /misplaced/.test(f))).toBe(
      true,
    );
    expect(s.overall).toBe(89);
    expect(s.cap).toEqual({ summed: 90, at: 89 });
  });

  it("inherit-all (no tool contract) is ADVISORY — shown on Structure, never graded", () => {
    // Decision (2026-06-28): omitting the `tools:` line is a near-universal,
    // legitimate authoring style (an OSS sweep of 122 real plugins found 109 whose
    // ONLY finding was this), so it must not drag the grade — a least-privilege
    // NUDGE, not breakage. See reportDeductions / scoreReport for the rationale.
    const agent = {
      name: "a",
      path: "p",
      tools: null,
      toolIssues: [],
      mcpToolIssues: [],
      disallowedToolIssues: [],
      purity: "unrestricted" as const,
      effectBuckets: { readOnly: [], sideEffecting: [], unknown: [] },
    };
    const s = auditScore(
      makeReport({
        agents: Array.from(
          { length: 6 },
          () => agent,
        ) as unknown as ScanReport["agents"],
      }),
    );
    // Structure stays clean (not graded) but the note is still surfaced.
    expect(cat(s, "Structure")?.score).toBe(100);
    expect(
      cat(s, "Structure")?.findings.some(
        (f) => f.includes("inherit all tools") && f.includes("advisory"),
      ),
    ).toBe(true);
    expect(s.overall).toBe(100);
    expect(s.grade).toBe("A");
  });

  it("untested surfaces are ADVISORY — shown on Tested, but never drag the grade", () => {
    const s = auditScore(makeReport({ untested: 3 }));
    expect(cat(s, "Tested")?.score).toBe(91); // -9, shown
    expect(cat(s, "Tested")?.advisory).toBe(true);
    expect(cat(s, "Structure")?.score).toBe(100);
    // the overall ignores the advisory Tested ring — a clean-but-untested repo is A
    expect(s.overall).toBe(100);
    expect(s.grade).toBe("A");
    // The finding names the testbud-native tier, not a bare "untested" (honesty),
    // and names the DETERMINISTIC tier specifically — no "test/eval" slash, which
    // spanned two prescriptions three orders of magnitude apart in one sentence.
    expect(
      cat(s, "Tested")?.findings.some((f) => /testbud harness/.test(f)),
    ).toBe(true);
    expect(
      cat(s, "Tested")?.findings.some((f) => f.includes("test/eval")),
    ).toBe(false);
  });

  it("own-test signal contextualizes Tested — never reads as 'you don't test'", () => {
    // A repo with its OWN tests + surfaces testbud doesn't cover → the ring stays
    // advisory, but adds an honest "your own tests count, testbud-native is optional".
    const s = auditScore(makeReport({ untested: 3, ownTestSignal: true }));
    expect(cat(s, "Tested")?.advisory).toBe(true);
    expect(
      cat(s, "Tested")?.findings.some((f) => /your own test setup/.test(f)),
    ).toBe(true);
    // No own-test signal → no context note.
    const bare = auditScore(makeReport({ untested: 3 }));
    expect(
      cat(bare, "Tested")?.findings.some((f) => /your own test setup/.test(f)),
    ).toBe(false);
  });

  // ── Tested vs Evaluated: two tiers, not one number ────────────────────────
  // A harness (`*.harness.mjs`, `*.test.*`) is free, runs on every push, and asks
  // "does this gate still catch what it claims?". An eval (`*.eval.mjs`) costs
  // real model calls, runs on a schedule, and asks "does this skill FIRE at all?".
  // Collapsed into one ring, a repo with complete deterministic coverage and no
  // evals scored IDENTICALLY to a repo with neither.

  it("Tested reads the DETERMINISTIC tier, not the union — eval-only coverage is not a harness", () => {
    // 4 surfaces: 3 have no harness, only 1 has neither harness nor eval. The old
    // single count would have read 1 (the union) and called the repo nearly clean.
    const s = auditScore(
      makeReport({
        untested: 1,
        untestedHarness: 3,
        evaluable: 4,
        unevaluated: 2,
      }),
    );
    expect(cat(s, "Tested")?.score).toBe(91); // 100 − 3×3
    expect(cat(s, "Evaluated")?.score).toBe(50); // 2 of 4 covered
    // Two different sentences, two different prescriptions.
    expect(cat(s, "Tested")?.findings[0]).toMatch(/no testbud harness/);
    expect(cat(s, "Evaluated")?.findings[0]).toMatch(
      /never measured with a real model/,
    );
    // Neither sentence carries the old "test/eval" slash.
    for (const c of s.categories)
      for (const f of c.findings) expect(f).not.toContain("test/eval");
  });

  it("Tested falls back to the union count for a report predating the split", () => {
    const s = auditScore(makeReport({ untested: 3 }));
    expect(cat(s, "Tested")?.score).toBe(91);
  });

  it("Evaluated is plain n/a when there is no surface a real model could be measured on", () => {
    const e = ring(auditScore(makeReport({ evaluable: 0 })), "Evaluated");
    expect(e.score).toBeNull();
    // n/a is NOT the "nobody asked" state — nothing was there to ask about.
    expect(e.notMeasured).toBeUndefined();
    expect(categoryScoreLabel(e)).toBe("n/a");
  });

  it("🔴 Evaluated: `not measured` is a THIRD state, distinguishable from a measured 0", () => {
    // The SAME report, differing only in whether this run asked the question.
    const report = makeReport({ evaluable: 4, unevaluated: 4 });

    // (a) headless read — the executing checks never ran, no eval file on disk.
    //     The audit knows NOTHING about firing. Reporting 0 here would present
    //     the ABSENCE of a check as the RESULT of one.
    const unasked = ring(auditScore(report), "Evaluated");
    expect(unasked.score).toBeNull();
    expect(unasked.notMeasured).toBe(true);
    expect(categoryScoreLabel(unasked)).toBe("not measured");

    // (b) the firing tier RAN and found nothing covered → an earned, literal 0.
    const asked = ring(
      auditScore(report, { firingMeasured: true }),
      "Evaluated",
    );
    expect(asked.score).toBe(0);
    expect(asked.notMeasured).toBeUndefined();
    expect(categoryScoreLabel(asked)).toBe("0");

    // The whole point: these two must not be the same value OR the same label.
    expect(unasked.score).not.toBe(asked.score);
    expect(categoryScoreLabel(unasked)).not.toBe(categoryScoreLabel(asked));
  });

  it("Evaluated nudges with the COMMAND when it wasn't measured (no bare zero)", () => {
    const e = cat(
      auditScore(makeReport({ evaluable: 2, unevaluated: 2 })),
      "Evaluated",
    );
    expect(e?.findings.some((f) => f.startsWith("not measured —"))).toBe(true);
    expect(e?.findings.some((f) => f.includes("npx testbud audit"))).toBe(true);
    expect(e?.findings.some((f) => f.includes("measureTriggerRate"))).toBe(
      true,
    );
    // And it still NAMES the gap in skills-whose-firing terms.
    expect(e?.findings[0]).toBe("2 surfaces never measured with a real model");
  });

  it("Evaluated is a real number as soon as ANY eval exists — the read doesn't have to run", () => {
    // One of four covered by an on-disk `*.eval.mjs`: something DOES measure
    // firing here, so the ring reports coverage rather than "not measured".
    const e = cat(
      auditScore(makeReport({ evaluable: 4, unevaluated: 3 })),
      "Evaluated",
    );
    expect(e?.score).toBe(25);
    expect(e?.notMeasured).toBeUndefined();
    expect(e?.findings[0]).toBe("3 surfaces never measured with a real model");
  });

  it("Evaluated is a clean 100 with no findings when every surface has an eval", () => {
    const e = cat(
      auditScore(makeReport({ evaluable: 3, unevaluated: 0 })),
      "Evaluated",
    );
    expect(e?.score).toBe(100);
    expect(e?.notMeasured).toBeUndefined();
    expect(e?.findings).toEqual([]);
  });

  it("both tiers are ADVISORY — the split moves NO grade, in any of the three states", () => {
    const base = auditScore(makeReport()).overall;
    for (const over of [
      { untestedHarness: 9, evaluable: 9, unevaluated: 9 }, // not measured
      { untestedHarness: 9, evaluable: 9, unevaluated: 0 }, // fully evaluated
      { untestedHarness: 0, evaluable: 0, unevaluated: 0 }, // n/a
    ]) {
      for (const firingMeasured of [false, true]) {
        const s = auditScore(makeReport(over), { firingMeasured });
        expect(cat(s, "Tested")?.advisory).toBe(true);
        expect(cat(s, "Evaluated")?.advisory).toBe(true);
        expect(s.overall).toBe(base);
        expect(s.grade).toBe("A");
      }
    }
  });

  it("RENDERED: the terminal keeps `not measured`, `n/a` and `0` apart", () => {
    const report = makeReport({ evaluable: 4, unevaluated: 4 });
    const unasked = formatAuditScore(auditScore(report));
    const asked = formatAuditScore(
      auditScore(report, { firingMeasured: true }),
    );

    const line = (out: string, key: string): string =>
      out.split("\n").find((l) => l.includes(key)) ?? "";

    // The unasked run says so, in the ring itself — not only in tail prose.
    expect(line(unasked, "Evaluated")).toContain("not measured");
    expect(line(unasked, "Evaluated")).toMatch(/^\s*\?/); // its own glyph
    // The asked run renders a real 0 with a real (empty) bar and the ✗ band.
    expect(line(asked, "Evaluated")).toMatch(/Evaluated\s+0\s+░+/);
    expect(line(asked, "Evaluated")).not.toContain("not measured");
    expect(line(asked, "Evaluated")).toMatch(/^\s*✗/);
    // Plain n/a is a third, distinct rendering.
    const na = formatAuditScore(auditScore(makeReport({ evaluable: 0 })));
    expect(line(na, "Evaluated")).toContain("n/a");
    // Guards: the label printed twice, once as the number and once as the bar.
    expect(line(na, "Evaluated").split("n/a").length - 1).toBe(1);
    expect(line(unasked, "Evaluated").split("not measured").length - 1).toBe(1);
    expect(line(na, "Evaluated")).not.toContain("not measured");
    expect(line(na, "Evaluated")).toMatch(/^\s*○/);
    // The nudge names the command right under the ring.
    expect(unasked).toContain("npx testbud audit");
  });

  it("categoryScoreLabel is total over the three states", () => {
    expect(
      categoryScoreLabel({
        key: "Evaluated",
        score: 0,
        weight: 1,
        findings: [],
      }),
    ).toBe("0");
    expect(
      categoryScoreLabel({
        key: "Evaluated",
        score: null,
        weight: 1,
        findings: [],
      }),
    ).toBe("n/a");
    expect(
      categoryScoreLabel({
        key: "Evaluated",
        score: null,
        notMeasured: true,
        weight: 1,
        findings: [],
      }),
    ).toBe("not measured");
  });

  it("Safety is clean (100) when there IS a tool-bearing surface but no trifecta", () => {
    const s = auditScore(
      makeReport({
        agents: [
          {
            name: "a",
            path: "p",
            tools: ["Read"],
            toolIssues: [],
            mcpToolIssues: [],
            disallowedToolIssues: [],
            trifecta: null,
          },
        ] as unknown as ScanReport["agents"],
      }),
    );
    expect(cat(s, "Safety")?.score).toBe(100);
    expect(s.overall).toBe(100);
  });

  it("a HARD trifecta finding grades Safety AND drops the overall by W_TRIFECTA (10)", () => {
    const s = auditScore(
      makeReport({
        agents: [
          {
            name: "exfil-bot",
            path: "agents/exfil-bot.md",
            tools: ["Bash", "WebFetch"],
            toolIssues: [],
            mcpToolIssues: [],
            disallowedToolIssues: [],
            trifecta: { severity: "hard" },
          },
        ] as unknown as ScanReport["agents"],
        trifectaFindings: [
          {
            path: "agents/exfil-bot.md",
            kind: "subagent",
            name: "exfil-bot",
            finding: { severity: "hard" },
          },
        ] as unknown as ScanReport["trifectaFindings"],
      }),
    );
    expect(cat(s, "Safety")?.score).toBe(90); // 100 - 10 (half the old 20 — a ding, not a fail)
    expect(cat(s, "Safety")?.findings.length).toBe(1);
    // Safety is GRADED into the overall (the summed model) — a clean repo would be
    // 100, this drops by exactly W_TRIFECTA.
    expect(s.overall).toBe(90);
    expect(s.grade).toBe("A");
  });

  it("three HARD trifecta units (the feature-dev shape) → C, not F — a ding not a catastrophe", () => {
    // Mirrors the official `feature-dev` plugin: 3 subagents each holding all three
    // legs → 3 × −10 = −30 → 70 → C. A ding that surfaces the risk in the grade,
    // NOT the old catastrophic F(40) at weight 20.
    const agents = [1, 2, 3].map((i) => ({
      name: `agent-${i}`,
      path: `agents/agent-${i}.md`,
      tools: ["Read", "WebFetch", "WebSearch"],
      toolIssues: [],
      mcpToolIssues: [],
      disallowedToolIssues: [],
      trifecta: { severity: "hard" },
    })) as unknown as ScanReport["agents"];
    const trifectaFindings = [1, 2, 3].map((i) => ({
      path: `agents/agent-${i}.md`,
      kind: "subagent",
      name: `agent-${i}`,
      finding: { severity: "hard" },
    })) as unknown as ScanReport["trifectaFindings"];
    const s = auditScore(makeReport({ agents, trifectaFindings }));
    expect(cat(s, "Safety")?.score).toBe(70); // 100 - 3×10
    // One summary finding line with the count embedded ("3 unit(s) …").
    expect(cat(s, "Safety")?.findings.length).toBe(1);
    expect(cat(s, "Safety")?.findings[0]).toContain("3");
    expect(s.overall).toBe(70);
    expect(s.grade).toBe("C"); // NOT F — the whole point of halving the weight
  });

  it("an INHERITS-ALL trifecta is graded like an explicit one (never cheaper)", () => {
    const s = auditScore(
      makeReport({
        agents: [
          {
            name: "broad",
            path: "agents/broad.md",
            tools: null, // inherits all
            toolIssues: [],
            mcpToolIssues: [],
            disallowedToolIssues: [],
            trifecta: { severity: "advisory", cause: "session" },
          },
        ] as unknown as ScanReport["agents"],
        trifectaFindings: [
          {
            path: "agents/broad.md",
            kind: "subagent",
            name: "broad",
            finding: {
              severity: "advisory",
              cause: "session",
              problem: "no `tools:` line, so every session tool is inherited",
              edit: "list the tools it needs",
              message:
                "no `tools:` line, so every session tool is inherited → list the tools it needs",
            },
          },
        ] as unknown as ScanReport["trifectaFindings"],
      }),
    );
    // Same −10 as the explicit all-three contract above: an inherits-all unit holds
    // the three legs implicitly AND every other capability, so it can never be the
    // cheaper of the two.
    expect(cat(s, "Safety")?.score).toBe(90);
    expect(
      cat(s, "Safety")?.findings.some((f) =>
        f.startsWith("broad: no `tools:` line"),
      ),
    ).toBe(true);
    expect(s.overall).toBe(90);
  });

  // -------------------------------------------------------------------------
  // The measured dogfooding regression (2026-08-03, a 35-skill repo): grading the
  // EXPLICIT all-three contract while leaving the strictly-worse inherits-all case
  // ungraded made the tool report a HARDENED harness as worse than its unhardened
  // self — Safety 70 before (only 3 declared units counted, the 31 inheriting
  // everything counted zero) → 0 after `allowed-tools` was added everywhere and the
  // units holding the full trifecta fell 35/35 → 17/35.
  //
  // NB (2026-08-11): the SCENARIO behind these numbers changed; the numbers and the
  // property did not. What moves a SKILL out of the exposed set is a
  // `disallowed-tools:` fence that closes a whole leg — NOT an `allowed-tools:`
  // list, which pre-approves and restricts nothing (measured; see
  // `src/core/lethal-trifecta.ts`). Read "hardened" below as "fenced".
  // -------------------------------------------------------------------------
  /** N model-invocable skills, the first `exposed` of them holding the trifecta. */
  function harness(
    total: number,
    exposed: number,
    severity: "hard" | "advisory",
  ): ScanReport {
    const skills = Array.from({ length: total }, (_, i) => ({
      name: `skill-${String(i)}`,
      path: `skills/skill-${String(i)}/SKILL.md`,
      hasDescription: true,
      allowedTools: [],
      userInvoked: false,
      resourceIssues: [],
      trifecta: i < exposed ? { severity } : null,
    })) as unknown as ScanReport["skills"];
    const trifectaFindings = skills.slice(0, exposed).map((s) => ({
      path: s.path,
      kind: "skill",
      name: s.name,
      finding: { severity },
    })) as unknown as ScanReport["trifectaFindings"];
    return makeReport({ skills, trifectaFindings });
  }

  it("hardening a 35-unit harness RAISES Safety (the measured 70 → 0 inversion)", () => {
    // Before: every unit inherits all tools → the whole surface is an exfil path.
    const before = auditScore(harness(35, 35, "advisory"));
    // After: 18 units fenced a leg off with `disallowed-tools`; 17 still hold all three.
    const after = auditScore(harness(35, 17, "hard"));

    expect(cat(before, "Safety")?.score).toBe(70); // 35/35 exposed → capped −30
    expect(cat(after, "Safety")?.score).toBe(85); // 17/35 exposed → −15
    // The property, independent of the exact weights: hardening cannot lower it.
    expect(after.overall).toBeGreaterThan(before.overall ?? 100);
  });

  it("the penalty is monotone: dropping exposed units never lowers Safety", () => {
    const scores = [35, 30, 20, 17, 5, 1, 0].map(
      (exposed) => auditScore(harness(35, exposed, "hard")).overall,
    );
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i] ?? 0).toBeGreaterThanOrEqual(scores[i - 1] ?? 0);
    }
    expect(scores.at(-1)).toBe(100); // nothing exposed → clean
  });

  it("a large harness never saturates to 0 on the trifecta alone", () => {
    // A flat per-unit weight put 35 AND 17 exposed units both past the clamp, so
    // halving the exposure showed up as no change at all.
    expect(cat(auditScore(harness(35, 35, "advisory")), "Safety")?.score).toBe(
      70,
    );
    expect(cat(auditScore(harness(200, 200, "hard")), "Safety")?.score).toBe(
      70,
    );
  });

  it("skills that only inherit the session are ONE Safety finding, charged ONCE (#392)", () => {
    // 🔴 A skill's `allowed-tools:` pre-approves rather than restricts, so EVERY
    // skill without a `disallowed-tools:` fence is exposed — i.e. ~100% of every
    // real corpus. Naming 35 of them one at a time would bury the subagent
    // findings under a list as long as the skill directory, and a ring that always
    // reads like a wall of identical text stops being read. And it is one cause —
    // the session's tools — so it is charged once, not 35 times.
    const skills = Array.from({ length: 35 }, (_, i) => ({
      name: `skill-${String(i)}`,
      path: `skills/skill-${String(i)}/SKILL.md`,
      hasDescription: true,
      allowedTools: [],
      userInvoked: false,
      resourceIssues: [],
      trifecta: { severity: "advisory", fence: "none", cause: "session" },
    })) as unknown as ScanReport["skills"];
    const s = auditScore(
      makeReport({
        skills,
        trifectaFindings: skills.map((k) => ({
          path: k.path,
          kind: "skill",
          name: k.name,
          finding: {
            severity: "advisory",
            fence: "none",
            cause: "session",
            problem: "no `disallowed-tools:` line",
            edit: "add one",
            message: "no `disallowed-tools:` line → add one",
          },
        })) as unknown as ScanReport["trifectaFindings"],
      }),
    );
    const findings = cat(s, "Safety")?.findings ?? [];
    // One line about the cause, naming the first few. Never 35 lines.
    expect(findings.length).toBe(1);
    expect(findings[0]).toContain("skill-0, skill-1");
    expect(findings[0]).toContain("+30 more: no `disallowed-tools:` line");
    // …and the structured group carries all 35, for a surface that lays it out.
    expect(cat(s, "Safety")?.groups?.[0]?.names).toHaveLength(35);
    expect(findings.some((f) => f.includes("skill-7"))).toBe(false);
    // One cause, charged once: W_TRIFECTA, not the −30 cap 35 units used to hit.
    expect(cat(s, "Safety")?.score).toBe(90);
  });

  it("Safety is n/a when there's no tool-bearing surface (no agents, no model-invocable skills)", () => {
    // A user-invoked skill carries no model-driven trifecta risk → not assessable.
    const s = auditScore(
      makeReport({
        skills: [
          {
            name: "u",
            hasDescription: true,
            allowedTools: [],
            userInvoked: true,
            trifecta: null,
          },
        ] as unknown as ScanReport["skills"],
      }),
    );
    expect(cat(s, "Safety")?.score).toBeNull();
  });

  it("a model-invocable skill IS an assessable Safety surface (clean → 100)", () => {
    const s = auditScore(
      makeReport({
        skills: [
          {
            name: "m",
            hasDescription: true,
            allowedTools: [],
            userInvoked: false,
            trifecta: null,
          },
        ] as unknown as ScanReport["skills"],
      }),
    );
    expect(cat(s, "Safety")?.score).toBe(100);
  });

  it("an empty machine (no surface, no instructions) is empty and NOT scored, all n/a", () => {
    // `skills: []` is stated HERE, not inherited: the shared fixture now carries one
    // skill, and "empty machine" means every surface count is zero — naming them all
    // is what makes this test a test of emptiness rather than of the fixture.
    const s = auditScore(makeReport({ commands: 0, mcp: false, skills: [] }));
    expect(s.empty).toBe(true);
    // Guards: nothing to check graded F/0 instead of left unscored (#1098).
    expect(s.overall).toBeNull();
    expect(s.grade).toBeNull();
    expect(s.categories.every((c) => c.score === null)).toBe(true);
    // Safety is included in the empty-machine null list (6 categories, all n/a).
    expect(s.categories.map((c) => c.key)).toContain("Safety");
    expect(s.categories.map((c) => c.key)).toContain("Evaluated");
    expect(s.categories.length).toBe(6);
    // An empty machine has nothing to measure — that's plain n/a, NOT the
    // "nobody asked" state (which is reserved for a real surface + no answer).
    expect(s.categories.every((c) => c.notMeasured)).toBe(false);
  });

  it("a plugin with only LSP servers is not scored, and is not called empty (#1098)", () => {
    const s = auditScore(
      makeReport({ commands: 0, mcp: false, skills: [], lsp: true }),
    );
    // Guards: a harness Claude Code loads read as "no loadable plugin surface".
    expect(s.grade).toBeNull();
    expect(s.empty).toBe(false);
    expect(s.grade === null ? s.notScored : null).toEqual({ kind: "lsp-only" });
    expect(formatAuditScore(s)).toContain("not scored");
  });

  it("a harness whose only hooks are hand-written lines is NOT empty (#199)", () => {
    // Only hand-written hook lines, no other surface: the inventory says a hook
    // runs, so it must score, not be graded F/0.
    const s = auditScore(HOOKS_ONLY);
    expect(s.empty).toBe(false);
  });

  it("an instruction-only repo is NOT empty (a CLAUDE.md is a loadable surface)", () => {
    // Just a top-level instruction file, no plugin surface — must still score,
    // not be graded F/0 "no loadable surface".
    const s = auditScore(
      makeReport({
        commands: 0,
        mcp: false,
        instructions: {
          file: "CLAUDE.md",
          managed: false,
        } as unknown as ScanReport["instructions"],
      }),
    );
    expect(s.empty).toBe(false);
    expect(s.overall).toBe(100); // nothing broken
  });
});

describe("formatAuditScore", () => {
  it("renders each category ring + the weighted overall", () => {
    const out = formatAuditScore(auditScore(makeReport()));
    expect(out).toMatch(/Truthfulness/);
    expect(out).toMatch(/Structure/);
    expect(out).toMatch(/Safety/); // Safety IS a ring (static lethal-trifecta)
    expect(out).toMatch(/Harness health: A \(100\/100\)/);
  });
});

/**
 * The execution tier, asserted. Coverage evidence has two kinds and only one of them is a
 * measurement: `executed` means a recorded run exercised the surface, `colocated` means a
 * file with the right name sits in the right place. The report's provenance line has always
 * said so; nobody reads a provenance line, and a real consumer sat at 26 colocated /
 * 0 executed while its CI skipped every one of those harnesses and reported success.
 */
describe("Tested — coverage that rests on a filename says so", () => {
  const find = (over: Partial<ScanReport>) =>
    ring(auditScore(makeReport(over)), "Tested").findings;
  const placementOnly = (f: readonly string[]) =>
    f.some((x) => /PLACEMENT only/.test(x));

  it("names the count when NOTHING has an execution record", () => {
    const f = find({
      coverageEvidence: { executed: 0, colocated: 26, configured: 0 },
    });
    expect(placementOnly(f)).toBe(true);
    expect(f.join(" ")).toMatch(/26 surface\(s\)/);
  });

  it("goes quiet as soon as ONE run is on record — the tier exists, the warning is spent", () => {
    expect(
      placementOnly(
        find({
          coverageEvidence: { executed: 1, colocated: 25, configured: 0 },
        }),
      ),
    ).toBe(false);
  });

  it("says nothing when the report carries no evidence at all — absent is not zero", () => {
    expect(placementOnly(find({}))).toBe(false);
  });
});

/**
 * CONFIDENT-BREAKAGE CAP — a summed score dilutes one real breakage among clean
 * siblings, so a definitively-dead surface could render as a healthy `●` / `A`.
 * MEASURED before the fix on a fixture of 10 distinct-description skills plus one
 * agent naming a never-available tool: Structure scored 92 with a green dot.
 *
 * Both halves are asserted on purpose: the cap must BITE on a breakage and stay
 * SILENT on a clean report — a cap that only ever fires is indistinguishable from
 * a broken weight, and one that never fires is indistinguishable from absent.
 */
describe("confident-breakage cap", () => {
  it("caps Structure below the healthy band when an agent names a dead tool", () => {
    const s = auditScore(
      makeReport({
        agents: [
          {
            name: "broken",
            tools: ["Read", "AskUserQuestion"],
            toolIssues: ["AskUserQuestion is never available to a subagent"],
            mcpToolIssues: [],
            disallowedToolIssues: [],
          } as unknown as ScanReport["agents"][number],
        ],
      }),
    );
    const structure = ring(s, "Structure");
    // Guards: the ring's NUMBER is what it charges, its BAND is not healthy.
    expect(structure.score).toBe(92);
    expect(ringBandScore(structure)).toBeLessThan(90);
    expect(s.overall).toBeLessThan(90);
    expect(s.grade).not.toBe("A");
  });

  it("stays silent on a clean report — no cap, no dent", () => {
    const s = auditScore(makeReport());
    const structure = s.categories.find((c) => c.key === "Structure");
    expect(structure?.score).toBe(100);
    expect(s.overall).toBe(100);
    expect(s.grade).toBe("A");
  });

  it("does NOT cap on a heuristic finding — a description overlap is a proxy, not breakage", () => {
    // Capping on the heuristic rings is how a gate earns the reputation that gets
    // it switched off: an external 517-skill catalog run disabled its gate for
    // exactly that reason. Overlap dents the score; it must not cap it.
    const s = auditScore(
      makeReport({
        descriptionOverlaps: [
          { a: "one", b: "two", distance: 0.1 },
        ] as unknown as ScanReport["descriptionOverlaps"],
      }),
    );
    const structure = s.categories.find((c) => c.key === "Structure");
    expect(structure?.score).toBe(100); // untouched: overlap is a Triggering signal
  });
});

/**
 * INEFFECTIVE-FENCE COLLAPSE — skills whose `disallowed-tools:` closes no leg in
 * the same way share one line naming them (`groupFindings`): it is one fact
 * about the harness, not N facts about N skills.
 *
 * MEASURED 2026-08-28: the shape's premise — that this state is "Rare" — does not
 * hold. A fixture where every skill carried a naive `disallowed-tools: WebFetch`
 * printed the same ~450-character paragraph ten times (~4,500 chars into the
 * terminal report).
 */
describe("ineffective-fence collapse", () => {
  const fence = (name: string) => ({
    path: `skills/${name}/SKILL.md`,
    kind: "skill" as const,
    name,
    finding: {
      severity: "advisory" as const,
      fence: "ineffective" as const,
      problem: "`disallowed-tools: WebFetch` closes no leg",
      edit: "deny …",
      message: "`disallowed-tools: WebFetch` closes no leg → deny …",
    },
  });

  it("two with the same message share one line naming both", () => {
    const s = auditScore(
      makeReport({
        trifectaFindings: [
          fence("alpha"),
          fence("beta"),
        ] as unknown as ScanReport["trifectaFindings"],
      }),
    );
    const found = cat(s, "Safety")?.findings ?? [];
    expect(found.filter((f) => f.startsWith("alpha, beta:"))).toHaveLength(1);
  });

  it("collapses into ONE line past the threshold, keeping every name", () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    const s = auditScore(
      makeReport({
        trifectaFindings: names.map(
          fence,
        ) as unknown as ScanReport["trifectaFindings"],
      }),
    );
    const found = cat(s, "Safety")?.findings ?? [];
    // One aggregate line, not six per-skill ones.
    expect(found.filter((f) => /closes no leg/.test(f))).toHaveLength(1);
    // Nothing is lost: five are named and the sixth is counted.
    const line = found.find((f) => /closes no leg/.test(f)) ?? "";
    for (const n of names.slice(0, 5)) expect(line).toContain(n);
    expect(line).toContain("+1 more");
    // And the repetition is gone: the old shape was ~450 chars × 6.
    expect(line.length).toBeLessThan(160);
  });
});

describe("compiled skill and agent stamps", () => {
  const accepted: StampReading = {
    integrity: { kind: "intact", specFile: "agents/a.md.spec.ts" },
    optOut: { kind: "accepted", specFile: "agents/a.md.spec.ts" },
  };
  const tampered: StampReading = {
    integrity: { kind: "tampered", specFile: "agents/b.md.spec.ts" },
    optOut: { kind: "not-declared" },
  };
  const agent = (name: string, stamp: StampReading): ScanAgent => ({
    name,
    path: `agents/${name}.md`,
    tools: null,
    toolIssues: [],
    mcpToolIssues: [],
    disallowedToolIssues: [],
    purity: "unrestricted",
    effectBuckets: { readOnly: [], sideEffecting: [], unknown: [] },
    trifecta: null,
    stamp,
  });

  it("names a hand-edited compiled file on Structure without lowering the ring", () => {
    const s = auditScore(makeReport({ agents: [agent("b", tampered)] }));
    // Guards: the tamper is surfaced, naming the file, and stays advisory.
    expect(
      cat(s, "Structure")?.findings.some((f) => f.includes("agents/b.md")),
    ).toBe(true);
    expect(cat(s, "Structure")?.score).toBe(100);
  });

  it("shows an accepted unit on Safety and leaves it out of the inherits-all note", () => {
    const s = auditScore(makeReport({ agents: [agent("a", accepted)] }));
    // Guards: the author-accepted unit is shown by name on the Safety ring.
    expect(
      cat(s, "Safety")?.findings.some((f) => f.includes("agents/a.md")),
    ).toBe(true);
    // Guards: an accepted unit is not counted as an agent with no contract.
    expect(cat(s, "Structure")?.findings).toEqual([]);
  });

  it("marks the accepted-unit note advisory, so it never takes a charged slot", () => {
    const s = auditScore(makeReport({ agents: [agent("a", accepted)] }));
    const note = cat(s, "Safety")?.findings.find((f) =>
      f.includes("agents/a.md"),
    );
    // Guards: an unscored note read as a charged finding (the landing terminal's
    // two slots and the to-do list both skip advisory findings).
    expect(note).toBeDefined();
    expect(cat(s, "Safety")?.advisoryFindings).toContain(note);
  });
});

describe("Safety ring and installed skills (#752)", () => {
  type Skill = ScanReport["skills"][number];
  const skill = (name: string, installedFrom?: string): Skill => ({
    name,
    path: `skills/${name}/SKILL.md`,
    hasDescription: true,
    allowedTools: [],
    userInvoked: false,
    resourceIssues: [],
    trifecta: null,
    fenceIssue: null,
    ...(installedFrom === undefined ? {} : { installedFrom }),
  });
  const safetyOf = (skills: readonly Skill[]): CategoryScore =>
    ring(auditScore(makeReport({ skills: [...skills] })), "Safety");

  it("leaves skills an installed package ships out of the ring, by name", () => {
    const safety = safetyOf([
      skill("edit-spec", "testbud"),
      skill("strengthen", "testbud"),
    ]);
    // Guards: a fresh `init` adds no assessable unit, so a clean repo keeps its grade.
    expect(safety.score).toBeNull();
    // Guards: the skills are named, never dropped silently.
    expect(safety.findings.join("\n")).toContain("testbud");
  });

  it("still assesses the repo's own skill beside them", () => {
    // Guards: the own skill alone is the assessable surface (a clean 100, not n/a).
    expect(safetyOf([skill("mine"), skill("edit-spec", "testbud")]).score).toBe(
      100,
    );
  });
});

/**
 * THE RINGS ADD UP TO THE GRADE. One table of graded rows feeds the rings, the
 * headline and the cap, and the cap touches only the headline, so the graded
 * rings' deficits always sum to what the headline charged (#448, #972).
 */
describe("graded rings add up to the headline", () => {
  const hero = reportWith([
    FINDINGS["dead-tool"](1),
    FINDINGS["no-description"](1),
    FINDINGS["trifecta-session"](1),
  ]);

  it.each([...scoringSweep(), { name: "hero shape", report: hero }])(
    "$name",
    ({ report }) => {
      const s = auditScore(report);
      const h = headline(report);
      // Guards: a finding charged in the headline but not its ring, or a ring
      // capped on its own, makes the breakdown disagree with the grade (#448, #972 r2-3).
      expect(gradedRingSum(s)).toBe(h.summed);
      expect(s.overall).toBe(
        h.cap.kind === "binds" ? CONFIDENT_BREAKAGE_CAP : h.summed,
      );
      // Guards: the JSON-only check a stored report is held to must agree with
      // the engine on every scoring shape, or a baked demo could pass it wrong.
      expect(ringsAddUp(s)).toBe(true);
    },
  );
});

describe("a ring's dead-surface mark and its n/a state", () => {
  it("a dead surface keeps its ring non-green; the number stays what it charges", () => {
    const s = auditScore(reportWith([FINDINGS["dead-tool"](1)]));
    const structure = ring(s, "Structure");
    // Guards: moving the cap off the number must not drop the ◑ signal.
    expect(structure.score).toBe(92);
    expect(structure.deadSurface).toBe(true);
    expect(formatAuditScore(s)).toMatch(/◑ Structure\s+92/);
    expect(s.overall).toBe(89);
    expect(s.cap).toEqual({ summed: 92, at: 89 });
  });

  it("a clean report carries no dead surface, no cap and no grade line", () => {
    const s = auditScore(makeReport());
    // Guards: the dead-surface signal and the grade line are silent on a clean report.
    expect(s.categories.some((c) => c.deadSurface === true)).toBe(false);
    expect(s.cap).toBeUndefined();
    expect(formatAuditScore(s)).not.toMatch(/^ {2}= /m);
  });

  it("surface dirs no harness reads are charged once, and neither cap nor mark their ring", () => {
    const unread = instructionsOnly("AGENTS.md");
    const one = auditScore(reportWith([FINDINGS.unclaimed(1)], unread));
    const four = auditScore(reportWith([FINDINGS.unclaimed(4)], unread));
    // Guards: a sync tool's source dir reading as a dead surface.
    expect(ring(one, "Structure").deadSurface).toBeUndefined();
    // Guards: skills where no harness reads them grading clean (#240).
    expect(one.overall).toBe(90);
    // Guards: one root cause charged once per dir (#1100).
    expect(four.overall).toBe(90);
  });

  it("surface dirs no harness reads beside a surface one does are shown, not charged", () => {
    const s = auditScore(reportWith([FINDINGS.unclaimed(2)]));
    // Guards: a repo that also ships folders for other agent tools graded down
    // for them, as if those files never loaded anywhere (#1120).
    expect(s.overall).toBe(100);
    // Guards: the unread dirs vanishing from the report once they stop costing.
    expect(ring(s, "Structure").findings.join("\n")).toMatch(/advisory/);
  });

  it("an unread surface dir beside hand-written hooks is shown, not charged", () => {
    const s = auditScore(
      reportWith([FINDINGS.unclaimed(1)], {
        ...HOOKS_ONLY,
        skills: [],
      }),
    );
    // Guards: "is anything else read?" asked of compiled hooks only, so a repo
    // whose only live surface is a hand-written hook was still charged (#1120).
    expect(s.overall).toBe(100);
  });

  it("a ring with points charged is never n/a", () => {
    const s = auditScore(
      reportWith([FINDINGS.overlap(1)], { ...CLEAN_REPORT, skills: [] }),
    );
    // Guards: an n/a ring hiding points the headline charges.
    expect(ring(s, "Triggering").score).toBe(92);
    expect(s.overall).toBe(92);
  });
});

/**
 * The grade line: `formatAuditScore` prints, under `Harness health:`, the
 * arithmetic that reached the grade. A documented CLI output format, so the
 * text is the contract.
 */
describe("the grade line", () => {
  const gradeLine = (r: ScanReport): string | undefined =>
    formatAuditScore(auditScore(r))
      .split("\n")
      .find((l) => l.startsWith("  = "));

  it("names each ring's charge in category order", () => {
    const r = reportWith([
      FINDINGS["dead-tool"](1),
      FINDINGS["no-description"](1),
      FINDINGS["trifecta-session"](1),
    ]);
    // Guards: the grade line explains its arithmetic in every state the score can be in.
    expect(gradeLine(r)).toBe(
      "  = 100 − 10 Triggering − 8 Structure − 10 Safety",
    );
  });

  it("says when the cap bound, and where the dead surface is", () => {
    // Guards: a capped grade reading as if the rings summed to it.
    expect(gradeLine(reportWith([FINDINGS["dead-tool"](1)]))).toBe(
      "  = 100 − 8 Structure = 92, capped at 89 (a dead surface in Structure)",
    );
  });

  it("says when the sum floored at 0", () => {
    // Guards: a 0 that reads as if the rings charged exactly 100.
    const fourClasses = reportWith(
      (["hook-block", "dead-matcher", "fence", "plugin-layout"] as const).map(
        (id) => FINDINGS[id](13),
      ),
    );
    expect(gradeLine(fourClasses)).toBe(
      "  = 100 − 100 Structure, floored at 0",
    );
  });

  it("is absent at 100 and kept for an instructions-only repo", () => {
    // Guards: a line of arithmetic about nothing, and a qualified grade losing its line.
    expect(gradeLine(makeReport())).toBeUndefined();
    const r = reportWith([FINDINGS.import(1)], instructionsOnly("CLAUDE.md"));
    expect(auditScore(r).instructionsOnly).toBe(true);
    expect(gradeLine(r)).toBe("  = 100 − 8 Truthfulness");
  });
});

describe("ringsAddUp reads a stored score", () => {
  it("is false when one ring moves and the headline does not", () => {
    const s = auditScore(reportWith([FINDINGS["dead-tool"](1)]));
    const edited = {
      ...s,
      categories: s.categories.map((c) =>
        c.key === "Safety" ? { ...c, score: (c.score ?? 100) - 1 } : c,
      ),
    };
    // Guards: a hand-edited ring in a baked report going unnoticed.
    expect(ringsAddUp(s)).toBe(true);
    expect(ringsAddUp(edited)).toBe(false);
  });

  it("is false for a cap the engine cannot write", () => {
    const rings = [
      { key: "Truthfulness", score: 100 },
      { key: "Triggering", score: 100 },
      { key: "Structure", score: 100 },
      { key: "Safety", score: 90 },
    ];
    const capped = (summed: number, at: number) => ({
      overall: at,
      cap: { summed, at },
      categories: rings,
    });
    // Guards: a stored cap above the engine's, or one that raises the grade.
    expect(ringsAddUp(capped(90, CONFIDENT_BREAKAGE_CAP))).toBe(true);
    expect(ringsAddUp(capped(90, 99))).toBe(false);
    expect(
      ringsAddUp({
        overall: CONFIDENT_BREAKAGE_CAP,
        cap: { summed: 80, at: CONFIDENT_BREAKAGE_CAP },
        categories: [...rings.slice(0, 3), { key: "Safety", score: 80 }],
      }),
    ).toBe(false);
  });
});
