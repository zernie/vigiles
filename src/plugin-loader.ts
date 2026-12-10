/**
 * vigiles — harness-agnostic plugin/repo harness loader (composition root).
 *
 * Lives at the app/composition root, NOT in any harness adapter, so every
 * adapter (Claude Code, Codex, OpenCode, …) loads its plugin through the SAME
 * loader by injecting its own `PluginLayout` — no adapter imports a sibling
 * adapter. The unit that matters is not a single hook but the *assembled
 * machine*: the hooks, settings, instruction file, skills, subagents, and
 * commands a plugin/repo actually ships, working together. `loadPlugin` reads
 * that real harness so a `runHarnessTest` / `runEval` runs against what ships —
 * not a hand-retyped subset that can drift. Hooks, instruction file and skills
 * are exercisable at the deterministic tier; subagents/commands/MCP are
 * materialized but only run under a real model, so `LoadedPlugin.warnings` flags
 * them (no silent empty machine).
 *
 *   runHarnessTest({ plugin: "./", model: scriptModel([...]) });
 *
 * Resolution order for hooks: inline `hooks` in the layout's manifest, a `hooks`
 * string path in the manifest, the layout's `hooks` convention path (e.g.
 * obra/superpowers' `hooks/hooks.json`), then a plain repo's settings file.
 * The layout's plugin-root token in any hook command is expanded to the plugin's
 * absolute path, so the real hook scripts run from where they live (no copying
 * needed). The plugin's instruction file and skills/ are materialized into the
 * sandbox so the assembled context is present too.
 *
 * `layout` is REQUIRED here — there is no harness default at the composition
 * root. Each adapter supplies its own (the Claude Code wrapper at
 * `src/adapters/claude-code/plugin-loader.ts` defaults it to `claudeCodeLayout`
 * to preserve `loadPlugin(dir)` ergonomics and the public `vigiles/*` exports).
 */
import {
  chosenHooks,
  hookBlocks,
  type HookBlock,
  type PluginHooks,
} from "./core/hook-normalize.js";
import * as Result from "effect/Result";

import { join, relative, basename } from "./posix-path.js";
import {
  hookDiskOf,
  type FileView,
  type HookReads,
  type ListFailure,
  type ReadFailure,
  type ViewOf,
} from "./core/file-view.js";

import { assertNever } from "./core/hash.js";
import type { SettingsCodec } from "./core/settings-codec.js";
import {
  materializePrefix,
  surfaceDirs,
  type PluginLayout,
} from "./core/layout.js";
import { excludedBy, type Excluded } from "./exclude.js";
import {
  manifestOverlays,
  type ManifestOverlay,
  type ManifestPathProblem,
  type OverlayReaders,
} from "./manifest-surfaces.js";
import type { ExcludeSet } from "./exclude.js";
import {
  skillTreeEntryOfIn,
  walkableRootIn,
  type LinkHop,
} from "./core/view-walk.js";
import {
  assertDistinctScopeKeys,
  multiScopeWarning,
  normalizeSurfaceRoots,
  scopeKey,
  surfaceSource,
  type SurfaceScope,
} from "./core/surface-scopes.js";

/**
 * What one materialization pass produced: per-surface file counts, and the
 * discovery scopes it actually read from. They travel together because the
 * warnings need both — how much was read, and from how many levels.
 */
interface MaterializedSurfaces {
  readonly counts: Record<string, number>;
  /**
   * The same tally EXCLUDING declared roots — what the HARNESS itself reads.
   *
   * Two tallies because two warnings ask different questions of the number.
   * `counts` feeds the eval-tier notices ("N subagent file(s)"), which are about
   * everything materialized and must therefore include a declared root's files.
   * `multiScopeWarning` is about how much sits at the harness's OWN two levels,
   * so folding a declared root into its total would report files it is not
   * talking about.
   */
  readonly harnessCounts: Record<string, number>;
  readonly scopes: readonly SurfaceScope[];
  /** The keys only the project scope reads; see {@link LoadedPlugin.projectOnly}. */
  readonly projectOnly: readonly string[];
  /** What the walks found and could not read — every tree read, materialized or not. */
  readonly notLoaded: readonly NotLoaded[];
}

/**
 * A plugin read from disk into the pieces a deterministic run needs: settings
 * with hooks resolved, the files to materialize and warnings for surfaces that
 * cannot be exercised without a real model. Pass it to a harness test to load
 * the whole plugin as it ships.
 *
 * @public
 */
export interface LoadedPlugin {
  /** A `.claude/settings.json`-shaped object with hooks resolved. */
  readonly settings: { hooks?: unknown };
  /** Files to materialize in the sandbox (CLAUDE.md, skills, agents, commands). */
  readonly files: Record<string, string>;
  /**
   * Surfaces that are present in the plugin but cannot be exercised at the
   * deterministic tier (subagents and slash commands need a real model; MCP
   * servers aren't wired by the loader). Empty when the plugin is fully
   * covered. Surfaced so "load the whole plugin" never silently tests nothing —
   * read it in a test, or just to know what the deterministic run won't reach.
   */
  readonly warnings: readonly string[];
  /**
   * Map from a materialized `files` key to the ABSOLUTE on-disk path it was read
   * from. A surface can be materialized under a canonical key (`.claude/skills/
   * foo/SKILL.md`) while living on disk at a different root (the repo-root
   * `skills/` OR the project-level `.claude/skills/`), so a consumer that needs
   * the real dir (e.g. resolving a skill's bundled resources) must reverse-map
   * through this instead of guessing from the key. Present for every surface file.
   */
  readonly sources: Record<string, string>;
  /**
   * The project settings' `hooks` block when a plugin manifest or `hooks.json`
   * supplied {@link settings} instead — `undefined` otherwise (including when
   * the settings ARE what `settings` holds, so nothing is counted twice).
   *
   * 🔴 A REPO CAN BE BOTH, AND BOTH ARE LIVE. A plugin's manifest hooks run for
   * whoever INSTALLS it; its `.claude/settings.json` hooks run for whoever works
   * IN it. The loader picks one source for `settings` (the sandbox runs the
   * plugin), so the other was never looked at: the vigiles repository's own
   * compiled nudges pointed at a runtime that did not exist for three weeks and
   * `hook-script-exists` never read the file they were wired in (measured
   * 2026-10-11). Raw — no token is expanded — and only PATH-CHECKED; the
   * deterministic tier never runs it.
   */
  readonly shadowedSettingsHooks?: unknown;
  /**
   * {@link settings}' `hooks` block as the file wrote it — no root variable
   * expanded. `settings` writes the plugin root in so the shipped wiring runs;
   * a READER of a hook line (what it names, which hook it is) needs the line
   * the author wrote, or every message quotes a machine path. Absent when
   * `settings` holds no hooks.
   */
  readonly hooksAsWritten?: unknown;
  /**
   * The {@link files} keys only the PROJECT scope reads (the layout's
   * `userSurfaceRoot`, `.claude/` on Claude Code): the harness loads them for
   * whoever works in the repo, and no plugin install ships them. A file the
   * plugin also reads, from its own directories or a manifest listing, is not
   * here, whatever its path. Absent when there is none.
   */
  readonly projectOnly?: readonly string[];
  /**
   * Every file or directory the loader found and could not read, with the
   * file view's own reason: unreadable (with the system's code), not a file
   * (a directory named like the instruction file), not a directory, or gone
   * between being found and being read. Each is reported once, by its absolute
   * on-disk path; everything else is still loaded. Empty when nothing failed.
   */
  readonly notLoaded: readonly {
    readonly path: string;
    readonly reason:
      | ReadFailure
      | ListFailure
      | {
          readonly kind: "manifest-path";
          readonly problem: ManifestPathProblem;
        };
  }[];
  /**
   * The harness loads Language Server Protocol servers (the layout's manifest
   * key or config file). vigiles checks none of them, so a plugin of nothing
   * else is not scored rather than graded F (#1098).
   */
  readonly lspServers: boolean;
}

