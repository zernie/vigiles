/**
 * What `lint` re-checks about a fence: each half of the pair against what the
 * spec compiles to, and what a spec that cannot compile still fenced on disk.
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import {
  agentsStampedFrom,
  companionDrift,
  skillDrift,
  skillNamesFence,
} from "./skill-fence-lint.js";
import type { AgentFileOnDisk } from "./skill-fence.js";
import { placeIntegrityHeader } from "./integrity.js";

const SKILL = ".h/skills/probe/SKILL.md";
const SPEC = `${SKILL}.spec.ts`;
const COMPANION = ".h/agents/probe-fence.md";

const agent = (
  path: string,
  name: string | null,
  content: string,
): AgentFileOnDisk => ({ path, name, content });

const stamped = (specFile: string): string =>
  placeIntegrityHeader("---\nname: probe-fence\n---\nbody\n", "abcd", specFile);

describe("fence lint helpers", () => {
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

  const skillFile = (specFile: string, frontmatter: string): string =>
    placeIntegrityHeader(`---\n${frontmatter}---\nbody\n`, "abcd", specFile);

  it("reports a fenced SKILL.md that was edited, not one re-stamped", () => {
    const fm = "name: probe\ncontext: fork\nagent: probe-fence\n";
    const compiled = { path: SKILL, markdown: skillFile(SPEC, fm) };
    // Guards: dropping `agent:` by hand is caught; the skill would run unfenced.
    assert.equal(
      skillDrift(compiled, skillFile(SPEC, "name: probe\n")).length,
      1,
    );
    assert.equal(skillDrift(compiled, null).length, 1);
    assert.deepEqual(skillDrift(compiled, skillFile(`./${SPEC}`, fm)), []);
  });

  it("reads the agent a SKILL.md stamped from the spec names", () => {
    const fm = "name: probe\ncontext: fork\nagent: probe-fence\n";
    // Guards: the unloadable-spec finding fires on the skill itself, not only on its agent.
    assert.equal(skillNamesFence(skillFile(SPEC, fm), SPEC), "probe-fence");
    assert.equal(skillNamesFence(skillFile("other.spec.ts", fm), SPEC), null);
    assert.equal(skillNamesFence(skillFile(SPEC, "name: probe\n"), SPEC), null);
  });
});
