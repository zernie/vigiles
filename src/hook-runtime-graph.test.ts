/**
 * The MODULE-GRAPH invariant behind the hook runtime's startup cost (#216).
 *
 * A compiled hook runs on every matching tool call, so what `testbud hook-runtime
 * run-program` LOADS is a user-visible cost, not an implementation detail. The
 * whole fix was a set of lazy boundaries: the CLI verb barrel behind the
 * dispatcher shim (`src/cli.ts`), `@iarna/toml` behind its two serialize sites
 * (`core/hook-program.ts`, `hook-install.ts`), `mvdan-sh` behind the first parse
 * (`core/bash-effects.ts`), and the adapter registry behind the react role
 * (`hook-runtime.ts`). Each of those is one convenient top-level `import` away
 * from being undone, silently, by someone who has no reason to suspect the file
 * they are editing is on a hot path.
 *
 * SO THIS ASSERTS THE GRAPH, NOT A DURATION. A timing threshold on a shared CI
 * runner is flaky and would be the first thing quarantined — #216 says so in as
 * many words. The graph is deterministic: same input, same modules, every run,
 * every machine. The NUMBERS live in `tools/measure-hook-startup.mjs`, which is
 * run by hand and re-measured rather than trusted.
 *
 * HOW IT OBSERVES: an `--import` preload on the REAL spawned CLI records both
 * module systems. The dist is ES modules, so a loader hook (`module.register`)
 * appends every module URL Node resolves; the libraries still loaded lazily
 * through `createRequire` land in `require.cache`, dumped on exit. Together that
 * IS the graph — including the modules pulled in lazily DURING the decision,
 * which is exactly what a static import scan would miss.
 *
 * BOTH DIRECTIONS ARE ASSERTED, because an "is absent" test that can only ever
 * pass is worth nothing:
 *
 *   file gate → `mvdan-sh` ABSENT   (it never parses a command)
 *   bash gate → `mvdan-sh` PRESENT  (it does, and that cost is the work it asked for)
 *   `--help`  → `cli-main.js` PRESENT (the shim did not accidentally orphan the verbs)
 *
 * Harness scope (`test-both-harnesses`): ONE run covers both. Nothing here
 * branches on harness — the dispatcher reads argv, and the runtime's own
 * harness-specific edge (which events accept injected context) is read from the
 * resolved adapter behind a lazy require that only the react role reaches. The
 * emitted-command contract these boundaries must not disturb is asserted
 * per-harness in `src/hook-install.test.ts` / `src/hook.test.ts`.
 */
import { describe, test, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import { encodeStub } from "./core/stub-rules.js";
import { ADAPTERS } from "./adapter-registry.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI = resolve(REPO_ROOT, "dist", "cli.js");
/** The built `testbud/hook` entry, as a file URL a tmpdir fixture can import. */
const HOOK_DIST = pathToFileURL(
  resolve(REPO_ROOT, "dist", "entries/hook.js"),
).href;

/** The shipped dogfood bash gate — a real hook, not a toy, for the parser arm. */
const BASH_GATE = resolve(
  REPO_ROOT,
  "examples/harness/safe-bash-guard.hook.mjs",
);

// Runs in the loader thread: every module URL Node resolves, as it resolves it.
const HOOKS = `import { appendFileSync } from "node:fs";
export async function resolve(specifier, context, next) {
  const resolved = await next(specifier, context);
  appendFileSync(process.env.TESTBUD_GRAPH_OUT, resolved.url + "\\n");
  return resolved;
}
`;

// Runs in the CLI's own thread before it starts: registers the hooks, and on
// exit adds the CommonJS modules `createRequire` loaded.
const PROBE = (
  hooks: string,
): string => `import { appendFileSync } from "node:fs";
import { createRequire, register } from "node:module";
register(${JSON.stringify(hooks)});
const cache = createRequire(import.meta.url).cache;
process.on("exit", () => {
  try {
    appendFileSync(process.env.TESTBUD_GRAPH_OUT, Object.keys(cache).join("\\n") + "\\n");
  } catch {}
});
`;

let dir: string;
let probe: string;

beforeAll(() => {
  dir = makeTmpDir();
  const hooks = join(dir, "hooks.mjs");
  writeFileSync(hooks, HOOKS);
  probe = join(dir, "probe.mjs");
  writeFileSync(probe, PROBE(pathToFileURL(hooks).href));
});

afterAll(() => {
  cleanupTmpDir(dir);
});

/** Run the REAL built CLI under the preload; return the modules it loaded. */
function graphOf(args: string[], stdin = "", cwd = REPO_ROOT): string[] {
  const out = join(dir, `graph-${Math.random().toString(36).slice(2)}.txt`);
  const res = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(probe).href, CLI, ...args],
    {
      cwd,
      input: stdin,
      encoding: "utf-8",
      env: { ...process.env, TESTBUD_GRAPH_OUT: out },
    },
  );
  // A hook that failed to LOAD exits 2 in milliseconds and loads almost nothing
  // — which would make every "is absent" assertion below pass for the wrong
  // reason. Refuse to read a graph the run did not really produce.
  expect(
    res.status,
    `the probed run did not decide (exit ${String(res.status)}): ${res.stderr}`,
  ).toBe(0);
  // One entry per module FILE, as `require.cache` listed them: the hook reports
  // a module once per import site, and Node built-ins (`node:fs`) were never in
  // the cache, so neither counts.
  const files = readFileSync(out, "utf-8")
    .split("\n")
    .filter((m) => m !== "" && !m.startsWith("node:"))
    .map((m) => (m.startsWith("file:") ? fileURLToPath(m) : m));
  return [...new Set(files)];
}

