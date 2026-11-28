/**
 * Does each PATH an instruction file, skill, subagent or command names in its
 * prose exist in the repository? The detector behind the dead-reference rule,
 * shared by `lint`, `audit` and the browser engine (one-detector-no-drift).
 *
 * Extraction is the parser's (`proseRefs`: link and image destinations, code
 * spans outside code, HTML and quotes); whether a token is a path at all is
 * `./reference-shape.ts`; this module RESOLVES. The sources are handed in by
 * the scan, which got them from the harness adapter: nothing here names a
 * harness, a file name or a rule.
 *
 * 🔴 DEAD ONLY WHEN NO BASE RESOLVES IT. A path in prose has no declared base,
 * so the reader's every plausible one is tried: the file's own directory, the
 * repository root, the nearest package root (a manifest file beside it), the
 * source's own roots (a skill's directory), and finally a suffix match against
 * every path in the tree. The accepted cost: a path that resolves from a base
 * the author did not mean is reported clean.
 *
 * Existence comes from the {@link DirListing} port the import check uses, so a
 * case-only difference is told apart from a missing file the same way, on disk
 * and in the browser.
 */
import { uniqueBy } from "remeda";

import { entryResolution, type DirListing } from "./instruction-imports.js";
import {
  ancestors,
  dirOf,
  hasTemplateSibling,
  ignoreSetOf,
  isGitignored,
  type IgnoreSet,
  type KeptOutTree,
} from "./kept-out.js";
import { proseRefs } from "./prose-refs.js";
import { treePaths } from "./reference-walk.js";
import {
  isUnderOutputDir,
  referenceCandidate,
  type ReferenceCandidate,
  type ReferenceVia,
} from "./reference-shape.js";

/** One file whose prose is checked. */
export interface ReferenceSource {
  /** Repo-relative path of the file. */
  readonly path: string;
  readonly text: string;
  /** Further directories its paths may be relative to (a skill's own directory). */
  readonly roots?: readonly string[];
  /**
   * Tokens another rule already reports for this file (a skill's bundled
   * resources): one reference, at most one finding across rules.
   */
  readonly owned?: ReadonlySet<string>;
}

/** Why a reference is dead. A tagged union: each reason is its own fact. */
export type DeadResolution =
  /**
   * Nothing at that path from any base. `moved` is set when exactly one file
   * in the tree has the same name — a hint, not a claim.
   */
  | { readonly kind: "missing"; readonly moved?: string }
  /** It exists only under another letter case: opens on macOS, not on Linux or in CI. */
  | { readonly kind: "case-mismatch"; readonly actual: string };

/** A reference no base resolves. */
export interface DeadReference {
  /** Repo-relative path of the file that makes it. */
  readonly from: string;
  /** 1-based line of the reference in that file. */
  readonly line: number;
  /** The reference as written. */
  readonly token: string;
  readonly via: ReferenceVia;
  readonly resolution: DeadResolution;
}

/** What the detector reads the repository through. */
export interface ReferenceTree extends KeptOutTree {
  readonly list: DirListing;
}

/**
 * The tree as one detector call reads it: listings memoized as a checkout
 * holds them ({@link checkoutListing}), and each `.gitignore` parsed once.
 */
interface ReadTree {
  readonly list: DirListing;
  readonly ignores: (dir: string) => IgnoreSet;
}

/** Files whose presence marks a package root. */
const PACKAGE_MANIFESTS: ReadonlySet<string> = new Set([
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "go.mod",
]);

/**
 * `f` computed once per key. A cache local to one detector call — the disk
 * listing reads a directory per call, and every base of every reference asks
 * the same few — so the mutation never leaves this closure.
 */
function memoized<T extends object>(f: (key: string) => T): (key: string) => T {
  const seen = new Map<string, T>();
  return (key) => {
    const hit = seen.get(key);
    if (hit !== undefined) return hit;
    const value = f(key);
    // eslint-disable-next-line functional/immutable-data -- the cache above, private to this closure.
    seen.set(key, value);
    return value;
  };
}

/**
 * `rel` read from `dir`, with `.` and `..` segments applied and a trailing
 * `/` dropped — or `null` when it climbs out of the repository.
 */
function joined(dir: string, rel: string): string | null {
  const segments = [...dir.split("/"), ...rel.split("/")].filter(
    (s) => s !== "" && s !== ".",
  );
  const kept = segments.reduce<readonly string[] | null>((acc, s) => {
    if (acc === null) return null;
    if (s !== "..") return [...acc, s];
    return acc.length === 0 ? null : acc.slice(0, -1);
  }, []);
  return kept === null ? null : kept.join("/");
}

