/**
 * The audit's sandbox answer: what the reads decide for certain wins, the
 * probe's answer is used only when one ran, and without one the answer is
 * `not-probed`, never a guess.
 */
import { describe, expect, test } from "vitest";

import {
  auditHostSandbox,
  formatHostSandboxLine,
  hasConfinedSurface,
  withAuditHost,
} from "./audit-host.js";
import { AUDIT_SCHEMA_VERSION, type AuditReport } from "./audit-report.js";

const UBUNTU = { os: "linux", distro: "ubuntu", root: false } as const;

describe("auditHostSandbox", () => {
  test("no probe and nothing certain is not-probed, not usable", () => {
    // Guards: a plain audit (no consent, no probe) never claims a sandbox works.
    expect(auditHostSandbox([], undefined, UBUNTU)).toEqual({
      sandbox: { kind: "not-probed" },
    });
  });

  test("a certain miss from the reads is unusable without any probe", () => {
    const host = auditHostSandbox(
      [{ kind: "packages", names: ["bwrap"] }],
      undefined,
      UBUNTU,
    );
    // Guards: a missing package is decided by a read, so no consent is needed.
    expect(host.sandbox.kind).toBe("unusable");
    if (host.sandbox.kind !== "unusable") return;
    expect(host.sandbox.missing.map((m) => m.kind)).toEqual(["packages"]);
    // Guards: the cure names this distro's package command.
    expect(host.sandbox.cure.join(" ")).toContain("apt-get");
  });

  test("certain misses win over a probe's answer", () => {
    expect(
      auditHostSandbox(
        [{ kind: "unsupported-os", os: "win32" }],
        { kind: "usable" },
        { os: "win32" },
      ).sandbox.kind,
    ).toBe("unusable");
  });

  test("a probe's answer is used when one ran", () => {
    // Guards: consent lets the probe decide both ways.
    expect(auditHostSandbox([], { kind: "usable" }, UBUNTU).sandbox).toEqual({
      kind: "usable",
    });
    expect(
      auditHostSandbox(
        [],
        { kind: "unusable", missing: [{ kind: "userns-apparmor" }] },
        UBUNTU,
      ).sandbox.kind,
    ).toBe("unusable");
  });
});

describe("hasConfinedSurface", () => {
  test("hooks, skills or subagents make the host line matter", () => {
    expect(hasConfinedSurface({ hooks: 0, skills: 0, agents: 0 })).toBe(false);
    expect(hasConfinedSurface({ hooks: 1, skills: 0, agents: 0 })).toBe(true);
    expect(hasConfinedSurface({ hooks: 0, skills: 2, agents: 0 })).toBe(true);
    expect(hasConfinedSurface({ hooks: 0, skills: 0, agents: 1 })).toBe(true);
  });
});

describe("formatHostSandboxLine", () => {
  test("one line per state, distinct for each", () => {
    const lines = [
      formatHostSandboxLine({ kind: "usable" }),
      formatHostSandboxLine({ kind: "not-probed" }),
      formatHostSandboxLine({
        kind: "unusable",
        missing: [{ kind: "packages", text: "bubblewrap not installed" }],
        cure: ["sudo apt-get install -y bubblewrap"],
      }),
    ];
    // Guards: tidy output — each state is exactly one line, and they differ.
    expect(lines.every((l) => !l.includes("\n"))).toBe(true);
    expect(new Set(lines).size).toBe(3);
    // Guards: the unusable line carries the cure command itself.
    expect(lines[2]).toContain("sudo apt-get install -y bubblewrap");
  });
});

const REPORT: AuditReport = {
  meta: {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    tool: "testbud",
    kind: "audit",
    testbudVersion: "0.0.0",
    harness: "h",
    dir: "/x",
  },
  score: {
    overall: 81,
    grade: "B",
    empty: false,
    instructionsOnly: false,
    categories: [{ key: "Structure", score: 81, weight: 1, findings: [] }],
  },
  verdict: {
    sentence: "s",
    headline: "s",
    detail: null,
    lead: null,
    grade: "B",
    pointsToNextGrade: 9,
    fixesToNextGrade: 1,
    perRecommendation: [],
  },
  recommendations: [],
  inventory: {
    skills: 1,
    agents: 0,
    hooks: 0,
    commands: 0,
    mcp: false,
    untested: 1,
  },
};

describe("withAuditHost", () => {
  test("sets meta.host and leaves the score and the wire version alone", () => {
    const host = { sandbox: { kind: "not-probed" } } as const;
    const r = withAuditHost(REPORT, host);
    // Guards: additive — absent until set, and the schema version is kept.
    expect(REPORT.meta.host).toBeUndefined();
    expect(r.meta.host).toEqual(host);
    expect(r.meta.schemaVersion).toBe(AUDIT_SCHEMA_VERSION);
    // Guards: host state is never scored into a ring or the headline.
    expect(r.score).toEqual(REPORT.score);
  });
});
