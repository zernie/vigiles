/**
 * How `testbud init` gets the testbud package itself into the repo (#751),
 * decided from facts the host reads (`src/host/package-manager.io.ts`): which
 * step the package manager runs, whether an add needs "the workspace root",
 * whether the manager can hold the hooks at all (Yarn Plug'n'Play cannot), and
 * the files `init` creates where there is no package.json.
 *
 * Pure: no file is read here, and the package manager is a name.
 */
import { load as loadYaml } from "js-yaml";

/** The issue a Yarn Plug'n'Play repo is pointed at. */
export const PNP_ISSUE = "https://github.com/zernie/vigiles/issues/934";

/** What the package step does about testbud. */
export type InstallStep =
  /** Not declared: the package manager adds it, writing the lockfile too. */
  | { readonly kind: "add"; readonly spec: string; readonly workspace: boolean }
  /** Declared but not installed: install what is declared. */
  | { readonly kind: "install" }
  /** Declared and installed: nothing, and the declared version is kept (#750). */
  | { readonly kind: "none" };

/** The step for a package, from whether testbud is declared and installed. */
export function installStep(
  facts: Readonly<{
    declared: boolean;
    installed: boolean;
    spec: string;
    workspaceRoot: boolean;
  }>,
): InstallStep {
  if (!facts.declared)
    return { kind: "add", spec: facts.spec, workspace: facts.workspaceRoot };
  return facts.installed ? { kind: "none" } : { kind: "install" };
}

/** What the host read about a directory's package manager. */
export interface ManagerFacts {
  /** nypm's name for it: `npm`, `pnpm`, `yarn`, `bun`, `deno`. */
  readonly name: string;
  /** Its major version when the `packageManager` field or a binary says it. */
  readonly majorVersion?: string;
  /** `.yarnrc.yml`'s text, or null when there is none. */
  readonly yarnrcYml: string | null;
  /** `pnpm-workspace.yaml` exists. */
  readonly pnpmWorkspace: boolean;
  /** package.json has a `workspaces` field. */
  readonly workspacesField: boolean;
}

/** The Yarn major, or undefined for another manager. */
export function yarnMajor(facts: ManagerFacts): number | undefined {
  if (facts.name !== "yarn") return undefined;
  const declared = Number(facts.majorVersion);
  if (Number.isFinite(declared) && declared > 0) return declared;
  // Only Yarn 2+ reads `.yarnrc.yml` (Yarn 1's file is `.yarnrc`).
  return facts.yarnrcYml === null ? 1 : 2;
}

/** `.yarnrc.yml`'s `nodeLinker`, or undefined when absent or unreadable. */
function nodeLinker(yarnrcYml: string | null): unknown {
  if (yarnrcYml === null) return undefined;
  try {
    const parsed: unknown = loadYaml(yarnrcYml);
    return typeof parsed === "object" && parsed !== null
      ? Object.entries(parsed).find(([k]) => k === "nodeLinker")?.[1]
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why `init` refuses this repo, or null. Yarn 2+ links Plug'n'Play unless
 * `.yarnrc.yml` says `nodeLinker: node-modules`; there is no `node_modules` for
 * a hook row to run the entry from, so every row would fail open, forever.
 * Decided from the config before any install, since `.pnp.cjs` only appears
 * after one.
 */
export function pnpRefusal(facts: ManagerFacts): string | null {
  const major = yarnMajor(facts);
  if (major === undefined || major < 2) return null;
  if (nodeLinker(facts.yarnrcYml) === "node-modules") return null;
  return [
    "✗ This repo uses Yarn Plug'n'Play, which testbud's hooks do not support yet: they run from node_modules.",
    `  Set \`nodeLinker: node-modules\` in .yarnrc.yml, run \`yarn install\`, then run \`npx testbud init\` again (${PNP_ISSUE}).`,
  ].join("\n");
}

/**
 * Whether adding a dependency here must say "the workspace root" for the
 * manager to accept it. pnpm (`--workspace-root`) and Yarn 1 (`-W`) refuse an
 * add at a workspace root without it. Never npm: its `--workspaces` adds the
 * dependency to EVERY member instead.
 */
export function atWorkspaceRoot(facts: ManagerFacts): boolean {
  if (facts.name === "pnpm") return facts.pnpmWorkspace;
  return yarnMajor(facts) === 1 && facts.workspacesField;
}

/**
 * The package.json `init` creates where there is none: private, so it is never
 * published by accident, and declaring only testbud.
 */
export function privatePackageJson(spec: string): string {
  const pkg = { private: true, devDependencies: { testbud: spec } };
  return JSON.stringify(pkg, null, 2) + "\n";
}

/** The patterns a `.gitignore` line can ignore the root `node_modules` with. */
const NODE_MODULES_LINES = new Set([
  "node_modules",
  "node_modules/",
  "/node_modules",
  "/node_modules/",
]);

/**
 * `.gitignore` with `node_modules/` appended, or null when a line already
 * ignores it. Appends to the text as it is: nothing is reordered or dropped.
 */
export function gitignoreWithNodeModules(text: string | null): string | null {
  const current = text ?? "";
  // One pattern per line (gitignore(5)); `trim` also drops a CRLF ending.
  const lines = current.split("\n").map((l) => l.trim());
  if (lines.some((l) => NODE_MODULES_LINES.has(l))) return null;
  const sep = current === "" || current.endsWith("\n") ? "" : "\n";
  return `${current}${sep}node_modules/\n`;
}
