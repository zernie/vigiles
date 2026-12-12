/**
 * The package and CI half of `testbud migrate`: the `package.json` scripts and
 * workflow steps that run the old package are rewritten in place (targeted
 * edits, kept only when the file reads back as expected), and the dependency is
 * swapped by the repository's own package manager, which updates the lockfile
 * too. What it cannot do safely is left as one `!` line with the exact fix.
 */
import { isDeepEqual } from "remeda";
import { extname, join } from "node:path";
import { z } from "zod";

import {
  currentCommand,
  migrateWorkflow,
  type WorkflowEdit,
  runsLegacy,
  workflowRunsLegacy,
  workflowUsesLegacyAction,
} from "./core/legacy-commands.js";
import { LEGACY_REPO, LEGACY_NAME } from "./core/legacy-names.js";
import {
  changed,
  jsonOf,
  todo,
  when,
  type MigrateContext,
  type MigrateLine,
} from "./core/migrate.js";

/** How the package manager's swap of the old package for testbud ended. */
export type SwapOutcome =
  | { readonly kind: "done"; readonly manager: string }
  | { readonly kind: "failed"; readonly why: string };

/** Swap the old package for testbud in the same dependency kind (`dev`: devDependencies). */
export type SwapPackage = (dev: boolean) => Promise<SwapOutcome>;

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

/** The dependency kind the package manager can swap the old package in, or null. */
function swappableKind(pkg: Readonly<PackageManifest>): "dev" | "prod" | null {
  if (Object.hasOwn(pkg.devDependencies ?? {}, LEGACY_NAME)) return "dev";
  return Object.hasOwn(pkg.dependencies ?? {}, LEGACY_NAME) ? "prod" : null;
}

const dependsOnLegacy = (pkg: Readonly<PackageManifest>): boolean =>
  DEPENDENCY_FIELDS.some((field) =>
    Object.hasOwn(pkg[field] ?? {}, LEGACY_NAME),
  );

const escaped = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `package.json` text with one script's value replaced where it is written
 * (`"name": "value"`), or null when that spelling is not found exactly once.
 */
function withScript(
  text: string,
  script: Readonly<{ name: string; from: string; to: string }>,
): string | null {
  const at = new RegExp(
    `(${escaped(JSON.stringify(script.name))}\\s*:\\s*)${escaped(JSON.stringify(script.from))}`,
    "g",
  );
  const found = [...text.matchAll(at)];
  return found.length === 1
    ? text.replace(at, `$1${JSON.stringify(script.to).replaceAll("$", "$$$$")}`)
    : null;
}

/** The scripts that run the old package, each with its rewrite. */
const legacyScripts = (pkg: Readonly<PackageManifest>) =>
  Object.entries(pkg.scripts ?? {})
    .filter(([, script]) => runsLegacy(script))
    .map(([name, from]) => ({ name, from, to: currentCommand(from) }))
    .filter((s) => s.to !== s.from);

/**
 * Rewrite the scripts that run the old package, keeping every other byte of
 * `package.json`; the edit is written only when the file parses back to the
 * old one with just those scripts changed.
 */
function migrateScripts(
  ctx: MigrateContext,
  path: string,
  pkg: Readonly<PackageManifest>,
): readonly MigrateLine[] {
  const scripts = legacyScripts(pkg);
  if (scripts.length === 0) return [];
  const text = ctx.disk.read(path);
  const next = scripts.reduce<string | null>(
    (t, s) => (t === null ? null : withScript(t, s)),
    text,
  );
  if (next === null || !readsAsExpected(text, next, scripts)) {
    const names = scripts.map((s) => JSON.stringify(s.name)).join(", ");
    return [
      todo(
        `package.json scripts ${names} run ${LEGACY_NAME} but could not be rewritten safely: change them to testbud.`,
      ),
    ];
  }
  ctx.disk.write(path, next);
  return scripts.map((s) =>
    changed(`package.json script "${s.name}": ${s.to}`),
  );
}

/** Whether `next` parses to `text` with exactly these scripts rewritten. */
function readsAsExpected(
  text: string,
  next: string,
  scripts: readonly Readonly<{ name: string; to: string }>[],
): boolean {
  const raw = jsonOf(text);
  if (typeof raw !== "object" || raw === null) return false;
  const old = packageManifest.parse(raw).scripts;
  const renamed = Object.fromEntries(scripts.map((s) => [s.name, s.to]));
  return isDeepEqual(jsonOf(next), {
    ...raw,
    scripts: { ...old, ...renamed },
  });
}

