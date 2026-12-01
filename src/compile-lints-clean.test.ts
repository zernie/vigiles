/**
 * Everything `vigiles compile` writes passes our own `lint` and `audit` (#673).
 *
 * The point of compiling is output that is correct by construction, so a finding
 * on a file compile wrote is a wrong answer we ship, not a nudge. This test
 * compiles one minimal, carefully declared spec per spec kind into a temp repo,
 * then runs the REAL built CLI over the result, once per registered harness.
 *
 * What it proves, and what it does not:
 * - The fixture table is typed over `SpecKind`, the one list the compile
 *   dispatch maps; a new kind without a fixture does not type-check.
 * - "What compile wrote" is measured, not declared: the tree is hashed before and
 *   after compile, and every new, changed or deleted path must be claimed by a
 *   fixture. An unclaimed write fails, so a new side output cannot slip past.
 * - Lint: its own `totals.findings` is zero, and so is every per-rule counter
 *   (`*Issues`, `*Errors`, `orphanCount`, `duplicatePairs`), which names the rule
 *   when one fires. `untestedSurfaces` is left out on purpose: it says a surface
 *   has no test, which is about the repo, not about the file compile wrote.
 * - Audit: no graded ring that assessed something carries a finding. The
 *   advisory rings (Tested, Evaluated) are left out for the same reason.
 * - Only the deterministic read is covered: a headless `audit` skips the live
 *   MCP and trigger-rate checks, so those are not proven here.
 * - Compiled hooks (`*.hook.ts`) are not covered: they are compiled by their own
 *   path, not the spec-kind dispatch.
 * - A new lint rule is caught only if a fixture here happens to trigger it, and
 *   a new skill or agent field only if a fixture uses it. Until compile lints
 *   the files it writes (#721), adding either means adding a fixture here.
 *
 * A spec compile refuses is part of the contract too: it writes nothing, so the
 * refusal is asserted with an empty set of claimed outputs.
 *
 * Deterministic, model-free, offline → the free unit tier.
 */
import { describe, it, beforeAll, afterAll } from "vitest";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { z } from "zod";

import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import { ADAPTERS } from "./adapter-registry.js";
import type { HarnessAdapter } from "./core/adapter.js";
import type { PluginLayout } from "./core/layout.js";
import type { SpecKind } from "./core/spec.js";

const DIST = resolve(import.meta.dirname, "..", "dist");
const CLI = join(DIST, "cli.js");
const SPEC = JSON.stringify(join(DIST, "core", "spec.js"));

/** Spec files to write (path → source) and the paths compile must write from them. */
interface Fixture {
  readonly specs: Readonly<Record<string, string>>;
  readonly outputs: readonly string[];
}

/**
 * `<root>/<surface>`, skipping a root the layout does not have. A surface the
 * harness lacks (Codex has no subagent directory) falls back to a plain
 * `<surface>s` folder: compile still writes the file beside its spec, and the
 * railway fixtures need the agent spec to resolve its name.
 */
const under = (layout: PluginLayout, surface: "skill" | "agent" | "command") =>
  [layout.userSurfaceRoot, layout.surfaces[surface] ?? `${surface}s`]
    .filter((part) => part !== undefined && part !== "")
    .join("/");

/** The dialect's built-in tools that have no side effect. */
function readOnlyTools(adapter: HarnessAdapter): readonly string[] {
  const sideEffecting = adapter.dialect.sideEffectingTools ?? [];
  return adapter.dialect.builtinAgentTools.filter(
    (tool) => !sideEffecting.includes(tool),
  );
}

/** A spec's `purity`: a level, or absent when the spec declares none. */
type Purity = "pure" | "dangerously-unrestricted" | undefined;

