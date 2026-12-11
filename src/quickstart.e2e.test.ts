/**
 * e2e tier — the README's "Quick start", walked as a new user walks it, on the PACKED tarball of
 * this commit. The commands are READ from README.md (markdown-it for the document, the shell
 * parser for each command), never retyped here, so a README edit that breaks the flow breaks
 * this file.
 *
 * THE THREE WALKS, each in a fresh git repo of the default harness whose instruction file states
 * the README's hero (the rule its "A rule nothing enforces" names, read from it, with ESLint's
 * config turning that rule off) and whose one subagent holds the lethal trifecta:
 *
 * - human: every `bash` fence of the section but the last. `audit` runs at a real terminal (a
 *   pty) with Enter pressed at every question, so every default is taken (npx's install yes,
 *   audit's consent no); `init` runs with no terminal, where the README says it never asks.
 * - agent: the last `bash` fence ("An AI agent doing this?"), then `compile`, the README's
 *   `lint`, the same `audit --json` again, and the README's `eject`, which must hand back the
 *   instruction file byte for byte under its one marker line.
 * - ci-only: the README's `init --ci-only`, then `npm ci`, the frozen install every clone and
 *   every CI run of the repo does next.
 *
 * WHERE `testbud` COMES FROM: a registry on 127.0.0.1 serves this commit's tarball as the only
 * `testbud` and redirects everything else to registry.npmjs.org, so `npx testbud` and init's own
 * `testbud@latest` both install THIS build, as a user's would install the published one. Each
 * walk has its own HOME, npm cache (so its own npx install) and XDG cache, and no CI variables.
 *
 * TWO CELLS: `sandbox` (the machine as it is) and `no sandbox` (Linux: a PATH without
 * bubblewrap), where every command still exits 0 but `testbud test`, which exits 1 with the
 * line naming the fix, as the README's agent fence says. macOS cannot lose its sandbox (srt runs
 * /usr/bin/sandbox-exec by absolute path), so that cell is a named skip there, listed in
 * test/platform-skips/macos-quickstart.json.
 *
 * Every walk runs once, all at once, and records each command's exit and output instead of
 * stopping at the first failure; each issue is its own test over those records, so one red
 * cannot hide another. Needs the registry and python3 (the pty): where either is missing every
 * test is a NAMED skip, a failure under `TESTBUD_INSTALL_E2E_STRICT=1`.
 */
import { afterAll, beforeAll, test, type TestContext } from "vitest";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, posix, resolve } from "node:path";
import { Schema } from "effect";
import { load } from "js-yaml";
import MarkdownIt from "markdown-it";
import ts from "typescript";
import type { HarnessAdapter } from "./core/adapter.js";
import { leafCommands } from "./core/bash-effects.js";
import { REQUIRE_INSTRUCTIONS_SPEC_DISABLE } from "./core/integrity.js";
import {
  caseEnv,
  notMeasured,
  onPath,
  packTarball,
  registryReachable,
  scratch,
  tree,
  type Scratch,
} from "./host/install-e2e.io.js";
import {
  atTerminal,
  pathWithout,
  readManifest,
  runAsync,
  serveTarball,
  typed,
  type Ran,
  type Registry,
} from "./host/quickstart-e2e.io.js";
import { notYet, suite } from "./testing/harnesses.test-support.js";

const ROOT = resolve(".");
const online = registryReachable();
const python = onPath("python3");
const LONG = 600000;
/** One command's ceiling: an unanswered prompt ends here, red, with what it printed. */
const STEP_MS = 280000;

type Argv = readonly string[];
type Files = ReadonlyMap<string, string>;

// ── the README ─────────────────────────────────────────────────────────────

type Token = ReturnType<MarkdownIt["parse"]>[number];

const README: readonly Token[] = new MarkdownIt().parse(
  readFileSync(join(ROOT, "README.md"), "utf-8"),
  {},
);

const isH2 = (t: Token): boolean => t.type === "heading_open" && t.tag === "h2";

