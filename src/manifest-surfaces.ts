/**
 * The surface files a plugin MANIFEST lists by path, read the way the harness
 * reads them. Claude Code's `plugin.json` can say `"agents": ["./x.md"]`, and
 * the harness loads those files instead of an `agents/` directory; a loader that
 * read only the directory saw none of them and scored the plugin as an empty
 * machine (#1098). Which keys exist, and how each combines with its default
 * directory, is the adapter's fact (`PluginLayout.manifestSurfaces`); this
 * module only applies it.
 *
 * Pure over the injected readers: the loader hands in its own tree walk, so
 * excludes, the link policy and the file-size cap stay one implementation.
 */
import {
  SURFACE_KINDS,
  type ManifestSurfaceKey,
  type PluginLayout,
} from "./core/layout.js";
import { basename, join, normalize, relative } from "./posix-path.js";

/**
 * Why a listed path was not loaded, beside the file view's own reasons.
 * @public
 */
export type ManifestPathProblem = "not-dot-relative" | "escapes-plugin";

/** One listed path the loader could not load. */
export interface OverlayNotLoaded<F> {
  readonly path: string;
  readonly reason:
    | F
    | { readonly kind: "manifest-path"; readonly problem: ManifestPathProblem };
}

/** A tree of surface files keyed relative to the surface dir, with where each came from. */
export interface SurfaceOverlay<F> {
  readonly files: Readonly<Record<string, string>>;
  /** Absolute on-disk path (or the manifest, for inline content) of every key. */
  readonly origin: Readonly<Record<string, string>>;
  readonly notLoaded: readonly OverlayNotLoaded<F>[];
}

/** One surface's manifest overlay and how it combines with the default directory. */
export interface ManifestOverlay<F> {
  readonly surface: string;
  readonly combine: ManifestSurfaceKey["combine"];
  readonly tree: SurfaceOverlay<F>;
}

/** What the module needs from the loader: its walk, and one read and one stat. */
export interface OverlayReaders<F> {
  readonly root: string;
  /** The name an entry at the plugin root itself (`"."`) is keyed under. */
  readonly rootName: string;
  /** Kind of the entry at an absolute path, following a link. */
  readonly kindOf: (path: string) => "file" | "dir" | "missing";
  /** Whether the user excluded a path: a listed path they excluded is not read. */
  readonly excluded: (path: string) => boolean;
  /**
   * A directory's files keyed relative to it, as the loader walks the default
   * directory of `surface`, with that surface's own link policy.
   */
  readonly readDir: (
    dir: string,
    surface: string,
  ) => {
    readonly files: Readonly<Record<string, string>>;
    readonly notLoaded: readonly OverlayNotLoaded<F>[];
  };
  /** One file's text, or why it could not be read. */
  readonly readFile: (
    path: string,
  ) => { readonly text: string } | { readonly failure: F };
  /** The view's reasons for a listed path that is missing or of the wrong kind. */
  readonly missing: F;
  readonly notAFile: F;
  readonly notADir: F;
}

/** A manifest key's value, parsed once: a list of paths, or named entries. */
type Listing =
  | { readonly kind: "paths"; readonly paths: readonly string[] }
  | { readonly kind: "named"; readonly entries: readonly NamedEntry[] };

/** One entry of the object form: a file to read, or the text itself. */
type NamedEntry =
  | { readonly name: string; readonly source: string }
  | { readonly name: string; readonly content: string };

