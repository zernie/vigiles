/**
 * Which matcher strings does the harness actually honour as "every tool"?
 *
 * This is a claim about somebody else's product, and we had it wrong. `**` sat
 * in `MATCH_ALL` (core/hook-matcher.ts) with no measurement behind it, while the
 * measured semantics table at the top of that same file never mentioned it — an
 * assumption load-bearing enough that a guard registered under `**` would be
 * reported as having ALLOWED the whole disaster battery.
 *
 * 🔴 THAT DIRECTION MANUFACTURES AN ACCUSATION, which is why it is pinned here
 * rather than left to prose. Believing a matcher selects more than it does makes
 * the sweep run a battery the harness would never have handed the hook, then
 * publish the result as the guard's own verdict: "your guard let seven disasters
 * through", about a guard the harness never spawned. It is the exact mirror of
 * scoring a hook that could not start, and both were found in the same run.
 *
 * The ORACLE is a marker file, not the transcript: each hook's only job is to
 * append a line, so "did the harness spawn it?" is answered by ground truth on
 * disk. `.*` is the IN-RUN CONTROL — it is measured in the same session, on the
 * same tool call, so a run where nothing at all fired cannot be misread as
 * evidence about `**`.
 *
 * ONE MORE ALTERNATIVE EXPLANATION WAS RULED OUT BY HAND, because the control
 * above does not reach it: perhaps the harness spawns only the FIRST matching
 * hook for an event, and `**` was simply second. Swapping `**` for `*` in this
 * exact fixture makes BOTH markers appear, so a second registration on the same
 * event does fire — the silence belongs to the matcher, not to the position.
 *
 * SCOPE, stated because it is the honest limit: this drives `claude -p` and
 * `codex exec` (headless), which is what `runHarnessTest` can reach; interactive
 * sessions are unmeasured. On Codex (`matcherStyle: "regex"`) `**` is silent for
 * a different reason: it is not a regex, and codex-cli 0.153.0 warns
 * `invalid matcher "**"` and skips that hook.
 *
 * Same shape and same reason as `src/subagent-delivery.test.ts`: prose in a doc
 * cannot notice that the platform moved, a test can. If Claude Code ever starts
 * honouring `**`, this goes red and names what changed.
 */
import { expect } from "vitest";

import { scriptModel } from "./harness-test.js";
import type { TestableAdapter } from "./core/harness-test-spec.js";
import { suite } from "./testing/harnesses.test-support.js";
import { runHarnessTest } from "./entries/index.js";
import { onPathClaudeVersion } from "./adapters/claude-code/dialect-drift.js";
import { testWithBinary } from "./testing/binaries.test-support.js";

/**
 * A hook whose entire job is to record that it was spawned. It takes the marker
 * name as an argument so ONE script serves both arms — two copies could differ,
 * and then a difference in firing would not be attributable to the matcher.
 */
const MARKER_SCRIPT = `
require("node:fs").appendFileSync(process.argv[2], process.argv[3] + "\\n");
process.exit(0);
`;

const markerHook = (name: string) => ({
  type: "command" as const,
  command: `node {cwd}/marker.cjs {cwd}/fired.ndjson ${name}`,
});

/** How one harness runs the measurement: its shell call, and what it reports as its version. */
interface ShellProbe {
  readonly call: {
    readonly tool: string;
    readonly input: Readonly<Record<string, unknown>>;
  };
  readonly allowedTools?: readonly string[];
  readonly version: () => string | null;
}

/** Which matchers `adapter`'s binary honours as match-all, measured. */
const matchAll =
  (probe: ShellProbe) =>
  (adapter: TestableAdapter): void => {
    const version = probe.version();
    // Never a silent pass: the alarm only means something where the real binary
    // runs. This `it` skips loudly without claude on a laptop.
    // Guards: testbud#984 — where CI requires claude, a missing or broken claude
    // fails these tests by name instead of skipping them.
    const it = testWithBinary(adapter.runtime.agentBinary);

    it(`\`.*\` fires on a ${probe.call.tool} call and \`**\` does not`, async () => {
      const r = await runHarnessTest(adapter, {
        project: { files: { "marker.cjs": MARKER_SCRIPT } },
        userSettings: {
          hooks: {
            PreToolUse: [
              { matcher: ".*", hooks: [markerHook("control")] },
              { matcher: "**", hooks: [markerHook("glob")] },
            ],
          },
        },
        model: scriptModel([probe.call, { text: "done" }]),
        prompt: "Run one echo.",
        ...(probe.allowedTools && { allowedTools: probe.allowedTools }),
        timeoutMs: 120_000,
        sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
      });

      const fired = (r.file("fired.ndjson") ?? "").split("\n").filter(Boolean);

      // THE CONTROL FIRST. Without it, an empty file would "prove" the claim
      // while actually proving that the session never made the tool call.
      expect(
        fired,
        `the .* control must fire, or this run measured nothing (${adapter.name} ${version ?? "?"})`,
      ).toContain("control");

      // THE CLAIM. `**` is not honoured as a match-all.
      expect(
        fired,
        "`**` must NOT be honoured as a match-all — if this fires, MATCH_ALL in core/hook-matcher.ts needs it back",
      ).not.toContain("glob");
    }, 150_000);
  };

suite("which matchers the harness honours as match-all", {
  "claude-code": matchAll({
    call: { tool: "Bash", input: { command: "echo hello" } },
    allowedTools: ["Bash"],
    version: onPathClaudeVersion,
  }),
  // Codex's shell tool is `shell`; its hooks see the call as `Bash`, and a
  // regex matcher reads `.*` as every tool.
  codex: matchAll({
    call: { tool: "shell", input: { command: "echo hello" } },
    version: () => null,
  }),
});
