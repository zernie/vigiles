/**
 * How the CI workflow `vigiles init` writes installs the repo's dependencies
 * (#753): the repo's own package manager, with a frozen lockfile where that
 * manager has one, so CI installs what the lockfile pins instead of what `npm`
 * would resolve ignoring `pnpm-lock.yaml` / `yarn.lock`.
 *
 * Pure: the manager is read by the host (`src/host/package-manager.io.ts`,
 * through nypm: the `packageManager` field wins over a lockfile, which wins
 * over nothing) and arrives here as `ManagerFacts`.
 */
import { yarnMajor, type ManagerFacts } from "./package-install.js";

/** The managers the workflow knows how to install with; every other name is npm. */
export type CiInstall =
  | { readonly kind: "npm" }
  | { readonly kind: "pnpm" }
  | { readonly kind: "yarn-classic" }
  | { readonly kind: "yarn-berry" }
  | { readonly kind: "bun" };

/** The workflow's install for these facts; npm for a manager it does not know. */
export function ciInstall(facts: ManagerFacts): CiInstall {
  switch (facts.name) {
    case "pnpm":
      return { kind: "pnpm" };
    case "bun":
      return { kind: "bun" };
    case "yarn":
      return (yarnMajor(facts) ?? 1) > 1
        ? { kind: "yarn-berry" }
        : { kind: "yarn-classic" };
    default:
      return { kind: "npm" };
  }
}

/** Corepack ships with Node only up to 24, so install it before enabling it. */
const COREPACK = "npm install -g corepack && corepack enable";

/** The `run:` commands of the steps that come after Node is set up, in order. */
function stepsOf(ci: CiInstall): readonly string[] {
  switch (ci.kind) {
    // Byte-identical to what init wrote before #753: the npm repo is unchanged.
    case "npm":
      return ["- run: npm install"];
    case "pnpm":
      return [`- run: ${COREPACK}`, "- run: pnpm install --frozen-lockfile"];
    case "yarn-classic":
      return ["- run: yarn install --frozen-lockfile"];
    case "yarn-berry":
      return [`- run: ${COREPACK}`, "- run: yarn install --immutable"];
    case "bun":
      return [
        "- uses: oven-sh/setup-bun@v2",
        "- run: bun install --frozen-lockfile",
      ];
  }
}

/** The workflow steps that install dependencies, one per line, indented by `indent`. */
export function ciInstallYaml(ci: CiInstall, indent: string): string {
  return stepsOf(ci)
    .map((line) => `${indent}${line}`)
    .join("\n");
}