/** One manifest key being read: the readers, the surface it feeds, and what the key allows. */
interface KeyRead<F> {
  readonly r: OverlayReaders<F>;
  readonly surface: string;
  readonly key: ManifestSurfaceKey;
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** An object-form entry, or nothing when it names neither a source nor content. */
function namedEntry(name: string, spec: unknown): readonly NamedEntry[] {
  if (!isRecord(spec)) return [];
  const { source, content } = spec;
  if (typeof content === "string") return [{ name, content }];
  return typeof source === "string" ? [{ name, source }] : [];
}

/** Parse a key's value: a path, a list of them, or (where allowed) named entries. */
function parseListing(value: unknown, key: ManifestSurfaceKey): Listing {
  if (key.entries === "file-or-dir" && key.namedObject && isRecord(value))
    return {
      kind: "named",
      entries: Object.entries(value).flatMap(([n, v]) => namedEntry(n, v)),
    };
  const items: readonly unknown[] = Array.isArray(value) ? value : [value];
  return {
    kind: "paths",
    paths: items.filter((v): v is string => typeof v === "string"),
  };
}

/**
 * Resolve a listed path inside the plugin root, or say why the harness refuses
 * it: every path starts with `./` (`"."` too, for a directory entry), and none
 * may resolve outside the root.
 */
function resolveListed<F>(
  k: KeyRead<F>,
  entry: string,
): { readonly path: string } | { readonly problem: ManifestPathProblem } {
  const dotRoot = k.key.entries === "dir" && (entry === "." || entry === "./");
  if (!dotRoot && !entry.startsWith("./"))
    return { problem: "not-dot-relative" };
  const path = normalize(join(k.r.root, entry));
  const rel = relative(k.r.root, path);
  return rel === ".." || rel.startsWith("../")
    ? { problem: "escapes-plugin" }
    : { path };
}

function concat<F>(parts: readonly SurfaceOverlay<F>[]): SurfaceOverlay<F> {
  return {
    files: Object.fromEntries(parts.flatMap((p) => Object.entries(p.files))),
    origin: Object.fromEntries(parts.flatMap((p) => Object.entries(p.origin))),
    notLoaded: parts.flatMap((p) => p.notLoaded),
  };
}

function refused<F>(
  path: string,
  reason: OverlayNotLoaded<F>["reason"],
): SurfaceOverlay<F> {
  return { files: {}, origin: {}, notLoaded: [{ path, reason }] };
}

function fileAs<F>(
  r: OverlayReaders<F>,
  path: string,
  key: string,
): SurfaceOverlay<F> {
  const got = r.readFile(path);
  return "text" in got
    ? { files: { [key]: got.text }, origin: { [key]: path }, notLoaded: [] }
    : refused(path, got.failure);
}

/** The prefix a listed directory's files key under: its name when it is one entry. */
function entryPrefix<F>(k: KeyRead<F>, dir: string): string {
  if (k.key.entries !== "dir") return "";
  if (k.r.kindOf(join(dir, k.key.entryMarker)) !== "file") return "";
  return dir === k.r.root ? k.r.rootName : basename(dir);
}

/**
 * A listed directory's files. A directory holding the key's entry marker is
 * one entry, keyed under its folder name; any other holds entries of its own.
 */
function dirAs<F>(k: KeyRead<F>, dir: string): SurfaceOverlay<F> {
  const prefix = entryPrefix(k, dir);
  const tree = k.r.readDir(dir, k.surface);
  const entries = Object.entries(tree.files);
  return {
    files: Object.fromEntries(
      entries.map(([rel, t]) => [join(prefix, rel), t]),
    ),
    origin: Object.fromEntries(
      entries.map(([rel]) => [join(prefix, rel), join(dir, rel)]),
    ),
    notLoaded: tree.notLoaded,
  };
}

/** An existing listed path, read as the key's entry rules allow. */
function presentAs<F>(k: KeyRead<F>, path: string): SurfaceOverlay<F> {
  const isDir = k.r.kindOf(path) === "dir";
  if (isDir && k.key.entries === "file") return refused(path, k.r.notAFile);
  if (!isDir && k.key.entries === "dir") return refused(path, k.r.notADir);
  return isDir ? dirAs(k, path) : fileAs(k.r, path, basename(path));
}

/** One listed path: refused when the harness would refuse it, else read. */
function listedAs<F>(k: KeyRead<F>, entry: string): SurfaceOverlay<F> {
  const at = resolveListed(k, entry);
  if ("problem" in at)
    return refused<F>(join(k.r.root, entry), {
      kind: "manifest-path",
      problem: at.problem,
    });
  // An excluded path is skipped as silently as the walk skips it (#1103).
  if (k.r.excluded(at.path)) return { files: {}, origin: {}, notLoaded: [] };
  return k.r.kindOf(at.path) === "missing"
    ? refused(at.path, k.r.missing)
    : presentAs(k, at.path);
}

/** A tree's files re-keyed under one entry name (`<name>.md`). */
function named<F>(tree: SurfaceOverlay<F>, name: string): SurfaceOverlay<F> {
  const key = `${name}.md`;
  return {
    files: Object.fromEntries(Object.values(tree.files).map((t) => [key, t])),
    origin: Object.fromEntries(Object.values(tree.origin).map((o) => [key, o])),
    notLoaded: tree.notLoaded,
  };
}

/** One object-form entry: its source file read, or its inline text. */
function namedAs<F>(
  k: KeyRead<F>,
  entry: NamedEntry,
  manifestPath: string,
): SurfaceOverlay<F> {
  const key = `${entry.name}.md`;
  return "content" in entry
    ? {
        files: { [key]: entry.content },
        origin: { [key]: manifestPath },
        notLoaded: [],
      }
    : named(listedAs(k, entry.source), entry.name);
}

/** Every file one key lists, as one tree. */
function overlayOf<F>(
  k: KeyRead<F>,
  listing: Listing,
  manifestPath: string,
): SurfaceOverlay<F> {
  return concat(
    listing.kind === "named"
      ? listing.entries.map((e) => namedAs(k, e, manifestPath))
      : listing.paths.map((p) => listedAs(k, p)),
  );
}

/**
 * Every surface the manifest lists paths for, as an overlay on that surface's
 * default directory. A key the manifest does not set yields nothing, so the
 * default directory is read exactly as before.
 */
export function manifestOverlays<F>(
  layout: Pick<PluginLayout, "manifestPath" | "surfaces" | "manifestSurfaces">,
  manifest: Readonly<Record<string, unknown>> | null,
  r: OverlayReaders<F>,
): readonly ManifestOverlay<F>[] {
  const manifestPath = join(r.root, layout.manifestPath);
  return SURFACE_KINDS.flatMap((kind) => {
    const key = layout.manifestSurfaces?.[kind];
    const surface = layout.surfaces[kind];
    const value = key === undefined ? undefined : manifest?.[key.key];
    if (key === undefined || surface === undefined || value === undefined)
      return [];
    const tree = overlayOf(
      { r, surface, key },
      parseListing(value, key),
      manifestPath,
    );
    return [{ surface, combine: key.combine, tree }];
  });
}
