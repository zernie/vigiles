/**
 * Tool-contract detector test suite (vitest) — the shared cross-referencing moat
 * reused by compileAgent / scan / the subagent-tool-contract lint rule.
 *
 * Cases come in pairs: a planted defect that must FIRE, and a valid input that
 * must stay SILENT. Silence alone proves nothing about a detector that is
 * supposed to be quiet most of the time.
 *
 * The regression these pin: until 2026-08-17 vigiles had the vendor's rename
 * backwards — `Agent` (current) was on the never-available denylist and `Task`
 * (the deprecated alias) was in the built-in catalog — so it told orchestrator
 * subagents to delete the one tool they exist to use, while real tools it had
 * never heard of (`EndConversation`, `TaskOutput`, `Workflow`) and outright
 * invented ones passed in silence.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  agentRole,
  verifyToolContract,
  scoredIssues,
  advisoryIssues,
  closestTool,
  disallowedToolIssues,
} from "./tool-contract.js";
import { claudeCodeDialect as d } from "../adapters/claude-code/dialect.js";

test("a clean contract (built-ins + MCP) has no issues", () => {
  assert.deepEqual(
    verifyToolContract(
      ["Read", "Edit", "Bash", "mcp__server__tool"],
      d,
      "subagent",
    ),
    [],
  );
});

// --- BUG 4: the rename was encoded backwards -------------------------------

test("Agent is NOT reported as never-available", () => {
  const scored = scoredIssues(verifyToolContract(["Agent"], d, "subagent"));
  assert.deepEqual(scored, []);
});

test("Agent is reported as conditional, quoting the vendor's condition", () => {
  const [issue] = verifyToolContract(["Agent"], d, "subagent");
  assert.equal(issue.kind, "conditional");
  assert.equal(issue.severity, "advisory");
  assert.match(issue.message, /depth limit/);
  // The old message told you to delete it. That is the harm, not the noise.
  assert.doesNotMatch(issue.message, /remove it from the tools list/);
});

test("Agent(worker) — the parenthesised allowlist form — is not scored either", () => {
  assert.deepEqual(
    scoredIssues(
      verifyToolContract(["Agent(worker, researcher)"], d, "subagent"),
    ),
    [],
  );
});

test("Task is accepted as the deprecated alias it is, and says so", () => {
  const [issue] = verifyToolContract(["Task"], d, "subagent");
  assert.equal(issue.severity, "advisory");
  assert.match(issue.message, /deprecated alias of "Agent"/);
});

test("the docs' own worked example is clean", () => {
  // `tools: Agent(worker, researcher), Read, Bash` ships in the vendor docs.
  assert.deepEqual(
    scoredIssues(
      verifyToolContract(
        ["Agent(worker, researcher)", "Read", "Bash"],
        d,
        "subagent",
      ),
    ),
    [],
  );
});

test("ExitPlanMode is conditional (plan mode), not never-available", () => {
  const [issue] = verifyToolContract(["ExitPlanMode"], d, "subagent");
  assert.equal(issue.kind, "conditional");
  assert.match(issue.message, /permissionMode is plan/);
});

test("the unconditionally-withheld tools ARE scored", () => {
  for (const tool of [
    "AskUserQuestion",
    "EnterPlanMode",
    "ScheduleWakeup",
    "EndConversation",
    "TaskOutput",
    "WaitForMcpServers",
    "Workflow",
  ]) {
    const scored = scoredIssues(verifyToolContract([tool], d, "subagent"));
    assert.equal(scored.length, 1, `${tool} was not scored`);
    assert.equal(scored[0].kind, "never-available");
  }
});

test("the four false negatives from the dogfood sweep now fire", () => {
  // EndConversation / TaskOutput / WaitForMcpServers / Workflow were silent.
  const scored = scoredIssues(
    verifyToolContract(
      ["EndConversation", "TaskOutput", "WaitForMcpServers", "Workflow"],
      d,
      "subagent",
    ),
  );
  assert.equal(scored.length, 4);
});

// --- BUG 3's tool half: invented names were silently accepted ---------------

test("an invented tool is REPORTED, not silently accepted", () => {
  const issues = verifyToolContract(["NotARealTool"], d, "subagent");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, "unknown");
  assert.equal(issues[0].severity, "advisory");
  assert.match(issues[0].message, /not in vigiles's/);
});

test("the newly-real tools are recognised, not flagged", () => {
  // PowerShell / ToolSearch / SendMessage / Artifact / Monitor / worktrees are
  // in the vendor's background-subagent kept-list; vigiles had none of them.
  assert.deepEqual(
    verifyToolContract(
      [
        "PowerShell",
        "ToolSearch",
        "SendMessage",
        "Artifact",
        "Monitor",
        "EnterWorktree",
        "ExitWorktree",
        "TaskStop",
      ],
      d,
      "subagent",
    ),
    [],
  );
});

test("tools that no longer exist are reported rather than approved", () => {
  // Every one is REPORTED and none is scored: listing it is dead but harmless.
  // `LS`, `MultiEdit` and `BashOutput` are retired (checked live on 2.1.340);
  // `KillBash` is a working alias of `TaskStop` the catalog does not hold yet,
  // so it stays an "out of our catalog" note rather than a retired one.
  for (const gone of ["LS", "MultiEdit", "BashOutput", "KillBash"]) {
    const issues = verifyToolContract([gone], d, "subagent");
    // Guards: silence would read as approval of a dead name.
    assert.equal(issues.length, 1, `${gone} was silently accepted`);
    assert.equal(issues[0].severity, "advisory");
  }
});

test("a close typo is flagged with a did-you-mean (edit distance ≤ 2)", () => {
  const [issue] = verifyToolContract(["Edt"], d, "subagent");
  assert.equal(issue.kind, "unknown");
  assert.equal(issue.suggestion, "Edit");
  assert.match(issue.message, /Did you mean "Edit"\?/);
});

test("a suggestion never points at a tool the platform withholds", () => {
  // `Workflo` is 1 from `Workflow`, which is withheld — suggesting it would
  // trade one dead reference for another.
  assert.notEqual(closestTool("Workflo", d), "Workflow");
});

test("advisory issues never reach the grade", () => {
  const issues = verifyToolContract(
    ["Agent", "NotARealTool", "MultiEdit"],
    d,
    "subagent",
  );
  // none of these is 1 edit from a real name
  assert.equal(issues.length, 3);
  assert.deepEqual(scoredIssues(issues), []);
  assert.equal(advisoryIssues(issues).length, 3);
});

test("a Tool(restriction) suffix is stripped to its base tool", () => {
  assert.deepEqual(
    verifyToolContract(["Bash(git status:*)"], d, "subagent"),
    [],
  );
});

test('a "*" wildcard (all tools) is not flagged', () => {
  assert.deepEqual(verifyToolContract(["*"], d, "subagent"), []);
});

// --- the block-list mirror: near-match is the real signal here --------------

test("disallowedToolIssues flags ONLY a close typo of a real tool (block-list)", () => {
  // Bsh → typo of Bash (flagged); Bash → legitimately blocked (ok);
  // AskUserQuestion → withheld, harmless to list (ok); mcp__x__y → a plugin tool
  // to block (ok); Zzzzzz → bare unknown, nobody meant a real tool (suppressed).
  const issues = disallowedToolIssues(
    ["Bsh", "Bash", "AskUserQuestion", "mcp__x__y", "Zzzzzz"],
    d,
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0].tool, "Bsh");
  assert.equal(issues[0].suggestion, "Bash");
  assert.match(issues[0].message, /blocks nothing/);
});

test("blocking a conditional tool is not a finding", () => {
  assert.deepEqual(disallowedToolIssues(["Agent", "ExitPlanMode"], d), []);
});

// ── #1099: a retired name is a note, never a scored typo ─────────────────────
test("a retired tool is an advisory with its replacement and no did-you-mean", () => {
  const [issue] = verifyToolContract(["LS"], d, "subagent");
  // Guards: #1099 — `LS` was scored as a typo of `LSP`, one edit away.
  assert.equal(issue.verdict, "retired");
  assert.equal(issue.severity, "advisory");
  assert.equal(issue.suggestion, null);
  assert.doesNotMatch(issue.message, /LSP/);
  assert.match(issue.message, /Glob/);
});

test("a real one-edit typo is still scored (fails on broken)", () => {
  const [issue] = verifyToolContract(["Reed"], d, "subagent");
  // Guards: the retired list must not swallow genuine typos.
  assert.equal(issue.severity, "scored");
  assert.equal(issue.suggestion, "Read");
});

test("a retired name is not offered as a suggestion for a typo", () => {
  const [issue] = verifyToolContract(["MultiEdits"], d, "subagent");
  // Guards: retired names live outside the live vocabulary.
  assert.notEqual(issue?.suggestion, "MultiEdit");
});

// ── #1104: a main-session agent keeps the tools a subagent loses ─────────────
test("a withheld tool is scored on a subagent and silent on a main-session agent", () => {
  const sub = verifyToolContract(["AskUserQuestion"], d, "subagent");
  const main = verifyToolContract(["AskUserQuestion"], d, "main-session");
  // Guards: #1104 — fires for a helper subagent, silent under --agent, where
  // the main-session catalog (the one a skill uses) holds the tool.
  assert.equal(sub[0].severity, "scored");
  assert.deepEqual(main, []);
});

test("main-session does not soften a typo or forget a retired name", () => {
  // Guards: the role changes the catalog, not the typo or retired verdicts.
  assert.equal(
    verifyToolContract(["Reed"], d, "main-session")[0].severity,
    "scored",
  );
  assert.equal(
    verifyToolContract(["LS"], d, "main-session")[0].verdict,
    "retired",
  );
});

test("agentRole reads the dialect's main-session keys", () => {
  const keyed = { ...d, mainSessionAgentKeys: ["startHere"] };
  const none = { ...d, mainSessionAgentKeys: undefined };
  // Guards: the key is a dialect fact, not a core literal.
  assert.equal(agentRole(["name", "startHere"], keyed), "main-session");
  assert.equal(agentRole(["name", "tools"], keyed), "subagent");
  assert.equal(agentRole(["name", "startHere"], none), "subagent");
});