const has = (graph: string[], needle: string): boolean =>
  graph.some((m) => m.includes(needle));

function fileGateFixture(): string {
  const p = join(dir, "file-gate.mjs");
  writeFileSync(
    p,
    `import { experimental_defineFileGate, tools, allow } from ${JSON.stringify(HOOK_DIST)};
export default experimental_defineFileGate({
  on: "PreToolUse",
  match: tools("Write"),
  decide: () => allow(),
});
`,
  );
  return p;
}

const FILE_EVENT = JSON.stringify({
  hook_event_name: "PreToolUse",
  tool_name: "Write",
  tool_input: { file_path: "notes/x.md" },
});
const BASH_EVENT = JSON.stringify({
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "ls -la" },
});

describe("hook-runtime module graph", () => {
  test("a decision never loads the CLI verb barrel", () => {
    const graph = graphOf(
      ["hook-runtime", "run-program", fileGateFixture()],
      FILE_EVENT,
    );
    expect(has(graph, "hook-runtime.js")).toBe(true);
    expect(
      has(graph, "cli-main.js"),
      "a hook decision pulled dist/cli-main.js — the ~85-import verb barrel " +
        "(compile/lint/audit/eval/init). Something added a top-level import to " +
        "src/cli.ts or src/hook-runtime.ts. Keep it lazy, inside the branch that " +
        "needs it. See tools/measure-hook-startup.mjs for what this costs.",
    ).toBe(false);
  });

  test("a decision never loads the TOML serializer (a compile-time dependency)", () => {
    const graph = graphOf(
      ["hook-runtime", "run-program", fileGateFixture()],
      FILE_EVENT,
    );
    expect(
      has(graph, "@iarna/toml"),
      "a hook decision pulled @iarna/toml, which only serializes a Codex " +
        "settings block at COMPILE time. Both of its call sites " +
        "(core/hook-program.ts, hook-install.ts) require it lazily — one of " +
        "them was hoisted back to the top.",
    ).toBe(false);
  });

  test("a NON-BASH decision never loads the shell parser", () => {
    const graph = graphOf(
      ["hook-runtime", "run-program", fileGateFixture()],
      FILE_EVENT,
    );
    expect(
      has(graph, "mvdan-sh"),
      "a file gate pulled mvdan-sh. It never inspects a command, so it must " +
        "not pay for the parser — core/bash-effects.ts requires it on first " +
        "parse, not at module load.",
    ).toBe(false);
  });

  test("a BASH decision DOES load the shell parser — the absence above is real", () => {
    // The other half of the pair. Without it, every assertion above would also
    // pass if the runtime had simply stopped working.
    const graph = graphOf(
      ["hook-runtime", "run-program", BASH_GATE],
      BASH_EVENT,
    );
    expect(has(graph, "mvdan-sh")).toBe(true);
    expect(has(graph, "cli-main.js")).toBe(false);
  });

  test("a VERB still loads the barrel — the shim did not orphan the verbs", () => {
    const graph = graphOf(["--help"]);
    expect(has(graph, "cli-main.js")).toBe(true);
  });
});

