/**
 * What `testbud migrate` leaves to the user, one `!` line each: the old
 * package in `package.json` (its package manager owns the file together with
 * the lockfile, so the exact command is printed instead of an edit), and the
 * scripts and workflow steps that still run the old package.
 */
import { extname, join } from "node:path";
import { z } from "zod";

import {
  runsLegacy,
  workflowRunsLegacy,
  workflowUsesLegacyAction,
} from "./core/legacy-commands.js";
import { LEGACY_ACTION_REPO, LEGACY_NAME } from "./core/legacy-names.js";
import {
  jsonOf,
  todo,
  when,
  type MigrateContext,
  type MigrateLine,
} from "./core/migrate.js";

/** The commands that swap the package, as this repository's manager spells them. */
export interface PackageCommands {
  readonly remove: string;
  readonly add: string;
}

const dependencyMap = z.record(z.string(), z.string()).optional();

/** `package.json`: only the fields read here. */
const packageManifest = z.looseObject({
  scripts: dependencyMap,
  dependencies: dependencyMap,
  devDependencies: dependencyMap,
  optionalDependencies: dependencyMap,
  peerDependencies: dependencyMap,
});

type PackageManifest = z.infer<typeof packageManifest>;

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const dependsOnLegacy = (pkg: Readonly<PackageManifest>): boolean =>
  DEPENDENCY_FIELDS.some((field) =>
    Object.hasOwn(pkg[field] ?? {}, LEGACY_NAME),
  );

/** The dependency on the old package and each script that runs it. */
export async function reportPackage(
  ctx: MigrateContext,
  commands: () => Promise<PackageCommands>,
): Promise<readonly MigrateLine[]> {
  const path = join(ctx.root, "package.json");
  const pkg = packageManifest.safeParse(
    ctx.disk.exists(path) ? jsonOf(ctx.disk.read(path)) : undefined,
  );
  if (!pkg.success) return [];
  const swap = dependsOnLegacy(pkg.data) ? [await swapLine(commands)] : [];
  const scripts = Object.entries(pkg.data.scripts ?? {})
    .filter(([, script]) => runsLegacy(script))
    .map(([name]) =>
      todo(
        `package.json script "${name}" runs ${LEGACY_NAME}: change it to testbud.`,
      ),
    );
  return [...swap, ...scripts];
}

async function swapLine(
  commands: () => Promise<PackageCommands>,
): Promise<MigrateLine> {
  const { remove, add } = await commands();
  return todo(
    `package.json still depends on ${LEGACY_NAME}. Swap it with your package manager, which updates the lockfile too: ${remove} && ${add}`,
  );
}

const WORKFLOW_EXTENSIONS = new Set([".yml", ".yaml"]);

/** Workflows whose steps still run the old package. */
export function reportWorkflows(ctx: MigrateContext): readonly MigrateLine[] {
  const dir = join(ctx.root, ".github", "workflows");
  if (!ctx.disk.exists(dir)) return [];
  return ctx.disk
    .list(dir)
    .filter((name) => WORKFLOW_EXTENSIONS.has(extname(name)))
    .flatMap((name) => {
      const text = ctx.disk.read(join(dir, name));
      return [
        ...when(
          workflowRunsLegacy(text),
          todo(
            `.github/workflows/${name} runs ${LEGACY_NAME} in a step: change it to testbud.`,
          ),
        ),
        ...when(
          workflowUsesLegacyAction(text),
          todo(
            `.github/workflows/${name} uses the \`${LEGACY_ACTION_REPO}\` Action: change it to \`zernie/testbud\`, keeping the ref; GitHub does not redirect an Action to a renamed repository.`,
          ),
        ),
      ];
    });
}
