/**
 * The layered view: planned files on top of another {@link FileView} — what a
 * compile will write, seen as if it were already on disk, so the scan can read
 * its own plan before anything is written.
 *
 * `layered(base, extra)`: `extra` maps repo-relative paths (under `base.root`)
 * to text, and `extra` WINS over `base` at the same path.
 *
 * 🔴 A PLANNED PATH IS KEYED BY WHERE IT WOULD LAND, NOT BY HOW IT IS SPELLED.
 * A repository may link `.claude/skills/x` to `skills/x`; a file planned at
 * either spelling lands in the same real directory. So each planned path is
 * keyed by its CANONICAL form — its parent directory through `base.realpath`
 * (a planned parent through its own parent, and so on), plus its name — and
 * every question is asked by the same canonical form. A planned file is then
 * present at the link path AND at the real path, `realpath` names the real
 * one, and `list` shows it in both directories.
 *
 * Merged order, pinned by a case: `list` gives the base's entries in the
 * base's order (a planned file replacing a base entry of the same name in
 * place), then the planned names in key insertion order. `glob` gives the
 * base's matches in the base's order, then the planned paths, key by key in
 * insertion order — each key's new directories outermost first, then the key,
 * as written and then at its canonical spelling.
 *
 * What it does not do: a planned file does not hide a base subtree below it,
 * and `glob` sees a planned path at the spelling it was written and at its
 * canonical one, not at every link that reaches it (that needs a walk of the
 * base's links). Built per call, never cached: the base may change between
 * questions.
 */
import { unique } from "remeda";

import {
  ancestorsOf,
  joinUnder,
  relInside,
  relativeUnder,
  type DirEnt,
  type EntryOutcome,
  type FileView,
  type ListOutcome,
  type ReadOutcome,
} from "./file-view.js";
import { byteSize, globOver, type GlobCandidate } from "./map-view.js";

/** The planned paths, keyed by canonical repo-relative path. */
interface Planned {
  readonly files: ReadonlyMap<string, string>;
  /** Every planned file's ancestors, canonical, the root excluded. */
  readonly dirs: ReadonlySet<string>;
  /** Directories then files, in key insertion order. */
  readonly order: readonly string[];
  /** Each key as written, then canonical, with its ancestors first. */
  readonly spellings: readonly string[];
}

/** `abs` with its parent resolved through `base` (planned parents too); the last name is kept. */
function canonical(base: FileView, abs: string): string {
  const at = joinUnder(abs, "");
  if (at === "/") return at;
  const cut = at.lastIndexOf("/");
  const parent = cut === 0 ? "/" : at.slice(0, cut);
  const real = base.realpath(parent) ?? canonical(base, parent);
  return joinUnder(real, at.slice(cut + 1));
}

/** How the layered view keys a path: canonical and relative to the base's real root. */
function keyer(base: FileView): (abs: string) => string | undefined {
  const realRoot = base.realpath(base.root) ?? base.root;
  return (abs) => relativeUnder(realRoot, canonical(base, abs));
}

/** A path with its ancestors first. */
function withDirs(rel: string): readonly string[] {
  return [...ancestorsOf(rel), rel];
}

function plan(
  base: FileView,
  extra: Readonly<Record<string, string>>,
): Planned {
  const keyOf = keyer(base);
  const keyed = Object.entries(extra).flatMap(([k, text]) => {
    const written = relInside(base.root, k) ?? "";
    const key = keyOf(joinUnder(base.root, written));
    return written === "" || key === undefined || key === ""
      ? []
      : [{ written, key, text }];
  });
  const files = new Map(keyed.map((p) => [p.key, p.text] as const));
  const order = unique(keyed.flatMap((p) => withDirs(p.key)));
  return {
    files,
    dirs: new Set(order.filter((p) => !files.has(p))),
    order,
    spellings: unique(
      keyed.flatMap((p) => [p.written, p.key].flatMap(withDirs)),
    ),
  };
}

function isDirLike(at: EntryOutcome): boolean {
  if (at.kind !== "present") return false;
  const { entry } = at;
  return (
    entry.kind === "dir" ||
    (entry.kind === "symlink" && entry.resolved.kind === "dir")
  );
}

