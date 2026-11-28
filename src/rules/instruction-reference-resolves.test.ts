/**
 * `instruction-reference-resolves` as a rule module: its declaration, and how
 * its findings read. The detector (`deadReferences`) has its own tests beside
 * it in core; here the input is the detector's output, as the scan carries it.
 */
import { describe, expect, it } from "vitest";

import type { DeadReference } from "../core/instruction-references.js";
import { RULE_GROUPS } from "./groups.js";
import { instructionReferenceResolves } from "./instruction-reference-resolves.js";

const scanOf = (deadReferences: readonly DeadReference[]) => ({
  instructionImportIssues: [],
  skills: [],
  deadReferences: () => deadReferences,
});

const dead = (resolution: DeadReference["resolution"]): DeadReference => ({
  from: "docs/guide.md",
  line: 4,
  token: "src/gone.ts",
  via: "code",
  resolution,
});

describe("instruction-reference-resolves", () => {
  it("is the experimental group's, off by default — never graded", () => {
    expect(instructionReferenceResolves.id).toBe(
      "instruction-reference-resolves",
    );
    expect(instructionReferenceResolves.group).toBe("experimental");
    expect(instructionReferenceResolves.defaultSeverity).toBe("off");
    expect(RULE_GROUPS[instructionReferenceResolves.group].graded).toBe(false);
  });

  it("each dead reference is one finding at the line it is written on", () => {
    const found = instructionReferenceResolves.findings(
      scanOf([dead({ kind: "missing" })]),
    );
    expect(found.map((f) => [f.kind, f.path, f.line, f.subject])).toEqual([
      ["finding", "docs/guide.md", 4, "src/gone.ts"],
    ]);
    expect(found[0]?.message).toContain("src/gone.ts");
  });

  it("a moved hint and a case mismatch each name the path that does exist", () => {
    const [moved, cased] = instructionReferenceResolves.findings(
      scanOf([
        dead({ kind: "missing", moved: "lib/gone.ts" }),
        dead({ kind: "case-mismatch", actual: "src/Gone.ts" }),
      ]),
    );
    // Guards: the message carries the path the reader should open instead.
    expect(moved?.message).toContain("lib/gone.ts");
    expect(cased?.message).toContain("src/Gone.ts");
    expect(new Set([moved?.message, cased?.message]).size).toBe(2);
  });

  it("nothing dead finds nothing", () => {
    expect(instructionReferenceResolves.findings(scanOf([]))).toEqual([]);
  });
});
