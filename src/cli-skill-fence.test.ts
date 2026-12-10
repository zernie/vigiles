/**
 * The skill fence end to end on the BUILT CLI, in a throwaway repo that
 * resolves `vigiles` to this checkout: `compile` writes the forked skill and its
 * companion agent, `lint` fails when the agent goes missing or is edited, and a
 * skill a harness without a fence reads is refused with nothing written.
 *
 * Both harnesses come from the registry, never by name: the fenced one is the
 * adapter with a `skillFence` port, the other is the one without.
 */
import { test, beforeEach, afterEach, afterAll } from "vitest";
import assert from "node:assert/strict";
import { z } from "zod";
import { RULES } from "./rules/index.js";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import { ADAPTERS } from "./adapter-registry.js";
import type { PluginLayout } from "./core/layout.js";
import {
  frontmatterBody,
  frontmatterList,
  readFrontmatter,
  yaml,
} from "./core/frontmatter-read.js";

const REPO = resolve(import.meta.dirname, "..");
const CLI = join(REPO, "dist", "cli.js");

// eslint-disable-next-line local/harness-scope -- picks by capability (a skill fence), not by position
const FENCED = ADAPTERS.find((a) => "skillFence" in a);
// eslint-disable-next-line local/harness-scope -- picks by capability (no skill fence), not by position
const UNFENCED = ADAPTERS.find((a) => !("skillFence" in a));

let dir: string;

/** The agent file with `tool` added to its `tools:`, edited through the YAML parser. */
function widened(agentFile: string, tool: string): string {
  const fm = readFrontmatter(agentFile);
  const tools = [...(frontmatterList(fm, "tools") ?? []), tool];
  const data = { ...fm.data, tools: tools.join(", ") };
  return `---\n${yaml().dump(data)}---\n${frontmatterBody(agentFile)}`;
}

function run(...args: readonly string[]): { code: number; out: string } {
  const r = spawnSync("node", [CLI, ...args], { cwd: dir, encoding: "utf-8" });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

/** `<root>/<surface>/<rest>`, skipping a root the layout does not have. */
const under = (
  layout: PluginLayout,
  surface: "skill" | "agent",
  rest: string,
): string =>
  [layout.userSurfaceRoot, layout.surfaces[surface] ?? `${surface}s`, rest]
    .filter((part) => part !== undefined && part !== "")
    .join("/");

/** The fence fields of a pure skill fenced for `harness`, as spec source. */
const pureFields = (harness: string): string =>
  `  purity: "pure",\n` +
  `  harnesses: [${JSON.stringify({
    harness,
    options: { context: "fork", agent: { tools: ["Read"] } },
  })}],\n`;

/** A skill spec at `skillFile`; `fields` is its fence (default: pure, for `harness`). */
function writeSpec(
  skillFile: string,
  harness: string,
  fields?: string,
): string {
  const spec = `${skillFile}.spec.ts`;
  mkdirSync(join(dir, dirname(spec)), { recursive: true });
  writeFileSync(
    join(dir, spec),
    `import { experimental_skill } from "vigiles/spec";\n` +
      `export default experimental_skill({\n` +
      `  name: "probe",\n` +
      `  description: "Read the repo and report what it finds.",\n` +
      `  body: "Read files and summarize them.",\n` +
      (fields ?? pureFields(harness)) +
      `});\n`,
  );
  return spec;
}

beforeEach(() => {
  dir = makeTmpDir();
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fence-fixture", version: "0.0.0", type: "module" }),
  );
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(REPO, join(dir, "node_modules", "vigiles"), "dir");
});

afterEach(() => {
  cleanupTmpDir(dir);
});

test("the registry has a fenced and an unfenced harness to test", () => {
  // Guards: the two tests below would pass vacuously on a missing adapter.
  assert.ok(FENCED !== undefined && UNFENCED !== undefined);
});

