/**
 * The machine side of the install e2e files (`src/package-install-scripts.e2e.test.ts`,
 * `src/init-install.e2e.test.ts`): whether the registry answers, whether a package manager
 * launches, the packed tarball, a scratch repo with its own HOME and logging fakes on PATH, and
 * the one skip policy. Test support only: no entry exports it.
 *
 * 🔴 A MANAGER THAT DOES NOT LAUNCH IS A DECLARED SKIP, NEVER A PASS. The test is skipped BY
 * NAME with the reason; under `VIGILES_INSTALL_E2E_STRICT=1` it FAILS instead, because there a
 * missing manager is a broken environment (the same cure `research-paper-pipeline`'s install-e2e
 * uses). The switch is set by the one CI job that installs the managers (`e2e` in ci.yml), NOT
 * keyed on `CI=true`: every job has `CI=true`, and a local run without pnpm must still skip loudly.
 */
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/** Where the managers are provisioned, a manager that does not launch fails. */
export const STRICT = process.env.VIGILES_INSTALL_E2E_STRICT === "1";

/** Corepack must never stop to ask before fetching a pinned yarn. */
export const MANAGER_ENV: Readonly<NodeJS.ProcessEnv> = {
  ...process.env,
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
};

/** Can we reach the npm registry? `npm ping` asks the configured registry itself. */
export function registryReachable(): boolean {
  const r = spawnSync("npm", ["ping"], { stdio: "ignore", timeout: 60000 });
  return r.status === 0;
}

/** A command that must exit 0 for a manager to count as present. */
export type Probe = readonly [string, readonly string[]];

/** Whether `probe` exits 0, run from the temp directory (no project around it). */
export function launches(probe: Probe): boolean {
  const [cmd, args] = probe;
  const r = spawnSync(cmd, args, {
    cwd: tmpdir(),
    env: MANAGER_ENV,
    stdio: "ignore",
    timeout: 120000,
  });
  return r.status === 0;
}

/**
 * Pack the repository at `root` into `<work>/pack` and return the tarball. `npm pack` ships
 * `dist/` as it is on disk, so a missing build is refused: the tarball would be a hollow package
 * and every assertion about it would be about nothing.
 */
export function packTarball(root: string, work: string): string {
  if (!existsSync(join(root, "dist", "cli.js")))
    throw new Error(
      "dist/ is missing — run `npm run build` (npm run test:e2e does)",
    );
  const packDir = join(work, "pack");
  mkdirSync(packDir);
  execFileSync("npm", ["pack", "--pack-destination", packDir], {
    cwd: root,
    stdio: "ignore",
  });
  const [file] = readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
  if (!file) throw new Error("npm pack produced no tarball");
  return join(packDir, file);
}

/** The part of vitest's test context the skip needs. */
interface Skippable {
  readonly skip: (note?: string) => void;
}

/**
 * Skip the running test BY NAME, saying what was not measured — or, in strict mode, fail it:
 * measuring the others alone must not look like a pass.
 */
export function notMeasured(ctx: Skippable, say: string): void {
  const line = `NOT MEASURED: ${say}`;
  if (STRICT)
    throw new Error(`${line} (strict mode: VIGILES_INSTALL_E2E_STRICT=1)`);
  ctx.skip(line);
}

/** One case: a git repo, its own HOME, a bin dir in front of PATH, the fakes' logs. */
export interface Scratch {
  readonly dir: string;
  readonly home: string;
  readonly bin: string;
  readonly logs: string;
  /** The managers' caches: shared across cases, and outside every HOME. */
  readonly cache: string;
}

