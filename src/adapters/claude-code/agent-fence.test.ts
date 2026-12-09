/**
 * Claude Code subagent contracts at compile and scan time: a `tools` wildcard is
 * refused, and an inherits-all agent's `disallowedTools` is subtracted from its
 * lethal-trifecta legs the way a skill's fence is. Codex has no agent surface;
 * its side is in ../codex/codex.test.ts.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { claudeCodeDialect } from "./dialect.js";
import { claudeCodeLayout } from "./layout.js";
import { compileAgent, compileSkill } from "../../core/compile.js";
import { experimental_agent, experimental_skill } from "../../core/spec.js";
import { scanPlugin } from "../../scan.js";
import { makeTmpDir, cleanupTmpDir, REPO_ROOT } from "../../core/test-utils.js";
import { diskView } from "../../host/disk-view.io.js";

function write(dir: string, rel: string, content: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

test('a `tools: ["*"]` wildcard is refused on an agent and on a skill, naming the field and the cure', async () => {
  const agent = await compileAgent(
    experimental_agent({
      name: "wild",
      description: "Wildcard tools.",
      tools: ["*"],
      body: "b",
    }),
    {
      basePath: REPO_ROOT,
      specFile: "agents/wild.md.spec.ts",
      dialect: claudeCodeDialect,
    },
  );
  // Guards: the invalid frontmatter `tools: *` is never rendered; it is an error.
  assert.ok(agent.errors.length > 0);
  assert.match(agent.errors[0].message, /tools/);
  assert.match(agent.errors[0].message, /omit/i);
  const skill = await compileSkill(
    experimental_skill({
      name: "wild",
      description: "Wildcard tools.",
      tools: ["*"],
      body: "b",
    }),
    { basePath: REPO_ROOT, dialect: claudeCodeDialect },
  );
  // Guards: the same refusal fires on the skill surface.
  assert.ok(skill.errors.length > 0);
  assert.match(skill.errors[0].message, /tools/);
  assert.match(skill.errors[0].message, /omit/i);
});

test("an omitted `tools` and an empty `tools: []` are not refused as wildcards", async () => {
  for (const tools of [undefined, []]) {
    const { errors } = await compileAgent(
      experimental_agent({
        name: "plain",
        description: "No wildcard.",
        ...(tools === undefined ? {} : { tools }),
        body: "b",
      }),
      {
        basePath: REPO_ROOT,
        specFile: "agents/plain.md.spec.ts",
        dialect: claudeCodeDialect,
      },
    );
    // Guards: only a literal wildcard entry is refused; `tools: []` is untouched.
    assert.deepEqual(errors, []);
  }
});

test("an inherits-all subagent whose disallowedTools closes a leg has no trifecta", () => {
  const dir = makeTmpDir("scan-trifecta-agent-deny");
  write(
    dir,
    "agents/denied.md",
    "---\nname: denied\ndescription: Inherits tools minus the network\ndisallowedTools: WebFetch, WebSearch, Bash\n---\nbody\n",
  );
  write(
    dir,
    "agents/open.md",
    "---\nname: open\ndescription: Inherits tools, denies a bit\ndisallowedTools: WebFetch\n---\nbody\n",
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  // Guards: the agent path subtracts disallowedTools like the skill fence does.
  assert.equal(r.agents.find((a) => a.name === "denied")?.trifecta, null);
  // Guards: a deny list that closes no whole leg still reports the advisory.
  assert.equal(
    r.agents.find((a) => a.name === "open")?.trifecta?.severity,
    "advisory",
  );
  cleanupTmpDir(dir);
});

test("a restricted deny and an unreadable block do not acquit an inherits-all agent", () => {
  const dir = makeTmpDir("scan-trifecta-agent-deny-limits");
  write(
    dir,
    "agents/restricted.md",
    "---\nname: restricted\ndescription: Restricted deny\ndisallowedTools: WebFetch, WebSearch, Bash(curl:*)\n---\nbody\n",
  );
  // An unclosed QUOTE, which Claude Code 2.1.340 drops (./dialect.test.ts). An
  // unclosed `[` is no longer the fixture: checked live, Claude Code loads
  // `description: [unclosed` and honours its deny list (#1108).
  write(
    dir,
    "agents/broken.md",
    '---\nname: broken\ndescription: "unclosed\ndisallowedTools: WebFetch, WebSearch, Bash\n---\nbody\n',
  );
  const r = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect);
  // Guards: a restricted deny (`Bash(curl:*)`) removes nothing, as for skills.
  assert.notEqual(
    r.agents.find((a) => a.name === "restricted")?.trifecta,
    null,
  );
  // Guards: an unreadable block is not a fence, so its deny list cannot acquit.
  assert.notEqual(r.agents.find((a) => a.name === "broken")?.trifecta, null);
  cleanupTmpDir(dir);
});

test("an agent with `tools: []` compiles to an explicit empty list, read back as zero tools", async () => {
  const { markdown, errors } = await compileAgent(
    experimental_agent({
      name: "none",
      description: "Holds no tools at all.",
      tools: [],
      purity: "pure",
      body: "b",
    }),
    {
      basePath: REPO_ROOT,
      specFile: "agents/none.md.spec.ts",
      dialect: claudeCodeDialect,
    },
  );
  assert.deepEqual(errors, []);
  const dir = makeTmpDir("compile-agent-empty-tools");
  write(dir, "agents/none.md", markdown);
  const agent = scanPlugin(diskView(dir), claudeCodeLayout, claudeCodeDialect)
    .agents[0];
  // Guards: `tools: []` means zero tools, never "no line" (which inherits every tool).
  assert.deepEqual(agent.tools, []);
  // Guards: zero tools hold no trifecta leg.
  assert.equal(agent.trifecta, null);
  cleanupTmpDir(dir);
});
