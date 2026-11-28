/**
 * `instruction-reference-resolves` — a path an instruction file, a skill, a
 * subagent or a command names in its PROSE (a link, or a path-shaped code
 * span) exists nowhere the reader could look: the agent follows the pointer
 * and gets nothing. Reported where it is written, the file and the 1-based
 * line, by `lint` and `audit` alike.
 *
 * The DETECTOR is core's `deadReferences`, run once by each scan engine over
 * the sources the harness ADAPTER returned (`src/reference-sources.ts`); this
 * module is the POLICY around it. `external-decidable`: whether a path exists
 * is a fact of the file system. Whether a code span IS a path is not, and that
 * judgment is why the rule is in the `experimental` group: off by default,
 * never in the audit score, on at `warn` through `vigiles:experimental`: its
 * precision on held-out repositories is 56% (docs/rules/), short of the 90% bar.
 *
 * A path that exists only under another letter case is its own finding: it
 * opens on macOS and fails on Linux and in CI. See
 * docs/rules/instruction-reference-resolves.md.
 */
import type { DeadReference } from "../core/instruction-references.js";
import { defineRule, type Finding, type ScanInput } from "../core/rule.js";

/** What is wrong with one reference, in the words a report prints. */
function messageOf(ref: DeadReference): string {
  switch (ref.resolution.kind) {
    case "missing":
      return ref.resolution.moved === undefined
        ? `names ${ref.token}, which exists nowhere in the repository — the agent follows it and gets nothing.`
        : `names ${ref.token}, which does not exist; a file of that name is at ${ref.resolution.moved} — moved?`;
    case "case-mismatch":
      return `names ${ref.token}, but it is ${ref.resolution.actual} — it opens on a case-insensitive file system (macOS) and not on Linux or in CI.`;
  }
}

/** Every dead reference, located at the line it is written on. */
function findings(scan: ScanInput): readonly Finding[] {
  return scan.deadReferences().map(
    (ref): Finding => ({
      kind: "finding",
      path: ref.from,
      line: ref.line,
      subject: ref.token,
      message: messageOf(ref),
    }),
  );
}

export const instructionReferenceResolves = defineRule({
  id: "instruction-reference-resolves",
  group: "experimental",
  bucket: "external-decidable",
  surface: ["instruction", "skill", "subagent"],
  defaultSeverity: "off",
  cure: "edit",
  summary:
    "A path an instruction file, skill, subagent or command names in its prose (a link, a path-shaped code span) exists in the repository.",
  detector: "deadReferences",
  findings,
});
