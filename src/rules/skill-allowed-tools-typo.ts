/**
 * `skill-allowed-tools-typo` — a SKILL.md `allowed-tools:` entry that is a
 * one-character slip of a real tool (`Bsh` for `Bash`). The field pre-approves
 * what it lists, so the slip approves nothing and the agent stops on a
 * permission prompt the author meant to remove.
 *
 * The DETECTOR is core's `skillAllowedToolTypos`, run once per skill by the
 * scan against the scanning adapter's dialect (a harness whose skills do not
 * read `allowed-tools` yields nothing). This module is the POLICY around it.
 *
 * In the `experimental` group: no held-out labelled sample has measured its
 * false-positive rate yet, so it is off by default, never in the audit score,
 * and on at `warn` through `vigiles:experimental`. See
 * docs/rules/skill-allowed-tools-typo.md.
 */
import { defineRule, type Finding, type ScanInput } from "../core/rule.js";

/** Every mistyped `allowed-tools:` entry of every skill. */
function findings(scan: ScanInput): readonly Finding[] {
  return scan.skills.flatMap((skill) =>
    skill.allowedToolTypos.map(
      (t): Finding => ({
        kind: "finding",
        path: skill.path,
        subject: skill.name,
        message: `allowed-tools entry "${t.tool}" is not a tool, so it pre-approves nothing; did you mean "${t.suggestion}"?`,
      }),
    ),
  );
}

export const skillAllowedToolsTypo = defineRule({
  id: "skill-allowed-tools-typo",
  group: "experimental",
  bucket: "structural-closed",
  surface: ["skill"],
  defaultSeverity: "off",
  cure: "edit",
  summary:
    "A SKILL.md allowed-tools entry is not a one-character typo of a real tool.",
  detector: "skillAllowedToolTypos",
  findings,
});
