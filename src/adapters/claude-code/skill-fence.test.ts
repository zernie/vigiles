/**
 * The Claude Code fence port: where a fenced skill may live, which tools keep
 * `access: "read-only"`, the spec-host marker on the public entry, and the pair
 * `compileSkill` writes through this port. Delivery (does the harness honour
 * the pair?) is measured in ./skill-fence-delivery.test.ts.
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { compileSkill } from "../../core/compile.js";
import { fenceContext } from "../../core/skill-fence.js";
import type { SkillSpec } from "../../core/spec.js";
import { declareSpecHostFormats } from "../../core/spec-host-format.js";
import {
  frontmatterList,
  frontmatterScalar,
  readFrontmatter,
} from "../../core/frontmatter-read.js";
import { claudeCodeAdapter } from "./adapter.js";
import {
  claudeCodeSkillFence,
  experimental_skillTarget,
} from "./skill-fence.js";

const HOME = ".claude/skills/probe/SKILL.md";

const lower = (skillPath: string, options: Readonly<Record<string, unknown>>) =>
  claudeCodeSkillFence.lower({
    skillName: "probe",
    skillPath,
    access: "read-only",
    options,
  });

describe("claudeCodeSkillFence.lower", () => {
  it("fences a project skill with a companion holding exactly its tools", () => {
    const r = lower(HOME, { tools: ["Read", "Grep"] });
    assert.equal(r.kind, "fenced");
    if (r.kind !== "fenced") return;
    // Guards: the skill names the companion, and the companion carries the allowed set.
    assert.equal(r.skill.agent, r.companion.name);
    assert.equal(r.skill.context, "fork");
    assert.deepEqual(r.companion.tools, ["Read", "Grep"]);
    assert.equal(r.companionPath, `.claude/agents/${r.companion.name}.md`);
  });

  for (const path of [
    "skills/probe/SKILL.md",
    ".claude/skills/other/SKILL.md",
    "nested/.claude/skills/probe/SKILL.md",
  ]) {
    it(`refuses a skill outside the project home: ${path}`, () => {
      // Guards: no companion is written where Claude Code may not resolve it bare.
      assert.equal(lower(path, { tools: ["Read"] }).kind, "refused");
    });
  }

  for (const options of [{}, { tools: [] }, { tools: ["Read"], extra: 1 }]) {
    it(`refuses malformed options ${JSON.stringify(options)}`, () => {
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
      const r = lower(HOME, { tools: ["Read", tool] });
      assert.equal(r.kind, "refused");
      // Guards: the refusal names the offending tool so the author can fix it.
      assert.ok(r.kind === "refused" && r.message.includes(`"${tool}"`));
    });
  }
});

describe("experimental_skillTarget", () => {
  it("is the adapter's entry and builds a target for this harness", () => {
    declareSpecHostFormats();
    const expected = {
      harness: claudeCodeAdapter.name,
      options: { tools: ["Read"] },
    };
    // Guards: the adapter's door and the module's function build the same target.
    assert.deepEqual(
      claudeCodeAdapter.experimental_skillTarget({ tools: ["Read"] }),
      expected,
    );
    assert.deepEqual(experimental_skillTarget({ tools: ["Read"] }), expected);
  });

  it("throws when the spec host does not declare the format", () => {
    const key = Symbol.for("vigiles.spec-host.formats");
    const saved: unknown = Reflect.get(globalThis, key);
    Reflect.deleteProperty(globalThis, key);
    try {
      // Guards: an older CLI loading a newer spec fails loudly, never drops the fence.
      assert.throws(() =>
        claudeCodeAdapter.experimental_skillTarget({ tools: ["Read"] }),
      );
    } finally {
      Reflect.set(globalThis, key, saved);
    }
  });
});

describe("compileSkill through this port", () => {
  const spec: SkillSpec = {
    _specType: "skill",
    name: "probe",
    description: "Read the repo and report what it finds.",
    body: "Read files and summarize them.",
    access: "read-only",
    harnesses: [
      { harness: claudeCodeAdapter.name, options: { tools: ["Read", "Grep"] } },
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
    assert.ok(r.artifact !== null && r.companion?.artifact !== null);
  });
});
