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
 * - Lint: no error or warning finding and no fatal result, each listed with
 *   the rule that raised it. The untested-surface rules are left out on
 *   purpose: they say a surface has no test, which is about the repo, not about
 *   the file compile wrote.
 * - Audit: no graded ring that assessed something carries a finding. The
 *   advisory rings (Tested, Evaluated) are left out for the same reason.
 * - Only the deterministic read is covered: a headless `audit` skips the live
 *   MCP and trigger-rate checks, so those are not proven here.
 * - Compiled hooks (`*.hook.ts`) are not covered: they are compiled by their own
 *   path, not the spec-kind dispatch.
 * - Every skill and agent spec field has its own fixture (`compile-field-fixtures.ts`): the case table is a
 *   mapped type over the spec's keys, so a new field without a case does not
 *   type-check. A field a harness has no use for is marked absent with a reason.
 * - A new lint rule is caught only if a fixture here happens to trigger it.
 *   Until compile checks the files it writes (#721), adding one means checking
 *   it against these fixtures.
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
import { omit } from "remeda";

import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import { ADAPTERS } from "./adapter-registry.js";
import {
  notYet,
  sharedSuite,
  suite,
} from "./testing/harnesses.test-support.js";
import { RULES } from "./rules/index.js";
import type { SpecKind } from "./core/spec.js";
import type { HarnessAdapter } from "./core/adapter.js";
import {
  SPEC,
  agentSpec,
  fieldSet,
  readOnlyTools,
  under,
  type Fixture,
} from "./compile-field-fixtures.js";

const DIST = resolve(import.meta.dirname, "..", "dist");
const CLI = join(DIST, "cli.js");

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

const LintFindings = z.object({
  findings: z.array(
    z.object({
      rule: z.string(),
      kind: z.enum(["error", "warning", "unchecked"]),
      message: z.string(),
    }),
  ),
  fatal: z.array(z.object({ message: z.string() })),
});

/** The rules that say a surface has no test: about the repo, not the output. */
const UNTESTED: ReadonlySet<string> = new Set(
  RULES.filter((r) => r.detector === "findUntestedSurfaces").map((r) => r.id),
);

/**
 * What lint reported on compile's output, each finding with the rule that
 * raised it: every error and warning (what `totals.findings` counts) except an
 * untested-surface one, plus every fatal result. Empty on a clean output.
 */
function findingsOnOutput(report: z.infer<typeof LintJson>): readonly string[] {
  const { findings, fatal } = LintFindings.parse(report);
  return [
    ...findings
      .filter((f) => f.kind !== "unchecked" && !UNTESTED.has(f.rule))
      .map((f) => `${f.rule}: ${f.message}`),
    ...fatal.map((f) => `fatal: ${f.message}`),
  ];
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

/** One graded ring's score, by key. */
function ringScore(audit: z.infer<typeof AuditJson>, key: string) {
  return audit.score.categories.find((ring) => ring.key === key)?.score;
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
    const fields = fieldSet(adapter);
    const set = [...Object.values(fixtures(adapter)), ...fields.audited];
    const run = useRun([name], set);
    const attested = useRun([name], fields.attested);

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
      assert.deepEqual(findingsOnOutput(run().lint), []);
    });

    it("audits clean on the graded rings", () => {
      // Guards: the same, through the report's own reading.
      assert.deepEqual(gradedFindings(run().audit), {});
    });

    it("lints clean on the fields that take the attested opt-out", () => {
      // Guards: a field whose case needs `dangerously-unrestricted` is still
      // compiled and linted; only the audit's by-design listing of it is skipped.
      assert.equal(attested().compile.code, 0, attested().compile.out);
      assert.deepEqual(attested().written, claimed(fields.attested));
      assert.deepEqual(findingsOnOutput(attested().lint), []);
    });

    it("audits clean on the attested fields, apart from the unscored listing", () => {
      // Guards: the opt-out only lists the unit under Safety, unscored. Any other
      // graded finding, or a Safety score below full, still fails the contract.
      const graded = gradedFindings(attested().audit);
      assert.deepEqual(omit(graded, ["Safety"]), {});
      assert.equal(ringScore(attested().audit, "Safety"), 100);
    });
  },
);

/** The repo holds `primary`'s instruction spec and declares every harness. */
const everyHarness = (primary: HarnessAdapter): void => {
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
    assert.deepEqual(findingsOnOutput(run().lint), []);
    assert.deepEqual(gradedFindings(run().audit), {});
  });
};

// Not yet on Codex: with every harness declared, lint checks the spec's name
// against the FIRST declared harness's target (src/core/compile.ts, the
// `instructionTargets[0]` fallback), so `AGENTS.md.spec.ts` is reported as
// not matching `CLAUDE.md`, though compile wrote both files.
suite("compiled output on a repo declaring every harness", {
  "claude-code": everyHarness,
  codex: notYet("#991"),
});

sharedSuite(
  "compiled output of a pipeline with no railway beside it",
  (primary) => {
    const { agent, pipeline } = fixtures(primary);
    const set = [agent, pipeline];
    const run = useRun([primary.name], set);

    it("lints clean without a railway to collect the agent names first", () => {
      assert.equal(run().compile.code, 0, run().compile.out);
      assert.deepEqual(run().written, claimed(set));
      // Guards: lint resolves a pipeline's agents itself. It used to collect them
      // only for a railway, so a lone pipeline read as delegating to unknown agents.
      assert.deepEqual(findingsOnOutput(run().lint), []);
    });
  },
);

// ── an agent spec that declares no tools (#673) ─────────────────────────────

/** Every harness with an agent surface, as `describe.each` rows. */
const WITH_AGENTS = ADAPTERS.filter(
  (adapter) => adapter.layout.surfaces.agent !== undefined,
).map((adapter) => [adapter.name, adapter] as const);

describe.each(WITH_AGENTS)(
  "an agent spec that declares no tools (#673, %s)",
  (_name, adapter) => {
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
      assert.deepEqual(findingsOnOutput(accepted().lint), []);
    });
  },
);

// ── a stamped opt-out in a nested bundle ────────────────────────────────────

describe.each(WITH_AGENTS)(
  "a stamped opt-out in a nested bundle, linted with every bundle (%s)",
  (_name, adapter) => {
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
      assert.deepEqual(findingsOnOutput(run().lint), []);
    });
  },
);
