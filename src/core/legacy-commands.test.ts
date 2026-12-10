/**
 * Whether a hand-written command or workflow still runs the old package: reported only, so a miss
 * costs a user a `!` line and a false hit costs them a look.
 */
import { describe, expect, it } from "vitest";
import { LEGACY_NAME } from "./legacy-names.js";
import { runsLegacy, workflowRunsLegacy } from "./legacy-commands.js";

const OLD = LEGACY_NAME;

describe("runsLegacy", () => {
  it.each([
    `npx ${OLD} lint`,
    `${OLD}@latest audit`,
    `node node_modules/${OLD}/dist/cli.js compile`,
    `node_modules/.bin/${OLD} lint`,
  ])("finds the old package in %s", (command) => {
    expect(runsLegacy(command)).toBe(true);
  });

  it.each([
    "npx testbud lint",
    `echo ${OLD}-report.html`,
    `uses: zernie/${OLD}@v1`,
  ])("leaves %s alone", (command) => {
    // Guards: a script flagged because a word only contains the old name.
    expect(runsLegacy(command)).toBe(false);
  });
});

describe("workflowRunsLegacy", () => {
  const steps = (...lines: string[]) =>
    [
      "jobs:",
      "  check:",
      "    steps:",
      ...lines.map((l) => `      - ${l}`),
    ].join("\n");

  it("finds a step that runs the old package", () => {
    expect(workflowRunsLegacy(steps(`run: npx ${OLD} lint`))).toBe(true);
  });

  it("leaves the Action's own slug and an unparsable file alone", () => {
    // Guards: the GitHub Action, which keeps its slug, reported as a step to change.
    expect(workflowRunsLegacy(steps(`uses: zernie/${OLD}@v1`))).toBe(false);
    expect(workflowRunsLegacy("jobs: [")).toBe(false);
  });
});
