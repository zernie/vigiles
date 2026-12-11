/**
 * The harness half of `testbud migrate`: in each registered harness, the skill
 * links an old `init` committed and the hook lines and plugin declaration in
 * its settings file. A hook line is recognised by identity: the line the old
 * release wrote for a hook is the line testbud plans for it, spelled the old
 * way (`core/migrate.ts`), so no line is parsed.
 */
import { join } from "node:path";

import type { HarnessAdapter } from "./core/adapter.js";
import { HOOK_CHECK_REF } from "./core/hook-command.js";
import { skillsHome, type PluginLayout } from "./core/layout.js";
import {
  LEGACY_MARKETPLACE_NAME,
  LEGACY_NAME,
  LEGACY_PLUGIN_ID,
  LEGACY_REPO,
} from "./core/legacy-names.js";
import {
  changed,
  CURRENT_NAME,
  todo,
  when,
  type MigrateContext,
  type MigrateLine,
} from "./core/migrate.js";
import {
  legacyHookLines,
  renameHookLines,
  type HookLineRename,
} from "./core/legacy-hook-lines.js";
import { renderSettings } from "./core/settings-codec.js";
import { diskHookScan } from "./hook-inventory.js";
import { installHookCheck } from "./hook-check-install.js";
import {
  TESTBUD_MARKETPLACE_ENTRY,
  TESTBUD_MARKETPLACE_NAME,
  TESTBUD_PLUGIN_ID,
} from "./plugin-declaration.js";
import { SHIPPED_SKILLS } from "./setup-plan.js";

/**
 * A shipped skill's link, re-pointed from the old package: the link an old
 * `init` committed ends `node_modules/vigiles/skills/<name>`, so only a link of
 * a shipped skill's name whose target ends exactly so is changed.
 */
function relinkSkill(
  ctx: MigrateContext,
  home: string,
  name: string,
): readonly MigrateLine[] {
  const rel = `${home}/${name}`;
  const target = ctx.disk.linkTarget(join(ctx.root, rel));
  const tail = `node_modules/${LEGACY_NAME}/skills/${name}`;
  if (target === null || !(target === tail || target.endsWith(`/${tail}`)))
    return [];
  const next = `${target.slice(0, -tail.length)}node_modules/${CURRENT_NAME}/skills/${name}`;
  ctx.disk.relink(join(ctx.root, rel), next);
  return [changed(`${rel} → ${next}`)];
}

function migrateSkillLinks(
  ctx: MigrateContext,
  layout: PluginLayout,
): readonly MigrateLine[] {
  const home = skillsHome(layout);
  return home === null
    ? []
    : SHIPPED_SKILLS.flatMap((name) => relinkSkill(ctx, home, name));
}

/** A plain object, or undefined. */
function recordAt(
  value: unknown,
): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

/** One key of the object at `settings[parent]` renamed, when the new name is free. */
function renameKey(
  settings: Readonly<Record<string, unknown>>,
  key: Readonly<{ parent: string; from: string; to: string }>,
): Readonly<Record<string, unknown>> {
  const child = recordAt(settings[key.parent]);
  if (child === undefined || !(key.from in child) || key.to in child)
    return settings;
  const moved = Object.fromEntries(
    Object.entries(child).map(([k, v]) => [k === key.from ? key.to : k, v]),
  );
  return { ...settings, [key.parent]: moved };
}

/** The marketplace entry an old `init` wrote, naming the old repository. */
const LEGACY_MARKETPLACE_ENTRY = {
  source: { source: "github", repo: LEGACY_REPO },
} as const;

/**
 * The marketplace entry re-pointed at the renamed repository, only when it is
 * exactly the one an old `init` wrote: an entry pointed at a fork is the user's.
 */