/** Swap the dependency through the package manager, or say the command when it cannot. */
async function migrateDependency(
  pkg: Readonly<PackageManifest>,
  swap: SwapPackage,
  commands: () => Promise<PackageCommands>,
): Promise<readonly MigrateLine[]> {
  if (!dependsOnLegacy(pkg)) return [];
  const kind = swappableKind(pkg);
  if (kind === null)
    return [await swapLine(commands, "it is an optional or peer dependency")];
  const outcome = await swap(kind === "dev");
  return outcome.kind === "done"
    ? [
        changed(
          `package.json: ${LEGACY_NAME} swapped for testbud by ${outcome.manager}`,
        ),
      ]
    : [await swapLine(commands, outcome.why)];
}

/**
 * The scripts that run the old package, rewritten, then the dependency swapped
 * (after the scripts, so the package manager writes the file last).
 */
export async function migratePackage(
  ctx: MigrateContext,
  io: Readonly<{
    swap: SwapPackage;
    commands: () => Promise<PackageCommands>;
  }>,
): Promise<readonly MigrateLine[]> {
  const path = join(ctx.root, "package.json");
  const pkg = packageManifest.safeParse(
    ctx.disk.exists(path) ? jsonOf(ctx.disk.read(path)) : undefined,
  );
  if (!pkg.success) return [];
  const scripts = migrateScripts(ctx, path, pkg.data);
  const remaining = Object.entries(pkg.data.scripts ?? {})
    .filter(([, script]) => runsLegacy(currentCommand(script)))
    .map(([name]) =>
      todo(
        `package.json script "${name}" runs a pinned ${LEGACY_NAME} version: change it to testbud.`,
      ),
    );
  const dependency = await migrateDependency(pkg.data, io.swap, io.commands);
  return [...scripts, ...remaining, ...dependency];
}

async function swapLine(
  commands: () => Promise<PackageCommands>,
  why: string,
): Promise<MigrateLine> {
  const { remove, add } = await commands();
  return todo(
    `package.json still depends on ${LEGACY_NAME} (${why}). Swap it with your package manager, which updates the lockfile too: ${remove} && ${add}`,
  );
}

const WORKFLOW_EXTENSIONS = new Set([".yml", ".yaml"]);

/** What one workflow file reports once its edit, if any, is written. */
function workflowLines(where: string, text: string): readonly MigrateLine[] {
  return [
    ...when(
      workflowRunsLegacy(text),
      todo(`${where} runs ${LEGACY_NAME} in a step: change it to testbud.`),
    ),
    ...when(
      workflowUsesLegacyAction(text),
      todo(
        `${where} uses the \`${LEGACY_REPO}\` Action: change it to \`zernie/testbud\`, keeping the ref; GitHub does not redirect an Action to a renamed repository.`,
      ),
    ),
  ];
}

/** One workflow file: rewritten in place when that is safe, reported otherwise. */
function migrateWorkflowFile(
  ctx: MigrateContext,
  dir: string,
  name: string,
): readonly MigrateLine[] {
  const path = join(dir, name);
  const text = ctx.disk.read(path);
  const edit = migrateWorkflow(text);
  if (edit.kind === "rewritten") ctx.disk.write(path, edit.text);
  return workflowEditLines(`.github/workflows/${name}`, text, edit);
}

/** What one workflow file reports, given what {@link migrateWorkflow} made of it. */
function workflowEditLines(
  where: string,
  text: string,
  edit: Readonly<WorkflowEdit>,
): readonly MigrateLine[] {
  switch (edit.kind) {
    case "not-yaml":
      return when(
        text.includes(LEGACY_NAME),
        todo(`${where} does not parse as YAML, so it was not migrated.`),
      );
    case "unchanged":
      return workflowLines(where, text);
    case "unverified":
      return [
        todo(`${where} was left as it is: no safe edit.`),
        ...workflowLines(where, text),
      ];
    case "rewritten":
      return [
        changed(`${where}: ${LEGACY_NAME} → testbud`),
        ...workflowLines(where, edit.text),
      ];
  }
}

/** Each workflow's steps that use the old Action or run the old package, rewritten. */
export function migrateWorkflows(ctx: MigrateContext): readonly MigrateLine[] {
  const dir = join(ctx.root, ".github", "workflows");
  if (!ctx.disk.exists(dir)) return [];
  return ctx.disk
    .list(dir)
    .filter((name) => WORKFLOW_EXTENSIONS.has(extname(name)))
    .flatMap((name) => migrateWorkflowFile(ctx, dir, name));
}