/** The tokens between the `## <title>` heading and the next `##`. */
function section(title: string): readonly Token[] {
  const start = README.findIndex(
    (t, i) => isH2(t) && README[i + 1]?.content === title,
  );
  assert.ok(start >= 0, `README.md has no "## ${title}" section`);
  const rest = README.slice(start + 1);
  const end = rest.findIndex(isH2);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The commands of every `bash` fence, one list per fence; the parser drops comments. */
const bashFences = (tokens: readonly Token[]): readonly (readonly Argv[])[] =>
  tokens
    .filter((t) => t.type === "fence" && t.info.trim() === "bash")
    .map((t) => leafCommands(t.content));

/** Every inline code span that parses as a command. */
const codeSpans = (tokens: readonly Token[]): readonly Argv[] =>
  tokens
    .flatMap((t) => t.children ?? [])
    .filter((c) => c.type === "code_inline")
    .flatMap((c) => leafCommands(c.content));

/** The verb of an `npx testbud <verb> …` command, else undefined. */
const verbOf = (argv: Argv): string | undefined =>
  argv[0] === "npx" && argv[1] === "testbud" ? argv[2] : undefined;

function find(
  argvs: readonly Argv[],
  what: string,
  pick: (a: Argv) => boolean,
): Argv {
  const found = argvs.find(pick);
  assert.ok(found, `README.md names no ${what}`);
  return found;
}

/** What the walks run, every command read from README.md. */
interface QuickStart {
  readonly human: readonly Argv[];
  readonly agent: readonly Argv[];
  readonly ciOnly: Argv;
  readonly eject: Argv;
  readonly lint: Argv;
  readonly compile: Argv;
}

const bareLint = (a: Argv): boolean => verbOf(a) === "lint" && a.length === 3;

function quickStart(): QuickStart {
  const tokens = section("Quick start");
  const fences = bashFences(tokens);
  const agent = fences.at(-1) ?? assert.fail("the Quick start has no fence");
  const spans = codeSpans(tokens);
  return {
    human: fences.slice(0, -1).flat(),
    agent,
    ciOnly: find(spans, "`init --ci-only`", (a) => a.includes("--ci-only")),
    eject: find(spans, "`eject`", (a) => verbOf(a) === "eject"),
    lint: find(codeSpans(README), "bare `lint`", bareLint),
    // The README names `compile` only as a verb ("`init`, `compile` and `eject` manage the
    // optional typed spec"); it runs the way every other verb there runs.
    compile: ["npx", "testbud", "compile"],
  };
}

// ── the fixture ────────────────────────────────────────────────────────────

/** The README hero, the first code span under "A rule nothing enforces": the instruction file
 * states it, the fixture's ESLint config turns it off. */
const HERO_RULE = ((): string => {
  const at = README.findIndex((t) => t.content.startsWith("A rule nothing"));
  const code = README.slice(at + 1).flatMap((t) => t.children ?? []);
  const span = code.find((c) => c.type === "code_inline");
  return at < 0 || !span
    ? assert.fail("README.md has no hero rule")
    : span.content;
})();
type Layout = HarnessAdapter["layout"];

/** The fixture's one subagent, where the harness reads subagents. */
const agentPath = (layout: Layout): string =>
  posix.join(
    layout.userSurfaceRoot ?? "",
    layout.surfaces.agent ?? assert.fail("this harness has no subagents"),
    "reviewer.md",
  );

/** The files eject must give back as they were. */
const instructionFiles = (layout: Layout): readonly string[] => [
  layout.instructionFile,
  agentPath(layout),
];

function fixtureFiles(layout: Layout): Readonly<Record<string, string>> {
  // The ESLint this repo lints with: a version the registry is known to have.
  const eslint = readManifest(join(ROOT, "node_modules/eslint/package.json"));
  const pkg = {
    name: "quickstart-demo",
    version: "1.0.0",
    private: true,
    type: "module",
    devDependencies: { eslint: eslint.version },
  };
  return {
    "package.json": `${JSON.stringify(pkg, null, 2)}\n`,
    "eslint.config.js": `export default [{ rules: { ${HERO_RULE}: "off" } }];\n`,
    [layout.instructionFile]: `# demo\n\n- Always use \`${HERO_RULE}\`.\n`,
    // Reads files, takes untrusted input, sends data out: the lethal trifecta (#1161).
    [agentPath(layout)]:
      "---\nname: reviewer\ndescription: Reviews pull requests.\n" +
      "tools: Read, Grep, Glob, WebFetch, Bash\n---\n\nReview the diff.\n",
    ".gitignore": "node_modules/\n",
  };
}

function writeFixture(dir: string, layout: Layout): void {
  for (const [rel, text] of Object.entries(fixtureFiles(layout))) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
}

// ── a walk ─────────────────────────────────────────────────────────────────

/** A cell: the machine as it is, or (Linux) a PATH that hides bubblewrap. */
interface Cell {
  readonly name: string;
  readonly hideSandbox: boolean;
}

/** One command a walk ran; `testbud` false for the test's own follow-up (`npm ci`). */
interface Step extends Ran {
  readonly testbud: boolean;
}

/** Everything a walk saw, for the tests to judge. */
interface Walk {
  readonly steps: readonly Step[];
  /** The repo's files (no .git, no node_modules), at named moments. */
  readonly files: Readonly<Record<string, Files>>;
  /** Parsed audit reports, at named moments; null where the output was not JSON. */
  readonly reports: Readonly<Record<string, unknown>>;
}

let work = "";
let registry: Registry | undefined;
let template = "";
let noBwrap = "";

/** Variables that tell a process it runs in CI or under vitest (a laptop has none), and pnpm's. */
const NOT_A_LAPTOP = ["CI", "GITHUB_", "RUNNER_", "VITEST", "NODE_OPTIONS"];
const onALaptop = ([key]: readonly [string, unknown]): boolean =>
  key !== "npm_config_store_dir" &&
  !NOT_A_LAPTOP.some((prefix) => key.startsWith(prefix));

/** The environment of one walk: its own HOME and caches, this build as `testbud`. */
function walkEnv(s: Scratch, cell: Cell): NodeJS.ProcessEnv {
  const own = (name: string): string => join(s.home, "..", name);
  const path = cell.hideSandbox
    ? { PATH: `${s.bin}${delimiter}${noBwrap}` }
    : {};
  return {
    ...Object.fromEntries(Object.entries(caseEnv(s)).filter(onALaptop)),
    ...path,
    npm_config_registry: registry?.url,
    npm_config_cache: own("npm-cache"),
    XDG_CACHE_HOME: own("xdg-cache"),
  };
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** One walk's repo (the fixture, committed), and a recorder for its steps. */
async function walker(label: string, cell: Cell) {
  const s = scratch(work, `${cell.name}-${label}`, ["xdg-open", "open"]);
  cpSync(template, s.dir, { recursive: true, verbatimSymlinks: true });
  const env = walkEnv(s, cell);
  const git = ["git", "-c", "user.name=demo", "-c", "user.email=d@example.com"];
  for (const argv of [
    ["git", "add", "-A"],
    [...git, "commit", "-qm", "demo"],
  ]) {
    const r = await runAsync(argv, { cwd: s.dir, env, timeoutMs: STEP_MS });
    assert.equal(r.status, 0, r.out);
  }
  const steps: Step[] = [];
  const step = async (argv: Argv, testbud = true): Promise<Step> => {
    const ran = await runAsync(argv, { cwd: s.dir, env, timeoutMs: STEP_MS });
    const r = { ...ran, testbud };
    steps.push(r);
    return r;
  };
  const files = (): Files => tree(s.dir, [".git", "node_modules"]);
  return { dir: s.dir, steps, step, files };
}

/** The audit's own JSON report on disk, parsed; null when there is none. */
const writtenReport = (dir: string): unknown => {
  const path = join(dir, ".testbud/report/testbud-report.json");
  return existsSync(path) ? parseJson(readFileSync(path, "utf-8")) : null;
};

async function humanWalk(q: QuickStart, cell: Cell): Promise<Walk> {
  const w = await walker("human", cell);
  const reports: Record<string, unknown> = {};
  for (const argv of q.human) {
    const audit = verbOf(argv) === "audit";
    await w.step(audit ? atTerminal(argv) : argv);
    if (audit) reports.audit = writtenReport(w.dir);
  }
  return { steps: w.steps, files: { end: w.files() }, reports };
}

async function agentWalk(q: QuickStart, cell: Cell): Promise<Walk> {
  const w = await walker("agent", cell);
  const before = w.files();
  const audit = find(q.agent, "agent `audit`", (a) => verbOf(a) === "audit");
  const reports: Record<string, unknown> = {};
  for (const argv of q.agent) {
    const r = await w.step(argv);
    if (argv === audit) reports.before = parseJson(r.stdout);
  }
  await w.step(q.compile);
  const compiled = w.files();
  await w.step(q.lint);
  reports.after = parseJson((await w.step(audit)).stdout);
  await w.step(q.eject);
  const files = { before, compiled, end: w.files() };
  return { steps: w.steps, files, reports };
}

async function ciOnlyWalk(q: QuickStart, cell: Cell): Promise<Walk> {
  const w = await walker("ci-only", cell);
  await w.step(q.ciOnly);
  await w.step(["npm", "ci", "--no-audit", "--no-fund"], false);
  return { steps: w.steps, files: { end: w.files() }, reports: {} };
}

// ── what the tests read ────────────────────────────────────────────────────

/** The part of an audit report the Safety test reads (the versioned `AuditReport` JSON). */
const Scores = Schema.Struct({
  score: Schema.Struct({
    categories: Schema.Array(
      Schema.Struct({
        key: Schema.String,
        score: Schema.NullOr(Schema.Number),
      }),
    ),
  }),
});

/** The part of an audit report the hero test reads: each documented rule and its config state. */
const Item = Schema.Struct({ rule: Schema.String, configState: Schema.String });
const Inventory = Schema.Struct({
  rulesInventory: Schema.optional(Schema.Array(Item)),
});

/** The config state the report gives `rule`; undefined when it lists no such rule. */
const configStateOf = (report: unknown, rule: string): string | undefined =>
  Schema.decodeUnknownSync(Inventory)(report).rulesInventory?.find(
    (r) => r.rule === rule,
  )?.configState;

/** The Safety ring's score; undefined when the report has no Safety ring. */
const safetyScore = (report: unknown): number | null | undefined =>
  Schema.decodeUnknownSync(Scores)(report).score.categories.find(
    (c) => c.key === "Safety",
  )?.score;

/** `owner/name` of this package's GitHub repository: what a CI check `uses`. */
function actionOf(manifestPath: string): string {
  const Repository = Schema.Struct({
    repository: Schema.Struct({ url: Schema.String }),
  });
  const raw = readManifest(manifestPath).raw;
  const { url } = Schema.decodeUnknownSync(Repository)(raw).repository;
  const path = posix.parse(new URL(url.replace("git+", "")).pathname);
  return `${path.dir.slice(1)}/${path.name}`;
}

const ACTION = actionOf(join(ROOT, "package.json"));

/** The steps of a workflow file, as far as `uses:` goes. */
const Workflow = Schema.Struct({
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({
      steps: Schema.optional(
        Schema.Array(Schema.Struct({ uses: Schema.optional(Schema.String) })),
      ),
    }),
  ),
});

/** The `uses:` of every step of every job of a workflow file. */
const usesOf = (text: string): readonly string[] =>
  Object.values(Schema.decodeUnknownSync(Workflow)(load(text)).jobs)
    .flatMap((job) => job.steps ?? [])
    .flatMap((st) => (st.uses === undefined ? [] : [st.uses]));

/** A GitHub Actions workflow file, by its repo-relative path. */
const isWorkflow = (path: string): boolean =>
  posix.dirname(path) === ".github/workflows" &&
  [".yml", ".yaml"].includes(posix.extname(path));

/** The workflow files in a snapshot that run this package's action. */
const ciChecks = (files: Files | undefined): readonly string[] =>
  [...(files ?? [])]
    .filter(([path]) => isWorkflow(path))
    .filter(([, text]) => usesOf(text).some((u) => u.split("@")[0] === ACTION))
    .map(([path]) => path);

const isUnrestrictedPurity = (node: ts.Node): boolean =>
  ts.isPropertyAssignment(node) &&
  ts.isIdentifier(node.name) &&
  node.name.text === "purity" &&
  ts.isStringLiteral(node.initializer) &&
  node.initializer.text === "dangerously-unrestricted";

/** Whether a spec says `purity: "dangerously-unrestricted"`, read by the TypeScript parser. */
function attestsUnrestricted(path: string, text: string): boolean {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (isUnrestrictedPurity(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest));
  return found.length > 0;
}

/** Long output keeps its head (where npm names the error) and its tail. */
const clip = (out: string): string =>
  out.length <= 4000 ? out : `${out.slice(0, 2000)}\n…\n${out.slice(-2000)}`;

/** A step, readable in an assertion's message. */
const shown = (r: Step): string =>
  `${typed(r.argv)} → exit ${String(r.status)}\n${clip(r.out)}`;

/** The failed steps, each readable in an assertion's message. */
const failed = (steps: readonly Step[]): readonly string[] =>
  steps.filter((r) => r.status !== 0).map(shown);

/**
 * Where there is no sandbox, `testbud test` refuses the hook test init wrote: the
 * README's agent fence documents that exit 1, and the refusal opens with the line
 * that names the fix (`preflightNoticeText`).
 */
const refusesWithoutSandbox = (cell: Cell, r: Step): boolean =>
  cell.hideSandbox && verbOf(r.argv) === "test";

/** Whether a step's exit and output are what the README promises in this cell. */
function asPromised(cell: Cell, r: Step): boolean {
  if (!refusesWithoutSandbox(cell, r)) return r.status === 0;
  const notice = r.out
    .split("\n")
    .find((l) => l.startsWith("testbud: no sandbox here: "));
  return r.status === 1 && notice?.includes(" Fix: ") === true;
}

// ── the tests ──────────────────────────────────────────────────────────────

const CELLS: readonly Cell[] = [
  { name: "sandbox", hideSandbox: false },
  { name: "no sandbox", hideSandbox: true },
];
type Which = "human" | "agent" | "ciOnly";
type Walks = Readonly<Record<Which, Promise<Walk>>>;
const started = new Map<string, Walks>();

/** The cell's walks, all started at once; a rejection waits for the test that awaits it. */
function startWalks(q: QuickStart, cell: Cell): Walks {
  const walks: Walks = {
    human: humanWalk(q, cell),
    agent: agentWalk(q, cell),
    ciOnly: ciOnlyWalk(q, cell),
  };
  Object.values(walks).forEach((p) => {
    p.catch(() => undefined);
  });
  return walks;
}

/**
 * Why this machine cannot run the cell: `unmeasured` is a missing tool (a failure under
 * TESTBUD_INSTALL_E2E_STRICT), `impossible` is the platform itself (a skip listed in
 * test/platform-skips/), `none` means it runs.
 */
type Blocked =
  | { readonly kind: "none" }
  | { readonly kind: "unmeasured"; readonly why: string }
  | { readonly kind: "impossible"; readonly why: string };

function blocked(cell: Cell): Blocked {
  if (!online)
    return { kind: "unmeasured", why: "the npm registry is unreachable" };
  if (python === null)
    return { kind: "unmeasured", why: "python3 is not on PATH (the pty)" };
  return cell.hideSandbox && process.platform !== "linux"
    ? {
        kind: "impossible",
        why: "srt runs /usr/bin/sandbox-exec by absolute path: macOS cannot lose its sandbox",
      }
    : { kind: "none" };
}

const runnable = (cell: Cell): boolean => blocked(cell).kind === "none";

/** The cell's walk, or a named skip. */
async function walkOf(ctx: TestContext, cell: Cell, which: Which) {
  const b = blocked(cell);
  switch (b.kind) {
    case "impossible":
      ctx.skip(b.why);
      return assert.fail("unreachable: ctx.skip throws");
    case "unmeasured":
      notMeasured(ctx, b.why);
      return assert.fail("unreachable: notMeasured skips or throws");
    case "none":
      return (
        started.get(cell.name)?.[which] ??
        assert.fail("the walks did not start")
      );
  }
}

const long = (name: string, fn: (ctx: TestContext) => Promise<void>): void => {
  test(name, fn, LONG);
};

function registerExits(cell: Cell): void {
  for (const which of ["human", "agent", "ciOnly"] as const)
    long(
      `${cell.name}: every ${which} testbud command exits as the README says`,
      async (ctx) => {
        const w = await walkOf(ctx, cell, which);
        // Guards: a Quick Start command (or compile, lint) failing on a new user's
        // repo, and a missing sandbox passing silently or failing without its fix.
        const off = w.steps.filter((r) => r.testbud && !asPromised(cell, r));
        assert.deepEqual(off.map(shown), []);
      },
    );
}

/** What a new user meets first: the hero, the CI check, the frozen install. */
function registerFirstRun(cell: Cell): void {
  long(`${cell.name}: the README hero is caught`, async (ctx) => {
    const reports = [
      ["`audit --json`", (await walkOf(ctx, cell, "agent")).reports.before],
      [
        "`audit` at a terminal",
        (await walkOf(ctx, cell, "human")).reports.audit,
      ],
    ] as const;
    for (const [what, report] of reports) {
      // A missing report is its own failure, never read as "the hero was missed".
      assert.notEqual(report, null, `${what} left no JSON report`);
      // Guards: #1164 the README's hero (a rule the docs name, the config turns off)
      // not reported as that contradiction.
      assert.equal(
        configStateOf(report, HERO_RULE),
        "contradiction",
        `${what} does not report ${HERO_RULE} as documented but turned off`,
      );
    }
  });
  long(
    `${cell.name}: audit (Enter at every question), init: a CI check`,
    async (ctx) => {
      const w = await walkOf(ctx, cell, "human");
      // Guards: #1159 audit's remembered "no" turning init into a run with no CI check.
      assert.notDeepEqual(
        ciChecks(w.files.end),
        [],
        `no workflow uses ${ACTION}`,
      );
    },
  );
  long(`${cell.name}: init --ci-only, then npm ci installs`, async (ctx) => {
    const w = await walkOf(ctx, cell, "ciOnly");
    // Guards: #1162 --ci-only declaring testbud without the lockfile, so `npm ci` refuses.
    assert.deepEqual(failed(w.steps.filter((r) => !r.testbud)), []);
  });
}

/** What init, compile and eject do to the files the user already had. */
function registerRoundTrip(cell: Cell, layout: Layout): void {
  long(`${cell.name}: init and compile leave the Safety score`, async (ctx) => {
    const w = await walkOf(ctx, cell, "agent");
    // Guards: #1161 anything init or compile writes moving Safety while no tool changed.
    assert.equal(safetyScore(w.reports.after), safetyScore(w.reports.before));
  });
  long(`${cell.name}: init attests nothing for the user`, async (ctx) => {
    const w = await walkOf(ctx, cell, "agent");
    const attested = [...(w.files.compiled ?? [])]
      .filter(
        ([p, text]) => p.endsWith(".spec.ts") && attestsUnrestricted(p, text),
      )
      .map(([p]) => p);
    // Guards: #1161 init writing `purity: "dangerously-unrestricted"` on the user's behalf.
    assert.deepEqual(attested, []);
  });
  long(
    `${cell.name}: eject hands back the instruction file under one marker line`,
    async (ctx) => {
      const w = await walkOf(ctx, cell, "agent");
      const [file, ...others] = instructionFiles(layout);
      const { before, end } = w.files;
      const pick = (f?: Files) => others.map((p) => [p, f?.get(p)]);
      const marked = `${REQUIRE_INSTRUCTIONS_SPEC_DISABLE}\n${String(before?.get(file))}`;
      // Guards: #1163 init, compile and eject not giving back the file byte for byte.
      assert.equal(end?.get(file), marked);
      // Guards: #1163 eject touching a hand-written file it never managed.
      assert.deepEqual(pick(end), pick(before));
    },
  );
}

/** The fixture with its dependencies installed, which every walk copies. */
async function installTemplate(layout: Layout): Promise<string> {
  const dir = join(work, "template");
  writeFixture(dir, layout);
  const env = {
    ...process.env,
    npm_config_registry: registry?.url,
    npm_config_cache: join(work, "template-cache"),
  };
  const argv = ["npm", "install", "--no-audit", "--no-fund"];
  const install = await runAsync(argv, { cwd: dir, env, timeoutMs: STEP_MS });
  assert.equal(install.status, 0, install.out);
  return dir;
}

/** Packs, serves and installs once, starts every walk, and registers the tests over them. */
function quickStartOn(adapter: HarnessAdapter): void {
  beforeAll(async () => {
    const first = CELLS[0] ?? assert.fail("no cell");
    if (!runnable(first)) return;
    // realpath: on macOS /var is a symlink to /private/var.
    work = realpathSync(mkdtempSync(join(tmpdir(), "testbud-quickstart-")));
    const tgz = packTarball(ROOT, work);
    registry = await serveTarball(tgz, join(ROOT, "package.json"));
    template = await installTemplate(adapter.layout);
    if (process.platform === "linux")
      noBwrap = pathWithout(join(work, "no-bwrap"), "bwrap");
    const q = quickStart();
    for (const cell of CELLS.filter(runnable))
      started.set(cell.name, startWalks(q, cell));
  }, LONG);

  afterAll(() => {
    registry?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  for (const cell of CELLS) registerExits(cell);
  const sandbox = CELLS[0] ?? assert.fail("no cell");
  registerFirstRun(sandbox);
  registerRoundTrip(sandbox, adapter.layout);
}

suite("README Quick start on the packed tarball", {
  "claude-code": quickStartOn,
  // An AGENTS.md-only repo cannot get past audit and init yet.
  codex: notYet("#1165"),
});