function repointedMarketplace(
  settings: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const child = recordAt(settings["extraKnownMarketplaces"]);
  const entry = child?.[TESTBUD_MARKETPLACE_NAME];
  if (JSON.stringify(entry) !== JSON.stringify(LEGACY_MARKETPLACE_ENTRY))
    return settings;
  return {
    ...settings,
    extraKnownMarketplaces: {
      ...child,
      [TESTBUD_MARKETPLACE_NAME]: TESTBUD_MARKETPLACE_ENTRY,
    },
  };
}

/** The plugin declaration an old `init` wrote, under the testbud plugin id. */
const renamedDeclaration = (
  settings: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> =>
  repointedMarketplace(
    renameKey(
      renameKey(settings, {
        parent: "enabledPlugins",
        from: LEGACY_PLUGIN_ID,
        to: TESTBUD_PLUGIN_ID,
      }),
      {
        parent: "extraKnownMarketplaces",
        from: LEGACY_MARKETPLACE_NAME,
        to: TESTBUD_MARKETPLACE_NAME,
      },
    ),
  );

/** What renaming one settings file reports. */
function settingsLines(
  rel: string,
  r: Readonly<{ hooks: HookLineRename; declared: boolean }>,
): readonly MigrateLine[] {
  const count = r.hooks.renamed.length;
  return [
    ...when(count > 0, {
      ...changed(`${rel}: ${String(count)} hook line(s) renamed`),
      rewired: true,
    }),
    ...when(
      r.declared,
      changed(
        `${rel}: plugin ${LEGACY_PLUGIN_ID} → ${TESTBUD_PLUGIN_ID} (reinstall the plugin)`,
      ),
    ),
    ...r.hooks.unrecognised.map((line) =>
      todo(
        `${rel}: a hook line names ${LEGACY_NAME} but is not one this version writes; left as it is: ${line}`,
      ),
    ),
  ];
}

/** Every line testbud plans for this harness, as the hook scan builds it. */
const plannedLines = (
  ctx: MigrateContext,
  layout: PluginLayout,
): readonly string[] =>
  diskHookScan(ctx.root, layout, {
    disk: ctx.disk,
    dependencies: "present",
  }).plan.lines.map((l) => l.command);

/** One harness's settings file: its vigiles-era hook lines and plugin declaration. */
function migrateSettings(
  ctx: MigrateContext,
  layout: PluginLayout,
): readonly MigrateLine[] {
  const path = join(ctx.root, layout.settingsPath);
  if (!ctx.disk.exists(path)) return [];
  const text = ctx.disk.read(path);
  const value = layout.settings.parse(text);
  const legacy = legacyHookLines(plannedLines(ctx, layout));
  const hooks = renameHookLines(value.hooks, legacy);
  const withHooks =
    hooks.renamed.length === 0 ? value : { ...value, hooks: hooks.value };
  const next = renamedDeclaration(withHooks);
  // Rendered only when something moved: an untouched file is never reformatted.
  if (next !== value)
    ctx.disk.write(path, renderSettings(layout.settings, next, text));
  return settingsLines(layout.settingsPath, {
    hooks,
    declared: next !== withHooks,
  });
}

/** Every registered harness: its skill links, then its settings file. */
export function migrateHarnesses(
  ctx: MigrateContext,
  adapters: readonly HarnessAdapter[],
): readonly MigrateLine[] {
  return adapters.flatMap((a) => [
    ...migrateSkillLinks(ctx, a.layout),
    ...migrateSettings(ctx, a.layout),
  ]);
}

/**
 * The session check regenerated from the renamed lines, when a hook line was
 * renamed and the repository has one. It prints its own line.
 */
export function reinstallHookCheck(
  ctx: MigrateContext,
  adapters: readonly HarnessAdapter[],
  before: readonly MigrateLine[],
): readonly MigrateLine[] {
  const rewired = before.some((line) => line.rewired === true);
  if (rewired && ctx.disk.exists(join(ctx.root, HOOK_CHECK_REF)))
    installHookCheck(adapters, ctx.root);
  return [];
}
