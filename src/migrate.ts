/**
 * `testbud migrate`: moves a repository set up by vigiles (testbud's former
 * name) onto the testbud names, and the one-line nudge every other command
 * prints when it finds such a repository. The pure rewrites are in
 * `core/migrate.ts`; the steps are in `migrate-files.ts`,
 * `migrate-settings.ts` and `migrate-report.ts`.
 *
 * What it changes, in order: `.vigilesrc.json` → `.testbudrc.json` (and its
 * presets), `.vigiles/` → `.testbud/` (re-stamping each compiled hook whose
 * stamp still verified), every module specifier and marker in the repository
 * walk, the skill links, hook lines and plugin declaration of each harness,
 * the scripts and workflow steps that run vigiles or use its Action, and the
 * dependency (swapped by the repository's package manager). What it leaves to
 * the user, with one `!` line each: whatever of those it could not change
 * safely, and any hook line that still says vigiles but is not one testbud
 * wrote.
 *
 * Idempotent: a second run finds nothing to change and writes nothing.
 */
import { dirname, join, relative } from "node:path";
import { z } from "zod";

import type { HarnessAdapter } from "./core/adapter.js";
import { DEFAULT_INSTRUCTION_TARGETS } from "./core/dialect.js";
import type { IgnoreTest } from "./core/file-view.js";
import { findLegacyIntegrityHeader } from "./core/integrity-header.js";
import {
  LEGACY_CONFIG_FILE,
  LEGACY_NAME,
  LEGACY_STATE_DIR,
} from "./core/legacy-names.js";
import {
  changed,
  currentExtends,
  jsonOf,
  todo,
  when,
  writeIfChanged,
  type MigrateContext,
  type MigrateDisk,
  type MigrateLine,
} from "./core/migrate.js";
import {
  migrateRepositoryFiles,
  migrateStateDir,
  STATE_DIR,
} from "./migrate-files.js";
import { migrateHarnesses, reinstallHookCheck } from "./migrate-settings.js";
import {
  migratePackage,
  migrateWorkflows,
  type PackageCommands,
  type SwapPackage,
} from "./migrate-report.js";

const CONFIG_FILE = ".testbudrc.json";

/** What the root hands in. */
export interface MigrateInput {
  /** The directory to migrate (absolute). */
  readonly root: string;
  readonly disk: MigrateDisk;
  /** Every registered harness: each one's settings file is migrated. */
  readonly adapters: readonly HarnessAdapter[];
  /** The repository walk's ignore globs, read AFTER the config file moved. */
  readonly globIgnore: () => IgnoreTest;
  readonly packageCommands: () => Promise<PackageCommands>;
  /** Swap the old package for testbud with the repository's package manager (an effect). */
  readonly swapPackage: SwapPackage;
  /** Each line, as its step finishes. */
  readonly out: (line: MigrateLine) => void;
}

/** How a run ended. */
export type MigrateOutcome =
  /** Nothing was moved: both names exist, and merging two trees is not ours to decide. */
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "done"; readonly changed: number; readonly todo: number };

/** The two names that move, old → new. */
const MOVES = [
  [LEGACY_CONFIG_FILE, CONFIG_FILE],
  [LEGACY_STATE_DIR, STATE_DIR],
] as const;

/** Why the run must not start, or null: an old name whose new name is taken. */
function clashOf(ctx: MigrateContext): string | null {
  const clash = MOVES.find(
    ([from, to]) =>
      ctx.disk.exists(join(ctx.root, from)) &&
      ctx.disk.exists(join(ctx.root, to)),
  );
  return clash === undefined
    ? null
    : `both ${clash[0]} and ${clash[1]} exist. Keep one (merge them by hand if both hold something), then run migrate again.`;
}

/** Move `.vigilesrc.json` and `.vigiles/`; the caller checked for a clash. */
function moveNames(ctx: MigrateContext): readonly MigrateLine[] {
  return MOVES.filter(([from]) => ctx.disk.exists(join(ctx.root, from))).map(
    ([from, to]) => {
      ctx.disk.rename(join(ctx.root, from), join(ctx.root, to));
      return changed(`moved ${from} → ${to}`);
    },
  );
}

const configShape = z.looseObject({ extends: z.unknown() });

/** The moved config's `extends`: `vigiles:<preset>` → `testbud:<preset>`. */
function migrateConfig(ctx: MigrateContext): readonly MigrateLine[] {
  const path = join(ctx.root, CONFIG_FILE);
  if (!ctx.disk.exists(path)) return [];
  const text = ctx.disk.read(path);
  const config = configShape.safeParse(jsonOf(text));
  if (!config.success)
    return [
      todo(
        `${CONFIG_FILE} is not a JSON object; its presets were not renamed.`,
      ),
    ];
  const next = currentExtends(config.data.extends);
  const out = `${JSON.stringify({ ...config.data, extends: next }, null, 2)}\n`;
  const renamed =
    JSON.stringify(next) !== JSON.stringify(config.data.extends) &&
    writeIfChanged(ctx, { path, next: out, previous: text });
  return when(
    renamed,
    changed(`${CONFIG_FILE}: presets renamed (${JSON.stringify(next)})`),
  );
}

