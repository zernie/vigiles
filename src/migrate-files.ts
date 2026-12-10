/**
 * The file half of `testbud migrate`: what sits in the moved `.testbud/`
 * (compiled hooks and their stamps, input manifests, generated types and
 * schema) and every markdown or script file of the repository walk. Each
 * function returns the lines it reports; the pure rewrites are in
 * `core/migrate.ts`.
 */
import { join } from "node:path";
import { z } from "zod";

import type { IgnoreTest } from "./core/file-view.js";
import { HOOKS_DIR } from "./core/hook-paths.js";
import { checkHookStamp } from "./core/hook-stamp.js";
import { stampHook } from "./core/hook-program.js";
import { LEGACY_NAME, LEGACY_STATE_DIR } from "./core/legacy-names.js";
import {
  changed,
  hasLegacyFrontmatterKey,
  jsonOf,
  migrateMarkdown,
  todo,
  when,
  withCurrentModuleSpecifiers,
  writeIfChanged,
  type MarkdownMigration,
  type MigrateContext,
  type MigrateLine,
} from "./core/migrate.js";
import { PROVIDERS_DIR } from "./hook-install.js";
import { hookSidecar } from "./hook-sidecar.js";
import { classifySource } from "./source-kinds.js";

/** The state directory testbud reads. */
export const STATE_DIR = ".testbud";

/** A path recorded under the old state directory, moved to the new one. */
function movedRef(file: string): string {
  return file.startsWith(`${LEGACY_STATE_DIR}/`)
    ? `${STATE_DIR}${file.slice(LEGACY_STATE_DIR.length)}`
    : file;
}

/** A file's text, or undefined when it is absent. */
const readMaybe = (ctx: MigrateContext, path: string): string | undefined =>
  ctx.disk.exists(path) ? ctx.disk.read(path) : undefined;

/** A sidecar with its `file` moved and, when given, a new stamp. */
function restampSidecar(
  ctx: MigrateContext,
  s: Readonly<{ path: string; text?: string; stamp?: string; rel: string }>,
): readonly MigrateLine[] {
  const decoded =
    s.text === undefined ? undefined : hookSidecar.safeDecode(s.text);
  if (s.text === undefined || decoded?.success !== true) return [];
  const { file } = decoded.data;
  const next = hookSidecar.encode({
    ...decoded.data,
    ...(file === undefined ? {} : { file: movedRef(file) }),
    ...(s.stamp === undefined ? {} : { stamp: s.stamp }),
  });
  const wrote = writeIfChanged(ctx, { path: s.path, next, previous: s.text });
  return when(wrote, changed(`${s.rel}.json: re-stamped`));
}

/** One hook or provider source: its imports renamed, its stamp re-minted if the old one held. */
function migrateSource(
  ctx: MigrateContext,
  dir: string,
  name: string,
): readonly MigrateLine[] {
  const rel = `${dir}/${name}`;
  const path = join(ctx.root, rel);
  const text = readMaybe(ctx, path);
  if (text === undefined) return [];
  const sidecar = readMaybe(ctx, `${path}.json`);
  const check = checkHookStamp(sidecar, text, stampHook);
  const next = withCurrentModuleSpecifiers(name, text);
  const stamp = check.kind === "matches" ? stampHook(next) : undefined;
  return [
    ...when(
      writeIfChanged(ctx, { path, next, previous: text }),
      changed(`${rel}: imports renamed`),
    ),
    ...restampSidecar(ctx, { path: `${path}.json`, text: sidecar, stamp, rel }),
    ...when(check.kind === "stale", editedHook(rel)),
  ];
}

/** A compiled hook edited by hand since its last compile: its stamp is kept. */
const editedHook = (rel: string): MigrateLine =>
  todo(
    `${rel} was edited after its last compile; its stamp was kept. Run \`npx testbud compile ${rel}\` once you have reviewed it.`,
  );

/** Per-spec input manifests: their paths recorded under the old state directory. */
const inputsManifest = z.looseObject({
  files: z.record(z.string(), z.string()).optional(),
});

function migrateInputsManifest(
  ctx: MigrateContext,
  rel: string,
): readonly MigrateLine[] {
  const path = join(ctx.root, rel);
  const text = ctx.disk.read(path);
  const manifest = inputsManifest.safeParse(jsonOf(text));
  if (!manifest.success || manifest.data.files === undefined) return [];
  const files = Object.fromEntries(
    Object.entries(manifest.data.files).map(([k, v]) => [movedRef(k), v]),
  );
  const next = `${JSON.stringify({ ...manifest.data, files }, null, 2)}\n`;
  const wrote = writeIfChanged(ctx, { path, next, previous: text });
  return when(wrote, changed(`${rel}: paths moved`));
}

