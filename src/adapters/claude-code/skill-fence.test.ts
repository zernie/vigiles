/**
 * The Claude Code fence port: where a fenced skill may live, which entry
 * options keep `purity: "pure"`, the spec-host marker on the public entry, the
 * entry's type bound to the schema compile parses with, and the pair
 * `compileSkill` writes through this port. Delivery (does the harness honour
 * the pair?) is measured in ./skill-fence-delivery.test.ts.
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DeepReadonly } from "ts-essentials";
import type { z } from "zod";

import { compileSkill } from "../../core/compile.js";
import { fenceContext } from "../../core/skill-fence.js";
import type { SkillSpec } from "../../core/spec.js";
import { declareSpecHostFormats } from "../../core/spec-host-format.js";
import { cleanupTmpDir, makeTmpDir } from "../../core/test-utils.js";
import {
  frontmatterList,
  frontmatterScalar,
  readFrontmatter,
} from "../../core/frontmatter-read.js";
import { claudeCodeAdapter } from "./adapter.js";
import {
  claudeCodeSkillFence,
  experimental_skillTarget,
  type ClaudeCodeSkillOptions,
  type SkillOptionsSchema,
} from "./skill-fence.js";

const HOME = ".claude/skills/probe/SKILL.md";

const lower = (skillPath: string, options: Readonly<Record<string, unknown>>) =>
  claudeCodeSkillFence.lower({
    skillName: "probe",
    skillPath,
    purity: "pure",
    options,
  });

const fork = (tools: readonly string[], extra: object = {}) => ({
  context: "fork",
  agent: { tools },
  ...extra,
});

describe("claudeCodeSkillFence.lower", () => {
  it("fences a project skill with a companion holding exactly its tools", () => {
    const r = lower(HOME, fork(["Read", "Grep"]));
    assert.equal(r.kind, "fenced");
    if (r.kind !== "fenced") return;
    // Guards: the skill names the companion, and the companion carries the allowed set.
    assert.equal(r.skill.agent, r.companion.name);
    assert.equal(r.skill.context, "fork");
    assert.deepEqual(r.companion.tools, ["Read", "Grep"]);
    assert.equal(r.companionPath, `.claude/agents/${r.companion.name}.md`);
    assert.equal(r.skill.model, undefined);
  });

  it("lowers the entry's model onto the skill, where the fork reads it", () => {
    const r = lower(HOME, fork(["Read"], { model: "haiku" }));
    // Guards: `model` with `context: fork` sets the forked agent's model.
    assert.ok(r.kind === "fenced" && r.skill.model === "haiku");
  });

  for (const path of [
    "skills/probe/SKILL.md",
    ".claude/skills/other/SKILL.md",
    "nested/.claude/skills/probe/SKILL.md",
  ]) {
    it(`refuses a skill outside the project home: ${path}`, () => {
      // Guards: no companion is written where Claude Code may not resolve it bare.
      assert.equal(lower(path, fork(["Read"])).kind, "refused");
    });
  }
});

describe("claudeCodeSkillFence.lower: entries that cannot keep pure", () => {
  for (const [why, options] of [
    ["no fork: inline, allowed-tools only pre-approves", {}],
    ["no fork, tools alone", { agent: { tools: ["Read"] } }],
    ["a fork with no agent runs general-purpose", { context: "fork" }],
    ["an empty tool list", fork([])],
    ["an unknown entry key", fork(["Read"], { extra: 1 })],
    [
      "an unknown agent key",
      { context: "fork", agent: { tools: ["Read"], x: 1 } },
    ],
    ["the retired tools key", { tools: ["Read"] }],
    [
      "a context other than fork",
      { context: "inline", agent: { tools: ["Read"] } },
    ],
    ["an empty model", fork(["Read"], { model: "" })],
  ] as const) {
    it(`refuses ${why}`, () => {
      // Guards: every entry that would not hold the promise is refused, never lowered.
      assert.equal(lower(HOME, options).kind, "refused");
    });
  }

  for (const tool of [
    "Bash",
    "Write",
    "WebFetch",
    "mcp__x__y",
    "Nonsense",
    // An agent's `tools:` is one comma-separated line, so any entry that is not
    // exactly a tool name can smuggle a second tool past the check.
    "Read(x), Bash",
    "Read ( , Write",
    "Read(*)",
    " Read",
    "read",
  ]) {
    it(`refuses ${tool}: it is not a read`, () => {
      const r = lower(HOME, fork(["Read", tool]));
      assert.equal(r.kind, "refused");
      // Guards: the refusal names the offending tool so the author can fix it.
      assert.ok(r.kind === "refused" && r.message.includes(`"${tool}"`));
    });
  }
});

// The type's arrays are readonly by choice; the parse's are not.
type Parsed = DeepReadonly<z.infer<ReturnType<typeof SkillOptionsSchema>>>;
type SameKeys<A, B> = [keyof A] extends [keyof B]
  ? [keyof B] extends [keyof A]
    ? true
    : false
  : false;

describe("experimental_skillTarget", () => {
  it("has a type bound to the schema compile parses with", () => {
    // Guards: a value the entry's type admits always passes compile's parse…
    const admitted = (o: ClaudeCodeSkillOptions): Parsed => o;
    // …and the two name the same keys, at both levels, so neither adds a field
    // the other would refuse or drop. (The type REQUIRES `context` and `agent`;
    // the parse leaves them optional so compile names the missing one.)
    const top: SameKeys<ClaudeCodeSkillOptions, Parsed> = true;
    const agent: SameKeys<
      NonNullable<ClaudeCodeSkillOptions["agent"]>,
      NonNullable<Parsed["agent"]>
    > = true;
    assert.ok(typeof admitted === "function" && top && agent);
  });

  it("is the adapter's entry and builds a target for this harness", () => {
    declareSpecHostFormats();
    const options = {
      model: "haiku",
      context: "fork",
      agent: { tools: ["Read"] },
    } as const;
    const expected = { harness: claudeCodeAdapter.name, options };
    // Guards: the adapter's door and the module's function build the same target.
    assert.deepEqual(
      claudeCodeAdapter.experimental_skillTarget(options),
      expected,
    );
    assert.deepEqual(experimental_skillTarget(options), expected);
  });

  it("throws when the spec host does not declare the format", () => {
    const key = Symbol.for("vigiles.spec-host.formats");
    const saved: unknown = Reflect.get(globalThis, key);
    Reflect.deleteProperty(globalThis, key);
    try {
      // Guards: an older CLI loading a newer spec fails loudly, never drops the fence.
      assert.throws(() =>
        claudeCodeAdapter.experimental_skillTarget({
          context: "fork",
          agent: { tools: ["Read"] },
        }),
      );
    } finally {
      Reflect.set(globalThis, key, saved);
    }
  });
});

describe("experimental_skillTarget from JavaScript", () => {
  it("passes an untyped entry without agent on to compile's refusal", () => {
    declareSpecHostFormats();
    // A JavaScript spec skips the type; the builder must not crash on it.
    const target: unknown = Reflect.apply(experimental_skillTarget, undefined, [
      { context: "fork" },
    ]);
    assert.ok(typeof target === "object" && target !== null);
    const options: unknown = Reflect.get(target, "options");
    assert.deepEqual(options, { context: "fork" });
    // Guards: the missing agent is refused by name at compile, not dropped.
    const r = lower(HOME, { context: "fork" });
    assert.ok(r.kind === "refused" && r.message.includes("agent"));
  });
});

describe("compileSkill through this port", () => {
  const spec: SkillSpec = {
    _specType: "skill",
    name: "probe",
    description: "Read the repo and report what it finds.",
    body: "Read files and summarize them.",
    purity: "pure",
    harnesses: [
      {
        harness: claudeCodeAdapter.name,
        options: fork(["Read", "Grep"], { model: "haiku" }),
      },
    ],
  };

  it("emits a forked skill naming a companion whose tools are the allowed set", async () => {
    const specFile = `${HOME}.spec.ts`;
    const r = await compileSkill(spec, {
      basePath: process.cwd(),
      specFile,
      dialect: claudeCodeAdapter.dialect,
      fence: fenceContext({
        harnesses: [claudeCodeAdapter],
        skillPath: HOME,
        specFile,
        agentsOnDisk: [],
      }),
    });
    assert.deepEqual(r.errors, []);
    assert.ok(r.companion !== null);
    const skill = readFrontmatter(r.markdown);
    const agent = readFrontmatter(r.companion?.markdown ?? "");
    // Guards: the pair is consistent on disk, which is what Claude Code reads.
    assert.equal(frontmatterScalar(skill, "context"), "fork");
    assert.equal(
      frontmatterScalar(skill, "agent"),
      frontmatterScalar(agent, "name"),
    );
    assert.deepEqual(frontmatterList(agent, "tools"), ["Read", "Grep"]);
    assert.equal(frontmatterScalar(skill, "model"), "haiku");
    assert.ok(r.artifact !== null && r.companion?.artifact !== null);
    // Guards: the promise is the companion's (marker for the runtime gate),
    // and the skill carries no second, unchecked one.
    assert.match(r.companion?.markdown ?? "", /vigiles:purity:pure/);
    assert.doesNotMatch(r.markdown, /vigiles:purity/);
  });
});

describe("the builder through the CLI", () => {
  it("compiles under the format the CLI declares", () => {
    const dir = makeTmpDir();
    try {
      const repo = resolve(import.meta.dirname, "../../..");
      mkdirSync(join(dir, "node_modules"));
      symlinkSync(repo, join(dir, "node_modules", "vigiles"), "dir");
      writeFileSync(join(dir, "package.json"), '{"type":"module"}');
      const spec = `${HOME}.spec.ts`;
      mkdirSync(join(dir, dirname(spec)), { recursive: true });
      writeFileSync(
        join(dir, spec),
        `import { experimental_skill } from "vigiles/spec";\n` +
          `import { claudeCodeAdapter } from "vigiles/harness/claude-code";\n` +
          `export default experimental_skill({ name: "probe",\n` +
          `  description: "Read the repo and report what it finds.",\n` +
          `  body: "Read files and summarize them.", purity: "pure",\n` +
          `  harnesses: [claudeCodeAdapter.experimental_skillTarget({\n` +
          `    model: "haiku", context: "fork", agent: { tools: ["Read"] } })] });\n`,
      );
      const r = spawnSync(
        process.execPath,
        [join(repo, "dist", "cli.js"), "compile", spec],
        { cwd: dir, encoding: "utf-8" },
      );
      // Guards: the builder requires `skill-purity-1`; a CLI that did not
      // declare it would make the spec throw "upgrade the CLI" here.
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const skill = readFileSync(join(dir, HOME), "utf-8");
      assert.match(skill, /^model: haiku$/m);
    } finally {
      cleanupTmpDir(dir);
    }
  });
});

type ForkAgents = Parameters<
  NonNullable<typeof claudeCodeSkillFence.readFork>
>[1];

const forkSkill = (fm: string, path = HOME) => ({
  path,
  content: `---\nname: probe\ndescription: d\n${fm}---\nbody\n`,
});
/** An agent file exactly as given: no description unless `fm` has one. */
const bareAgent = (path: string, name: string | null, fm: string) => {
  const nameLine = name === null ? "" : `name: ${name}\n`;
  return { path, name, content: `---\n${nameLine}${fm}---\nbody\n` };
};
/** An agent file Claude Code loads: `name` and `description` are required. */
const agentFile = (path: string, name: string | null, fm: string) =>
  bareAgent(path, name, `description: d\n${fm}`);