/**
 * A layout with its manifest, parsed ONCE per load and handed to every reader
 * of it (hooks, listed surfaces, MCP, LSP). `null`: no manifest, or unreadable.
 */
interface ManifestRead {
  readonly layout: PluginLayout;
  readonly manifest: Readonly<Record<string, unknown>> | null;
}

/** One entry of {@link LoadedPlugin.notLoaded}. */
type NotLoaded = LoadedPlugin["notLoaded"][number];

/** What a walk produced: the text of each file it read, and what it could not read. */
interface Tree {
  readonly files: Readonly<Record<string, string>>;
  readonly notLoaded: readonly NotLoaded[];
  /**
   * Where a key came from, when that is not `<base>/<surface>/<key>`: a file a
   * manifest listed by path lives anywhere in the plugin.
   */
  readonly origin?: Readonly<Record<string, string>>;
}

const EMPTY_TREE: Tree = { files: {}, notLoaded: [] };

/** What every step of one walk shares: the view, the base keys are relative to, the exclude test. */
interface Walk {
  readonly view: FileView;
  readonly base: string;
  readonly excluded: Excluded;
}

/** `entries` with each on-disk path once, the first entry for it kept. */
function oncePerPath(entries: readonly NotLoaded[]): readonly NotLoaded[] {
  return entries.filter(
    (n, i) => entries.findIndex((m) => m.path === n.path) === i,
  );
}

/**
 * One line for a file the loader could not read: its path and the reason, in
 * words. Shared by the scan's warning and the test tiers' refusal, so the two
 * never word it differently.
 */
export function describeNotLoaded({ path, reason }: NotLoaded): string {
  switch (reason.kind) {
    case "unreadable":
      return `${path}: not loaded, unreadable (${reason.code})`;
    case "not-a-file":
      return `${path}: not loaded, not a file`;
    case "not-a-dir":
      return `${path}: not loaded, not a directory`;
    case "missing":
      return `${path}: not loaded, gone before it could be read`;
    case "manifest-path":
      return reason.problem === "escapes-plugin"
        ? `${path}: not loaded, the manifest path leaves the plugin root`
        : `${path}: not loaded, a manifest path must start with ./`;
    /* v8 ignore next 2 -- exhaustiveness guard, unreachable given the port's types */
    default:
      return assertNever(reason);
  }
}

const MAX_SKILL_FILE_BYTES = 256 * 1024;

