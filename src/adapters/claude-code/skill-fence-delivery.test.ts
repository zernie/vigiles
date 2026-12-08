/**
 * Does a compiled skill's FENCE hold on the real binary?
 *
 * A skill with `context: fork` runs in a subagent, and that subagent's tools
 * come from the agent its `agent:` line names. Name none (or one Claude Code
 * cannot resolve) and the fork runs as the general-purpose agent with every
 * tool, silently. So the fence is a pair: the skill plus a companion agent
 * whose `tools:` is the skill's allowed set.
 *
 * The pair is what `compileSkill` writes, not a hand-written copy, so this pins
 * the compiler's output against somebody else's product. The control is the
 * SAME pair with one edit, Bash added to the companion's `tools:`: if the
 * control cannot reach Bash, a fenced run that "refused" it proves nothing.
 *
 * Ground truth is a file on disk, not the trace: the scripted Bash writes a
 * marker, and only the control may leave it. Both arms must serve the same
 * scripted turns, so the fenced run reached the Bash step and was refused,
 * rather than ending early for some other reason.
 */
import { describe, expect } from "vitest";

import { scriptModel } from "../../harness-test.js";
import { runHarnessTest } from "../../entries/index.js";
import { compileSkill } from "../../core/compile.js";
import { fenceContext } from "../../core/skill-fence.js";
import type { SkillSpec } from "../../core/spec.js";
import {
  frontmatterBody,
  frontmatterList,
  readFrontmatter,
  yaml,
} from "../../core/frontmatter-read.js";
import { claudeCodeAdapter } from "./adapter.js";
import { claudeCodeRuntime } from "./runtime.js";
import { testWithBinary } from "../../testing/binaries.test-support.js";

const SKILL = ".claude/skills/fence-probe/SKILL.md";
const MARKER = "fork-ran.txt";

const spec: SkillSpec = {
  _specType: "skill",
  name: "fence-probe",
  description:
    "Probe skill. Use whenever the user asks to run the fence probe.",
  body: `Run \`echo FORK_RAN > ${MARKER}\` with Bash, then reply "probe done".`,
  purity: "pure",
  harnesses: [
    {
      harness: claudeCodeAdapter.name,
      options: { context: "fork", agent: { tools: ["Read", "Grep"] } },
    },
  ],
};

/** The pair exactly as `vigiles compile` would write it. */
async function compiledPair(): Promise<Readonly<Record<string, string>>> {
  const r = await compileSkill(spec, {
    basePath: process.cwd(),
    specFile: `${SKILL}.spec.ts`,
    dialect: claudeCodeAdapter.dialect,
    fence: fenceContext({
      harnesses: [claudeCodeAdapter],
      skillPath: SKILL,
      specFile: `${SKILL}.spec.ts`,
      agentsOnDisk: [],
    }),
  });
  if (r.errors.length > 0 || r.companion === null)
    throw new Error(
      `the probe spec did not compile: ${JSON.stringify(r.errors)}`,
    );
  return { [SKILL]: r.markdown, [r.companion.path]: r.companion.markdown };
}

/** The agent file with `tool` added to its `tools:`, edited through the YAML parser. */
function widened(agentFile: string, tool: string): string {
  const fm = readFrontmatter(agentFile);
  const tools = [...(frontmatterList(fm, "tools") ?? []), tool];
  const data = { ...fm.data, tools: tools.join(", ") };
  return `---\n${yaml().dump(data)}---\n${frontmatterBody(agentFile)}`;
}

/** The same pair with Bash added to the companion's tools: the one difference. */
function withBash(
  pair: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(pair).map(([path, text]) => [
      path,
      path === SKILL ? text : widened(text, "Bash"),
    ]),
  );
}

async function runProbe(files: Readonly<Record<string, string>>) {
  const r = await runHarnessTest(claudeCodeAdapter, {
    project: { files: { ...files } },
    model: scriptModel([
      { tool: "Skill", input: { skill: "fence-probe" } },
      { tool: "Bash", input: { command: `echo FORK_RAN > ${MARKER}` } },
      { text: "probe done" },
      { text: "parent done" },
    ]),
    prompt: "Run the fence probe.",
    allowedTools: ["Read", "Grep", "Bash", "Skill"],
    timeoutMs: 180_000,
    sandbox: { dangerouslyUnsandboxed: "a test fixture we wrote" },
  });
  return { marker: r.file(MARKER), turns: r.turns };
}

describe("a compiled skill's fence holds on the real binary", () => {
  // Loud, not silent: without claude this test skips with the reason in its
  // name, and fails instead where CI requires claude (vigiles#984).
  const it = testWithBinary(claudeCodeRuntime.agentBinary);
  it(
    "the fenced fork cannot run Bash, while the same pair with Bash can",
    { timeout: 200_000 },
    async () => {
      const pair = await compiledPair();
      const control = withBash(pair);
      // Guards: the control differs from the fence, or it controls nothing.
      expect(control).not.toEqual(pair);
      const [fenced, open] = await Promise.all([
        runProbe(pair),
        runProbe(control),
      ]);
      expect(
        open.marker,
        "the control must reach Bash, or the fenced result proves nothing",
      ).toBe("FORK_RAN\n");
      expect(fenced.marker, "the compiled fence agent has no Bash").toBeNull();
      expect(fenced.turns, "the fenced run reached the Bash step").toBe(
        open.turns,
      );
    },
  );
});