const FENCE = ".claude/agents/probe-fence.md";
const fenced = forkSkill("context: fork\nagent: probe-fence\n");

/** The adapter's reader; a missing one fails the test that uses it. */
function readFork(
  skill: ReturnType<typeof forkSkill>,
  agents: ForkAgents,
): ReturnType<NonNullable<typeof claudeCodeSkillFence.readFork>> {
  const read = claudeCodeSkillFence.readFork;
  assert.ok(read !== undefined, "Claude Code delegates a forked skill");
  return read(skill, agents);
}

describe("claudeCodeSkillFence.readFork: an agent it can read", () => {
  it("reads a skill header behind a comment as not forked", () => {
    const s = { ...fenced, content: `<!-- note -->\n${fenced.content}` };
    // Guards: a strict loader sees no `context: fork`, so no agent is credited.
    assert.deepEqual(
      readFork(s, [agentFile(FENCE, "probe-fence", "tools: Read\n")]),
      { kind: "not-forked" },
    );
  });

  for (const fm of ["", "context: fork\n", "agent: probe-fence\n"]) {
    it(`reads ${JSON.stringify(fm)} as not forked to an agent`, () => {
      // Guards: only fork + agent hands the tools to another file; everything
      // else keeps the skill's own frontmatter as its bound.
      assert.deepEqual(readFork(forkSkill(fm), []), { kind: "not-forked" });
    });
  }

  it("reads the agent's tools when exactly one project agent answers", () => {
    const r = readFork(fenced, [
      agentFile(FENCE, "probe-fence", "tools: Read, Grep\n"),
    ]);
    assert.deepEqual(r, {
      kind: "agent",
      agent: "probe-fence",
      path: FENCE,
      tools: ["Read", "Grep"],
      unreadable: false,
    });
  });

  it("reads an agent with no tools line as null tools", () => {
    const r = readFork(fenced, [agentFile(FENCE, "probe-fence", "")]);
    // Guards: no `tools:` means every tool, which the detector reads from null.
    assert.equal(r.kind === "agent" ? r.tools : "x", null);
  });
});