/** A generated frontmatter schema: only its top-level property names are read. */
const frontmatterSchema = z.looseObject({
  properties: z.record(z.string(), z.unknown()).optional(),
});

function reportSchema(
  ctx: MigrateContext,
  rel: string,
): readonly MigrateLine[] {
  const schema = frontmatterSchema.safeParse(
    jsonOf(ctx.disk.read(join(ctx.root, rel))),
  );
  const keyed =
    schema.success && Object.hasOwn(schema.data.properties ?? {}, LEGACY_NAME);
  return when(
    keyed,
    todo(
      `${rel} describes a \`${LEGACY_NAME}:\` frontmatter key; regenerate it: npx testbud generate schema`,
    ),
  );
}

/** A script: its module specifiers renamed. */
function migrateCodeFile(
  ctx: MigrateContext,
  rel: string,
): readonly MigrateLine[] {
  const path = join(ctx.root, rel);
  const text = ctx.disk.read(path);
  const next = withCurrentModuleSpecifiers(rel, text);
  const wrote = writeIfChanged(ctx, { path, next, previous: text });
  return when(wrote, changed(`${rel}: imports renamed`));
}

/** What one markdown migration reports. */
function markdownLines(
  rel: string,
  result: MarkdownMigration,
): readonly MigrateLine[] {
  switch (result.kind) {
    case "unchanged":
      return [];
    case "markers":
      return [changed(`${rel}: markers renamed`)];
    case "restamped":
      return [changed(`${rel}: markers renamed, re-stamped`)];
    case "edited-since-compile":
      return [
        todo(
          `${rel} was edited after its last compile; its stamp was kept. Recompile its spec (\`npx testbud compile\`) or eject it (\`npx testbud eject ${rel}\`).`,
        ),
      ];
  }
}

function migrateMarkdownFile(
  ctx: MigrateContext,
  rel: string,
): readonly MigrateLine[] {
  const path = join(ctx.root, rel);
  const text = ctx.disk.read(path);
  const result = migrateMarkdown(text);
  if (result.kind !== "unchanged") ctx.disk.write(path, result.text);
  return [
    ...when(
      hasLegacyFrontmatterKey(text),
      todo(
        `${rel} declares rules under a \`${LEGACY_NAME}:\` frontmatter key; rename the key to \`testbud:\`.`,
      ),
    ),
    ...markdownLines(rel, result),
  ];
}

/** What each kind of file in the state directory needs, by its path. */
const STATE_FILES: readonly Readonly<{
  matches: (rel: string) => boolean;
  migrate: (ctx: MigrateContext, rel: string) => readonly MigrateLine[];
}>[] = [
  {
    matches: (rel) => rel.endsWith(".inputs.json"),
    migrate: migrateInputsManifest,
  },
  { matches: (rel) => rel.endsWith(".d.ts"), migrate: migrateCodeFile },
  {
    matches: (rel) => rel === `${STATE_DIR}/schema.json`,
    migrate: reportSchema,
  },
];

/** The source directories, each with the one kind of source it holds. */
const SOURCE_DIRS = [
  { dir: HOOKS_DIR, kind: "hook" },
  { dir: PROVIDERS_DIR, kind: "provider" },
] as const;

/** Everything in `.testbud/` the repository walk does not reach. */
export function migrateStateDir(ctx: MigrateContext): readonly MigrateLine[] {
  const state = join(ctx.root, STATE_DIR);
  const sourceLines = SOURCE_DIRS.flatMap(({ dir, kind }) =>
    ctx.disk.exists(join(ctx.root, dir))
      ? ctx.disk
          .list(join(ctx.root, dir))
          .filter((name) => classifySource(name).kind === kind)
          .flatMap((name) => migrateSource(ctx, dir, name))
      : [],
  );
  const stateLines = ctx.disk.exists(state)
    ? ctx.disk
        .list(state)
        .map((name) => `${STATE_DIR}/${name}`)
        .flatMap(
          (rel) =>
            STATE_FILES.find((f) => f.matches(rel))?.migrate(ctx, rel) ?? [],
        )
    : [];
  return [...sourceLines, ...stateLines];
}

/** The files of the repository walk that can name the old package or carry a marker. */
const WALKED = "**/*.{md,ts,mts,cts,tsx,js,mjs,cjs,jsx}";

/** Every markdown and script file of the repository walk, `exclude` applied. */
export function migrateRepositoryFiles(
  ctx: MigrateContext,
  globIgnore: IgnoreTest,
): readonly MigrateLine[] {
  return ctx.disk
    .files(ctx.root, WALKED, globIgnore)
    .flatMap((rel) =>
      rel.endsWith(".md")
        ? migrateMarkdownFile(ctx, rel)
        : migrateCodeFile(ctx, rel),
    );
}
