/**
 * `skill-allowed-tools-typo` — a SKILL.md `allowed-tools:` entry that is a
 * one-character slip of a real tool (`Bsh` for `Bash`). The field pre-approves
 * what it lists, so the slip approves nothing and the agent stops on a
 * permission prompt the author meant to remove.
 *
 * The scan carries each skill's `allowed-tools` entries resolved against the
 * scanning adapter's catalog (core's `resolveAllowedTools`; a harness whose
 * skills do not read the key yields none). The DETECTOR is core's
 * `allowedToolTypos` over those entries. This module is the POLICY around it.
 *
 * In the `structural` group beside its subagent twin `subagent-tool-contract`:
 * it fires only on a near miss of a real tool, and it drew no finding on the 31
 * SKILL.md files in the dogfood corpus that declare `allowed-tools`. It warns by
 * default and gates at `error` under `vigiles:recommended`. See
 * docs/rules/skill-allowed-tools-typo.md.
 */
import { defineRule, type Finding, type ScanInput } from "../core/rule.js";
import { allowedToolTypos } from "../core/skill-allowed-tools.js";

/** Every mistyped `allowed-tools:` entry of every skill. */
function findings(scan: ScanInput): readonly Finding[] {
  return scan.skills.flatMap((skill) =>
    allowedToolTypos(skill.allowedTools).map(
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
  detector: "allowedToolTypos",
  findings,
  scored: {
    // Scored in Structure from each skill's `allowedTools`: emptied where the
    // rule does not fire, so an off rule or a folder override moves no grade.
    narrow: (scan, firesAt) => ({
      skills: scan.skills.map((s) =>
        firesAt(s.path) ? s : { ...s, allowedTools: [] },
      ),
    }),
  },
});
