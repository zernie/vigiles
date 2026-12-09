/**
 * Tests for agent-files.ts — which markdown files under an agents directory a
 * harness registers as subagents, by scope, as the dialect records it (#1123).
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import {
  agentFileRuleProblems,
  agentFileScope,
  agentFileVerdict,
  type AgentFileRules,
} from "./agent-files.js";

const RULES: AgentFileRules = {
  unnamed: { project: "documentation", plugin: "agent" },
  capturedFrom: "a probe",
};
const dialect = { experimental_agentFiles: RULES };
const layout = { surfaces: { agent: "agents" }, userSurfaceRoot: ".home" };

test("scope: a path under the layout's user surface root is project scope", () => {
  assert.equal(agentFileScope(".home/agents/x.md", layout), "project");
  assert.equal(agentFileScope("agents/x.md", layout), "plugin");
  // Guards: a sibling dir whose name only starts like the root is not the root.
  assert.equal(agentFileScope(".homework/agents/x.md", layout), "plugin");
  assert.equal(agentFileScope(".home/agents/x.md", { surfaces: {} }), "plugin");
});

test("project scope: a file with no `name` is documentation", () => {
  const unnamed = [
    "# Agents in this folder\n\nprose\n",
    "---\ndescription: only a description\n---\nbody\n",
    "---\ntitle: other keys\n---\nbody\n",
    "---\n---\nbody\n",
    "---\nname:\ndescription: a blank name\n---\nbody\n",
    "\n---\nname: late\ndescription: frontmatter not on line one\n---\n",
  ];
  unnamed.forEach((md) => {
    assert.deepEqual(
      agentFileVerdict(md, "project", dialect),
      { kind: "documentation", scope: "project" },
      md,
    );
  });
});

test("project scope: a named file, or one whose frontmatter is dropped, is an agent", () => {
  const agents = [
    "---\nname: real-one\ndescription: reviews a diff\n---\nbody\n",
    // A name with no description is skipped by the harness, not read as
    // documentation: the missing-field charge is the true finding.
    "---\nname: name-only\n---\nbody\n",
  ];
  agents.forEach((md) => {
    assert.deepEqual(agentFileVerdict(md, "project", dialect), {
      kind: "agent",
    });
  });
});

test("plugin scope, or a dialect without the rules: every file is an agent", () => {
  const prose = "# README\n\nprose\n";
  assert.deepEqual(agentFileVerdict(prose, "plugin", dialect), {
    kind: "agent",
  });
  assert.deepEqual(agentFileVerdict(prose, "project", {}), { kind: "agent" });
});

test("rule problems: an agent-less layout, a missing user root, no capturedFrom", () => {
  assert.deepEqual(agentFileRuleProblems(RULES, layout), []);
  assert.deepEqual(agentFileRuleProblems(undefined, { surfaces: {} }), []);
  assert.equal(agentFileRuleProblems(RULES, { surfaces: {} }).length, 2);
  assert.equal(
    agentFileRuleProblems(RULES, { surfaces: { agent: "agents" } }).length,
    1,
  );
  assert.equal(
    agentFileRuleProblems({ ...RULES, capturedFrom: " " }, layout).length,
    1,
  );
});