/** An agent spec; `tools` or `purity` absent means the spec declares none. */
function agentSpec(
  name: string,
  tools: readonly string[] | undefined,
  purity: Purity,
): string {
  const toolsField = tools ? `, tools: ${JSON.stringify(tools)}` : "";
  const purityField = purity ? `, purity: ${JSON.stringify(purity)}` : "";
  return (
    `import { experimental_agent } from ${SPEC};\n` +
    `export default experimental_agent({ name: ${JSON.stringify(name)}, description: "Does the work."${toolsField}${purityField}, rules: {} });\n`
  );
}

/** A string railway delegating to the `worker` agent. */
const RAILWAY_SPEC =
  `import { experimental_agent } from ${SPEC};\n` +
  `const { railway, delegate } = experimental_agent;\n` +
  `export default railway({ name: "ship", steps: [delegate("worker")] });\n`;

/** A typed pipeline `worker → reviewer`; it compiles through the railway it carries. */
const PIPELINE_SPEC =
  `import { experimental_agent } from ${SPEC};\n` +
  `const { pipe, pipeStep, needs, result } = experimental_agent;\n` +
  `const worker = experimental_agent({ name: "worker", description: "Plans.", output: result({ plan: "string" }, { reason: "string" }) });\n` +
  `const reviewer = experimental_agent({ name: "reviewer", description: "Reviews.", output: result({ approved: "boolean" }, { reason: "string" }) });\n` +
  `export default pipe(worker, pipeStep(reviewer, needs({ plan: "string" })));\n`;

/**
 * One fixture per spec kind, each declared the careful way for `adapter`: the
 * agent gets the dialect's read-only tools and declares `pure`, the skill
 * pre-approves only those, denies every tool with a side effect and declares
 * `pure`. A harness with no read-only tool leaves the agent unrestricted, which
 * it must then say. The mapped type makes a missing kind a tsc error.
 */
function fixtures(adapter: HarnessAdapter): {
  readonly [K in SpecKind]: Fixture;
} {
  const { layout, dialect } = adapter;
  const sideEffecting = dialect.sideEffectingTools ?? [];
  const readOnly = readOnlyTools(adapter);
  const agentTools = readOnly.length > 0 ? readOnly : undefined;
  const agentPurity = agentTools ? "pure" : "dangerously-unrestricted";
  const agentOf = (name: string) => agentSpec(name, agentTools, agentPurity);
  const skills = under(layout, "skill");
  const agents = under(layout, "agent");
  const commands = under(layout, "command");
  return {
    claude: {
      specs: {
        [`${layout.instructionFile}.spec.ts`]:
          `import { instructionFile } from ${SPEC};\n` +
          `export default instructionFile({ sections: { Overview: "Fixture." }, rules: {} });\n`,
      },
      outputs: [layout.instructionFile],
    },
    skill: {
      specs: {
        [`${skills}/probe/SKILL.md.spec.ts`]:
          `import { experimental_skill } from ${SPEC};\n` +
          `export default experimental_skill({ name: "probe", description: "Use when probing compile output.", body: "Probe the output.", purity: "pure", tools: ${JSON.stringify(readOnly)}, disallowedTools: ${JSON.stringify(sideEffecting)} });\n`,
      },
      outputs: [`${skills}/probe/SKILL.md`],
    },
    agent: {
      specs: {
        [`${agents}/worker.md.spec.ts`]: agentOf("worker"),
      },
      outputs: [`${agents}/worker.md`],
    },
    railway: {
      specs: {
        [`${commands}/ship.md.spec.ts`]: RAILWAY_SPEC,
      },
      outputs: [`${commands}/ship.md`],
    },
    pipeline: {
      specs: {
        [`${agents}/reviewer.md.spec.ts`]: agentOf("reviewer"),
        [`${commands}/review.md.spec.ts`]: PIPELINE_SPEC,
      },
      outputs: [`${agents}/reviewer.md`, `${commands}/review.md`],
    },
  };
}

/**
 * A skill fenced to a forked agent, for a harness that has a skill fence:
 * compile writes the skill AND its companion agent, and both are held to the
 * contract.
 */
