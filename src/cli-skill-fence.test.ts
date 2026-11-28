/**
 * The skill fence end to end on the BUILT CLI, in a throwaway repo that
 * resolves `vigiles` to this checkout: `compile` writes the forked skill and its
 * companion agent, `lint` fails when the agent goes missing or is edited, and a
 * skill a harness without a fence reads is refused with nothing written.
 *
 * Both harnesses come from the registry, never by name: the fenced one is the
 * adapter with a `skillFence` port, the other is the one without.
 */
import { test, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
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

const FENCED = ADAPTERS.find((a) => "skillFence" in a);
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

/** A read-only skill spec at `skillFile`, fenced for `harness`. */
function writeSpec(skillFile: string, harness: string): string {
  const spec = `${skillFile}.spec.ts`;
  const target = JSON.stringify({ harness, options: { tools: ["Read"] } });
  mkdirSync(join(dir, dirname(spec)), { recursive: true });
  writeFileSync(
    join(dir, spec),
    `import { experimental_skill } from "vigiles/spec";\n` +
      `export default experimental_skill({\n` +
      `  name: "probe",\n` +
      `  description: "Read the repo and report what it finds.",\n` +
      `  body: "Read files and summarize them.",\n` +
      `  access: "read-only",\n` +
      `  harnesses: [${target}],\n` +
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