test("compile writes the forked skill and its companion; lint holds both", () => {
  if (FENCED === undefined) return;
  const skill = under(FENCED.layout, "skill", "probe/SKILL.md");
  const agent = join(dir, under(FENCED.layout, "agent", "probe-fence.md"));
  const spec = writeSpec(skill, FENCED.name);

  assert.equal(run("compile", spec).code, 0);
  // Guards: both halves land; a skill alone would run with every tool.
  assert.ok(existsSync(join(dir, skill)) && existsSync(agent));
  assert.equal(run("lint").code, 0);

  const compiled = readFileSync(agent, "utf-8");
  writeFileSync(agent, widened(compiled, "Bash"));
  // Guards: a hand-widened fence is caught, not trusted.
  assert.notEqual(run("lint").code, 0);

  rmSync(agent);
  // Guards: a deleted fence is caught; the skill would fall back to all tools.
  assert.notEqual(run("lint").code, 0);

  assert.equal(run("compile", spec).code, 0);
  assert.equal(run("lint").code, 0, "recompiling restores it");
});

test("a skill a harness without a fence reads is refused, nothing written", () => {
  if (FENCED === undefined || UNFENCED === undefined) return;
  const skill = under(UNFENCED.layout, "skill", "probe/SKILL.md");
  const spec = writeSpec(skill, FENCED.name);
  assert.ok(existsSync(join(dir, spec)), "the spec is where compile looks");

  const r = run("compile", spec);
  // Guards: compile never writes a fence one of the file's readers would ignore.
  assert.notEqual(r.code, 0);
  assert.ok(r.out.includes(`"${UNFENCED.name}"`), r.out);
  assert.equal(existsSync(join(dir, skill)), false);
  assert.equal(
    existsSync(join(dir, under(FENCED.layout, "agent", "probe-fence.md"))),
    false,
  );
});

/** `file` with frontmatter `key` dropped, edited through the YAML parser. */
function withoutKey(file: string, key: string): string {
  const data = Object.fromEntries(
    Object.entries(readFrontmatter(file).data ?? {}).filter(([k]) => k !== key),
  );
  return `---\n${yaml().dump(data)}---\n${frontmatterBody(file)}`;
}

/**
 * A compiled fenced pair, compiled ONCE per file in its own repo and copied
 * into each test's: a `compile` spawns the CLI and its spec host (~2 s), and
 * the pair's bytes do not depend on the repo they land in. The test above
 * compiles in its own repo, so a compile per repo stays proven.
 */
let template: string | undefined;
function compiledTemplate(paths: {
  readonly skill: string;
  readonly agent: string;
  readonly spec: string;
}): string {
  if (template !== undefined) return template;
  const own = dir;
  const t = makeTmpDir();
  writeFileSync(
    join(t, "package.json"),
    JSON.stringify({ name: "fence-fixture", version: "0.0.0", type: "module" }),
  );
  mkdirSync(join(t, "node_modules"));
  symlinkSync(REPO, join(t, "node_modules", "vigiles"), "dir");
  dir = t;
  try {
    writeSpec(paths.skill, FENCED?.name ?? "");
    assert.equal(run("compile", paths.spec).code, 0);
  } finally {
    dir = own;
  }
  template = t;
  return t;
}
afterAll(() => {
  if (template !== undefined) cleanupTmpDir(template);
});

/** A compiled fenced skill in `dir`; its paths, or null on a registry without one. */
function compiledPair(): { skill: string; agent: string; spec: string } | null {
  if (FENCED === undefined) return null;
  const skill = under(FENCED.layout, "skill", "probe/SKILL.md");
  const paths = {
    skill,
    agent: under(FENCED.layout, "agent", "probe-fence.md"),
    spec: `${skill}.spec.ts`,
  };
  const t = compiledTemplate(paths);
  for (const rel of Object.values(paths)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    cpSync(join(t, rel), join(dir, rel));
  }
  return paths;
}

test("lint fails when the fenced SKILL.md stops naming its agent", () => {
  const pair = compiledPair();
  if (pair === null) return;
  const skill = join(dir, pair.skill);
  writeFileSync(skill, withoutKey(readFileSync(skill, "utf-8"), "agent"));
  // Guards: the skill half edited away runs with every tool, companion intact or not.
  assert.notEqual(run("lint").code, 0);
});