/** The nearest directory above `path` that holds a package manifest, if any. */
function packageRoot(path: string, list: DirListing): string | undefined {
  return ancestors(path).find((dir) =>
    list(dir).some((e) => e.kind === "file" && PACKAGE_MANIFESTS.has(e.name)),
  );
}

/** Every base a path in `source` may be relative to, nearest first. */
function basesOf(source: ReferenceSource, list: DirListing): readonly string[] {
  const bases = [
    dirOf(source.path),
    "",
    packageRoot(source.path, list) ?? "",
    ...(source.roots ?? []),
  ];
  return [...new Set(bases)];
}

/**
 * Whether `path` runs through a directory vigiles cannot see into: one that
 * holds its own `.git` (a submodule or a nested repository) or one that is
 * empty (a submodule not checked out).
 */
function throughNestedRepo(path: string, list: DirListing): boolean {
  const segments = path.split("/");
  return segments.slice(0, -1).some((_, i) => {
    const dir = segments.slice(0, i + 1).join("/");
    const parent = segments.slice(0, i).join("/");
    const isDir = list(parent).some(
      (e) => e.kind === "dir" && e.name === segments[i],
    );
    const inside = isDir ? list(dir) : [];
    return (
      isDir && (inside.length === 0 || inside.some((e) => e.name === ".git"))
    );
  });
}

/** What a lookup reads: the source's bases, the tree, and every path in it (walked on first need). */
interface LookupContext {
  readonly bases: readonly string[];
  readonly tree: ReadTree;
  readonly allPaths: () => readonly string[];
}

/** What one candidate resolves to from the bases: found, out of the tree's view, or dead. */
type Lookup =
  | { readonly kind: "found" }
  | { readonly kind: "unseen" }
  | { readonly kind: "dead"; readonly resolution: DeadResolution };

/** The candidate's path from each base that stays inside the repository. */
function joinedFromBases(
  candidate: ReferenceCandidate,
  bases: readonly string[],
): readonly string[] {
  return bases.flatMap((b) => {
    const p = joined(b, candidate.path);
    return p === null ? [] : [p];
  });
}

/**
 * A gated code span is a path only when its DIRECTORY exists from some base:
 * a missing file in a directory the repository has is a broken pointer, while
 * a span into a directory it lacks (`repro/tools/x.py` "copied from another
 * paper", `.claude/hooks/x.ts` of the repository a skill is installed in)
 * points into another repository's tree.
 */
function gateFails(
  candidate: ReferenceCandidate,
  bases: readonly string[],
  list: DirListing,
): boolean {
  if (!candidate.gated) return false;
  const parent = dirOf(candidate.path.replace(/\/$/, ""));
  return !bases.some((b) => {
    const p = joined(b, parent);
    return p !== null && entryResolution(p, list)?.kind !== "missing";
  });
}

/** The path without leading `../`, for a match against the tree's suffixes. */
const suffixOf = (path: string): string =>
  path.replace(/^(?:\.\.\/)+/, "").replace(/\/$/, "");

/**
 * The lookups that need no walk of the tree: `found` when some base has the
 * path exactly, `unseen` when no base stays inside the repository, a
 * gated span's directory exists from no base, or the path runs into
 * what vigiles cannot see. `null` when only the tree walk can decide.
 */
function directLookup(
  candidate: ReferenceCandidate,
  paths: readonly string[],
  ctx: LookupContext,
): Lookup | null {
  if (paths.length === 0 || gateFails(candidate, ctx.bases, ctx.tree.list))
    return { kind: "unseen" };
  if (paths.some((p) => entryResolution(p, ctx.tree.list) === null))
    return { kind: "found" };
  return paths.some((p) => hiddenFromTree(p, ctx.tree))
    ? { kind: "unseen" }
    : null;
}

/**
 * Look a candidate up: {@link directLookup} first; then a suffix of some path
 * in the tree is `found`; else it is dead — a case mismatch when one base has
 * it under another letter case, else missing.
 */
function lookup(candidate: ReferenceCandidate, ctx: LookupContext): Lookup {
  const paths = joinedFromBases(candidate, ctx.bases);
  const direct = directLookup(candidate, paths, ctx);
  if (direct !== null) return direct;
  const suffix = suffixOf(candidate.path);
  if (ctx.allPaths().some((p) => p === suffix || p.endsWith(`/${suffix}`)))
    return { kind: "found" };
  const cased = paths.flatMap((p) => {
    const r = entryResolution(p, ctx.tree.list);
    return r?.kind === "case-mismatch" ? [r] : [];
  });
  return {
    kind: "dead",
    resolution: cased[0] ?? missing(candidate.path, ctx.allPaths()),
  };
}