describe("claudeCodeSkillFence.readFork: an agent block js-yaml rejects", () => {
  it("marks an agent block Claude Code drops unreadable", () => {
    // An unclosed quote: Claude Code 2.1.340 drops the whole block (./dialect.test.ts).
    const bad = {
      path: FENCE,
      name: "probe-fence",
      content:
        '---\nname: probe-fence\ndescription: "d\ntools: Read, Bash\n---\nbody\n',
    };
    const r = readFork(fenced, [bad]);
    // Guards: a dropped block bounds nothing, so the fork must not be credited with its tools.
    assert.equal(r.kind === "agent" && r.unreadable, true);
  });

  it("reads an agent block only a strict parser rejects as Claude Code does (#1108)", () => {
    // `tools: [Read, Bash` is an unclosed flow list to js-yaml; Claude Code
    // 2.1.340 loads the agent and lists its tools as the text `[Read, Bash`.
    const lenient = {
      path: FENCE,
      name: "probe-fence",
      content:
        "---\nname: probe-fence\ndescription: d\ntools: [Read, Bash\n---\nbody\n",
    };
    const r = readFork(fenced, [lenient]);
    // Guards: a block the harness reads is not unreadable, and `[Read` names no tool.
    assert.deepEqual(r, {
      kind: "agent",
      agent: "probe-fence",
      path: FENCE,
      tools: ["[Read", "Bash"],
      unreadable: false,
    });
  });
});