/** Parse a JSON file, or null on any error (missing / malformed). */
function safeReadJson(
  reads: HookReads,
  path: string,
): Record<string, unknown> | null {
  try {
    return JSON.parse(reads.read(path)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Read and return the `.hooks` field of a JSON file, or undefined on any error. */
function readHooksFile(reads: HookReads, path: string): unknown {
  return safeReadJson(reads, path)?.hooks;
}

/**
 * Parse the layout's manifest through its own CODEC. A TOML harness's manifest
 * (hooks, `[mcp_servers]`) would otherwise read as empty through a JSON parse.
 *
 * One code path now, where there used to be `if (settingsFormat === "toml")`
 * over a JSON fallback: the codec is the branch, so a third encoding needs no
 * edit here.
 */
function safeReadManifest(
  reads: HookReads,
  root: string,
  layout: PluginLayout,
): Record<string, unknown> | null {
  const path = join(root, layout.manifestPath);
  // `exists` first: `read` answers "" for a missing file, and a codec may parse
  // "" as an empty table where a missing manifest must stay `null`.
  if (!reads.exists(path)) return null;
  try {
    return layout.settings.parse(reads.read(path));
  } catch {
    // Missing, unreadable, or malformed — the caller falls through to the
    // other hook locations, exactly as it did for a bad JSON manifest.
    return null;
  }
}

/**
 * Read the `.hooks` field of a settings file through the layout's codec. A TOML
 * harness's hooks would otherwise be read as zero by a JSON parse.
 */
function readSettingsHooks(
  reads: HookReads,
  path: string,
  codec: SettingsCodec,
): unknown {
  try {
    return codec.parse(reads.read(path)).hooks;
  } catch {
    return undefined;
  }
}

/**
 * Read the hooks block, handling the real-world plugin layouts:
 *   1. inline `hooks` object in .claude-plugin/plugin.json,
 *   2. a `hooks` *string* in plugin.json pointing at a hooks JSON file,
 *   3. the `hooks/hooks.json` convention (e.g. obra/superpowers) — auto-discovered,
 *   4. a plain repo's `.claude/settings.json`.
 */
function readHooks(
  view: FileView,
  read: ManifestRead,
): { readonly hooks: unknown; readonly shadowed: unknown } {
  return chosenHooks(hookBlocksOf(view.root, hookDiskOf(view), read));
}

/**
 * Every `hooks` block ONE harness reads in the repo at the absolute `root`,
 * through `reads`, as written, each with the file it came from — what the hook inventory is built
 * from, once per declared harness. {@link loadPlugins} keeps only the first
 * harness's hooks, because that is what a run executes; an inventory of what
 * the repo registers has to read every harness, so it reads them here.
 */
export function readHookBlocks(
  root: string,
  reads: HookReads,
  layout: PluginLayout,
): readonly HookBlock[] {
  return hookBlocksOf(root, reads, {
    layout,
    manifest: safeReadManifest(reads, root, layout),
  });
}

/** {@link readHookBlocks} over a manifest the caller already parsed. */
function hookBlocksOf(
  root: string,
  reads: HookReads,
  read: ManifestRead,
): readonly HookBlock[] {
  const { layout } = read;
  const settingsPath = join(root, layout.settingsPath);
  const settings = (): unknown =>
    reads.exists(settingsPath)
      ? readSettingsHooks(reads, settingsPath, layout.settings)
      : undefined;
  return hookBlocks(readPluginHooks(root, reads, read), layout, settings);
}

/** Layouts 1–3 of {@link readHooks}: what the PLUGIN declares, and whether it declared anything. */
function readPluginHooks(
  root: string,
  reads: HookReads,
  { layout, manifest: m }: ManifestRead,
): PluginHooks {
  // A malformed manifest must not crash the loader — fall through to the
  // other layouts (safeReadManifest returns null on a parse error). Format-aware
  // so a Codex `config.toml` manifest's `[hooks]` is read, not skipped.
  if (m) {
    if (typeof m.hooks === "string") {
      const file = join(root, m.hooks);
      return {
        declared: true,
        hooks: readHooksFile(reads, file),
        file: relative(root, file),
      };
    }
    if (m.hooks !== undefined)
      return {
        declared: true,
        hooks: m.hooks,
        file: layout.manifestPath,
        inManifest: true,
      };
  }
  // Optional: a harness whose hooks are in-process code modules has no
  // standalone hooks FILE, so there is nothing to look for here.
  if (layout.hooksConventionPath !== undefined) {
    const conventionPath = join(root, layout.hooksConventionPath);
    if (reads.exists(conventionPath))
      return {
        declared: true,
        hooks: readHooksFile(reads, conventionPath),
        file: layout.hooksConventionPath,
      };
  }
  return { declared: false };
}

/**
 * The {@link LinkHop} of every walk but a SKILLS folder's: only that one may
 * cross a directory link, once per path (`skillTreeEntryOfIn` in
 * `core/view-walk.ts` says why). With `mayFollow` false, `skillTreeEntryOfIn`
 * classifies exactly as `entryOfIn` does.
 */
const NO_DIR_LINKS: LinkHop = { scanRoot: "", mayFollow: false };

/**
 * Recursively collect text files under `dir` as `relativePath → contents`.
 *
 * 🔴 A DIRECTORY SYMLINK IS NOT DESCENDED INTO. `stat` FOLLOWS a link, so a
 * surface dir containing `self -> ..` (an ancestor, or any backlink inside a
 * linked-in tree) recursed forever. Measured 2026-08-12 on a two-file fixture:
 * `scanPlugin` did not merely slow down, it THREW —
 * `ELOOP: too many symbolic links encountered` out of `readTree`, up through
 * `loadPlugin`, and out of the audit. A link to a large external tree is the
 * quieter half of the same bug: the loader reads a foreign tree into the file map
 * that the entire report is computed from.
 *
 * The decision is `entryOfIn`, which lives in `core/view-walk.ts` rather than
 * here — asked through `skillTreeEntryOfIn`, which answers exactly as `entryOfIn` does unless the
 * walk is over a skills folder and may still cross one directory link (a skill
 * folder `vigiles init` linked in).
 * It was shared with `harnessSurfaceFilesOnDisk` in `scan.ts` — the other walk
 * over the same trees, and exactly the kind of pair this repo has been bitten by
 * fixing on only one side — until that walk was deleted with the foreign-runner
 * warning it fed (tombstone in `core/foreign-runner.ts`). That module carries the
 * full rationale: a symlinked FILE is still read (it cannot recurse), and an
 * unreadable entry is skipped rather than thrown, so a dangling link cannot take
 * down an audit.
 *
 * The walk's own ENTRY POINTS are classified by `walkableRootIn` at each call site,
 * not here: this function is also the recursion step, and re-checking a directory
 * `entryOfIn` has already cleared would cost a syscall per directory to answer a
 * question that cannot come out differently.
 */
function readTree(
  walk: Walk,
  dir: string,
  links: LinkHop = NO_DIR_LINKS,
): Tree {
  // Every caller hands it a path already classified as a directory, so a
  // listing that fails is a directory that turned unreadable or vanished: it is
  // recorded as not loaded and the walk goes on without it.
  const names = namesIn(walk.view, dir);
  if (Result.isFailure(names))
    return { files: {}, notLoaded: [{ path: dir, reason: names.failure }] };
  return mergeTrees(
    names.success.map((entry) => entryTree(walk, join(dir, entry), links)),
  );
}

/** One directory entry of {@link readTree}'s walk, as a tree of its own. */
function entryTree(walk: Walk, full: string, links: LinkHop): Tree {
  // `.vigilesrc.json#exclude`, applied HERE — per entry, inside the recursion —
  // and not merely at the surface-dir entry point. A vendored tree is usually
  // excluded at its own root (`bench`, `vendor/corpus`), which is a descendant
  // of a surface dir, so a check that only guarded the walk's start would let
  // every one of its files into the file map the whole report is computed from.
  // It is asked of the LINK's path, before anything follows it, so an excluded
  // linked skill folder is not read either.
  if (walk.excluded(full)) return EMPTY_TREE;
  const { kind, size, mayFollowBelow } = skillTreeEntryOfIn(
    walk.view,
    full,
    links,
  );
  if (kind === "dir")
    return readTree(walk, full, { ...links, mayFollow: mayFollowBelow });
  // The cap keeps a stray binary out of the in-memory file map, and the size
  // comes from the SAME stat that classified the entry. Asking a second time
  // needed its own `catch` — reachable only if the file vanished between the two
  // calls — which is dead code the 100% coverage gate could only ever fail on.
  if (kind !== "file" || size > MAX_SKILL_FILE_BYTES) return EMPTY_TREE;
  return fileTree(walk.view, full, relative(walk.base, full));
}

/** One file as a tree: its text under `key`, or why it could not be read. */
function fileTree(view: FileView, path: string, key: string): Tree {
  const text = textOf(view, path);
  return Result.isSuccess(text)
    ? { files: { [key]: text.success }, notLoaded: [] }
    : { files: {}, notLoaded: [{ path, reason: text.failure }] };
}

/** Several trees as one, in order: a later key wins, as `Object.assign` did. */
function mergeTrees(trees: readonly Tree[]): Tree {
  return {
    files: Object.fromEntries(trees.flatMap((t) => Object.entries(t.files))),
    notLoaded: trees.flatMap((t) => t.notLoaded),
  };
}

/**
 * A file's text, or why it could not be read. Asked only of a path already
 * classified as a file, so a failure is a file that is unreadable, is not a
 * file after all, or vanished mid-walk: the caller records it as not loaded
 * and goes on, so one such file does not stop the whole load.
 */
function textOf(
  view: FileView,
  path: string,
): Result.Result<string, ReadFailure> {
  const got = view.read(path);
  return got.kind === "text" ? Result.succeed(got.text) : Result.fail(got);
}

/** A directory's entry names in the source's order, or why it could not be listed. */
function namesIn(
  view: FileView,
  dir: string,
): Result.Result<readonly string[], ListFailure> {
  const listed = view.list(dir);
  return listed.kind === "entries"
    ? Result.succeed(listed.entries.map((e) => e.name))
    : Result.fail(listed);
}

/**
 * Load the real harness in `view` (at `view.root`). Returns the resolved settings (hooks),
 * the files (CLAUDE.md + skills + agents + commands) to write into the test
 * sandbox, and `warnings` for surfaces the deterministic tier can't drive. Merge
 * `settings` with any inline settings and spread `files` into the fixture.
 *
 * `surfaceRoots` is this function's parameter name for what the repo owner
 * writes as `.vigilesrc.json#harnesses["<name>"].roots` — extra repo-relative
 * bases to read `<base>/<surfaceDir>/…` from, for a repo that keeps its skills
 * somewhere no harness reads by default. The config key is nested UNDER a
 * harness name precisely so a root cannot be declared without saying whose
 * layout reads it; this parameter receives one harness's slice of that, which
 * is why it is still a bare list here. `excludes` still wins over it:
 * both the per-tree check in {@link materializeSurfaces} and `readTree` drop an
 * excluded path whatever declared it, so a root that is declared AND excluded is
 * read exactly as if it had never been declared.
 *
 * `rootName` is the name a nameless root `SKILL.md` is materialized under: the
 * root's basename, unless the caller has no real directory to name it after
 * (the browser audit reads a map under a synthetic root and passes the repo's
 * name).
 */
export function loadPlugin(
  view: FileView,
  layout: PluginLayout,
  excludes?: ExcludeSet,
  surfaceRoots?: readonly string[],
  rootName: string = basename(view.root),
): LoadedPlugin {
  const { root } = view;
  const excluded = excludedBy(excludes);
  const read: ManifestRead = {
    layout,
    manifest: safeReadManifest(hookDiskOf(view), root, layout),
  };
  const { hooks, shadowed } = readHooks(view, read);
  // Expand the plugin-root token to the real absolute path so the actual hook
  // scripts execute — we test the shipped wiring, not a reimplementation.
  const resolvedHooks = hooks
    ? (JSON.parse(
        JSON.stringify(hooks).replaceAll(layout.pluginRootToken, root),
      ) as unknown)
    : undefined;

  const instruction = instructionTree(view, layout, excluded);
  const files: Record<string, string> = { ...instruction.files };
  const sources: Record<string, string> = Object.fromEntries(
    Object.keys(instruction.files).map((k) => [k, join(root, k)]),
  );
  const surfaces = materializeSurfaces(
    view,
    read,
    { files, sources },
    excluded,
    surfaceRoots,
    rootName,
  );

  return {
    settings: resolvedHooks ? { hooks: resolvedHooks } : {},
    files,
    sources,
    warnings: pluginWarnings(view, surfaces, resolvedHooks, files, read),
    ...(shadowed === undefined ? {} : { shadowedSettingsHooks: shadowed }),
    ...(hooks ? { hooksAsWritten: hooks } : {}),
    ...(surfaces.projectOnly.length > 0
      ? { projectOnly: surfaces.projectOnly }
      : {}),
    notLoaded: oncePerPath([...instruction.notLoaded, ...surfaces.notLoaded]),
    lspServers: declaresLspServers(view, read),
  };
}

/** The layout's instruction file at the root, keyed by its layout path; empty when absent or excluded. */
function instructionTree(
  view: FileView,
  layout: PluginLayout,
  excluded: Excluded,
): Tree {
  const path = join(view.root, layout.instructionFile);
  return hookDiskOf(view).exists(path) && !excluded(path)
    ? fileTree(view, path, layout.instructionFile)
    : EMPTY_TREE;
}

/**
 * ONE declared harness for {@link loadPlugins}: the layout to read the repo
 * under, and the extra roots declared for THAT harness.
 */
export interface HarnessLoad {
  readonly layout: PluginLayout;
  readonly roots?: readonly string[];
  /** The name a nameless root `SKILL.md` gets; defaults to the root's basename. */
  readonly rootName?: string;
}

/**
 * Load the repo once PER DECLARED HARNESS and merge the results into one
 * `LoadedPlugin` (#240).
 *
 * 🔴 THE MERGE IS WHY THIS EXISTS, AND THE DEDUPLICATION IS ITS WHOLE CONTRACT.
 * A repo that declares two harnesses is a repo whose grade must cover both — the
 * flat `harness` array could not do that, because whichever name sat first
 * decided the ONE layout everything was read under: measured on a repo with
 * `AGENTS.md` + `.ai/skills/alpha/SKILL.md`, Claude-Code-first graded the skill
 * and reported 0 chars of always-loaded instructions, Codex-first read
 * `AGENTS.md` and reported no skill at all. Neither order produced both halves.
 *
 * ⚠️ AND THE OBVIOUS FIX HAS AN OBVIOUS SECOND BUG: a repo honest enough to say
 * one tree serves both tools would then have that tree read twice and every
 * skill in it counted twice, so declaring the truth would lower the grade. So the
 * merge keys on the REAL ON-DISK PATH (`sources`), not on the materialized key:
 * the first harness to claim a file keeps it, later ones skip it, and the counts
 * are of files rather than of claims. Keying on the materialized key would not
 * do — two layouts can reach one file under two different keys (`.ai/.agents`
 * + `skills` and `.ai` + `.agents/skills` are the same directory), and that is
 * exactly the case an honest dual declaration produces.
 *
 * Settings come from the FIRST harness that yields any, and the file-map merge
 * is first-wins for the same reason: the primary harness is the one whose
 * dialect the report is rendered in, so its reading of a shared path is the one
 * the rest of the report is consistent with.
 */
export function loadPlugins(
  view: FileView,
  harnesses: readonly HarnessLoad[],
  excludes?: ExcludeSet,
): LoadedPlugin {
  const loads = harnesses.map((h) =>
    loadPlugin(view, h.layout, excludes, h.roots, h.rootName),
  );
  /* v8 ignore next -- callers always pass >=1; the guard keeps the type honest */
  if (loads.length <= 1) return loads[0] ?? EMPTY_LOAD;
  const files: Record<string, string> = {};
  const sources: Record<string, string> = {};
  const seenOnDisk = new Set<string>();
  const warnings: string[] = [];
  for (const load of loads) {
    for (const [key, content] of Object.entries(load.files)) {
      // A file with no recorded source is one the loader synthesized rather than
      // read (there are none today); key it by its own key so it still dedupes.
      const onDisk = load.sources[key] ?? key;
      if (seenOnDisk.has(onDisk)) continue;
      seenOnDisk.add(onDisk);
      files[key] = content;
      sources[key] = onDisk;
    }
    for (const w of load.warnings) if (!warnings.includes(w)) warnings.push(w);
  }
  // First-wins, like `settings`.
  const shadowed = loads.find((l) => l.shadowedSettingsHooks !== undefined);
  // A key is project-only as the load that KEPT it read it.
  const projectOnly = loads.flatMap((l) =>
    (l.projectOnly ?? []).filter((k) => sources[k] === l.sources[k]),
  );
  return {
    ...pickHooks(loads),
    files,
    sources,
    ...(projectOnly.length > 0
      ? { projectOnly: [...new Set(projectOnly)] }
      : {}),
    warnings,
    ...pickShadowed(shadowed),
    // Each on-disk path once: two harnesses that both read one tree meet the
    // same unreadable file, and it is one file.
    notLoaded: oncePerPath(loads.flatMap((l) => l.notLoaded)),
    lspServers: loads.some((l) => l.lspServers),
  };
}

/** The hooks of the first load that has any, as run and as written. */
function pickHooks(
  loads: readonly LoadedPlugin[],
): Pick<LoadedPlugin, "settings" | "hooksAsWritten"> {
  const hooked = loads.find((l) => l.settings.hooks !== undefined);
  if (hooked === undefined) return { settings: {} };
  return hooked.hooksAsWritten === undefined
    ? { settings: hooked.settings }
    : { settings: hooked.settings, hooksAsWritten: hooked.hooksAsWritten };
}

/** The `shadowedSettingsHooks` key of `load`, or nothing — so the key is absent rather than `undefined`. */
function pickShadowed(
  load: LoadedPlugin | undefined,
): Pick<LoadedPlugin, "shadowedSettingsHooks"> {
  return load?.shadowedSettingsHooks === undefined
    ? {}
    : { shadowedSettingsHooks: load.shadowedSettingsHooks };
}

/** The shape `loadPlugins` returns for an empty harness list. */
const EMPTY_LOAD: LoadedPlugin = {
  settings: {},
  files: {},
  sources: {},
  warnings: [],
  notLoaded: [],
  lspServers: false,
};

/**
 * Materialize every model surface (skills/agents/commands) into `files`, and
 * record each file's real on-disk path in `sources`. Best-effort (headless
 * activation of plugin skills/subagents/commands is not guaranteed; the body is
 * present to read).
 *
 * EVERY discovery level present is read — the repo-root `<surface>` (the
 * published-plugin / skills-library shape) AND the project-level
 * `<userSurfaceRoot>/<surface>` (the shape a plain Claude Code user has). The
 * loader used to read one OR the other and materialize the winner under the
 * loser's canonical key; `src/core/surface-scopes.ts` carries the measurement
 * that killed that, and the vendor quote that settles which one the harness
 * loads (both, in different namespaces). The KEY now comes from the scope, so
 * two files can no longer claim one. Plus the single-skill-directory case
 * (`<root>/SKILL.md`), so pointing at one skill dir works. Returns the
 * per-surface counts (drives the surface warnings).
 */

/**
 * A surface holds a LOADABLE file — a `<name>/SKILL.md` for skills, a `.md` for
 * agents/commands. A stray non-surface file (`skills/README.md`, `.gitkeep`) does
 * NOT count, else an empty-but-present dir would mark a scope populated.
 */
function surfaceHasLoadable(
  layout: PluginLayout,
  surface: string,
  tree: Record<string, string>,
): boolean {
  const keys = Object.keys(tree);
  return surface === layout.surfaces.skill
    ? keys.some((k) => basename(k) === "SKILL.md")
    : keys.some((k) => k.endsWith(".md"));
}

/**
 * One surface dir's tree, or `{}` when there is nothing to read.
 *
 * `walkableRootIn` classifies the walk's ENTRY POINT — `stat` follows a symlink,
 * so a `skills -> ..` link handed the whole repo (node_modules included) to the
 * file map the entire report is computed from. It is a DIFFERENT rule from the
 * per-entry one and that function says why; a shared skills dir linked in from
 * outside is still read.
 */
function surfaceTreeAt(
  view: FileView,
  dir: string,
  excluded: Excluded,
  links: LinkHop = NO_DIR_LINKS,
): Tree {
  return isDirIn(view, dir) &&
    walkableRootIn(view, dir, view.root) &&
    !excluded(dir)
    ? readTree({ view, base: dir, excluded }, dir, links)
    : EMPTY_TREE;
}

/** Whether `path` is a directory, through a link (`stat`, not `lstat`). */
function isDirIn(view: FileView, path: string): boolean {
  const at = view.entry(path);
  if (at.kind !== "present") return false;
  const { entry } = at;
  return (
    entry.kind === "dir" ||
    (entry.kind === "symlink" && entry.resolved.kind === "dir")
  );
}

/** Where {@link materializeSurfaces} writes: the file map and its sources. */
interface MaterializeInto {
  readonly files: Record<string, string>;
  readonly sources: Record<string, string>;
}

/** Where one surface tree sits, and how a path on disk resolves. */
interface EntryContext {
  readonly base: string;
  readonly surface: string;
  readonly realOf: (onDisk: string) => string;
}

/** The entry a surface-relative path belongs to: its skill folder, or the file itself. */
const entryOf = (rel: string): string => rel.split("/")[0] ?? rel;

/**
 * What makes two entries the same: one surface kind AND one real path. The
 * kind is part of it because an agent and a command that share a source file
 * are two things the harness runs, not one discovered twice. The path is where
 * the entry IS on disk: a manifest-listed entry sits wherever the manifest
 * points (`origin`), not under the directory it is keyed in, so a manifest
 * listing a folder another scope also reads is still one entry (#1121). An
 * inline manifest entry's origin is the manifest itself, which no walked entry
 * shares.
 */
function entryIdentity(at: EntryContext, tree: Tree, rel: string): string {
  const onDisk = sourceOf(tree, rel, join(at.base, at.surface));
  const tail = rel.length - entryOf(rel).length;
  return `${at.surface}\u0000${at.realOf(onDisk.slice(0, onDisk.length - tail))}`;
}

/** The identity of every entry (skill folder, or top-level file) in one surface tree. */
function entryReals(tree: Tree, at: EntryContext): readonly string[] {
  return [
    ...new Set(
      Object.keys(tree.files).map((rel) => entryIdentity(at, tree, rel)),
    ),
  ];
}

/**
 * The files of one surface tree whose ENTRY no earlier scope already loaded.
 * Dedup is by whole entry, never by file: `.claude/skills` linked to
 * `../skills` resolves every skill folder to one already read, so each is read
 * once (#761); two distinct skill folders keep every file they hold, even a
 * helper they share through a link.
 */
function freshFiles(
  tree: Tree,
  at: EntryContext & { readonly taken: readonly string[] },
): readonly (readonly [string, string])[] {
  return Object.entries(tree.files).filter(
    ([rel]) => !at.taken.includes(entryIdentity(at, tree, rel)),
  );
}

/**
 * The link policy a surface's walk gets: the SKILLS surface may cross one
 * directory link per path — a linked skill folder is how `vigiles init`
 * installs a skill, and the harness lists it — every other surface none.
 */
function linksFor(
  layout: PluginLayout,
  surface: string,
  root: string,
): LinkHop {
  return surface === layout.surfaces.skill
    ? { scanRoot: root, mayFollow: true }
    : NO_DIR_LINKS;
}

/**
 * The readers {@link manifestOverlays} needs, over this loader's own walk: a
 * listed directory is read by {@link readTree}, so excludes, the link policy and
 * the size cap apply to it exactly as to a default surface directory.
 */
function overlayReaders({
  view,
  layout,
  excluded,
  rootName,
}: {
  readonly view: FileView;
  readonly layout: PluginLayout;
  readonly excluded: Excluded;
  readonly rootName: string;
}): OverlayReaders<ReadFailure | ListFailure> {
  return {
    root: view.root,
    rootName,
    kindOf: (path) => entryKindIn(view, path),
    excluded,
    readDir: (dir, surface) =>
      listedDirTree({ view, layout, excluded }, dir, surface),
    readFile: (path) => textOrFailure(view, path),
    missing: { kind: "missing" },
    notAFile: { kind: "not-a-file" },
    notADir: { kind: "not-a-dir" },
  };
}

/** A manifest-listed directory, walked as its surface's default directory is. */
function listedDirTree(
  at: {
    readonly view: FileView;
    readonly layout: PluginLayout;
    readonly excluded: Excluded;
  },
  dir: string,
  surface: string,
): Tree {
  const { view, layout, excluded } = at;
  if (!walkableRootIn(view, dir, view.root)) return EMPTY_TREE;
  const links = linksFor(layout, surface, view.root);
  return readTree({ view, base: dir, excluded }, dir, links);
}

/** Whether a path is a directory, a file, or absent, as the view sees it. */
function entryKindIn(view: FileView, path: string): "file" | "dir" | "missing" {
  if (view.entry(path).kind !== "present") return "missing";
  return isDirIn(view, path) ? "dir" : "file";
}

/** One file's text, or the view's reason it could not be read. */
function textOrFailure(
  view: FileView,
  path: string,
): { readonly text: string } | { readonly failure: ReadFailure } {
  const text = textOf(view, path);
  return Result.isSuccess(text)
    ? { text: text.success }
    : { failure: text.failure };
}

/** Where a tree's file came from: a manifest-listed origin, else under its walked dir. */
function sourceOf(tree: Tree | undefined, rel: string, dir: string): string {
  return tree?.origin?.[rel] ?? join(dir, rel);
}

/**
 * The root scope's trees with the manifest's listed paths applied: a key that
 * REPLACES its directory swaps that surface's tree for the listed files, one
 * that ADDS merges them in beside it. A surface the manifest does not set is
 * left exactly as the directory walk read it.
 */
function withOverlays(
  trees: ReadonlyMap<string, Tree>,
  overlays: readonly ManifestOverlay<ReadFailure | ListFailure>[],
): ReadonlyMap<string, Tree> {
  const replaced = overlays.map(
    ({ surface, combine, tree }): readonly [string, Tree] => {
      const base =
        combine === "adds" ? (trees.get(surface) ?? EMPTY_TREE) : EMPTY_TREE;
      return [
        surface,
        {
          files: { ...base.files, ...tree.files },
          notLoaded: [...base.notLoaded, ...tree.notLoaded],
          origin: { ...base.origin, ...tree.origin },
        },
      ];
    },
  );
  return new Map([...trees, ...replaced]);
}

function materializeSurfaces(
  view: FileView,
  { layout, manifest }: ManifestRead,
  { files, sources }: MaterializeInto,
  excluded: Excluded,
  surfaceRoots: readonly string[] | undefined,
  rootName: string,
): MaterializedSurfaces {
  const { root } = view;
  const exists = hookDiskOf(view).exists;
  const counts: Record<string, number> = {};
  const harnessCounts: Record<string, number> = {};
  const surfaceTree = (dir: string, links?: LinkHop) =>
    surfaceTreeAt(view, dir, excluded, links);
  /** Every surface tree of one scope, read once, keyed by surface dir. */
  const scopeTrees = (base: string): Map<string, Tree> => {
    const trees = new Map<string, Tree>();
    for (const surface of surfaceDirs(layout)) {
      const dir = join(root, base, surface);
      trees.set(surface, surfaceTree(dir, linksFor(layout, surface, root)));
    }
    return trees;
  };
  const hasLoadable = (trees: ReadonlyMap<string, Tree>) =>
    surfaceDirs(layout).some((s) =>
      surfaceHasLoadable(layout, s, trees.get(s)?.files ?? {}),
    );
  const add = (key: string, content: string, onDisk: string): void => {
    files[key] = content;
    sources[key] = onDisk;
  };

  // Both candidate scopes are read ONCE, up front, because the decision needs to
  // know whether each holds anything — and then the same trees are materialized.
  const rootTrees = withOverlays(
    scopeTrees(""),
    manifestOverlays(
      layout,
      manifest,
      overlayReaders({ view, layout, excluded, rootName }),
    ),
  );
  const userTrees =
    layout.userSurfaceRoot !== undefined
      ? scopeTrees(layout.userSurfaceRoot)
      : new Map<string, Tree>();
  // Declared roots are read HERE, up front and once, for the same reason the two
  // above are: `surfaceSource` needs to know which of them hold anything before
  // it can decide the scope list, and re-reading them afterwards would be a
  // second walk that could disagree with the first.
  const declaredRoots = normalizeSurfaceRoots(surfaceRoots);
  const declaredTrees = new Map<string, ReadonlyMap<string, Tree>>();
  for (const base of declaredRoots) declaredTrees.set(base, scopeTrees(base));

  /** The already-read trees a scope materializes from — never a second walk. */
  const treesOf = (scope: SurfaceScope): ReadonlyMap<string, Tree> =>
    scope.declared === true
      ? (declaredTrees.get(scope.base) ?? new Map())
      : scope.base === ""
        ? rootTrees
        : userTrees;

  const realOf = (onDisk: string): string => view.realpath(onDisk) ?? onDisk;
  /** The real path of every entry a scope holds, across its surfaces. */
  const entriesOf = (scope: SurfaceScope): readonly string[] =>
    surfaceDirs(layout).flatMap((surface) =>
      entryReals(treesOf(scope).get(surface) ?? EMPTY_TREE, {
        base: join(root, scope.base),
        surface,
        realOf,
      }),
    );

  /**
   * Copy one scope's already-read trees into `files`, keyed by that scope, and
   * say whether it added anything. An entry an earlier scope already loaded
   * (`taken`) is skipped, see `freshFiles`.
   */
  const materializeScope = (
    scope: SurfaceScope,
    taken: readonly string[],
  ): boolean => {
    const before = Object.keys(files).length;
    const trees = treesOf(scope);
    for (const surface of surfaceDirs(layout)) {
      const tree = trees.get(surface);
      const dir = join(root, scope.base, surface);
      const fresh = freshFiles(tree ?? EMPTY_TREE, {
        base: join(root, scope.base),
        surface,
        realOf,
        taken,
      });
      for (const [rel, content] of fresh)
        add(scopeKey(scope, surface, rel), content, sourceOf(tree, rel, dir));
      counts[surface] = (counts[surface] ?? 0) + fresh.length;
      if (scope.declared !== true)
        harnessCounts[surface] = (harnessCounts[surface] ?? 0) + fresh.length;
    }
    return Object.keys(files).length > before;
  };

  /**
   * Read the path-scoped RULES dir (`.claude/rules/*.md` on Claude Code).
   *
   * DELIBERATELY NOT a `surfaceDirs` entry, and the distinction is the whole
   * design: `surfaceDirs` decides whether a directory counts as a LOADABLE
   * MACHINE, and rules are instructions, not an invocable surface — folding them
   * in would silently change what "an empty machine" means for every harness.
   * So they are read here, added to `files` for the checks that read text
   * (frontmatter-valid, the rule map), and left out of `counts` and
   * `hasLoadable`. A layout with no `rulesDir` reads nothing and behaves exactly
   * as before. Closes #175.3: a whole instruction layer the audit could not see.
   */
  const materializeRules = (): readonly NotLoaded[] => {
    const dir = layout.rulesDir;
    if (!dir) return [];
    // Read BOTH candidate bases, and NOT the resolved `scopes`. Rules are not
    // tied to where the invocable surfaces live: a repo can keep its skills at
    // the root (a published plugin) while its rules sit under `.claude/`, and
    // keying off scopes then read the wrong directory and found nothing —
    // measured on exactly that shape while building this.
    //
    // Each base keys at its own real path (`rules/…` and `.claude/rules/…`), so
    // a repo with both loses neither and nothing collides.
    const bases = [
      "",
      ...(layout.userSurfaceRoot !== undefined ? [layout.userSurfaceRoot] : []),
    ];
    return bases.flatMap((base) => {
      const tree = surfaceTree(join(root, base, dir));
      for (const [rel, content] of Object.entries(tree.files))
        add(join(base, dir, rel), content, join(root, base, dir, rel));
      return tree.notLoaded;
    });
  };

  // Every scope read above, whether or not it is materialized below: a file it
  // found and could not read is reported either way.
  const readFailures = [rootTrees, userTrees, ...declaredTrees.values()]
    .flatMap((trees) => [...trees.values()])
    .flatMap((t) => t.notLoaded);

  const source = surfaceSource(layout, {
    hasRootSkillFile: exists(join(root, "SKILL.md")),
    skillName: rootName,
    rootHasLoadable: hasLoadable(rootTrees),
    isPluginShaped:
      exists(join(root, layout.manifestPath)) ||
      (layout.hooksConventionPath !== undefined &&
        exists(join(root, layout.hooksConventionPath))),
    userHasLoadable: hasLoadable(userTrees),
    declaredRoots,
  });

  switch (source.kind) {
    case "single-skill": {
      // Materialize the WHOLE skill dir under the canonical skills key, so its
      // bundled resources (scripts/references/assets) ship too, not just SKILL.md.
      // No `walkableRootIn` here on purpose: `root` is the directory the CALLER
      // named (`vigiles audit <dir>`), not one this walk discovered, and refusing
      // to read the path someone explicitly pointed at is not a containment rule.
      const tree = readTree({ view, base: root, excluded }, root);
      // The skill dir is CARRIED on the variant, because only a layout that has
      // one can produce it. This used to re-read `layout.surfaces.skill` and
      // guard the `undefined` case with a `return` that nothing could reach —
      // see `SurfaceSource` for why that shape kept coming back.
      const { skillDir } = source;
      for (const [rel, content] of Object.entries(tree.files)) {
        add(
          join(materializePrefix(layout), skillDir, source.skillName, rel),
          content,
          join(root, rel),
        );
      }
      counts[skillDir] = Object.keys(tree.files).length;
      harnessCounts[skillDir] = counts[skillDir];
      return {
        counts,
        harnessCounts,
        scopes: [],
        projectOnly: [],
        notLoaded: [...readFailures, ...tree.notLoaded],
      };
    }
    case "scopes": {
      assertDistinctScopeKeys(source.scopes, layout.name);
      // Only a scope that contributed a file of its own is a discovery level:
      // one that is a link to another adds nothing and must not trigger the
      // two-levels warning.
      const contributing = source.scopes.filter((scope, i) =>
        materializeScope(scope, source.scopes.slice(0, i).flatMap(entriesOf)),
      );
      const ruleFailures = materializeRules();
      return {
        counts,
        harnessCounts,
        scopes: contributing,
        projectOnly: source.scopes
          .filter((scope) => scope.label === "project")
          .flatMap((scope) =>
            projectOnlyKeys(scope, {
              root,
              surfaces: surfaceDirs(layout),
              trees: treesOf(scope),
              realOf,
              plugin: entriesOf({
                base: "",
                materializeUnder: "",
                label: "plugin",
              }),
            }),
          ),
        notLoaded: [...readFailures, ...ruleFailures],
      };
    }
    /* v8 ignore next 2 -- exhaustiveness guard, unreachable given SurfaceSource */
    default:
      return assertNever(source);
  }
}

/** What {@link projectOnlyKeys} reads from one materialization pass. */
interface ProjectScopeRead {
  readonly root: string;
  readonly surfaces: readonly string[];
  readonly trees: ReadonlyMap<string, Tree>;
  readonly realOf: (onDisk: string) => string;
  /** The identity of every entry the plugin reads: its directories and its manifest's listings. */
  readonly plugin: readonly string[];
}

/**
 * The keys a project scope holds that no plugin reads. A project file the
 * plugin manifest lists ships with the plugin, so it is not here whatever its
 * path. A project scope is always first, so every file it holds is
 * materialized under these keys.
 */
function projectOnlyKeys(
  scope: SurfaceScope,
  read: ProjectScopeRead,
): readonly string[] {
  return read.surfaces.flatMap((surface) =>
    keysNoPluginReads(scope, surface, read),
  );
}

/** {@link projectOnlyKeys} over one surface. */
function keysNoPluginReads(
  scope: SurfaceScope,
  surface: string,
  { root, trees, realOf, plugin }: ProjectScopeRead,
): readonly string[] {
  const tree = trees.get(surface) ?? EMPTY_TREE;
  const at = { base: join(root, scope.base), surface, realOf };
  return Object.keys(tree.files)
    .filter((rel) => !plugin.includes(entryIdentity(at, tree, rel)))
    .map((rel) => scopeKey(scope, surface, rel));
}

/**
 * Flag surfaces present-but-not-deterministically-exercisable. Subagents
 * (`agents/`) and slash commands (`commands/`) are materialized into the sandbox
 * but only run under a real model (Task / slash invocation), so they belong to
 * the eval tier. MCP servers aren't wired by the loader at all. And a plugin
 * that yields neither hooks nor files would otherwise be a silent empty machine.
 */
function pluginWarnings(
  view: FileView,
  { counts, harnessCounts, scopes }: MaterializedSurfaces,
  hooks: unknown,
  files: Record<string, string>,
  read: ManifestRead,
): string[] {
  const { layout } = read;
  const warnings: string[] = [];
  const multiScope = multiScopeWarning(scopes, harnessCounts);
  if (multiScope !== undefined) warnings.push(multiScope);
  if (counts.agents) {
    warnings.push(
      `plugin defines ${String(counts.agents)} subagent file(s) under agents/ — these run only under a real model; test them at the eval tier (runEval), not the deterministic mock.`,
    );
  }
  if (counts.commands) {
    warnings.push(
      `plugin defines ${String(counts.commands)} slash-command file(s) under commands/ — slash-command invocation needs a real model; test at the eval tier.`,
    );
  }
  if (hasMcp(view, read)) {
    warnings.push(
      `plugin declares MCP server(s) (${layout.mcpManifestKey} / ${layout.mcpConfigFile}) — the loader does not wire MCP; bring the server up yourself if your test needs it.`,
    );
  }
  if (!hooks && Object.keys(files).length === 0) {
    warnings.push(
      `nothing was loaded (no hooks, CLAUDE.md, skills, agents, or commands) — the deterministic harness would run an effectively empty machine.`,
    );
  }
  return warnings;
}

/** Whether the plugin declares any MCP servers (manifest key or standalone file).
 *  Format-aware: reads the layout's `mcpManifestKey` from a JSON OR TOML manifest,
 *  so Codex's `[mcp_servers]` TOML table is detected, not silently missed. */
function hasMcp(view: FileView, { layout, manifest }: ManifestRead): boolean {
  if (hookDiskOf(view).exists(join(view.root, layout.mcpConfigFile)))
    return true;
  return manifest?.[layout.mcpManifestKey] !== undefined;
}

/**
 * Whether the plugin declares LSP servers: the layout's config file at the
 * plugin root, or its manifest key. A harness with no LSP servers says nothing.
 */
function declaresLspServers(
  view: FileView,
  { layout, manifest }: ManifestRead,
): boolean {
  const lsp = layout.lspServers;
  if (lsp === undefined) return false;
  if (hookDiskOf(view).exists(join(view.root, lsp.configFile))) return true;
  return manifest?.[lsp.manifestKey] !== undefined;
}

type HooksObj = { hooks?: Record<string, unknown[]> };

/**
 * Merge a loaded plugin's settings with inline settings. Inline wins; when both
 * declare hooks, the per-event arrays are concatenated (plugin hooks first), so
 * a test can layer an extra hook on top of the real plugin. Returns `undefined`
 * when neither side has hooks (so the caller skips `--settings`).
 */
function mergeSettings(base: { hooks?: unknown }, override: unknown): unknown {
  const baseHasHooks = base.hooks !== undefined;
  if (override === undefined) return baseHasHooks ? base : undefined;
  if (!baseHasHooks) return override;
  const b = base as HooksObj;
  const o = override as HooksObj;
  const events = new Set([
    ...Object.keys(b.hooks ?? {}),
    ...Object.keys(o.hooks ?? {}),
  ]);
  const hooks: Record<string, unknown[]> = {};
  for (const e of events) {
    hooks[e] = [...(b.hooks?.[e] ?? []), ...(o.hooks?.[e] ?? [])];
  }
  return { ...o, hooks };
}

/**
 * Resolve the effective harness for a test/eval (arm): load the plugin if given,
 * then layer inline settings + files on top. Shared by `runHarnessTest` and
 * `runEval` so both test the assembled machine the same way. `layout` is
 * REQUIRED (no harness default at the composition root), and so is `viewOf`:
 * the root that calls this decides how a plugin directory is read.
 */
export function resolveHarness(
  opts: {
    plugin?: string;
    settings?: unknown;
    files?: Record<string, string>;
  },
  layout: PluginLayout,
  viewOf: ViewOf,
): { settings: unknown; files: Record<string, string> } {
  const loaded = opts.plugin
    ? loadPlugin(viewOf(opts.plugin), layout)
    : { settings: {}, files: {}, notLoaded: [] };
  // A run must not go ahead on a machine missing a file it ships: the test or
  // eval would pass or fail for a reason nobody can see. The scan reports such
  // a file and grades the rest; a run refuses, naming every one.
  if (loaded.notLoaded.length > 0)
    throw new Error(
      `cannot run the harness: ${loaded.notLoaded.map(describeNotLoaded).join("; ")}`,
    );
  return {
    files: { ...loaded.files, ...opts.files },
    settings: mergeSettings(loaded.settings, opts.settings),
  };
}
