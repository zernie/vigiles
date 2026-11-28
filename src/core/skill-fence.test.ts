/**
 * The harness-neutral fence planner, driven by a FAKE port: each refusal rule
 * fires on the input it names and stays silent on a correct one. What a real
 * harness lowers to is its adapter's test (src/adapters/claude-code/).
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import {
  agentsStampedFrom,
  companionDrift,
  fenceAgentGlobs,
  fenceContext,
  planSkillFence,
  type AgentFileOnDisk,
  type FenceHarness,
  type SkillFenceContext,
  type SkillFencePort,
} from "./skill-fence.js";
import type { SkillSpec, SkillTarget } from "./spec.js";
import { placeIntegrityHeader } from "./integrity.js";

const SKILL = ".h/skills/probe/SKILL.md";
const SPEC = `${SKILL}.spec.ts`;
const COMPANION = ".h/agents/probe-fence.md";

const fakePort: SkillFencePort = {
  agentGlobs: ["**/.h/agents/**/*.md"],
  lower: (req) =>
    req.options.refuse === true
      ? { kind: "refused", message: "fake refuses" }
      : {
          kind: "fenced",
          skill: { context: "fork", agent: `${req.skillName}-fence` },
          companionPath: COMPANION,
          companion: {
            _specType: "agent",
            name: `${req.skillName}-fence`,
            description: "d",
            tools: ["Read"],
            body: "b",
          },
        },
};

const target = (harness: string, options = {}): SkillTarget => ({
  harness,
  options,
});

const plain: SkillSpec = {
  _specType: "skill",
  name: "probe",
  description: "A probe.",
  body: "Do it.",
};

const spec = (extra: Partial<SkillSpec> = {}): SkillSpec => ({
  ...plain,
  access: "read-only",
  harnesses: [target("fake")],
  ...extra,
});

function context(extra: Partial<SkillFenceContext> = {}): SkillFenceContext {
  return {
    ports: new Map([["fake", fakePort]]),
    readers: ["fake"],
    skillPath: SKILL,
    specFile: SPEC,
    agentsOnDisk: [],
    ...extra,
  };
}

const agent = (
  path: string,
  name: string | null,
  content = "",
): AgentFileOnDisk => ({
  path,
  name,
  content,
});

const stamped = (specFile: string): string =>
  placeIntegrityHeader("---\nname: probe-fence\n---\nbody\n", "abcd", specFile);

function refusals(s: SkillSpec, c?: SkillFenceContext): readonly string[] {
  const plan = planSkillFence(s, c);
  assert.equal(plan.kind, "refused");
  return plan.kind === "refused" ? plan.messages : [];
}

describe("planSkillFence: the fenced path", () => {
  it("leaves a skill without access untouched", () => {
    // Guards: a spec that promises nothing compiles exactly as before.
    assert.deepEqual(planSkillFence(plain, undefined), { kind: "none" });
  });

  it("fences through the port and points the skill at its companion", () => {
    const plan = planSkillFence(spec(), context());
    assert.equal(plan.kind, "fenced");
    if (plan.kind !== "fenced") return;
    // Guards: the skill names the companion the port wrote, so the two cannot drift.
    assert.equal(plan.spec.context, "fork");
    assert.equal(plan.spec.agent, plan.companion.name);
    assert.equal(plan.companionPath, COMPANION);
  });

  it("refuses without a context instead of compiling unfenced", () => {
    // Guards: a compile path with no disk view never writes a weaker skill.
    assert.equal(refusals(spec()).length, 1);
  });
});

const CONFLICTING: Partial<SkillSpec> = {
  context: "fork",
  agent: "x",
  tools: ["Read"],
  disallowedTools: ["Read"],
  purity: "pure",
};

describe("planSkillFence: what the spec may not say", () => {
  for (const [field, value] of Object.entries(CONFLICTING)) {
    it(`refuses \`${field}\` beside access`, () => {
      const msgs = refusals(spec({ [field]: value }), context());
      // Guards: an author field that would fight the fence is an error, not a merge.
      assert.ok(msgs.some((m) => m.includes(`\`${field}\``)));
    });
  }

  it("refuses access with no harness entry, and harnesses with no access", () => {
    assert.equal(refusals(spec({ harnesses: [] }), context()).length, 1);
    const noAccess = { ...plain, harnesses: [target("fake")] };
    assert.equal(refusals(noAccess, context()).length, 1);
  });

  it("refuses a harness listed twice", () => {
    const msgs = refusals(
      spec({ harnesses: [target("fake"), target("fake")] }),
      context(),
    );
    assert.equal(msgs.length, 1);
    assert.ok(msgs[0]?.includes('"fake"'));
  });
});