describe("claudeCodeSkillFence.readFork: an agent with two names", () => {
  // A duplicate `name:` key: Claude Code 2.1.340 keeps the LAST value
  // (./dialect.test.ts), while the host reader hands over a salvaged first one.
  const OTHER = ".claude/agents/other.md";
  const twoNames = (first: string, last: string) => ({
    path: OTHER,
    name: first,
    content: `---\nname: ${first}\nname: ${last}\ndescription: d\ntools: Read\n---\nbody\n`,
  });

  it("does not match an agent by a name Claude Code overrides", () => {
    // Guards: the fork must not be credited with an agent Claude Code knows as `actual`.
    assert.deepEqual(readFork(fenced, [twoNames("probe-fence", "actual")]), {
      kind: "open",
      agent: "probe-fence",
      why: "missing",
    });
  });

  it("matches an agent by the name Claude Code keeps", () => {
    const r = readFork(fenced, [twoNames("old", "probe-fence")]);
    // Guards: the last `name:` is the agent's identity, so the fork is bounded by it.
    assert.deepEqual(r, {
      kind: "agent",
      agent: "probe-fence",
      path: OTHER,
      tools: ["Read"],
      unreadable: false,
    });
  });
});

/** A fork whose agent the scan cannot pin to one file reads as open. */
function itReadsOpen(why: string, agents: ForkAgents, s = fenced): void {
  it(`reads the fork as open (${why})`, () => {
    // Guards: an agent the scan cannot pin to one file never reads as safe.
    assert.deepEqual(readFork(s, agents), {
      kind: "open",
      agent: "probe-fence",
      why,
    });
  });
}

