/**
 * Whether a hand-written command or workflow still runs the old package: reported only, so a miss
 * costs a user a `!` line and a false hit costs them a look.
 */
import { describe, expect, it } from "vitest";
import { LEGACY_NAME } from "./legacy-names.js";
import {
  migrateWorkflow,
  runsLegacy,
  workflowRunsLegacy,
  workflowUsesLegacyAction,
} from "./legacy-commands.js";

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

const steps = (...lines: string[]) =>
  ["jobs:", "  check:", "    steps:", ...lines.map((l) => `      - ${l}`)].join(
    "\n",
  );

describe("workflowRunsLegacy", () => {
  it("finds a step that runs the old package", () => {
    expect(workflowRunsLegacy(steps(`run: npx ${OLD} lint`))).toBe(true);
  });

  it("leaves an Action step and an unparsable file alone", () => {
    // Guards: a `uses:` step reported as a command that runs the old package.
    expect(workflowRunsLegacy(steps(`uses: zernie/${OLD}@v1`))).toBe(false);
    expect(workflowRunsLegacy("jobs: [")).toBe(false);
  });
});

describe("workflowUsesLegacyAction", () => {
  it("finds a step that uses the Action under the old repository name", () => {
    expect(workflowUsesLegacyAction(steps(`uses: zernie/${OLD}@v1`))).toBe(
      true,
    );
    expect(
      workflowUsesLegacyAction(
        steps("run: echo hi", `uses: zernie/${OLD}@v55.0.1`),
      ),
    ).toBe(true);
  });

  it("leaves the new name, other Actions, a run step and an unparsable file alone", () => {
    // Guards: a workflow already on the new name, or one that only mentions the old name, flagged.
    expect(workflowUsesLegacyAction(steps("uses: zernie/testbud@v1"))).toBe(
      false,
    );
    expect(workflowUsesLegacyAction(steps(`uses: zernie/${OLD}-fork@v1`))).toBe(
      false,
    );
    expect(workflowUsesLegacyAction(steps(`run: echo zernie/${OLD}@v1`))).toBe(
      false,
    );
    expect(workflowUsesLegacyAction("jobs: [")).toBe(false);
  });
});

describe("migrateWorkflow", () => {
  it("renames the Action and the run words in place, keeping every other byte, and a second pass changes nothing", () => {
    const before = [
      "# CI for zernie/" + OLD + "@v1 users",
      "jobs:",
      "  lint:",
      "    strategy:",
      "      matrix: { node: [20, 22] }",
      "    steps:",
      "      - uses: actions/checkout@v4",
      `      - uses: "zernie/${OLD}@v55.0.1" # pinned`,
      `      - run: npx ${OLD} lint && ./my-${OLD}-x`,
      "      - run: |",
      `          node_modules/.bin/${OLD} audit`,
      "",
    ].join("\n");
    const after = migrateWorkflow(before);
    // Guards: a workflow left naming the old Action or binary, or rewritten beyond the exact tokens.
    expect(after).toEqual({
      kind: "rewritten",
      text: before
        .replace(`"zernie/${OLD}@v55.0.1"`, '"zernie/testbud@v55.0.1"')
        .replace(`npx ${OLD} lint`, "npx testbud lint")
        .replace(`.bin/${OLD} audit`, ".bin/testbud audit"),
    });
    const text = after.kind === "rewritten" ? after.text : "";
    // Guards: a second run that edits the file again (not idempotent).
    expect(migrateWorkflow(text)).toEqual({ kind: "unchanged" });
    // Guards: an unparsable file reported as rewritten instead of left alone.
    expect(migrateWorkflow("jobs: [\n").kind).toBe("not-yaml");
  });
});
