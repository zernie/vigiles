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
 * In the `structural` group beside its subagent twin `subagent-tool-contract`:
 * it fires only on a near miss of a real tool, and it drew no finding on the 31
 * SKILL.md files in the dogfood corpus that declare `allowed-tools`. It warns by
 * default and gates at `error` under `vigiles:recommended`. See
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
  group: "structural",
  bucket: "structural-closed",
  surface: ["skill"],
  defaultSeverity: "warn",
  cure: "edit",
  summary:
    "A SKILL.md allowed-tools entry is not a one-character typo of a real tool.",
  detector: "skillAllowedToolTypos",
  findings,
  scored: {
    // Scored in Structure from each skill's `allowedToolTypos`: emptied where
    // the rule does not fire, so an off rule or a folder override moves no grade.
    narrow: (scan, firesAt) => ({
      skills: scan.skills.map((s) =>
        firesAt(s.path) ? s : { ...s, allowedToolTypos: [] },
      ),
    }),
  },
});