function fencedSkill(adapter: HarnessAdapter): readonly Fixture[] {
  if (!("skillFence" in adapter)) return [];
  const skills = under(adapter.layout, "skill");
  const target = {
    harness: adapter.name,
    options: { context: "fork", agent: { tools: readOnlyTools(adapter) } },
  };
  return [
    {
      specs: {
        [`${skills}/fenced/SKILL.md.spec.ts`]:
          `import { experimental_skill } from ${SPEC};\n` +
          `export default experimental_skill({ name: "fenced", description: "Read the repo and report what it finds.", body: "Read files and summarize them.", purity: "pure", harnesses: [${JSON.stringify(target)}] });\n`,
      },
      outputs: [
        `${skills}/fenced/SKILL.md`,
        `${under(adapter.layout, "agent")}/fenced-fence.md`,
      ],
    },
  ];
}

// ── running the CLI ──────────────────────────────────────────────────────────

function cli(cwd: string, ...args: readonly string[]) {
  const r = spawnSync("node", [CLI, ...args], { cwd, encoding: "utf-8" });
  return { code: r.status ?? 1, out: r.stdout, err: r.stderr };
}

const byName = (a: string, b: string) => a.localeCompare(b);

/** Every file under `root`, by relative path, with a hash of its bytes. */
function tree(root: string): ReadonlyMap<string, string> {
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  return new Map(
    entries
      .filter((e) => e.isFile())
      .map((e) => {
        const abs = join(e.parentPath, e.name);
        const hash = createHash("sha256")
          .update(readFileSync(abs))
          .digest("hex");
        return [relative(root, abs).split("\\").join("/"), hash] as const;
      }),
  );
}

/** Paths that are new, changed or deleted between two trees. */
function written(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): readonly string[] {
  const touched = [...after]
    .filter(([path, hash]) => before.get(path) !== hash)
    .map(([path]) => path);
  const deleted = [...before.keys()].filter((path) => !after.has(path));
  return [...touched, ...deleted].sort(byName);
}

const LintJson = z.record(z.string(), z.unknown());

const LintTotals = z.object({
  totals: z.object({ findings: z.number() }),
  untestedSurfaces: z.number().optional(),
});

/**
 * Findings by lint's OWN count (`totals.findings`, the number its log and exit
 * code quote), minus `untestedSurfaces`. Reading lint's total rather than a
 * test-local key filter means the test calls a finding exactly what lint does.
 */
function findingsOnOutput(report: z.infer<typeof LintJson>): number {
  const { totals, untestedSurfaces = 0 } = LintTotals.parse(report);
  return totals.findings - untestedSurfaces;
}

/** The per-rule counters of a `lint --json` report that are not zero; names which rule fired. */
function nonZeroCounters(
  report: z.infer<typeof LintJson>,
): Readonly<Record<string, number>> {
  const counted = (key: string) =>
    key.endsWith("Issues") ||
    key.endsWith("Errors") ||
    key === "orphanCount" ||
    key === "duplicatePairs";
  return Object.fromEntries(
    Object.entries(report).filter(
      (entry): entry is [string, number] =>
        counted(entry[0]) && typeof entry[1] === "number" && entry[1] !== 0,
    ),
  );
}

const AuditJson = z.object({
  score: z.object({
    categories: z.array(
      z.object({
        key: z.string(),
        /** `null` when the ring had nothing to assess; its `findings` then say why. */
        score: z.number().nullable(),
        advisory: z.boolean().optional(),
        findings: z.array(z.string()),
      }),
    ),
  }),
});

/**
 * The graded audit rings that carry a finding, by ring. A ring that assessed
 * nothing (`score: null`) lists the reason as its finding, which is not about
 * any file, so it is left out.
 */
function gradedFindings(audit: z.infer<typeof AuditJson>) {
  return Object.fromEntries(
    audit.score.categories
      .filter(
        (ring) =>
          ring.advisory !== true &&
          ring.score !== null &&
          ring.findings.length > 0,
      )
      .map((ring) => [ring.key, ring.findings]),
  );
}

