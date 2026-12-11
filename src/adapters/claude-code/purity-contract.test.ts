/**
 * Claude Code: the purity contract at compile time. A skill or agent that
 * compiles to a file must declare `purity`; an inline `pure`/`bounded` skill
 * whose fence leaves the lethal trifecta standing is refused (a fork naming no
 * agent is inline), so is a fork into an agent compile does not write, and so
 * is a `bounded` agent whose own tools hold all three legs. Codex's side is in
 * ../codex/purity-contract.test.ts.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

import { claudeCodeDialect } from "./dialect.js";
import { compileAgent, compileSkill } from "../../core/compile.js";
import { TRIFECTA_DETECTORS } from "../../scan-core.js";
import {
  experimental_agent,
  experimental_skill,
  type AgentSpec,
  type SkillSpec,
} from "../../core/spec.js";
import { makeTmpDir, cleanupTmpDir, REPO_ROOT } from "../../core/test-utils.js";

const UNRESTRICTED_LINE = 'purity: "dangerously-unrestricted",';

async function skillErrors(
  spec: SkillSpec,
  requirePurity = true,
): Promise<readonly { type: string; message: string }[]> {
  const { errors } = await compileSkill(spec, {
    basePath: REPO_ROOT,
    specFile: "skills/s/SKILL.md.spec.ts",
    dialect: claudeCodeDialect,
    requirePurity,
    trifecta: TRIFECTA_DETECTORS,
  });
  return errors;
}

async function agentErrors(
  spec: AgentSpec,
  requirePurity = true,
): Promise<readonly { type: string; message: string }[]> {
  const { errors } = await compileAgent(spec, {
    basePath: REPO_ROOT,
    specFile: "agents/a.md.spec.ts",
    dialect: claudeCodeDialect,
    requirePurity,
    trifecta: TRIFECTA_DETECTORS,
  });
  return errors;
}

const skill = (over: Partial<Omit<SkillSpec, "harnesses">>): SkillSpec =>
  experimental_skill({
    name: "s",
    description: "Does the work it is given, whenever asked.",
    body: "Do the work.",
    ...over,
  });

const agent = (over: Partial<AgentSpec>): AgentSpec =>
  experimental_agent({
    name: "a",
    description: "Does the work it is given.",
    body: "Do the work.",
    ...over,
  });

test("a skill or agent compiled to a file without `purity` is refused, printing the opt-out line", async () => {
  const s = await skillErrors(skill({}));
  // Guards: the refusal names the exact line that keeps today's behaviour.
  assert.equal(s[0]?.type, "purity-required");
  assert.ok(s[0]?.message.includes(UNRESTRICTED_LINE));
  const a = await agentErrors(agent({ tools: ["Read", "Grep"] }));
  // Guards: the same refusal on the agent surface.
  assert.equal(a[0]?.type, "purity-required");
  assert.ok(a[0]?.message.includes(UNRESTRICTED_LINE));
  // Guards: the narrowest level the declared tools fit is suggested.
  assert.ok(a[0]?.message.includes('purity: "pure",'));
});

test("the refusal offers the narrowest level before the attestation (#1161)", async () => {
  const a = await agentErrors(agent({ tools: ["Read", "Grep"] }));
  const message = a[0]?.message ?? "";
  // Guards: #1161 the refusal handing an agent the attestation as the first, easy fix.
  const narrow = message.indexOf('purity: "pure",');
  assert.ok(
    narrow >= 0 && narrow < message.indexOf(UNRESTRICTED_LINE),
    message,
  );
});

test("the suggestion never names a level compile would refuse", async () => {
  const a = await agentErrors(agent({ tools: ["Read", "WebFetch", "Write"] }));
  // Guards: a `bounded` agent holding all three legs is refused, so it is not suggested.
  assert.equal(a[0]?.type, "purity-required");
  assert.ok(!a[0]?.message.includes('purity: "bounded",'));
  assert.ok(!a[0]?.message.includes('purity: "pure",'));
});

test("without the requirement, a spec with no `purity` compiles as before", async () => {
  // Guards: the requirement is the file-compiling caller's, not every compile's.
  assert.deepEqual(await skillErrors(skill({}), false), []);
  assert.deepEqual(await agentErrors(agent({}), false), []);
});

test("an inline pure or bounded skill whose fence closes no leg is refused", async () => {
  for (const purity of ["pure", "bounded"] as const) {
    const errors = await skillErrors(skill({ purity, tools: ["Read"] }));
    // Guards: the session supplies all three legs to an unfenced inline skill.
    assert.ok(errors.some((e) => e.type === "purity-trifecta"));
  }
});

test("an inline skill is accepted with a leg-closing fence, or declared unrestricted", async () => {
  const fenced = await skillErrors(
    skill({
      purity: "pure",
      tools: ["Read"],
      disallowedTools: ["WebFetch", "WebSearch", "Bash"],
    }),
  );
  // Guards: `disallowedTools` that closes a whole leg satisfies the floor.
  assert.deepEqual(fenced, []);
  // Guards: the author's explicit opt-out is never refused for the trifecta.
  assert.deepEqual(
    await skillErrors(skill({ purity: "dangerously-unrestricted" })),
    [],
  );
});

test("a fork naming no agent is refused like an inline skill: it keeps the session's tools", async () => {
  const errors = await skillErrors(
    skill({ purity: "pure", tools: ["Read"], context: "fork" }),
  );
  const refusal = errors.find((e) => e.type === "purity-trifecta");
  // Guards: lint grades this fork as unforked, so compile may not exempt it.
  assert.ok(refusal, JSON.stringify(errors));
  // Guards: the cure is a fence compile writes, never a bare fork.
  assert.ok(refusal.message.includes("harnesses"), refusal.message);
  assert.ok(!refusal.message.includes('context: "fork"'), refusal.message);
});

test("a fork into an agent compile does not write is refused under pure or bounded", async () => {
  for (const purity of ["pure", "bounded"] as const) {
    const errors = await skillErrors(
      skill({ purity, tools: ["Read"], context: "fork", agent: "Explore" }),
    );
    const refusal = errors.find((e) => e.type === "purity-trifecta");
    // Guards: compile cannot bound the named agent's tools, which lint reads from disk.
    assert.ok(refusal?.message.includes('"Explore"'), JSON.stringify(errors));
  }
  // Guards: the opt-out still compiles the same fork.
  assert.deepEqual(
    await skillErrors(
      skill({
        purity: "dangerously-unrestricted",
        context: "fork",
        agent: "Explore",
      }),
    ),
    [],
  );
});

test("a user-invoked skill is not refused for the trifecta, forked or not", async () => {
  for (const fork of [{}, { context: "fork", agent: "Explore" }] as const) {
    const errors = await skillErrors(
      skill({ purity: "pure", disableModelInvocation: true, ...fork }),
    );
    // Guards: lint drops a user-invoked skill before it reads the fork.
    assert.ok(!errors.some((e) => e.type === "purity-trifecta"));
  }
});

test("a bounded agent whose tools hold all three legs is refused; dropping a leg clears it", async () => {
  const full = await agentErrors(
    agent({ purity: "bounded", tools: ["Read", "WebFetch", "Write"] }),
  );
  // Guards: an explicit full trifecta contradicts a `bounded` declaration.
  assert.ok(full.some((e) => e.type === "purity-trifecta"));
  // Guards: without the untrusted-intake leg the same agent compiles.
  assert.deepEqual(
    await agentErrors(agent({ purity: "bounded", tools: ["Read", "Write"] })),
    [],
  );
});

const CLI = resolve(import.meta.dirname, "..", "..", "..", "dist", "cli.js");
const SPEC_ENTRY = resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "dist",
  "core",
  "spec.js",
);

/** `testbud compile <spec>` in `cwd`: its exit code and output. */
function compileCli(
  cwd: string,
  spec: string,
): { readonly code: number; readonly out: string } {
  try {
    const out = execFileSync(process.execPath, [CLI, "compile", spec], {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out };
  } catch (e) {
    const status: unknown = Reflect.get(Object(e), "status");
    const stdout: unknown = Reflect.get(Object(e), "stdout");
    return {
      code: typeof status === "number" ? status : 1,
      out: typeof stdout === "string" ? stdout : "",
    };
  }
}

function writeSpec(dir: string, rel: string, call: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(
    join(dir, rel),
    `import { experimental_agent, experimental_skill } from ${JSON.stringify(SPEC_ENTRY)};\n` +
      `export default ${call};\n`,
  );
}

test("`testbud compile` exits 1 on a skill or agent spec without `purity`", () => {
  const dir = makeTmpDir("purity-required-cli");
  writeSpec(
    dir,
    ".claude/skills/s/SKILL.md.spec.ts",
    'experimental_skill({ name: "s", description: "Does the work it is given, whenever asked.", body: "b" })',
  );
  writeSpec(
    dir,
    ".claude/agents/a.md.spec.ts",
    'experimental_agent({ name: "a", description: "Does the work it is given.", tools: ["Read"], body: "b" })',
  );
  for (const spec of [
    ".claude/skills/s/SKILL.md.spec.ts",
    ".claude/agents/a.md.spec.ts",
  ]) {
    const r = compileCli(dir, spec);
    // Guards: the requirement reaches the real command and fails it.
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes(UNRESTRICTED_LINE), r.out);
  }
  cleanupTmpDir(dir);
});
