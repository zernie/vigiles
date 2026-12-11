import { assertChecks, check, runHarnessTest } from "testbud";
import { claudeCodeAdapter, scriptModel } from "testbud/harness/claude-code";

// The skill your plugin already ships.
const trace = await runHarnessTest(claudeCodeAdapter, {
  project: { files: {} },
  extensions: [{ kind: "plugin", dir: "./plugins/scv-scan" }],
  model: scriptModel([{ tool: "Skill", input: { skill: "scv-scan" } }]),
});

assertChecks(trace, [check.tool("Skill")]); // fails CI the day the skill stops resolving
