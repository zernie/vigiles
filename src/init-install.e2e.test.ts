/**
 * e2e tier — `testbud init` puts testbud into a REAL repo through that repo's OWN package manager,
 * then wires the hooks as ROWS in each harness's settings that run the INSTALLED
 * `dist/hook-entry.js` (#751). Nothing is mocked between init and the manager: the packed tarball
 * is installed by npm, pnpm, Yarn 4 (node-modules) and Yarn 1 (workspace root) as a user's run
 * would install it.
 *
 * WHAT IT GUARDS, by what breaks a user:
 *
 * - A (per manager) — the rows land in EVERY registered adapter's settings, string-equal to the
 *   rows init renders, once each, and the entry they name is on disk; every shipped skill is a
 *   link that resolves to the installed package; init never calls `claude plugin` nor
 *   `corepack`; the user's HOME is byte-identical afterwards (no global install, no download).
 *   The "not declared" branch is asserted on the manager's own add command: the build under test
 *   carries the placeholder version, so init would add `testbud@latest`, the PUBLISHED release.
 * - A-PnP — Yarn Plug'n'Play has no node_modules for a row to run, so init refuses before any
 *   write: non-zero exit, the issue named, the repo byte-identical.
 * - B (npm, pnpm) — each row init WROTE, run through `sh -c` exactly as the harness runs it: a
 *   deny is JSON at exit 0 (so `|| true` cannot erase it), an allow is silent, a spec edit
 *   recompiles with the network unreachable, refs at `error` block; with node_modules gone,
 *   malformed stdin, or an older testbud without the entry, every row exits 0 and session-start
 *   says how to install. A row that exits non-zero would lock the user out of their session.
 * - C (npm) — a re-run rewrites nothing; an upgrade from a repo the plugin-era release set up
 *   drops the plugin declaration and the legacy Codex lines, writes each row once, keeps the
 *   user's hooks (look-alikes too), their own skill and their pin, and names the plugin
 *   uninstall while the machine still has it; a pinned older testbud is kept and gets no rows.
 *
 * Every run gets a scratch HOME and a PATH whose `claude` and `corepack` only log their argv; the
 * managers' caches point OUTSIDE that HOME, so a byte changed in it can only come from init.
 * Needs the registry (the tarball's dependency tree; two published releases in B and C): where it
 * is unreachable the file is skipped, and a manager that does not launch is a NAMED skip — a
 * failure under `TESTBUD_INSTALL_E2E_STRICT=1` (`src/host/install-e2e.io.ts`).
 */
import { afterAll, beforeAll, describe, test, type TestContext } from "vitest";
import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { addDependencyCommand, type PackageManagerName } from "nypm";
import { z } from "zod";
import { ADAPTERS } from "./adapter-registry.js";
import { LEGACY_NAME } from "./core/legacy-names.js";
import { TESTBUD_PLUGIN_ID } from "./plugin-declaration.js";
import { HOOK_ENTRY_FILE, initHookCommand } from "./core/init-hooks.js";
import type { InitHookKind } from "./core/hook-protocol.js";
import { skillsHome } from "./core/layout.js";
import { PNP_ISSUE } from "./core/package-install.js";
import { RULES } from "./rules/index.js";
import { decideHook, parseHookOutput } from "./run-hook.js";
import { SHIPPED_SKILLS } from "./setup-plan.js";
import {
  brokenLinks,
  commandsAt,
  editEvent,
  OFFLINE,
  readJson,
  runRow,
  said as out,
  settingsAt,
  stamped,
  writeJson,
  writePackage,
  writeFiles,
  appendUserHooks,
  yarnThroughCorepack,
  writeSkill,
} from "./host/init-e2e.io.js";
import {
  calls,
  notMeasured,
  packTarball,
  registryReachable,
  run,
  scratch as scratchUnder,
  tree,
  versionOf,
  type Scratch,
} from "./host/install-e2e.io.js";

const ROOT = resolve(".");
const CLI = join(ROOT, "dist", "cli.js");
const online = registryReachable();
const LONG = 300000;

/** The installed package, as every row spells it from the project root. */
const PACKAGE_DIR = "node_modules/testbud";
/**
 * A published release that predates `dist/hook-entry.js` (immutable on the
 * registry). Every release before the rename was published as `vigiles`, so an
 * older pin is installed under the testbud name by npm's alias.
 */
