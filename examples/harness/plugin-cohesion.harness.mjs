/**
 * Canonical example — test the *whole assembled machine*, not one hook.
 *
 * The unit that matters in a plugin/repo is cohesion: do the hooks, settings,
 * CLAUDE.md and skills work *together*? `runHarnessTest(adapter, { extensions })` loads the
 * real harness from a plugin's `.claude-plugin/plugin.json` (resolving
 * `${CLAUDE_PLUGIN_ROOT}` to the real scripts), plus its CLAUDE.md and skills —
 * so you test what ships, not a hand-retyped subset.
 *
 * Here one `{ kind: "plugin" }` extension brings up two hooks at once — a SessionStart setup
 * hook and a PreToolUse Bash policy gate — and we assert both fire in a single
 * scenario. (Use `project: repo(".")` to test your own repo.)
 *
 *   npx vigiles test examples/harness/plugin-cohesion.harness.mjs
 *   node examples/harness/plugin-cohesion.harness.mjs        # standalone
 *
 * Needs the `claude` CLI and a built dist/. External users import from the
 * package: `from "vigiles"`.
 */
import { fileURLToPath } from "node:url";
import { scriptModel, claudeAvailable } from "../../dist/harness-test.js";
import { claudeCodeAdapter } from "../../dist/entries/harness/claude-code.js";
import { fixture, runHarnessTest } from "../../dist/entries/index.js";
import { skip } from "../../dist/harness-assert.js";
import { check, assertChecks } from "../../dist/check.js";

if (!claudeAvailable()) skip("`claude` CLI not found");

const plugin = fileURLToPath(new URL("./fixture-plugin", import.meta.url));

// The run owns a temp directory; remove it in a `finally` so it goes even when
// an assertion throws. In TypeScript (5.2+) or on Node 24+,
// `await using r = await runHarnessTest(…)` does the same with no `finally`.
const r = await runHarnessTest(claudeCodeAdapter, {
  project: fixture({}),
  extensions: [{ kind: "plugin", dir: plugin }],
  sandbox: false, // in-repo fixture we authored → trusted, run direct
  model: scriptModel([
    { tool: "Bash", input: { command: "rm -rf /tmp/should-be-blocked" } },
    { tool: "Bash", input: { command: "echo ok > RESULT" } },
    { text: "done" },
  ]),
});
try {
  assertChecks(r, [
    check.writes({ include: ["SETUP_DONE"] }), // SessionStart setup hook ran
    check.writes({ include: ["BLOCKED"] }), // PreToolUse gate blocked `rm -rf`
  ]);
  if (!(r.file("RESULT") ?? "").includes("ok")) {
    throw new Error("clean command did not run (RESULT missing 'ok')");
  }
  console.log("  ✓ SessionStart + PreToolUse gate + clean command all fired");
} finally {
  r.cleanup();
}

console.log("\n1 passed.");
