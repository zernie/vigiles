/**
 * How the CI workflow `testbud init` writes installs the repo's dependencies
 * (#753): the repo's own package manager, with a frozen lockfile, so CI
 * installs what `pnpm-lock.yaml` / `yarn.lock` / `bun.lock` pins instead of
 * what `npm` would resolve ignoring them.
 *
 * The install COMMAND is nypm's (`installDependenciesCommand`), passed in by
 * the caller, so the frozen-lockfile flag of each manager has one owner. What
 * nypm does not cover is the CI SETUP before it: pnpm and Yarn need corepack,
 * bun needs its own action. Yarn 1 gets nypm's `--immutable`, which Yarn 1
 * ignores: the install still works, it is just not frozen.
 *
 * Pure: the manager is read by the host (`src/host/package-manager.io.ts`,
 * through nypm: the `packageManager` field wins over a lockfile, which wins
 * over nothing) and arrives here as `ManagerFacts`.
 */
import type { ManagerFacts } from "./package-install.js";

/** The managers that get a frozen install; every other name is npm. */
export type FrozenManager = "pnpm" | "yarn" | "bun";

/** What the workflow runs to install, by the setup it needs first. */
export type CiInstall =
  | { readonly kind: "npm" }
  | { readonly kind: "corepack"; readonly command: string }
  | { readonly kind: "bun"; readonly command: string };

/**
 * The workflow's install for these facts. `frozenCommand` is nypm's install
 * command with a frozen lockfile. npm keeps the plain `npm install` that init
 * wrote before #753: `npm ci` fails on a repo without `package-lock.json`, and
 * npm is also the fallback for a manager the workflow does not set up.
 */
export function ciInstall(
  facts: ManagerFacts,
  frozenCommand: (name: FrozenManager) => string,
): CiInstall {
  switch (facts.name) {
    case "pnpm":
    case "yarn":
      return { kind: "corepack", command: frozenCommand(facts.name) };
    case "bun":
      return { kind: "bun", command: frozenCommand("bun") };
    default:
      return { kind: "npm" };
  }
}

/** Corepack ships with Node only up to 24, so install it before enabling it. */
const COREPACK = "npm install -g corepack && corepack enable";

/** The steps that come after Node is set up, in order. */
function stepsOf(ci: CiInstall): readonly string[] {
  switch (ci.kind) {
    // Byte-identical to what init wrote before #753: the npm repo is unchanged.
    case "npm":
      return ["- run: npm install"];
    case "corepack":
      return [`- run: ${COREPACK}`, `- run: ${ci.command}`];
    case "bun":
      return ["- uses: oven-sh/setup-bun@v2", `- run: ${ci.command}`];
  }
}

/** The workflow steps that install dependencies, one per line, indented by `indent`. */
export function ciInstallYaml(ci: CiInstall, indent: string): string {
  return stepsOf(ci)
    .map((line) => `${indent}${line}`)
    .join("\n");
}
