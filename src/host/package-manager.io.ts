/**
 * The repo's own package manager, driven through nypm (#751): which one this
 * directory uses, the facts core's `package-install.ts` decides from, the
 * command a step runs and the step itself.
 *
 * nypm is imported here and only here, lazily: `init` loads it, the hook entry
 * never does. Corepack is off, so nothing is downloaded into the user's home for
 * a manager they did not install; parent directories are not searched, so a
 * repo inside another project uses its own manager.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PackageManager } from "nypm";
import {
  yarnMajor,
  type InstallStep,
  type ManagerFacts,
} from "../core/package-install.js";

/** A step that runs something. */
export type RunnableStep = Exclude<InstallStep, { kind: "none" }>;

/** The manager this directory uses; npm when nothing names one. */
export async function detectManager(dir: string): Promise<PackageManager> {
  const nypm = await import("nypm");
  const found = await nypm.detectPackageManager(dir, {
    includeParentDirs: false,
    // argv[1] is this CLI, often under an npx cache: not the repo's choice.
    ignoreArgv: true,
  });
  if (found !== undefined) return found;
  const npm = nypm.packageManagers.find((p) => p.name === "npm");
  if (npm === undefined) throw new Error("nypm lists no npm");
  return npm;
}

/** What core decides from, read from `dir`. */
export function managerFacts(
  pm: Readonly<PackageManager>,
  dir: string,
  workspacesField: boolean,
): ManagerFacts {
  const yarnrc = join(dir, ".yarnrc.yml");
  return {
    name: pm.name,
    ...(pm.majorVersion === undefined ? {} : { majorVersion: pm.majorVersion }),
    yarnrcYml: existsSync(yarnrc) ? readFileSync(yarnrc, "utf-8") : null,
    pnpmWorkspace: existsSync(join(dir, "pnpm-workspace.yaml")),
    workspacesField,
  };
}

/** The command a step runs, as the user would type it. */
export async function stepCommand(
  step: Readonly<RunnableStep>,
  facts: ManagerFacts,
): Promise<string> {
  const nypm = await import("nypm");
  const name = nypm.packageManagers.find((p) => p.name === facts.name)?.name;
  if (name === undefined) throw new Error(`nypm knows no ${facts.name}`);
  return step.kind === "add"
    ? nypm.addDependencyCommand(name, `testbud@${step.spec}`, {
        dev: true,
        workspace: step.workspace,
        yarnBerry: (yarnMajor(facts) ?? 1) > 1,
      })
    : nypm.installDependenciesCommand(name);
}

/** The lockfile an install would create here, or null when one exists. */
export function lockfileToCreate(
  pm: Readonly<PackageManager>,
  dir: string,
): string | null {
  const names = [pm.lockFile ?? []].flat();
  if (names.some((n) => existsSync(join(dir, n)))) return null;
  return names[0] ?? null;
}

/** Each lockfile this manager writes, with its text here (null: absent). */
export function lockfileSnapshot(
  pm: Readonly<PackageManager>,
  dir: string,
): ReadonlyMap<string, string | null> {
  const read = (n: string): string | null =>
    existsSync(join(dir, n)) ? readFileSync(join(dir, n), "utf-8") : null;
  return new Map([pm.lockFile ?? []].flat().map((n) => [n, read(n)]));
}

/** The lockfiles created or changed since `before` was taken. */
export function changedLockfiles(
  pm: Readonly<PackageManager>,
  dir: string,
  before: ReadonlyMap<string, string | null>,
): readonly string[] {
  const after = lockfileSnapshot(pm, dir);
  return [...after].flatMap(([name, text]) =>
    text !== null && text !== before.get(name) ? [name] : [],
  );
}

/** The install's outcome: done, or the reason it failed. */
export type InstallOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "failed"; readonly why: string };

/** The argv a step runs, composed by nypm without running it. */
async function stepArgv(
  step: Readonly<RunnableStep>,
  pm: Readonly<PackageManager>,
  dir: string,
): Promise<readonly [string, string[]]> {
  const nypm = await import("nypm");
  const options = { cwd: dir, packageManager: pm, corepack: false, dry: true };
  const { exec } = await (step.kind === "add"
    ? nypm.addDependency(`testbud@${step.spec}`, {
        ...options,
        dev: true,
        workspace: step.workspace,
      })
    : nypm.installDependencies(options));
  // nypm returns no `exec` only for an add of zero packages.
  return exec === undefined
    ? [pm.command, ["install"]]
    : [exec.command, exec.args];
}

/**
 * Run one step through the package manager, its output on the terminal.
 *
 * nypm composes the command and tinyexec runs it with `nodePath: false`, so the
 * manager is the one the user's own PATH finds (#943). nypm's own run puts
 * `<cwd>/node_modules/.bin` and node's directory first, where a global Yarn 1
 * beside node would run a Yarn 4 repo's install.
 */
export async function runStep(
  step: Readonly<RunnableStep>,
  pm: Readonly<PackageManager>,
  dir: string,
): Promise<InstallOutcome> {
  return runArgv(await stepArgv(step, pm, dir), dir);
}

/** Run one composed command in `dir`, its output on the terminal (see {@link runStep}). */
async function runArgv(
  [command, args]: readonly [string, readonly string[]],
  dir: string,
): Promise<InstallOutcome> {
  const { x } = await import("tinyexec");
  const stdin = process.stdin.isTTY ? "inherit" : "ignore";
  try {
    await x(command, [...args], {
      nodePath: false,
      throwOnError: true,
      nodeOptions: { cwd: dir, stdio: [stdin, "inherit", "inherit"] },
    });
    return { kind: "done" };
  } catch (e) {
    const cause = e instanceof Error ? e.message : String(e);
    const why = `\`${[command, ...args].join(" ")}\` failed: ${cause}`;
    return { kind: "failed", why };
  }
}

/**
 * `testbud migrate`'s package swap: add `testbud@<spec>` in the same dependency
 * kind, then remove `vigiles`, through the repo's own manager (composed by nypm,
 * run as {@link runStep} runs). Adding first means a failed run leaves the old
 * package in place, never neither.
 */
export async function swapLegacyPackage(
  pm: Readonly<PackageManager>,
  dir: string,
  want: Readonly<{ spec: string; dev: boolean; legacyName: string }>,
): Promise<InstallOutcome> {
  const nypm = await import("nypm");
  const options = { cwd: dir, packageManager: pm, corepack: false, dry: true };
  const argv = (r: Readonly<Awaited<ReturnType<typeof nypm.addDependency>>>) =>
    r.exec === undefined ? null : ([r.exec.command, r.exec.args] as const);
  const add = argv(
    await nypm.addDependency(`testbud@${want.spec}`, {
      ...options,
      dev: want.dev,
    }),
  );
  const remove = argv(await nypm.removeDependency(want.legacyName, options));
  if (add === null || remove === null)
    return { kind: "failed", why: `nypm composed no command for ${pm.name}` };
  const added = await runArgv(add, dir);
  return added.kind === "done" ? runArgv(remove, dir) : added;
}