describe("planSkillFence: harnesses and readers", () => {
  it("refuses when another reader of the file is not fenced", () => {
    // Guards: a second harness reading the same SKILL.md would run it unfenced.
    const msgs = refusals(spec(), context({ readers: ["fake", "other"] }));
    assert.equal(msgs.length, 1);
    assert.ok(msgs[0]?.includes('"other"'));
  });

  it("refuses a harness with no fence mechanism", () => {
    const msgs = refusals(
      spec({ harnesses: [target("fake"), target("bare")] }),
      context({ readers: ["fake", "bare"] }),
    );
    assert.equal(msgs.length, 1);
    assert.ok(msgs[0]?.includes('"bare"'));
  });

  it("passes on the port's own refusal", () => {
    assert.deepEqual(
      refusals(
        spec({ harnesses: [target("fake", { refuse: true })] }),
        context(),
      ),
      ["fake refuses"],
    );
  });
});

describe("planSkillFence: files already on disk", () => {
  it("will not overwrite a hand-written file at the companion path", () => {
    const msgs = refusals(
      spec(),
      context({ agentsOnDisk: [agent(COMPANION, "probe-fence", "hand")] }),
    );
    assert.equal(msgs.length, 1);
    assert.ok(msgs[0]?.includes(COMPANION));
  });

  it("overwrites its own earlier output, and only that", () => {
    const ours = context({
      agentsOnDisk: [agent(COMPANION, "probe-fence", stamped(SPEC))],
    });
    assert.equal(planSkillFence(spec(), ours).kind, "fenced");
    const theirs = context({
      agentsOnDisk: [agent(COMPANION, "probe-fence", stamped("other.spec.ts"))],
    });
    // Guards: a stamp from a DIFFERENT spec is not ownership.
    assert.equal(planSkillFence(spec(), theirs).kind, "refused");
  });

  it("refuses another agent that answers to the companion's name", () => {
    for (const other of [
      agent(".h/agents/x.md", "probe-fence"),
      agent("nested/.h/agents/probe-fence.md", null),
    ]) {
      const msgs = refusals(spec(), context({ agentsOnDisk: [other] }));
      // Guards: by `name:` or by file stem, either could win the harness's lookup.
      assert.ok(
        msgs.some((m) => m.includes(other.path)),
        other.path,
      );
    }
  });

  it("ignores agents with other names", () => {
    const c = context({ agentsOnDisk: [agent(".h/agents/x.md", "x")] });
    assert.equal(planSkillFence(spec(), c).kind, "fenced");
  });
});

describe("fence context and lint helpers", () => {
  const harness = (
    name: string,
    port?: SkillFencePort,
    claims = true,
  ): FenceHarness => ({
    name,
    skillFence: port,
    claims: () => claims,
  });

  it("maps only harnesses with a port, and reads readers from claims", () => {
    const c = fenceContext({
      harnesses: [
        harness("fake", fakePort),
        harness("bare"),
        harness("blind", fakePort, false),
      ],
      skillPath: SKILL,
      specFile: SPEC,
      agentsOnDisk: [],
    });
    assert.deepEqual([...c.ports.keys()], ["fake", "blind"]);
    assert.deepEqual(c.readers, ["fake", "bare"]);
    assert.deepEqual(
      fenceAgentGlobs([harness("a", fakePort), harness("b", fakePort)]),
      fakePort.agentGlobs,
    );
  });

  it("reports a missing or edited companion, not a re-stamped one", () => {
    const compiled = { path: COMPANION, markdown: stamped(SPEC) };
    const missing = companionDrift(compiled, null);
    const edited = companionDrift(compiled, `${stamped(SPEC)}extra\n`);
    assert.equal(missing.length, 1);
    assert.equal(edited.length, 1);
    // Guards: absent and hand-edited are told apart, each naming the file.
    assert.notEqual(missing[0], edited[0]);
    assert.ok(
      missing[0]?.includes(COMPANION) && edited[0]?.includes(COMPANION),
    );
    // Guards: the stamp's spec path depends on how the CLI was called; the body decides.
    assert.deepEqual(companionDrift(compiled, stamped("./" + SPEC)), []);
  });

  it("finds the agents a spec stamped", () => {
    const agents = [
      agent(COMPANION, "probe-fence", stamped(SPEC)),
      agent(".h/agents/x.md", "x", stamped("x.spec.ts")),
    ];
    assert.deepEqual(agentsStampedFrom(agents, SPEC), [COMPANION]);
  });
});