describe("claudeCodeSkillFence.readFork: no single project agent", () => {
  itReadsOpen("missing", []);
  itReadsOpen("missing", [
    agentFile(".claude/agents/other.md", "other", "tools: Read\n"),
  ]);
  // A file named for the agent but declaring another name is not that agent.
  itReadsOpen("missing", [agentFile(FENCE, "something-else", "tools: Read\n")]);
  // No `name:` frontmatter: the scan does not guess the harness's fallback.
  itReadsOpen("missing", [agentFile(FENCE, null, "tools: Read\n")]);
  // A nested agent directory wins for a session started below it.
  itReadsOpen("ambiguous", [
    agentFile(FENCE, "probe-fence", "tools: Read\n"),
    agentFile(
      "packages/a/.claude/agents/probe-fence.md",
      "probe-fence",
      "tools: Read, Bash, WebFetch\n",
    ),
  ]);
  // An agent only in a nested directory is not the one a root session resolves.
  itReadsOpen("missing", [
    agentFile(
      "pkg/.claude/agents/probe-fence.md",
      "probe-fence",
      "tools: Read\n",
    ),
  ]);
  // Claude Code requires a description; without one the file may not load.
  for (const description of ["", 'description: "  "\n']) {
    itReadsOpen("unloadable", [
      bareAgent(FENCE, "probe-fence", `${description}tools: Read\n`),
    ]);
  }
  // A header behind a comment is one a strict loader does not see.
  itReadsOpen("unloadable", [
    {
      path: FENCE,
      name: "probe-fence",
      content:
        "<!-- note -->\n---\nname: probe-fence\ndescription: d\ntools: Read\n---\nbody\n",
    },
  ]);
  // A second file answering by its FILE name alone is still a second definition.
  itReadsOpen("ambiguous", [
    agentFile(FENCE, "probe-fence", "tools: Read\n"),
    agentFile("pkg/.claude/agents/probe-fence.md", null, "tools: Bash\n"),
  ]);
  // A second file answering by `name:` alone is as good as a second definition.
  itReadsOpen("ambiguous", [
    agentFile(FENCE, "probe-fence", "tools: Read\n"),
    agentFile(".claude/agents/elsewhere.md", "probe-fence", "tools: Bash\n"),
  ]);
});

describe("claudeCodeSkillFence.readFork: an agent it will not trust", () => {
  itReadsOpen(
    "outside-project",
    [agentFile(FENCE, "probe-fence", "tools: Read\n")],
    { ...fenced, path: "skills/probe/SKILL.md" },
  );
  for (const spawn of ["Agent", "Task", "Skill", "Agent(Explore)"]) {
    itReadsOpen("spawns", [
      agentFile(FENCE, "probe-fence", `tools: Read, ${spawn}\n`),
    ]);
  }
});
