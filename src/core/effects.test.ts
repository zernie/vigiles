/**
 * Effect-surface detector test suite (vitest) — the deterministic purity
 * analysis reused by compileAgent / scan / a future lint rule.
 *
 * Mirrors the shape of `tool-contract.test.ts`. The test file imports the
 * concrete Claude Code dialect (adapter) — test files are exempt from the
 * core ⊄ adapter import boundary; only `src/core/**` SOURCE files are.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  classifyToolEffect,
  effectSurface,
  pureContractViolations,
  purityViolations,
  decidePurityGate,
} from "./effects.js";
import type { ToolEffect, PurityLevel } from "./effects.js";
import { claudeCodeDialect as d } from "../adapters/claude-code/dialect.js";

// ---------------------------------------------------------------------------
// classifyToolEffect
// ---------------------------------------------------------------------------

test("a read-only built-in tool is classified read-only", () => {
  const effect: ToolEffect = classifyToolEffect("Read", d);
  assert.equal(effect, "read-only");
});

test("Grep and Glob are read-only", () => {
  assert.equal(classifyToolEffect("Grep", d), "read-only");
  assert.equal(classifyToolEffect("Glob", d), "read-only");
});

test("ToolSearch and LSP are read-only — they only report state", () => {
  assert.equal(classifyToolEffect("ToolSearch", d), "read-only");
  assert.equal(classifyToolEffect("LSP", d), "read-only");
});

test("Write is side-effecting", () => {
  assert.equal(classifyToolEffect("Write", d), "side-effecting");
});

test("Bash is side-effecting (conservatively — undecidable at tool-name level)", () => {
  assert.equal(classifyToolEffect("Bash", d), "side-effecting");
});

test("Edit is side-effecting", () => {
  assert.equal(classifyToolEffect("Edit", d), "side-effecting");
});

test("WebFetch and WebSearch are side-effecting", () => {
  assert.equal(classifyToolEffect("WebFetch", d), "side-effecting");
  assert.equal(classifyToolEffect("WebSearch", d), "side-effecting");
});

test("Task and Skill are side-effecting", () => {
  assert.equal(classifyToolEffect("Task", d), "side-effecting");
  assert.equal(classifyToolEffect("Skill", d), "side-effecting");
});

test("TodoWrite is side-effecting", () => {
  assert.equal(classifyToolEffect("TodoWrite", d), "side-effecting");
});

test("NotebookEdit and PowerShell are side-effecting", () => {
  assert.equal(classifyToolEffect("NotebookEdit", d), "side-effecting");
  // PowerShell is Bash's Windows sibling — a shell, so conservatively effectful.
  assert.equal(classifyToolEffect("PowerShell", d), "side-effecting");
});

test("Monitor is side-effecting — it runs a script, despite reading like an observer", () => {
  // The vendor: "Claude writes a small script, runs it in the background", and it
  // can open a WebSocket. Execution plus network. Getting this wrong would let a
  // spawning/executing tool pass the lethal-trifecta check it should fail.
  assert.equal(classifyToolEffect("Monitor", d), "side-effecting");
});

test("Agent (and its Task alias) are side-effecting — they spawn", () => {
  assert.equal(classifyToolEffect("Agent", d), "side-effecting");
  assert.equal(classifyToolEffect("Task", d), "side-effecting");
});

test("tools that no longer exist classify as unknown, not read-only", () => {
  // BashOutput / KillBash / MultiEdit / LS appear nowhere in the vendor docs.
  // "unknown" is the honest bucket — it keeps purity at `unrestricted` rather
  // than silently declaring a name we cannot place harmless.
  for (const gone of ["BashOutput", "KillBash", "MultiEdit", "LS"])
    assert.equal(classifyToolEffect(gone, d), "unknown", gone);
});

test("a Tool(restriction) suffix is stripped before classifying — Bash(git:*) → side-effecting", () => {
  assert.equal(classifyToolEffect("Bash(git:*)", d), "side-effecting");
});

test("a restriction-stripped read-only tool is still read-only — Read(src/*) → read-only", () => {
  assert.equal(classifyToolEffect("Read(src/*)", d), "read-only");
});

test("an MCP tool is unknown-effect (can't classify from the name alone)", () => {
  assert.equal(classifyToolEffect("mcp__myserver__do_thing", d), "unknown");
});

test("a completely unrecognized tool is unknown", () => {
  const effect: ToolEffect = classifyToolEffect("FlyingUnicorn", d);
  assert.equal(effect, "unknown");
});

// ---------------------------------------------------------------------------
// effectSurface — bucketing and purity levels
// ---------------------------------------------------------------------------

test("only read-only tools → pure surface", () => {
  const surface = effectSurface(["Read", "Grep", "Glob"], d);
  assert.deepEqual([...surface.readOnly].sort(), ["Glob", "Grep", "Read"]);
  assert.deepEqual(surface.sideEffecting, []);
  assert.deepEqual(surface.unknown, []);
  const purity: PurityLevel = surface.purity;
  assert.equal(purity, "pure");
});

test("mix of read-only + side-effecting but no Bash → bounded", () => {
  const surface = effectSurface(["Read", "Write"], d);
  assert.deepEqual(surface.readOnly, ["Read"]);
  assert.deepEqual(surface.sideEffecting, ["Write"]);
  assert.deepEqual(surface.unknown, []);
  assert.equal(surface.purity, "bounded");
});

test("presence of Bash makes purity unrestricted", () => {
  const surface = effectSurface(["Read", "Bash"], d);
  assert.equal(surface.purity, "unrestricted");
  assert.ok(surface.sideEffecting.includes("Bash"));
});

test('a wildcard "*" makes purity unrestricted (inherits-all)', () => {
  const surface = effectSurface(["*"], d);
  assert.equal(surface.purity, "unrestricted");
  // wildcard does not appear in any named bucket
  assert.equal(surface.readOnly.length, 0);
  assert.equal(surface.sideEffecting.length, 0);
  assert.equal(surface.unknown.length, 0);
});

test('an empty-string "" wildcard also makes purity unrestricted', () => {
  const surface = effectSurface([""], d);
  assert.equal(surface.purity, "unrestricted");
});

test("an unknown-effect MCP tool makes purity unrestricted", () => {
  const surface = effectSurface(["Read", "mcp__srv__tool"], d);
  assert.equal(surface.purity, "unrestricted");
  assert.deepEqual(surface.unknown, ["mcp__srv__tool"]);
});

test("de-duplication: a tool listed twice appears once per bucket", () => {
  const surface = effectSurface(["Read", "Read", "Write", "Write"], d);
  assert.deepEqual(surface.readOnly, ["Read"]);
  assert.deepEqual(surface.sideEffecting, ["Write"]);
});

test("Bash(git:*) restriction form is de-duped to Bash in the side-effecting bucket", () => {
  const surface = effectSurface(["Bash", "Bash(git:*)"], d);
  assert.deepEqual(surface.sideEffecting, ["Bash"]);
  assert.equal(surface.purity, "unrestricted");
});

test("empty tools list → pure surface", () => {
  const surface = effectSurface([], d);
  assert.equal(surface.purity, "pure");
  assert.equal(surface.readOnly.length, 0);
  assert.equal(surface.sideEffecting.length, 0);
  assert.equal(surface.unknown.length, 0);
});

// ---------------------------------------------------------------------------
// pureContractViolations
// ---------------------------------------------------------------------------

test("a purely read-only contract has no violations", () => {
  const violations = pureContractViolations(["Read", "Grep", "Glob"], d);
  assert.deepEqual(violations, []);
});

test("Write in a pure contract is a violation with an actionable message", () => {
  const violations = pureContractViolations(["Read", "Write"], d);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].tool, "Write");
  assert.equal(violations[0].effect, "side-effecting");
  assert.match(violations[0].message, /"Write" is side-effecting/);
  assert.match(violations[0].message, /pure unit cannot declare it/);
});

test("Bash in a pure contract is a violation", () => {
  const violations = pureContractViolations(["Bash"], d);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].tool, "Bash");
  assert.equal(violations[0].effect, "side-effecting");
});

test("multiple side-effecting tools each produce a separate violation", () => {
  const violations = pureContractViolations(["Write", "WebFetch", "Task"], d);
  const tools = violations.map((v) => v.tool).sort();
  assert.deepEqual(tools, ["Task", "WebFetch", "Write"]);
});

test('a "*" wildcard contract is a violation (inherits-all)', () => {
  const violations = pureContractViolations(["*"], d);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].tool, "*");
  assert.match(violations[0].message, /inherits-all/);
  assert.match(violations[0].message, /pure contract/);
});

test('an "" (empty string) wildcard contract is a violation', () => {
  const violations = pureContractViolations([""], d);
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /inherits-all/);
});

test("an MCP tool in a pure contract is a violation (unknown effect)", () => {
  const violations = pureContractViolations(["Read", "mcp__srv__tool"], d);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].tool, "mcp__srv__tool");
  assert.equal(violations[0].effect, "unknown");
  assert.match(violations[0].message, /unknown effect class/);
});

test("de-duplication: a side-effecting tool listed twice produces one violation", () => {
  const violations = pureContractViolations(["Write", "Write"], d);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].tool, "Write");
});

test("a Bash(restriction) form is correctly flagged as side-effecting", () => {
  const violations = pureContractViolations(["Bash(git status:*)"], d);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].tool, "Bash");
  assert.equal(violations[0].effect, "side-effecting");
});

// ---------------------------------------------------------------------------
// purityViolations — the level-aware floor (bounded allows decidable effects)
// ---------------------------------------------------------------------------

test('purityViolations("bounded") allows a decidable side-effecting tool', () => {
  // Write/Edit are confined to the boundary in a bounded unit — not a violation.
  const violations = purityViolations(["Read", "Write", "Edit"], d, "bounded");
  assert.deepEqual(violations, []);
});

test('purityViolations("bounded") refuses a shell, and admits Write/Edit', () => {
  // Guards: the floor no longer leans on a runtime gate no install wires.
  const violations = purityViolations(["Read", "Write", "Bash"], d, "bounded");
  assert.deepEqual(
    violations.map((v) => v.tool),
    ["Bash"],
  );
  assert.deepEqual(
    purityViolations(["Read", "Write", "Edit"], d, "bounded"),
    [],
  );
});

test("the bounded floor admits a tool exactly when its surface is not unrestricted", () => {
  for (const tool of d.builtinAgentTools) {
    const admitted = purityViolations([tool], d, "bounded").length === 0;
    const surface = effectSurface([tool], d).purity;
    // Guards: floor and surface read one set; PowerShell, Monitor and Agent
    // were admitted by the floor while the surface called them unbounded.
    assert.equal(admitted, surface !== "unrestricted", tool);
  }
});

test('purityViolations("bounded") still bars an unknown-effect tool and a wildcard', () => {
  assert.ok(purityViolations(["mcp__srv__tool"], d, "bounded").length > 0);
  assert.ok(purityViolations(["*"], d, "bounded").length > 0);
});

test('purityViolations("pure") still bars Bash (a pure unit may only observe)', () => {
  const violations = purityViolations(["Read", "Bash"], d, "pure");
  assert.equal(violations.length, 1);
  assert.equal(violations[0].tool, "Bash");
});

test('purityViolations("unrestricted") never reports a violation', () => {
  assert.deepEqual(
    purityViolations(["Bash", "mcp__srv__tool", "*"], d, "unrestricted"),
    [],
  );
});

test('purityViolations("pure") matches pureContractViolations', () => {
  const tools = ["Read", "Write", "Bash", "mcp__srv__tool"];
  assert.deepEqual(
    purityViolations(tools, d, "pure"),
    pureContractViolations(tools, d),
  );
});

// ---------------------------------------------------------------------------
// decidePurityGate — the runtime, command-refined gate
// ---------------------------------------------------------------------------

test("decidePurityGate: unrestricted allows anything", () => {
  assert.equal(
    decidePurityGate("unrestricted", "Write", undefined, d).allow,
    true,
  );
  assert.equal(
    decidePurityGate("unrestricted", "Bash", "rm -rf /", d).allow,
    true,
  );
});

test("decidePurityGate: a read-only tool is allowed at every level", () => {
  assert.equal(decidePurityGate("pure", "Read", undefined, d).allow, true);
  assert.equal(decidePurityGate("bounded", "Grep", undefined, d).allow, true);
});

test("decidePurityGate: a read-only Bash command is allowed (observation)", () => {
  assert.equal(decidePurityGate("pure", "Bash", "git status", d).allow, true);
  assert.equal(decidePurityGate("bounded", "Bash", "ls -la", d).allow, true);
});

test("decidePurityGate: a mutating Bash command is denied, naming the command", () => {
  const dec = decidePurityGate("bounded", "Bash", "git push origin main", d);
  assert.equal(dec.allow, false);
  assert.match(dec.message, /git push origin main/);
  assert.match(dec.message, /read-only/);
});

test("decidePurityGate: an undecidable Bash command (no command / eval) is denied", () => {
  assert.equal(decidePurityGate("bounded", "Bash", undefined, d).allow, false);
  assert.equal(
    decidePurityGate("bounded", "Bash", 'eval "$X"', d).allow,
    false,
  );
});

test("decidePurityGate: a Bash(restriction) form is still command-refined", () => {
  assert.equal(
    decidePurityGate("bounded", "Bash(git:*)", "git log", d).allow,
    true,
  );
  assert.equal(
    decidePurityGate("bounded", "Bash(git:*)", "git commit -m x", d).allow,
    false,
  );
});

test("decidePurityGate: a non-Bash side-effecting tool is allowed under bounded, denied under pure", () => {
  assert.equal(decidePurityGate("bounded", "Write", undefined, d).allow, true);
  assert.equal(decidePurityGate("bounded", "Edit", undefined, d).allow, true);
  const pure = decidePurityGate("pure", "Write", undefined, d);
  assert.equal(pure.allow, false);
  assert.match(pure.message, /only observe/);
});

test("decidePurityGate: an unknown-effect (MCP) tool is denied under pure and bounded", () => {
  assert.equal(
    decidePurityGate("pure", "mcp__srv__tool", undefined, d).allow,
    false,
  );
  const dec = decidePurityGate("bounded", "mcp__srv__tool", undefined, d);
  assert.equal(dec.allow, false);
  assert.match(dec.message, /unknown effect class/);
});

// ---------------------------------------------------------------------------
// one `tools` entry naming two tools
// ---------------------------------------------------------------------------

test("an entry naming two tools is judged by both, not by its first", () => {
  // Guards: the harness splits `tools:` on commas, so the second name runs too.
  assert.deepEqual(
    purityViolations(["Read(a), Bash"], d, "pure").map((v) => v.tool),
    ["Bash"],
  );
  assert.deepEqual(
    purityViolations(["Write(a), Bash"], d, "bounded").map((v) => v.tool),
    ["Bash"],
  );
  assert.equal(effectSurface(["Read(a), Bash"], d).purity, "unrestricted");
});

test("a comma inside a tool's parentheses stays one tool", () => {
  // Guards: a restriction listing several patterns is not read as extra tools.
  assert.deepEqual(purityViolations(["Read(a, b)"], d, "pure"), []);
  assert.deepEqual(effectSurface(["Read(a, b)"], d).readOnly, ["Read"]);
});