/** One step: what it reports, given what the steps before it reported. */
type Step = (
  before: readonly MigrateLine[],
) => readonly MigrateLine[] | Promise<readonly MigrateLine[]>;

/** The steps, in order. */
const stepsOf = (input: MigrateInput, ctx: MigrateContext): readonly Step[] => [
  () => moveNames(ctx),
  () => migrateConfig(ctx),
  () => migrateStateDir(ctx),
  () => migrateRepositoryFiles(ctx, input.globIgnore()),
  () => migrateHarnesses(ctx, input.adapters),
  (before) => reinstallHookCheck(ctx, input.adapters, before),
  () =>
    migratePackage(ctx, {
      swap: input.swapPackage,
      commands: input.packageCommands,
    }),
  () => migrateWorkflows(ctx),
];

/** Run the steps in order, handing each one's lines to `out` as it finishes. */
const runSteps = (
  steps: readonly Step[],
  out: MigrateInput["out"],
): Promise<readonly MigrateLine[]> =>
  steps.reduce<Promise<readonly MigrateLine[]>>(async (done, step) => {
    const before = await done;
    const lines = await step(before);
    lines.forEach(out);
    return [...before, ...lines];
  }, Promise.resolve([]));

/** Move the repository at `input.root` onto the testbud names. */
export async function migrate(input: MigrateInput): Promise<MigrateOutcome> {
  const ctx: MigrateContext = { root: input.root, disk: input.disk };
  const refused = clashOf(ctx);
  if (refused !== null) return { kind: "refused", reason: refused };
  const lines = await runSteps(stepsOf(input, ctx), input.out);
  const count = (kind: MigrateLine["kind"]): number =>
    lines.filter((l) => l.kind === kind).length;
  return { kind: "done", changed: count("changed"), todo: count("todo") };
}

/** The disk the nudge reads. */
type ReadDisk = Pick<MigrateDisk, "exists" | "read">;

/** The root instruction file stamped by vigiles, or undefined. */
const legacyStamped = (root: string, disk: ReadDisk): string | undefined =>
  DEFAULT_INSTRUCTION_TARGETS.find((name) => {
    const path = join(root, name);
    return (
      disk.exists(path) && findLegacyIntegrityHeader(disk.read(path)) !== null
    );
  });

/**
 * What marks a repository as still on the vigiles names, or null. Cheap: two
 * existence checks and the root instruction files' text, read only when they
 * exist.
 */
export function legacyRepoMark(root: string, disk: ReadDisk): string | null {
  if (disk.exists(join(root, LEGACY_CONFIG_FILE))) return LEGACY_CONFIG_FILE;
  if (disk.exists(join(root, LEGACY_STATE_DIR))) return `${LEGACY_STATE_DIR}/`;
  const stamped = legacyStamped(root, disk);
  return stamped === undefined
    ? null
    : `${stamped} (a ${LEGACY_NAME}:sha256 stamp)`;
}

/** The one line a command prints over a vigiles-era repository. */
export function legacyRepoNudge(
  at: Readonly<{ root: string; cwd: string }>,
  disk: ReadDisk,
): string | null {
  const mark = legacyRepoMark(at.root, disk);
  if (mark === null) return null;
  const where = relative(at.cwd, at.root);
  return `testbud: ${where === "" ? "this repo" : where} still uses ${LEGACY_NAME} names (${mark}). Run \`npx testbud migrate\` to move it to testbud.`;
}

/** Whether a directory holds the old config or state directory. */
const holdsLegacyNames = (dir: string, disk: ReadDisk): boolean =>
  MOVES.some(([from]) => disk.exists(join(dir, from)));

/** {@link legacyRootFrom} from `dir` up; `start` when nothing is found. */
function legacyRootAt(dir: string, start: string, disk: ReadDisk): string {
  if (holdsLegacyNames(dir, disk)) return dir;
  const parent = dirname(dir);
  return disk.exists(join(dir, ".git")) || parent === dir
    ? start
    : legacyRootAt(parent, start, disk);
}

/**
 * The directory `migrate` works on: the nearest one, from `start` up to the
 * repository's top (the first with `.git`), that holds `.vigilesrc.json` or
 * `.vigiles/`; `start` itself when none does.
 */
export const legacyRootFrom = (start: string, disk: ReadDisk): string =>
  legacyRootAt(start, start, disk);
