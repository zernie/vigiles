/**
 * Hook lines under the testbud names, recognised by string equality with the plan spelled the old
 * way, never by reading a line.
 */
import { describe, expect, it } from "vitest";
import { legacySpelling } from "./legacy-names.js";
import { legacyHookLines, renameHookLines } from "./legacy-hook-lines.js";

describe("legacyHookLines and renameHookLines", () => {
  const planned = [
    "node node_modules/testbud/dist/cli.js hook-runtime run-program .testbud/hooks/g.mjs",
    "sh .testbud/hook-check.sh || exit 0",
    "echo unrelated",
  ];
  const legacy = legacyHookLines(planned);

  it("maps each old-spelled planned line to the planned line", () => {
    expect([...legacy.values()]).toEqual(planned.slice(0, 2));
    // Guards: a line that does not change under the rename "migrated" onto itself.
    expect(legacy.has("echo unrelated")).toBe(false);
  });

  it("replaces only lines string-equal to an old planned line, at any nesting", () => {
    const [gate = "", check = ""] = planned;
    const oldGate = legacySpelling(gate);
    const lookAlike = `${legacySpelling(check)} `;
    const hooks = {
      PreToolUse: [{ matcher: "Bash", hooks: [{ command: oldGate }] }],
      SessionStart: [
        { command: legacySpelling(check) },
        { command: lookAlike },
      ],
      Stop: [{ command: "echo user-hook" }],
    };
    const frozen = JSON.stringify(hooks);
    const result = renameHookLines(hooks, legacy);
    expect(result.renamed).toEqual([gate, check]);
    // Guards: a look-alike of a written line rewritten by pattern instead of reported.
    expect(result.unrecognised).toEqual([lookAlike]);
    expect(JSON.stringify(result.value)).toContain('"echo user-hook"');
    expect(JSON.stringify(result.value)).toContain(JSON.stringify(lookAlike));
    // Guards: the caller's settings value edited in place.
    expect(JSON.stringify(hooks)).toBe(frozen);
  });
});
