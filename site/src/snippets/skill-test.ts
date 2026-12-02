import { assertChecks, check, fixture, runHarnessTest } from "vigiles";
import { claudeCodeAdapter, scriptModel } from "vigiles/harness/claude-code";

// The skill your plugin already ships.
const trace = await runHarnessTest(claudeCodeAdapter, {
  project: fixture({}),
  extensions: [{ kind: "plugin", dir: "./plugins/scv-scan" }],
  model: scriptModel([{ tool: "Skill", input: { skill: "scv-scan" } }]),
});

assertChecks(trace, [check.tool("Skill")]); // fails CI the day the skill stops resolving