const ENTRYLESS_RELEASE = `npm:${LEGACY_NAME}@62.1.1`;
/** The last published release whose `init` installed the global plugin instead of rows. */
const PLUGIN_ERA_RELEASE = `${LEGACY_NAME}@62.3.0`;
/** The binary the plugin-era install called; its fake on PATH only logs. */
const HARNESS_CLI = "claude";
/** What a re-run must leave byte-identical: everything but the install and git. */
const NOT_COMMITTED = [".git", "node_modules"];

/** Every adapter that declares init rows: init is run for all of them at once. */
const ROWED = ADAPTERS.filter((a) => a.hookProtocol.initHooks !== undefined);
type Rowed = (typeof ROWED)[number];
const HARNESS_ARG = `--harness=${ROWED.map((a) => a.name).join(",")}`;

/** The unmarked-refs rule's id, read from the rule set rather than spelled. */
const REFS_RULE =
  RULES.find((r) => r.detector === "collectRefIssues")?.id ?? "";

const packageJson = z.looseObject({
  private: z.boolean().optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

let work = "";
let tgz = "";

const scratch = (label: string): Scratch =>
  scratchUnder(work, label, [HARNESS_CLI, "corepack"]);

const init = (s: Scratch, args: readonly string[]): SpawnSyncReturns<string> =>
  run(s, [process.execPath, CLI, "init", ...args]);

/** Assert a command exited 0, printing everything it said when it did not. */
function ok(r: SpawnSyncReturns<string>, what: string): void {
  assert.equal(r.status, 0, `${what}: ${out(r)}`);
}

const readPackage = (s: Scratch): z.infer<typeof packageJson> =>
  packageJson.parse(readJson(join(s.dir, "package.json")));

const devDeps = (spec: string | null): object =>
  spec === null ? {} : { devDependencies: { testbud: spec } };

// ── the repo kinds ─────────────────────────────────────────────────────────

/** A repo set up for one package manager, which may or may not be on this machine. */
interface RepoKind {
  readonly name: string;
  /** nypm's name for the manager: what the session-start row tells the user to run. */
  readonly pm: PackageManagerName;
  /** An add here must say "the workspace root" (Yarn 1 workspaces). */
  readonly workspaceRoot?: true;
  /** Yarn 2+: nypm spells the add differently. */
  readonly berry?: true;
  /** Also measured in B (the rows' own behaviour does not depend on the manager). */
  readonly rowsRun?: true;
  /** The manager's version when it launches for `s`, else null; may put a shim on PATH. */
  readonly prepare: (s: Scratch) => string | null;
  readonly why: string;
  /** package.json fields beyond the dependency, given the manager's version. */
  readonly fields?: (version: string) => object;
  /** Other files the repo holds, by repo-relative path. */
  readonly files?: Readonly<Record<string, string>>;
}

const KINDS: readonly RepoKind[] = [
  {
    name: "npm",
    pm: "npm",
    rowsRun: true,
    prepare: (s) => versionOf(s, ["npm", "--version"]),
    why: "npm is not on PATH",
  },
  {
    name: "pnpm",
    pm: "pnpm",
    rowsRun: true,
    prepare: (s) => versionOf(s, ["pnpm", "--version"]),
    why: "pnpm is not on PATH",
    fields: (version) => ({ packageManager: `pnpm@${version}` }),
  },
  {
    name: "yarn 4 (node-modules)",
    pm: "yarn",
    berry: true,
    prepare: (s) => yarnThroughCorepack(s, work),
    why: "corepack cannot fetch yarn@4",
    fields: (version) => ({ packageManager: `yarn@${version}` }),
    files: { ".yarnrc.yml": "nodeLinker: node-modules\n" },
  },
  {
    name: "yarn 1 workspace root",
    pm: "yarn",
    workspaceRoot: true,
    prepare: (s) => {
      const v = versionOf(s, ["yarn", "--version"]);
      return v?.startsWith("1.") === true ? v : null;
    },
    why: "the `yarn` on PATH is not Yarn 1",
    fields: () => ({ workspaces: ["packages/*"] }),
    files: {
      "packages/app/package.json": '{ "name": "app", "version": "1.0.0" }\n',
      // How a Yarn 1 repo is recognised: its lockfile, here still empty.
      "yarn.lock": "# yarn lockfile v1\n\n\n",
    },
  },
];

/** A scratch repo of `kind` (declaring `spec`), or null after a named skip. */
function repoOf(
  kind: RepoKind,
  ctx: TestContext,
  spec: string | null,
): Scratch | null {
  const s = scratch(kind.name);
  const version = kind.prepare(s);
  if (version === null) {
    notMeasured(ctx, `${kind.name} does not launch here — ${kind.why}`);
    return null;
  }
  writePackage(s.dir, { ...kind.fields?.(version), ...devDeps(spec) });
  writeFiles(s.dir, kind.files ?? {});
  return s;
}

/** A repo of `kind` after a successful `init` for every rowed adapter, or null (skipped). */
function initialised(kind: RepoKind, ctx: TestContext): Scratch | null {
  const s = repoOf(kind, ctx, `file:${tgz}`);
  // Guards: init on a supported manager succeeds — the install ran and nothing refused.
  if (s !== null) ok(init(s, [HARNESS_ARG]), kind.name);
  return s;
}

// ── what a repo holds ──────────────────────────────────────────────────────

/** One row init renders for an adapter, with the kind the entry runs. */
interface Row {
  readonly adapter: Rowed;
  readonly kind: InitHookKind;
  readonly command: string;
}

/** The rows init renders for this manager, for every rowed adapter. */
function expectedRows(pm: string): readonly Row[] {
  return ROWED.flatMap((adapter) => {
    const protocol = adapter.hookProtocol;
    const site = {
      harness: adapter.name,
      packageDir: PACKAGE_DIR,
      packageManager: pm,
    };
    return (protocol.initHooks ?? []).map((r) => ({
      adapter,
      kind: r.kind,
      command: initHookCommand(protocol, r.kind, site),
    }));
  });
}

const settingsOf = (dir: string, a: Rowed): Record<string, unknown> =>
  settingsAt(dir, a.layout);
const commandsOf = (dir: string, a: Rowed): readonly string[] =>
  commandsAt(dir, a.layout);

/** How often `command` is in the adapter's settings. */
const copies = (dir: string, adapter: Rowed, command: string): number =>
  commandsOf(dir, adapter).filter((c) => c === command).length;

/** The rows as WRITTEN: each expected row, asserted present exactly once in its file. */
function writtenRows(dir: string, pm: string): readonly Row[] {
  const rows = expectedRows(pm);
  // Guards: the loop below passing over no rows at all.
  assert.notDeepEqual(rows, []);
  for (const row of rows)
    // Guards: a row missing from (or doubled in) the settings the harness reads.
    assert.equal(copies(dir, row.adapter, row.command), 1, row.command);
  return rows;
}

/** No command in any adapter's settings names the hook entry: init wrote no rows. */
function assertNoRows(dir: string): void {
  for (const adapter of ROWED) {
    const rows = commandsOf(dir, adapter).filter((c) =>
      c.includes(HOOK_ENTRY_FILE),
    );
    // Guards: a row that would fail open on every event, written where it cannot run.
    assert.deepEqual(rows, [], adapter.name);
  }
}

/** Every shipped skill the installed package has is linked in every adapter's skills home. */
function assertSkillLinks(dir: string): void {
  const names = SHIPPED_SKILLS.filter((n) =>
    existsSync(join(dir, PACKAGE_DIR, "skills", n, "SKILL.md")),
  );
  // Guards: the loops below passing over an empty list.
  assert.notDeepEqual(names, [], "the installed package ships no skills");
  for (const adapter of ROWED) {
    const home = skillsHome(adapter.layout);
    const broken =
      home === null
        ? []
        : brokenLinks(dir, { home, packageDir: PACKAGE_DIR }, names);
    // Guards: a copied skill (stale on the next upgrade), or a link that dangles or points elsewhere.
    assert.deepEqual(broken, [], `${adapter.name}: ${String(home)}`);
  }
}

/** A's assertions on a repo init set up through `pm`. */
function assertInstalledAndWired(s: Scratch, pm: string): void {
  // Guards: rows written though the install never put the entry on disk.
  assert.ok(existsSync(join(s.dir, PACKAGE_DIR, HOOK_ENTRY_FILE)));
  writtenRows(s.dir, pm);
  assertSkillLinks(s.dir);
  const plugin = calls(s, HARNESS_CLI).filter((c) => c.startsWith("plugin"));
  // Guards: the global plugin install #751 replaced coming back.
  assert.deepEqual(plugin, []);
  // Guards: nypm running the manager through corepack (`corepack: false`).
  assert.deepEqual(calls(s, "corepack"), []);
}

// ── A ──────────────────────────────────────────────────────────────────────

function declaredInstalls(kind: RepoKind, ctx: TestContext): void {
  const s = repoOf(kind, ctx, `file:${tgz}`);
  if (s === null) return;
  const home = tree(s.home);
  ok(init(s, [HARNESS_ARG]), kind.name);
  assertInstalledAndWired(s, kind.pm);
  // Guards: a write into the user's HOME — a global install or a corepack download.
  assert.deepEqual(tree(s.home), home);
}

function undeclaredAdds(kind: RepoKind, ctx: TestContext): void {
  const s = repoOf(kind, ctx, null);
  if (s === null) return;
  const r = init(s, [HARNESS_ARG, "--no-install"]);
  ok(r, kind.name);
  const spec = readPackage(s).devDependencies?.testbud;
  // Guards: --no-install not declaring testbud at all.
  assert.ok(spec !== undefined, out(r));
  const add = addDependencyCommand(kind.pm, `testbud@${spec}`, {
    dev: true,
    workspace: kind.workspaceRoot === true,
    yarnBerry: kind.berry === true,
  });
  // Guards: an add this manager refuses here (a workspace root needs its flag).
  assert.ok(r.stdout.includes(`\`${add}\``), `${add}\n${out(r)}`);
  assertNoRows(s.dir);
}

function noPackageJson(): void {
  const s = scratch("no-package-json");
  writeFileSync(join(s.dir, "app.py"), "def handler():\n    pass\n");
  const home = tree(s.home);
  ok(init(s, [HARNESS_ARG, "--no-install"]), "first init");
  const pkg = readPackage(s);
  // Guards: a created package.json that could be published, or that does not declare testbud.
  assert.equal(pkg.private, true);
  assert.ok(pkg.devDependencies?.testbud !== undefined);
  const ignore = readFileSync(join(s.dir, ".gitignore"), "utf-8");
  // Guards: node_modules committed by the user's next `git add .`.
  assert.ok(ignore.split("\n").includes("node_modules/"), ignore);
  assertNoRows(s.dir);
  // A fresh clone installs what is declared; make that this build, then re-run.
  writeJson(join(s.dir, "package.json"), {
    ...pkg,
    devDependencies: { testbud: `file:${tgz}` },
  });
  ok(init(s, []), "re-run");
  assertInstalledAndWired(s, "npm");
  assert.deepEqual(tree(s.home), home);
}

function pnpRefused(): void {
  const s = scratch("yarn-pnp");
  writePackage(s.dir, {
    packageManager: "yarn@4.0.0",
    ...devDeps(`file:${tgz}`),
  });
  const before = tree(s.dir, [".git"]);
  const r = init(s, [HARNESS_ARG]);
  // Guards: a PnP repo getting rows that fail open forever, with exit 0.
  assert.notEqual(r.status, 0, out(r));
  // Guards: the refusal not pointing at the issue that tracks PnP support.
  assert.ok(r.stderr.includes(PNP_ISSUE), out(r));
  // Guards: any write — rows, links, package.json, an install — before the refusal.
  assert.deepEqual(tree(s.dir, [".git"]), before);
}

// ── B ──────────────────────────────────────────────────────────────────────

const rowsOf = (rows: readonly Row[], kind: InitHookKind): readonly Row[] =>
  rows.filter((r) => r.kind === kind);

/** A spec edit through the post-edit rows recompiles its file, offline, stdout clean. */
function compileOffline(s: Scratch, rows: readonly Row[]): string {
  const targetOf = (f: string): string => f.slice(0, -".spec.ts".length);
  const spec = readdirSync(s.dir).find(
    (f) => f.endsWith(".md.spec.ts") && !stamped(join(s.dir, targetOf(f))),
  );
  // Guards: the case passing vacuously — every spec init wrote is compiled already.
  assert.ok(spec !== undefined, "no adopted, uncompiled instruction file");
  const target = targetOf(spec);
  for (const row of rowsOf(rows, "post-edit")) {
    const stdin = editEvent(s, spec, "PostToolUse");
    const r = runRow(s, row.command, { stdin, env: OFFLINE });
    // Guards: a post-edit row that fails, or prints anything but a decision.
    assert.deepEqual([r.status, r.stdout], [0, ""], out(r));
  }
  // Guards: no row recompiled the spec (a compile that needs the network fails here).
  assert.ok(stamped(join(s.dir, target)), `no row compiled ${spec}`);
  return target;
}

/** The pre-edit rows deny the compiled file as JSON at exit 0, and allow another silently. */
function denyAndAllow(s: Scratch, rows: readonly Row[], compiled: string) {
  const pre = rowsOf(rows, "pre-edit");
  // Guards: the cases below passing over no pre-edit row at all.
  assert.notDeepEqual(pre, []);
  for (const row of pre) {
    const stdin = editEvent(s, compiled, "PreToolUse");
    const deny = runRow(s, row.command, { stdin });
    const output = parseHookOutput(deny.stdout);
    const verdict = decideHook(0, output, row.adapter.hookProtocol);
    // Guards: `|| true` erasing a gate — the deny must be data at exit 0.
    assert.deepEqual([deny.status, verdict.blockedBy], [0, ["deny-decision"]]);
    const other = editEvent(s, "package.json", "PreToolUse");
    const allow = runRow(s, row.command, { stdin: other });
    // Guards: an allow that prints, which the harness would read as a decision.
    assert.deepEqual([allow.status, allow.stdout, allow.stderr], [0, "", ""]);
  }
}

/** A skill in the adapter's skills home with an unmarked rule reference. */
function refsSkill(s: Scratch, adapter: Rowed): string {
  const home = skillsHome(adapter.layout);
  assert.ok(home !== null, `${adapter.name} has no skills home`);
  const body = "Enforce `eslint/no-console` here.\n";
  return writeSkill(s.dir, { home, name: "own-refs" }, body);
}

/** With refs at `error`, each adapter's post-edit row blocks an unmarked reference. */
function refsBlock(s: Scratch, rows: readonly Row[]): void {
  const rc = join(s.dir, ".testbudrc.json");
  const config = z.record(z.string(), z.unknown()).parse(readJson(rc));
  writeJson(rc, { ...config, rules: { [REFS_RULE]: "error" } });
  for (const row of rowsOf(rows, "post-edit")) {
    const stdin = editEvent(s, refsSkill(s, row.adapter), "PostToolUse");
    const r = runRow(s, row.command, { stdin });
    const output = parseHookOutput(r.stdout);
    const verdict = decideHook(0, output, row.adapter.hookProtocol);
    // Guards: a refs block lost to the row's fallback, or unreadable by this harness.
    assert.deepEqual([r.status, verdict.blocked], [0, true], out(r));
  }
}

/** Every row exits 0 without a working entry; session-start says how to install. */
function everyRowFailsOpen(s: Scratch, rows: readonly Row[], pm: string) {
  for (const row of rows) {
    const stdin = editEvent(s, "CLAUDE.md", "PreToolUse");
    const r = runRow(s, row.command, { stdin });
    // Guards: a missing or old install locking the user out of their session.
    assert.equal(r.status, 0, `${row.command}\n${out(r)}`);
    if (row.kind === "session-start")
      // Guards: the agent never learning why its hooks are silent.
      assert.ok(r.stdout.includes(`${pm} install`), out(r));
  }
}

function rowsAnswer(kind: RepoKind, ctx: TestContext): void {
  const s = initialised(kind, ctx);
  if (s === null) return;
  const rows = writtenRows(s.dir, kind.pm);
  const compiled = compileOffline(s, rows);
  denyAndAllow(s, rows, compiled);
  refsBlock(s, rows);
}

function rowsFailOpen(kind: RepoKind, ctx: TestContext): void {
  const s = initialised(kind, ctx);
  if (s === null) return;
  const rows = writtenRows(s.dir, kind.pm);
  for (const row of rows) {
    const r = runRow(s, row.command, { stdin: "this is not json" });
    // Guards: an entry failure (exit 1) surviving the row's fallback.
    assert.equal(r.status, 0, `${row.command}\n${out(r)}`);
  }
  renameSync(join(s.dir, "node_modules"), join(s.dir, "node_modules.off"));
  everyRowFailsOpen(s, rows, kind.pm);
}

/** A repo with the entryless release installed by npm (pinned exact), the entry checked absent. */
function entrylessRepo(label: string): Scratch {
  const s = scratch(label);
  writePackage(s.dir, {});
  const spec = `testbud@${ENTRYLESS_RELEASE}`;
  ok(run(s, ["npm", "install", "--save-exact", "--save-dev", spec]), spec);
  // Guards: the case passing vacuously — the old package there, without the entry.
  assert.ok(existsSync(join(s.dir, PACKAGE_DIR, "package.json")));
  assert.ok(!existsSync(join(s.dir, PACKAGE_DIR, HOOK_ENTRY_FILE)));
  return s;
}

// ── C ──────────────────────────────────────────────────────────────────────

function rerunRewritesNothing(ctx: TestContext): void {
  const s = initialised(KINDS[0] ?? assert.fail("no repo kind"), ctx);
  if (s === null) return;
  const before = tree(s.dir, NOT_COMMITTED);
  ok(init(s, [HARNESS_ARG]), "re-run");
  // Guards: a re-run that churns a committed file (a row doubled, a key reordered).
  assert.deepEqual(tree(s.dir, NOT_COMMITTED), before);
}

const legacyPlugin = ROWED.flatMap((a) => {
  const plugin = a.hookProtocol.legacyHookPlugin;
  return plugin === undefined ? [] : [plugin];
});

/** The plugin-era lines (legacy init hooks) still in an adapter's settings. */
const legacyLines = (dir: string, a: Rowed): readonly string[] => {
  const legacy: readonly string[] = a.hookProtocol.legacyInitHooks ?? [];
  return commandsOf(dir, a).filter((c) => legacy.includes(c));
};

/** Whether some adapter's settings still declare the plugin (renamed by `migrate`). */
const declaresPlugin = (dir: string): boolean =>
  ROWED.some((a) =>
    JSON.stringify(settingsOf(dir, a)).includes(`"${TESTBUD_PLUGIN_ID}"`),
  );

/** A repo set up by the plugin-era release, on a machine that has its plugin. */
function pluginEraRepo(): Scratch {
  const s = scratch("plugin-era");
  writePackage(s.dir, {});
  const old = `testbud@${PLUGIN_ERA_RELEASE}`;
  ok(run(s, ["npx", "--yes", old, "init", HARNESS_ARG]), old);
  // The old release wrote the old names; `migrate` is the documented way onto
  // the new ones, and what `init` below upgrades from.
  ok(run(s, [process.execPath, CLI, "migrate"]), "migrate");
  // The fake CLI installed nothing; write the registry a real install leaves.
  for (const p of legacyPlugin)
    writeJson(join(s.home, ...p.registry), { plugins: { [p.id]: [{}] } });
  const legacy = ROWED.flatMap((a) => legacyLines(s.dir, a));
  // Guards: the upgrade passing vacuously — the old wiring must be there first.
  assert.ok(declaresPlugin(s.dir) && legacy.length > 0, "nothing to upgrade");
  return s;
}

/** The user's own hooks: one of theirs, and two look-alikes of a testbud row. */
function userCommands(a: Rowed): readonly string[] {
  const [row] = expectedRows("npm").filter((r) => r.adapter === a);
  assert.ok(row, a.name);
  const bare = row.command.slice(0, row.command.lastIndexOf(" || "));
  return ["echo user-hook", `${row.command} --verbose`, bare];
}

/** The user's own skill, beside the linked ones; returns its path. */
function ownSkill(s: Scratch): string {
  const home = ROWED.map((a) => skillsHome(a.layout)).find((h) => h !== null);
  assert.ok(home, "no adapter has a skills home");
  return join(s.dir, writeSkill(s.dir, { home, name: "my-own" }, "Mine.\n"));
}

/** C-upgrade's assertions on each adapter's settings after this build's init. */
function assertUpgradedSettings(s: Scratch): void {
  // Guards: the plugin's hooks running beside the rows, twice per event.
  assert.ok(!declaresPlugin(s.dir), "the plugin declaration is still there");
  for (const a of ROWED) {
    // Guards: a legacy npx line kept, running the same check a second time.
    assert.deepEqual(legacyLines(s.dir, a), [], a.name);
    for (const c of userCommands(a))
      // Guards: a user's hook — a look-alike of a row included — dropped or doubled.
      assert.equal(copies(s.dir, a, c), 1, `${a.name}: ${c}`);
  }
  writtenRows(s.dir, "npm");
}

function upgradeFromPluginEra(): void {
  const s = pluginEraRepo();
  ROWED.forEach((a) => {
    appendUserHooks(s.dir, a, userCommands(a));
  });
  const skill = ownSkill(s);
  const skillText = readFileSync(skill, "utf-8");
  const pinned = { testbud: `file:${tgz}` };
  writeJson(join(s.dir, "package.json"), {
    ...readPackage(s),
    devDependencies: pinned,
  });
  const r = init(s, []);
  ok(r, "upgrade");
  assertUpgradedSettings(s);
  // Guards: the user's own skill replaced or removed by the skill links.
  assert.equal(readFileSync(skill, "utf-8"), skillText);
  // Guards: the pin rewritten by init (#750).
  assert.deepEqual(readPackage(s).devDependencies, pinned);
  // Guards: a machine left running the old plugin's hooks, with no word on removing it.
  for (const p of legacyPlugin)
    assert.ok(r.stdout.includes(p.uninstall), out(r));
  const after = tree(s.dir, NOT_COMMITTED);
  ok(init(s, []), "re-run after the upgrade");
  // Guards: the upgraded repo churning on the next run.
  assert.deepEqual(tree(s.dir, NOT_COMMITTED), after);
}

/** An older pinned testbud: init keeps the pin and writes no rows; every row would exit 0. */
function pinnedOlderKept(): void {
  const s = entrylessRepo("pinned-older");
  const before = readFileSync(join(s.dir, "package.json"), "utf-8");
  const r = init(s, [HARNESS_ARG]);
  ok(r, "init");
  // Guards: init rewriting a version the user pinned (#750).
  assert.equal(readFileSync(join(s.dir, "package.json"), "utf-8"), before);
  assertNoRows(s.dir);
  // Guards: the missing rows going unexplained — the line names the entry it lacks.
  assert.ok(r.stdout.includes(`${PACKAGE_DIR}/${HOOK_ENTRY_FILE}`), out(r));
  everyRowFailsOpen(s, expectedRows("npm"), "npm");
}

/** One test; every case installs a real package, hence the long timeout. */
const long = (name: string, fn: (ctx: TestContext) => void): void => {
  test(name, fn, LONG);
};

function registerA(): void {
  for (const kind of KINDS) {
    long(
      `A ${kind.name}: declared → installed, rows, links, HOME untouched`,
      (ctx) => {
        declaredInstalls(kind, ctx);
      },
    );
    long(
      `A ${kind.name}: not declared → the manager's own add command`,
      (ctx) => {
        undeclaredAdds(kind, ctx);
      },
    );
  }
  long("A no package.json: created private, then rows", noPackageJson);
  long("A-PnP: Yarn Plug'n'Play refused before any write", pnpRefused);
}

function registerBC(): void {
  for (const kind of KINDS.filter((k) => k.rowsRun)) {
    long(
      `B ${kind.name}: deny at exit 0, allow silent, compile, refs`,
      (ctx) => {
        rowsAnswer(kind, ctx);
      },
    );
    long(`B ${kind.name}: no node_modules, bad stdin → exit 0`, (ctx) => {
      rowsFailOpen(kind, ctx);
    });
  }
  long(
    `B+C testbud@${ENTRYLESS_RELEASE} pinned: kept, no rows, rows exit 0`,
    pinnedOlderKept,
  );
  long("C npm: a re-run rewrites nothing", rerunRewritesNothing);
  long(`C npm: upgrade from ${PLUGIN_ERA_RELEASE}`, upgradeFromPluginEra);
}

describe.skipIf(!online)(
  "testbud init through the repo's package manager",
  () => {
    beforeAll(() => {
      // realpath: on macOS /var is a symlink to /private/var; the rows' paths must match.
      work = realpathSync(mkdtempSync(join(tmpdir(), "testbud-init-install-")));
      tgz = packTarball(ROOT, work);
    }, 120000);

    afterAll(() => {
      if (work) rmSync(work, { recursive: true, force: true });
    });

    registerA();
    registerBC();
  },
);