describe("a Bash react and the shell parser (#396 a)", () => {
  // #396 (a): a react declared for Bash alone now carries `e.command`. That view
  // must be LAZY, or every Bash react — a "command failed" nudge that reads only
  // the response — would start paying the parser on every Bash call. The pair
  // below pins both directions, exactly as the gate pair above does.
  function bashReactFixture(name: string, body: string): string {
    const p = join(dir, name);
    writeFileSync(
      p,
      `import { experimental_defineReact, tools, notice, nothing } from ${JSON.stringify(HOOK_DIST)};
export default experimental_defineReact({
  on: "PostToolUse",
  match: tools("Bash"),
  react: ${body},
});
`,
    );
    return p;
  }
  const BASH_POST = JSON.stringify({
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "ls -la" },
    tool_response: { stdout: "", stderr: "", interrupted: false },
  });

  test("a Bash REACT that never asks about the command does not load the shell parser", () => {
    const graph = graphOf(
      [
        "hook-runtime",
        "run-program",
        bashReactFixture(
          "bash-react-response.mjs",
          `(e) => (e.response.isError() ? notice("failed") : nothing())`,
        ),
      ],
      BASH_POST,
    );
    expect(
      has(graph, "mvdan-sh"),
      "a Bash react that reads only e.response pulled mvdan-sh. The react's " +
        "ShellCommand must parse on the first predicate call, not when the event " +
        "is built (core/hook-program.ts parseShellCommand).",
    ).toBe(false);
  });

  test("a Bash REACT that asks e.command.runs() DOES load it — the absence above is real", () => {
    const graph = graphOf(
      [
        "hook-runtime",
        "run-program",
        bashReactFixture(
          "bash-react-command.mjs",
          `(e) => (e.command.runs("git push") ? notice("pushed") : nothing())`,
        ),
      ],
      BASH_POST,
    );
    expect(has(graph, "mvdan-sh")).toBe(true);
  });
});