/**
 * A path vigiles cannot judge: under a gitignored entry, an output dir or a
 * submodule, or a local file made from a committed template beside it.
 */
function hiddenFromTree(path: string, tree: ReadTree): boolean {
  return (
    isUnderOutputDir(path) ||
    isGitignored(path, tree.ignores) ||
    throughNestedRepo(path, tree.list) ||
    hasTemplateSibling(path, tree.list)
  );
}

/** A `missing` resolution, with the one same-named file in the tree as a hint. */
function missing(path: string, all: readonly string[]): DeadResolution {
  const bare = suffixOf(path);
  const name = bare.slice(bare.lastIndexOf("/") + 1);
  const same = all.filter((p) => p === name || p.endsWith(`/${name}`));
  return same.length === 1
    ? { kind: "missing", moved: same[0] }
    : { kind: "missing" };
}

/** The candidates one source's prose makes, minus what another rule owns. */
function candidatesOf(
  source: ReferenceSource,
): readonly (ReferenceCandidate & { readonly line: number })[] {
  const lines = source.text.split("\n");
  return proseRefs(source.text).flatMap((ref) => {
    const via: ReferenceVia = ref.kind === "link" ? "link" : "code";
    const line = lines.slice(ref.line - 1, ref.line).join("");
    const c = referenceCandidate(ref.value, via, { line, prose: ref.prose });
    return c === null || source.owned?.has(c.token) === true
      ? []
      : [{ ...c, line: ref.line }];
  });
}

/** The dead references of one source, the first mention of each path only. */
function deadIn(
  source: ReferenceSource,
  tree: ReadTree,
  allPaths: () => readonly string[],
): readonly DeadReference[] {
  const ctx = { bases: basesOf(source, tree.list), tree, allPaths };
  const dead = candidatesOf(source).flatMap((c) => {
    const found = lookup(c, ctx);
    return found.kind === "dead"
      ? [{ path: c.path, ref: deadOf(source, c, found.resolution) }]
      : [];
  });
  // One finding per PATH: `[a](./docs/gone.md)` and `docs/gone.md` on one
  // line name one file, and the reader fixes it once.
  return uniqueBy(dead, (d) => d.path).map((d) => d.ref);
}

/** The finding one dead candidate makes. */
const deadOf = (
  source: ReferenceSource,
  c: ReferenceCandidate & { readonly line: number },
  resolution: DeadResolution,
): DeadReference => ({
  from: source.path,
  line: c.line,
  token: c.token,
  via: c.via,
  resolution,
});

/**
 * The tree as a fresh checkout holds it. A link that leaves the repository, or
 * resolves nowhere, is listed (git stores the link) as neither a file nor a
 * directory, and nothing is listed through it: a path through it is
 * unresolved, as in the walk, and the link is not mistaken for an empty
 * submodule. A directory is listed only when its parent lists it.
 */
function checkoutListing(raw: DirListing): DirListing {
  const list: DirListing = memoized((dir) =>
    dir === "" || entered(dir)
      ? raw(dir).map((e) =>
          e.link === "outside" ? { ...e, kind: "other" as const } : e,
        )
      : [],
  );
  function entered(dir: string): boolean {
    const cut = dir.lastIndexOf("/");
    const name = dir.slice(cut + 1);
    return list(cut < 0 ? "" : dir.slice(0, cut)).some(
      (e) => e.name === name && e.kind === "dir",
    );
  }
  return list;
}

/**
 * Every reference in the sources' prose that no base resolves, in source order.
 * A source a `.vigilesrc.json#exclude` drops (`excluded` answers for its
 * repo-relative path) is not read. The tree is walked once, and only when some
 * reference fails every direct base.
 */
export function deadReferences(
  sources: readonly ReferenceSource[],
  tree: ReferenceTree,
  excluded: (path: string) => boolean,
): readonly DeadReference[] {
  const list = checkoutListing(tree.list);
  const ignores = memoized((dir) => ignoreSetOf(tree.gitignore(dir)));
  // The walk skips what the reader cannot follow either: an excluded path, a
  // gitignored one.
  const skip = (p: string, isDir: boolean): boolean =>
    excluded(p) || isGitignored(p, ignores, isDir);
  const walk = memoized(() => treePaths({ list, skip }));
  const allPaths = (): readonly string[] => walk("");
  return uniqueBy(
    sources.filter((s) => !excluded(s.path)),
    (s) => s.path,
  ).flatMap((s) => deadIn(s, { list, ignores }, allPaths));
}