/** The planned entries directly inside the canonical directory `dir`. */
function plannedChildren(planned: Planned, dir: string): readonly DirEnt[] {
  const prefix = dir === "" ? "" : `${dir}/`;
  return planned.order
    .filter(
      (p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"),
    )
    .map((p) => {
      const text = planned.files.get(p);
      return {
        name: p.slice(prefix.length),
        entry:
          text === undefined
            ? { kind: "dir" }
            : { kind: "file", size: byteSize(text) },
      };
    });
}

/** The base's listing with the planned children merged in: base order, then planned order. */
function merged(base: ListOutcome, added: readonly DirEnt[]): ListOutcome {
  if (added.length === 0) return base;
  if (base.kind !== "entries") return { kind: "entries", entries: added };
  const byName = new Map(added.map((d) => [d.name, d] as const));
  const replaced = base.entries.map((d) => {
    const mine = byName.get(d.name);
    return mine?.entry.kind === "file" ? mine : d;
  });
  const own = new Set(base.entries.map((d) => d.name));
  return {
    kind: "entries",
    entries: [...replaced, ...added.filter((d) => !own.has(d.name))],
  };
}

/** `base` with `extra` (repo-relative path → text) planned on top of it; `extra` wins. */
export function layered(
  base: FileView,
  extra: Readonly<Record<string, string>>,
): FileView {
  const now = (): Planned => plan(base, extra);
  return {
    root: base.root,
    entry: (path) => entryIn(base, now(), path),
    list: (dir) => listIn(base, now(), dir),
    read: (path) => readIn(base, now(), path),
    realpath: (path) => realIn(base, now(), path),
    glob: (patterns, opts) => {
      const fromBase = base.glob(patterns, opts);
      const seen = new Set(fromBase);
      const added = globOver(candidates(base, now()), patterns, opts);
      return [...fromBase, ...added.filter((p) => !seen.has(p))];
    },
  };
}

function readIn(base: FileView, planned: Planned, path: string): ReadOutcome {
  const key = keyer(base)(path) ?? "";
  const text = planned.files.get(key);
  if (text !== undefined) return { kind: "text", text };
  return planned.dirs.has(key) ? { kind: "not-a-file" } : base.read(path);
}

function realIn(
  base: FileView,
  planned: Planned,
  path: string,
): string | undefined {
  const key = keyer(base)(path) ?? "";
  const realRoot = base.realpath(base.root) ?? base.root;
  return planned.files.has(key) || planned.dirs.has(key)
    ? joinUnder(realRoot, key)
    : base.realpath(path);
}

function entryIn(base: FileView, planned: Planned, path: string): EntryOutcome {
  const key = keyer(base)(path) ?? "";
  const text = planned.files.get(key);
  if (text !== undefined)
    return { kind: "present", entry: { kind: "file", size: byteSize(text) } };
  const below = base.entry(path);
  return planned.dirs.has(key) && !isDirLike(below)
    ? { kind: "present", entry: { kind: "dir" } }
    : below;
}

function listIn(base: FileView, planned: Planned, dir: string): ListOutcome {
  const keyOf = keyer(base);
  const real = base.realpath(dir);
  const realRoot = base.realpath(base.root) ?? base.root;
  const key =
    (real === undefined ? undefined : relativeUnder(realRoot, real)) ??
    keyOf(dir) ??
    "";
  if (planned.files.has(key)) return { kind: "not-a-dir" };
  return merged(base.list(dir), plannedChildren(planned, key));
}

/** The planned spellings glob may return: planned files, and planned dirs the base lacks. */
function candidates(
  base: FileView,
  planned: Planned,
): readonly GlobCandidate[] {
  const keyOf = keyer(base);
  return planned.spellings.flatMap((rel): readonly GlobCandidate[] => {
    const path = joinUnder(base.root, rel);
    const key = keyOf(path) ?? "";
    if (planned.files.has(key)) return [{ path, dir: false }];
    const fresh = planned.dirs.has(key) && base.entry(path).kind !== "present";
    return fresh ? [{ path, dir: true }] : [];
  });
}