describe("the rule set's place in the module graph", () => {
  // The rule set (`src/rules/`) is wired in by the composition root, which a
  // decision never loads — and a verb does. The pair keeps both halves honest.
  test("the rule set is on a verb's rail and never on a decision's", () => {
    expect(has(graphOf(["--help"]), "rules/index.js")).toBe(true);
    expect(
      has(
        graphOf(["hook-runtime", "run-program", BASH_GATE], BASH_EVENT),
        "rules/index.js",
      ),
      "a hook decision pulled dist/rules/index.js — the rule set belongs to " +
        "the verb barrel (src/cli-main.ts), not to src/cli.ts or the runtime.",
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// THE FIFTH LAZY BOUNDARY: the harness-test DRIVER, behind a thunk on the
// adapter (`HarnessAdapter.harnessTestDriver`).
//
// The react role is the one that reaches the adapter registry, and an adapter
// used to HOLD its driver. A driver lives in `harness-test.ts`, which imports
// the conformance suite, which imports the compiler, which imports the
// cross-language symbol index, which loads a NATIVE `.node` binary. So every
// react hook — on every matching tool call — loaded the test harness and a
// native module to read one event table.
//
// Measured 2026-09-19, `require("./dist/adapter-registry.js")`:
//
//     eager thunk:  107 modules, 7 ast-grep, 1 native .node,  95 ms
//     lazy  thunk:   18 modules, 0 ast-grep, 0 native .node,   6 ms
//
// ...against a `resolveAdapter()` whose own work is about one millisecond.
// ---------------------------------------------------------------------------
describe("the harness-test driver is not on the hook path", () => {
  function reactFixture(): string {
    const p = join(dir, "react.mjs");
    writeFileSync(
      p,
      `import { experimental_defineReact, tools, nothing } from ${JSON.stringify(HOOK_DIST)};
export default experimental_defineReact({
  on: "PostToolUse",
  match: tools("Edit"),
  react: () => nothing(),
});
`,
    );
    return p;
  }

  test("a react run loads NEITHER the test harness NOR a native binary", () => {
    const graph = graphOf(
      ["hook-runtime", "run-program", reactFixture()],
      JSON.stringify({
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: "notes/x.md" },
      }),
    );
    // The react role DOES reach the registry — that is the point of the probe.
    expect(
      has(graph, "adapter-registry"),
      "react must reach the registry",
    ).toBe(true);
    expect(has(graph, "harness-test")).toBe(false);
    expect(has(graph, "adapter-conformance")).toBe(false);
    expect(has(graph, "ast-grep")).toBe(false);
    // 🔴 THE TWO PARSERS THE INSTRUCTION CHAIN NEEDS, NAMED HERE BECAUSE THEY
    // WERE BRIEFLY ON THIS PATH. `claudeCodeLayout.instructionChain` reaches
    // `minimatch` (claudeMdExcludes) and `markdown-it` (reading prose without
    // code fences), and the layout IS on the hook path — a top-level import of
    // the chain implementation took this graph from 37 modules to 92. It is
    // lazily required for that reason; these two assertions say which names the
    // ceiling below was defending against, so the next reader does not have to
    // bisect to find out.
    expect(has(graph, "minimatch")).toBe(false);
    expect(has(graph, "markdown-it")).toBe(false);
    // And the third, found only because the CEILING below fired after the first
    // two were fixed: a rule's `paths:` frontmatter decides whether it loads, so
    // the chain reaches the frontmatter reader and through it `js-yaml`. Each
    // named assertion here was added AFTER the count caught something it could
    // not have been told to look for — which is the argument for keeping both.
    expect(has(graph, "js-yaml")).toBe(false);
    // And zod, which the ceiling caught at 174 modules (95 of them zod's): the
    // adapter's run-env policy names a login-file sanitiser that parses with
    // zod, and the policy is on this path through the registry. The policy
    // holds a LOADER for the sanitiser (`KeptHomeFile.sanitizer`), so only an
    // eval that copies the file pays for the parser.
    expect(has(graph, "node_modules/zod/")).toBe(false);
    expect(graph.some((m) => m.endsWith(".node"))).toBe(false);

    // 🔴 AND A CEILING, because every assertion above names something we ALREADY
    // know is heavy, and by construction none of them can catch the next heavy
    // thing under a name nobody thought to write down. The count is the only
    // check here that does not need to be told what to look for.
    //
    // A CEILING WITH HEADROOM, not an exact ratchet: pinning the number makes
    // every honest one-module addition a failing build, and a check that cries
    // on correct work gets its number bumped without being read, which is how a
    // gate becomes a formality. The bound is roughly double the real figure —
    // routine growth passes, a graph explosion does not.
    //
    // Measured 2026-09-19: 37 modules; 2026-09-21: 46, after the instruction
    // chain put `core/instruction-chain.js`, the chain implementation and the
    // frontmatter/markdown readers on the path. The three PARSERS they reach
    // stay off it, lazily required — see above. Identical across runs (the count
    // is the repo's own CJS graph, so it is deterministic, not sampled). The
    // eager-driver tree this test was written against loaded 107 from
    // `adapter-registry` ALONE, so the bound catches that regression with room
    // to spare. Re-measure before raising it, and say in the commit what was
    // added; a bound raised without a reason is a bound that has stopped
    // meaning anything.
    //
    // Raised 60 → 80 on 2026-11-24, measured at 60: the one module added is
    // `core/hook-stamp.js` (no imports of its own beyond `core/hook-paths.js`,
    // already on the path), the stale-stamp policy the runtime shares with
    // `lint` and `audit`. It is on every stamped hook's path by design — the
    // stamp is checked on every run — so a lazy require would only hide it from
    // this fixture. 80 still fails long before the 107-module eager tree.
    //
    // Measured 2026-12-07 at 78 (74 on main): the four added modules are
    // import-free data (the two harnesses' hook canary tables, the secret-file
    // list, the sandbox cure texts). The 174 it caught before that was zod,
    // named above.
    //
    // Raised 80 → 90 on 2026-12-11, measured at 80 (79 on main): the one module
    // added is `core/yaml-events.js`, the pure fold over js-yaml's parse events
    // that refuses the one shape js-yaml 4.3 began to load (#1182). Its only
    // import is a js-yaml TYPE, erased at build; js-yaml itself stays lazy (the
    // assertion above). It hangs off the frontmatter reader, already on the path.
    // 90 still fails long before the 107-module eager tree.
    expect(
      graph.length,
      `react graph grew to ${graph.length} modules — re-measure and justify before raising the bound`,
    ).toBeLessThan(90);
  });

  // The other direction, because an "is absent" assertion that can never fail is
  // worth nothing: CALLING the thunk is what loads the driver.
  test("...but CALLING the thunk loads it, so the test tier still gets a driver", async () => {
    const registry = (await import("./adapter-registry.js")) as {
      resolveAdapter: (root: string) => {
        harnessTestDriver?: () => Promise<unknown>;
      };
    };
    const adapter = registry.resolveAdapter(REPO_ROOT);
    expect(typeof adapter.harnessTestDriver).toBe("function");
    expect(await adapter.harnessTestDriver?.()).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// A TOOL STUB's invocation (`hook-runtime stub`) — the eval tier's `gh`/`git`
// shim execs it once per call, and a status script may make several per reply.
// Its graph is the pure decision and `node:fs`: no verb barrel, no eval module,
// and no zod — the rules file is testbud' own output, parsed at the spec
// boundary, so the stub process trusts it instead of re-validating per call.
// ---------------------------------------------------------------------------

describe("stub runtime module graph", () => {
  function stubRoot(): string {
    const root = join(dir, `stub-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(root, "rules"), { recursive: true });
    writeFileSync(
      join(root, "rules", "gh.json"),
      encodeStub({
        name: "gh",
        rules: [
          {
            argv: ["api", /^repos\//],
            reply: { kind: "always", stdout: "[]" },
          },
        ],
      }),
    );
    return root;
  }

  test("a stub call loads the decision and nothing heavy", () => {
    const graph = graphOf([
      "hook-runtime",
      "stub",
      stubRoot(),
      "gh",
      "api",
      "repos/o/r/issues?state=open",
    ]);
    // the positive half: it really ran the decision
    expect(has(graph, "core/stub-rules.js")).toBe(true);
    for (const heavy of [
      "cli-main.js",
      "dist/eval.js",
      "node_modules/zod/",
      "hook-runtime.js",
    ])
      expect(
        has(graph, heavy),
        `a stub invocation pulled ${heavy}; every \`gh\` call of a run pays for it`,
      ).toBe(false);
    // a ceiling with headroom, the one check that needs no list
    expect(graph.length).toBeLessThanOrEqual(6);
  });
});

/** A react that reads nothing — the cheapest role there is. */
function react(): string {
  const p = join(dir, "noop-react.mjs");
  writeFileSync(
    p,
    `import { experimental_defineReact, tools, nothing } from ${JSON.stringify(HOOK_DIST)};
export default experimental_defineReact({
  on: "PostToolUse",
  match: tools("Edit"),
  react: () => nothing(),
});
`,
  );
  return p;
}
const EDIT_EVENT = JSON.stringify({
  hook_event_name: "PostToolUse",
  tool_name: "Edit",
  tool_input: { file_path: "notes/x.md" },
});

/** Every hook role, each with a fixture and the event it decides on. */
const ROLES = [
  ["a file gate", () => fileGateFixture(), FILE_EVENT],
  ["a Bash gate", () => BASH_GATE, BASH_EVENT],
  ["a react", react, EDIT_EVENT],
] as const;

describe("remeda is not on a compiled hook's path", () => {
  // A collection library is a per-call cost on the hook path, and it is one
  // top-level `import` in a shared module away from landing there. The scan
  // and coverage code uses it; no hook role may load it.
  test.each(ROLES)("%s never loads remeda", (_role, fixture, event) => {
    const graph = graphOf(["hook-runtime", "run-program", fixture()], event);
    expect(
      has(graph, "node_modules/remeda"),
      "a hook decision pulled remeda. Keep it off the modules the hook " +
        "runtime reaches; see docs/contributing/rules.md#hook-startup-cost-is-watched.",
    ).toBe(false);
  });

  test("a verb DOES load it — the absence above is real", () => {
    expect(has(graphOf(["--help"]), "node_modules/remeda")).toBe(true);
  });
});

describe("effect is not on a compiled hook's path", () => {
  // The scan path imports `effect/Result` statically (the plugin loader's
  // expected errors), and every other Effect use loads on first call. Any of
  // it on the hook path is a per-call cost, so no hook role may load any
  // module of the package.
  test.each(ROLES)("%s never loads effect", (_role, fixture, event) => {
    const graph = graphOf(["hook-runtime", "run-program", fixture()], event);
    expect(
      has(graph, "node_modules/effect/"),
      "a hook decision pulled effect. Keep it off the modules the hook " +
        "runtime reaches; see docs/contributing/rules.md#hook-startup-cost-is-watched.",
    ).toBe(false);
  });

  test("a verb DOES load it — the absence above is real", () => {
    expect(has(graphOf(["--help"]), "node_modules/effect/")).toBe(true);
  });
});

describe("typescript loads on first use, not at CLI start (#603)", () => {
  // `typescript` is a 9 MB CommonJS file. A top-level value import of it from an
  // ES module cost every CLI start ~330 ms, `--help` included, while most verbs
  // never parse TypeScript. src/core/typescript-lazy.ts defers it and an ESLint
  // ban keeps product code from importing it eagerly; this pair pins the graph.
  test("--help does not load typescript", () => {
    expect(
      has(graphOf(["--help"]), "node_modules/typescript/"),
      "a CLI start pulled typescript. Import `ts` from src/core/typescript-lazy.ts; " +
        "see docs/contributing/rules.md#hook-startup-cost-is-watched.",
    ).toBe(false);
  });

  test("a verb that parses TypeScript DOES load it — the absence above is real", () => {
    // A one-file repo, not this one: the control asks only that lint reaches
    // the parser, and linting this whole repo cost ~11 s for the same answer.
    const repo = join(dir, "lint-repo");
    mkdirSync(repo);
    // An instruction spec: lint reads its source with the compiler (the
    // deprecated `keyFiles` check), whatever else the repo holds.
    writeFileSync(join(repo, "CLAUDE.md.spec.ts"), "export default {};\n");
    writeFileSync(join(repo, "CLAUDE.md"), "# Project\n");
    // Guards: the "--help does not load typescript" absence is a real absence.
    expect(has(graphOf(["lint"], "", repo), "node_modules/typescript/")).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// `dist/hook-entry.js` — the entry a repo's own hooks config runs on EVERY edit.
// pre-edit and a post-edit no step answers must decide without the compiler,
// the linter catalog or the CLI barrel; an edit the refs check answers is the
// one that pays for the barrel. Run per registered harness, by name from the
// registry, so the fence on harness names holds here too.
// ---------------------------------------------------------------------------
let entryRuns = 0;
const HOOK_ENTRY = resolve(REPO_ROOT, "dist", "hook-entry.js");
const ENTRY_HEAVY = ["core/compile.js", "core/linters.js", "cli-main.js"];

/** Run the built entry under the preload; return the modules it loaded. */
function entryGraph(args: string[], file: string): string[] {
  entryRuns += 1;
  const out = join(dir, `entry-${String(entryRuns)}.txt`);
  const res = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(probe).href, HOOK_ENTRY, ...args],
    {
      cwd: dir,
      input: JSON.stringify({ cwd: dir, tool_input: { file_path: file } }),
      encoding: "utf-8",
      env: { PATH: process.env.PATH ?? "", TESTBUD_GRAPH_OUT: out },
    },
  );
  // Guards: a graph is read only from a run that really decided.
  expect(res.status, res.stderr).toBe(0);
  expect(res.stderr, "the kind ran rather than being skipped").toBe("");
  const files = readFileSync(out, "utf-8")
    .split("\n")
    .filter((m) => m !== "" && !m.startsWith("node:"))
    .map((m) => (m.startsWith("file:") ? fileURLToPath(m) : m));
  return [...new Set(files)];
}

describe("hook-entry module graph", () => {
  // Only a harness that gates an edit before it lands has a pre-edit entry.
  test.each(
    ADAPTERS.filter((a) =>
      (a.hookProtocol.initHooks ?? []).some((r) => r.kind === "pre-edit"),
    ).map((a) => a.name),
  )(
    "pre-edit loads no compiler, no linter catalog, no CLI barrel on %s",
    (name) => {
      writeFileSync(join(dir, "PLAIN.md"), "# plain\n");
      const graph = entryGraph([name, "pre-edit"], join(dir, "PLAIN.md"));
      // Guards: the positive half — the entry and its decision module ran.
      expect(has(graph, "core/edit-hook.js")).toBe(true);
      for (const heavy of ENTRY_HEAVY)
        expect(has(graph, heavy), `pre-edit pulled ${heavy}`).toBe(false);
    },
  );

  test.each(ADAPTERS.map((a) => a.name))(
    "a post-edit no step answers loads none of them on %s",
    (name) => {
      const graph = entryGraph([name, "post-edit"], "src/x.ts");
      expect(has(graph, "core/edit-hook.js")).toBe(true);
      for (const heavy of ENTRY_HEAVY)
        expect(has(graph, heavy), `post-edit pulled ${heavy}`).toBe(false);
    },
  );

  test.each(ADAPTERS.map((a) => [a.name, a.layout.instructionFile] as const))(
    "an instruction-file edit DOES load the barrel on %s — the absence above is real",
    (name, instructionFile) => {
      writeFileSync(join(dir, instructionFile), "# x\n");
      const graph = entryGraph([name, "post-edit"], join(dir, instructionFile));
      expect(has(graph, "cli-main.js")).toBe(true);
    },
  );
});