test("lint fails when the spec breaks and the agent is gone", () => {
  const pair = compiledPair();
  if (pair === null) return;
  writeFileSync(join(dir, pair.spec), `throw new Error("broken spec");\n`);
  rmSync(join(dir, pair.agent));
  // Guards: an unloadable spec is still a fence lint names, read from the skill.
  assert.notEqual(run("lint").code, 0);
});

test("an excluded hand-written agent at the companion's path is not overwritten", () => {
  if (FENCED === undefined) return;
  const skill = under(FENCED.layout, "skill", "probe/SKILL.md");
  const agent = join(dir, under(FENCED.layout, "agent", "probe-fence.md"));
  const mine = `---\nname: probe-fence\ndescription: mine\n---\nHand-written.\n`;
  mkdirSync(dirname(agent), { recursive: true });
  writeFileSync(agent, mine);
  writeFileSync(
    join(dir, ".vigilesrc.json"),
    JSON.stringify({ exclude: [under(FENCED.layout, "agent", "**")] }),
  );
  // Guards: the harness does not read `exclude`, so the clash check does not either.
  assert.notEqual(run("compile", writeSpec(skill, FENCED.name)).code, 0);
  assert.equal(readFileSync(agent, "utf-8"), mine);
});

test("compile accepts its own fence however the spec path is spelled", () => {
  const pair = compiledPair();
  if (pair === null) return;
  // Guards: `./x`, `x` and an absolute path are one spec, never a stranger's file.
  assert.equal(run("compile", `./${pair.spec}`).code, 0);
  assert.equal(run("compile", join(dir, pair.spec)).code, 0);
  assert.equal(run("compile", pair.spec).code, 0);
  assert.equal(run("lint").code, 0);
});

test("an old-shape access spec is refused with the rewrite, nothing written", () => {
  if (FENCED === undefined) return;
  const skill = under(FENCED.layout, "skill", "probe/SKILL.md");
  const old =
    `  access: "read-only",\n` +
    `  harnesses: [${JSON.stringify({ harness: FENCED.name, options: { tools: ["Read"] } })}],\n`;
  const r = run("compile", writeSpec(skill, FENCED.name, old));
  // Guards: the spec host still loads the old shape (both format ids are
  // declared), and compile names the new one instead of failing obscurely.
  assert.notEqual(r.code, 0);
  assert.ok(r.out.includes('purity: "pure"'), r.out);
  assert.equal(existsSync(join(dir, skill)), false);
});

/** The trifecta rule's tag in lint's output, read off the rule set. */
const TRIFECTA = `[${RULES.find((r) => r.detector === "lethalTrifectaIssues")?.id ?? "?"}]`;

const safetySchema = z.object({
  score: z.object({
    categories: z.array(
      z.object({
        key: z.string(),
        findings: z.array(z.string()),
      }),
    ),
  }),
});

/** The Safety category of `audit --json`, as the report carries it. */
function safety(): { findings: readonly string[] } {
  const r = spawnSync("node", [CLI, "audit", "--json"], {
    cwd: dir,
    encoding: "utf-8",
  });
  const report = safetySchema.parse(JSON.parse(r.stdout));
  const cat = report.score.categories.find((c) => c.key === "Safety");
  assert.ok(cat !== undefined, r.stdout);
  return cat;
}

test("the compiled fence reads clean in lint's and audit's trifecta check (#664)", () => {
  const pair = compiledPair();
  if (pair === null) return;
  // Guards: the fork runs with its agent's tools, so neither lint nor the
  // report charges the skill with the session's tools.
  const clean = run("lint").out;
  assert.ok(!clean.includes(TRIFECTA), clean);
  assert.deepEqual(safety().findings, []);

  rmSync(join(dir, pair.agent));
  // Guards: with the agent gone the fork may hold every tool, and both say so.
  const open = run("lint").out;
  assert.ok(open.includes(TRIFECTA), open);
  assert.equal(safety().findings.length, 1);
});