interface Run {
  readonly compile: { readonly code: number; readonly out: string };
  readonly written: readonly string[];
  readonly lint: z.infer<typeof LintJson>;
  readonly audit: z.infer<typeof AuditJson>;
}

/** What a run adds to the repo besides its specs: config keys and plain files. */
interface Repo {
  readonly config?: Readonly<Record<string, unknown>>;
  readonly files?: Readonly<Record<string, string>>;
}

/** Write the fixtures into `dir`, compile, then lint and audit the result. */
function compileAndCheck(
  dir: string,
  set: readonly Fixture[],
  repo: Repo & { readonly harnesses: readonly string[] },
): Run {
  const config = Object.fromEntries(repo.harnesses.map((h) => [h, {}]));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "0.0.0" }),
  );
  writeFileSync(
    join(dir, ".vigilesrc.json"),
    JSON.stringify({ harnesses: config, ...repo.config }),
  );
  for (const [path, source] of [
    ...Object.entries(repo.files ?? {}),
    ...set.flatMap((f) => Object.entries(f.specs)),
  ]) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), source);
  }
  const before = tree(dir);
  const compile = cli(dir, "compile");
  const after = tree(dir);
  return {
    compile: { code: compile.code, out: `${compile.out}${compile.err}` },
    written: written(before, after),
    lint: LintJson.parse(JSON.parse(cli(dir, "lint", "--json").out)),
    audit: AuditJson.parse(JSON.parse(cli(dir, "audit", "--json").out)),
  };
}

const claimed = (set: readonly Fixture[]) =>
  set.flatMap((f) => f.outputs).sort(byName);

/** Run `set` in a fresh temp repo once for the whole describe block. */
function useRun(
  harnesses: readonly string[],
  set: readonly Fixture[],
  repo: Repo = {},
) {
  const state: { dir?: string; run?: Run } = {};
  beforeAll(() => {
    state.dir = makeTmpDir();
    state.run = compileAndCheck(state.dir, set, { ...repo, harnesses });
  }, 180_000);
  afterAll(() => {
    if (state.dir) cleanupTmpDir(state.dir);
  });
  return (): Run => {
    assert.ok(state.run, "the fixture run did not happen");
    return state.run;
  };
}

// ── the contract, per harness ────────────────────────────────────────────────

describe.each(ADAPTERS.map((adapter) => [adapter.name, adapter] as const))(
  "compiled output on %s",
  (name, adapter) => {
    const set = [...Object.values(fixtures(adapter)), ...fencedSkill(adapter)];
    const run = useRun([name], set);

    it("compiles every spec kind", () => {
      // Guards: a kind the dispatch drops or refuses fails here, not later as a missing file.
      assert.equal(run().compile.code, 0, run().compile.out);
    });

    it("writes exactly the files the fixtures claim", () => {
      // Guards: a side output nobody claimed (and so nobody checks) fails the test.
      assert.deepEqual(run().written, claimed(set));
    });

    it("lints clean", () => {
      // Guards: a finding on a file compile wrote is a wrong answer we ship.
      assert.deepEqual(nonZeroCounters(run().lint), {});
      assert.equal(findingsOnOutput(run().lint), 0);
    });

    it("audits clean on the graded rings", () => {
      // Guards: the same, through the report's own reading.
      assert.deepEqual(gradedFindings(run().audit), {});
    });
  },
);

describe("compiled output on a repo declaring every harness", () => {
  const [primary] = ADAPTERS;
  const set = [fixtures(primary).claude];
  const run = useRun(
    ADAPTERS.map((adapter) => adapter.name),
    set,
  );
  const instructionFiles = [
    ...new Set(ADAPTERS.map((adapter) => adapter.layout.instructionFile)),
  ].sort(byName);

  it("writes the instruction file and its mirrors, and all lint clean", () => {
    assert.equal(run().compile.code, 0, run().compile.out);
    // Guards: a mirror is a file compile writes, so it is held to the same contract.
    assert.deepEqual(run().written, instructionFiles);
    assert.deepEqual(nonZeroCounters(run().lint), {});
    assert.equal(findingsOnOutput(run().lint), 0);
    assert.deepEqual(gradedFindings(run().audit), {});
  });
});