/** An executable shell script at `<bin>/<name>`. */
function script(s: Scratch, name: string, body: string): void {
  const path = join(s.bin, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** A `name` on the scratch PATH that only appends its argv to `<logs>/<name>.log`. */
export function fakeBin(s: Scratch, name: string): void {
  const log = join(s.logs, `${name}.log`);
  script(s, name, `printf '%s\\n' "$*" >> '${log}'`);
}

/** A `name` on the scratch PATH that runs `target` with `args` before its own. */
export function shimBin(
  s: Scratch,
  name: string,
  target: readonly string[],
): void {
  const quoted = target.map((t) => `'${t}'`).join(" ");
  script(s, name, `exec ${quoted} "$@"`);
}

/** What a logging fake was called with, one line per call. */
export function calls(s: Scratch, name: string): readonly string[] {
  const log = join(s.logs, `${name}.log`);
  return existsSync(log)
    ? readFileSync(log, "utf-8").split("\n").filter(Boolean)
    : [];
}

/** The environment every command of a case runs with: HOME its own, caches outside it. */
export function caseEnv(s: Scratch): Readonly<NodeJS.ProcessEnv> {
  const cache = (name: string): string => join(s.cache, name);
  return {
    ...MANAGER_ENV,
    HOME: s.home,
    PATH: `${s.bin}${delimiter}${process.env.PATH ?? ""}`,
    npm_config_cache: cache("npm"),
    npm_config_update_notifier: "false",
    npm_config_store_dir: cache("pnpm-store"),
    XDG_CACHE_HOME: cache("xdg-cache"),
    XDG_DATA_HOME: cache("xdg-data"),
    XDG_STATE_HOME: cache("xdg-state"),
    XDG_CONFIG_HOME: cache("xdg-config"),
    YARN_CACHE_FOLDER: cache("yarn"),
    YARN_GLOBAL_FOLDER: cache("berry"),
    YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
    YARN_ENABLE_TELEMETRY: "0",
    YARN_DISABLE_SELF_UPDATE_CHECK: "true",
    COREPACK_HOME: cache("corepack"),
  };
}

/** How one command of a case runs: where, with what on stdin, with which extra variables. */
export interface RunOptions {
  readonly cwd?: string;
  readonly input?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/** Run `argv` in the case's repo with the case's environment. */
export function run(
  s: Scratch,
  argv: readonly string[],
  opts: RunOptions = {},
): Readonly<SpawnSyncReturns<string>> {
  const [cmd = "", ...args] = argv;
  return spawnSync(cmd, args, {
    cwd: opts.cwd ?? s.dir,
    input: opts.input ?? "",
    env: { ...caseEnv(s), ...opts.env },
    encoding: "utf-8",
    timeout: 280000,
  });
}

/** A command's trimmed stdout when it exits 0 (run outside any project), else null. */
export function versionOf(s: Scratch, argv: readonly string[]): string | null {
  const r = run(s, argv, { cwd: tmpdir() });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Where `cmd` is on the real PATH, or null. */
export function onPath(cmd: string): string | null {
  const r = spawnSync("sh", ["-c", `command -v ${cmd}`], { encoding: "utf-8" });
  const found = r.stdout.trim();
  return r.status === 0 && found !== "" ? found : null;
}

/**
 * A fresh case under `work`: a git repo, a HOME seeded with one file of the user's own, and the
 * logging fakes named by `fakes` in front of PATH.
 */
export function scratch(
  work: string,
  label: string,
  fakes: readonly string[],
): Scratch {
  const base = mkdtempSync(join(work, `${label.replace(/\W+/g, "-")}-`));
  const s: Scratch = {
    dir: join(base, "repo"),
    home: join(base, "home"),
    bin: join(base, "bin"),
    logs: join(base, "logs"),
    cache: join(work, "cache"),
  };
  [s.dir, s.home, s.bin, s.logs, s.cache].forEach((d) => {
    mkdirSync(d, { recursive: true });
  });
  writeFileSync(join(s.home, ".profile"), "export EDITOR=vi\n");
  fakes.forEach((name) => {
    fakeBin(s, name);
  });
  run(s, ["git", "init", "-q", "."]);
  return s;
}

/** One entry of {@link tree}: a file's bytes, a link's target, or a directory. */
function entryOf(path: string): string {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return `link ${readlinkSync(path)}`;
  return st.isDirectory() ? "dir" : readFileSync(path, "utf-8");
}

/** Every entry under `dir`, by `/`-separated relative path, skipping the paths in `skip`. */
export function tree(
  dir: string,
  skip: readonly string[] = [],
): ReadonlyMap<string, string> {
  const walk = (rel: string): readonly (readonly [string, string])[] =>
    readdirSync(join(dir, rel))
      .map((name) => (rel === "" ? name : `${rel}/${name}`))
      .filter((path) => !skip.includes(path))
      .flatMap((path) => {
        const entry = entryOf(join(dir, path));
        return [[path, entry] as const, ...(entry === "dir" ? walk(path) : [])];
      });
  return new Map(walk(""));
}