describe("compiled output of a pipeline with no railway beside it", () => {
  const [primary] = ADAPTERS;
  const { agent, pipeline } = fixtures(primary);
  const set = [agent, pipeline];
  const run = useRun([primary.name], set);

  it("lints clean without a railway to collect the agent names first", () => {
    assert.equal(run().compile.code, 0, run().compile.out);
    assert.deepEqual(run().written, claimed(set));
    // Guards: lint resolves a pipeline's agents itself. It used to collect them
    // only for a railway, so a lone pipeline read as delegating to unknown agents.
    assert.deepEqual(nonZeroCounters(run().lint), {});
    assert.equal(findingsOnOutput(run().lint), 0);
  });
});

// ── an agent spec that declares no tools (#673) ─────────────────────────────

const withAgents = ADAPTERS.find(
  (adapter) => adapter.layout.surfaces.agent !== undefined,
);

describe.runIf(withAgents)(
  "an agent spec that declares no tools (#673)",
  () => {
    const adapter = withAgents ?? ADAPTERS[0];
    const agents = under(adapter.layout, "agent");
    const silent = [
      {
        specs: {
          [`${agents}/open.md.spec.ts`]: agentSpec(
            "open",
            undefined,
            undefined,
          ),
        },
        outputs: [],
      },
    ];
    const declared = [
      {
        specs: {
          [`${agents}/open.md.spec.ts`]: agentSpec(
            "open",
            undefined,
            "dangerously-unrestricted",
          ),
        },
        outputs: [`${agents}/open.md`],
      },
    ];
    const refused = useRun([adapter.name], silent);
    const accepted = useRun([adapter.name], declared);

    it("is refused without `purity`, and compile writes nothing", () => {
      // Guards: compile no longer ships a file our own lint flags; it refuses it.
      assert.notEqual(refused().compile.code, 0, refused().compile.out);
      assert.deepEqual(refused().written, claimed(silent));
    });

    it("compiles and lints clean once it declares the unrestricted opt-out", () => {
      assert.equal(accepted().compile.code, 0, accepted().compile.out);
      assert.deepEqual(accepted().written, claimed(declared));
      // Guards: the author's stamped opt-out answers the inherits-all trifecta.
      assert.deepEqual(nonZeroCounters(accepted().lint), {});
      assert.equal(findingsOnOutput(accepted().lint), 0);
    });
  },
);

// ── a stamped opt-out in a nested bundle ────────────────────────────────────

describe.runIf(withAgents)(
  "a stamped opt-out in a nested bundle, linted with every bundle",
  () => {
    const adapter = withAgents ?? ADAPTERS[0];
    const agents = `plugins/p/${adapter.layout.surfaces.agent ?? "agents"}`;
    const nested = [
      {
        specs: {
          [`${agents}/open.md.spec.ts`]: agentSpec(
            "open",
            undefined,
            "dangerously-unrestricted",
          ),
        },
        outputs: [`${agents}/open.md`],
      },
    ];
    const run = useRun([adapter.name], nested, {
      config: { bundles: "all" },
      files: {
        [`plugins/p/${adapter.layout.manifestPath}`]: JSON.stringify({
          name: "p",
        }),
      },
    });

    it("lints clean: the stamp's spec path is read from the repo root", () => {
      assert.equal(run().compile.code, 0, run().compile.out);
      assert.deepEqual(run().written, claimed(nested));
      // Guards: the stamp names a repo-relative spec; read from the bundle, it
      // was missing, the opt-out was ignored and the trifecta came back.
      assert.deepEqual(nonZeroCounters(run().lint), {});
      assert.equal(findingsOnOutput(run().lint), 0);
    });
  },
);
