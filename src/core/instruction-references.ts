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
import { proseRefs } from "./prose-refs.js";
import {
  isUnderOutputDir,
  OUTPUT_DIRS,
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
export interface ReferenceTree {
  readonly list: DirListing;
  /**
   * Literal entries of the repository's root `.gitignore` (no pattern
   * characters, no negation), as written. A reference into one names a file
   * the repository keeps out of git.
   */
  readonly ignored: readonly string[];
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

/** The repo-relative directory of `path` (`""` for a file at the root). */
const dirOf = (path: string): string => {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
};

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

/** The directories above `path`, nearest first, ending with the root `""`. */
function ancestors(path: string): readonly string[] {
  const dir = dirOf(path);
  return dir === "" ? [""] : [dir, ...ancestors(dir)];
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

/** Whether `path` is a literal `.gitignore` entry or under one. */
function isGitignored(path: string, ignored: readonly string[]): boolean {
  return ignored.some((entry) => {
    const anchored = entry.startsWith("/") || entry.slice(0, -1).includes("/");
    const name = entry.replace(/^\//, "").replace(/\/$/, "");
    return anchored
      ? path === name || path.startsWith(`${name}/`)
      : path.split("/").includes(name);
  });
}

/** Every file and directory path in the tree, output directories left out. */
function treePaths(list: DirListing, dir = ""): readonly string[] {
  return list(dir).flatMap((e) => {
    const p = dir === "" ? e.name : `${dir}/${e.name}`;
    if (e.kind !== "dir") return [p];
    return OUTPUT_DIRS.has(e.name) ? [] : [p, ...treePaths(list, p)];
  });
}

/** What a lookup reads: the source's bases, the tree, and every path in it (walked on first need). */
interface LookupContext {
  readonly bases: readonly string[];
  readonly tree: ReferenceTree;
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

/** A path vigiles cannot judge: under a gitignored entry, an output dir, or a submodule. */
function hiddenFromTree(path: string, tree: ReferenceTree): boolean {
  return (
    isUnderOutputDir(path) ||
    isGitignored(path, tree.ignored) ||
    throughNestedRepo(path, tree.list)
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
  tree: ReferenceTree,
  allPaths: () => readonly string[],
): readonly DeadReference[] {
  const ctx = { bases: basesOf(source, tree.list), tree, allPaths };
  const dead = candidatesOf(source).flatMap((c): readonly DeadReference[] => {
    const found = lookup(c, ctx);
    return found.kind === "dead"
      ? [
          {
            from: source.path,
            line: c.line,
            token: c.token,
            via: c.via,
            resolution: found.resolution,
          },
        ]
      : [];
  });
  return uniqueBy(dead, (d) => d.token);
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
  const list: DirListing = memoized(tree.list);
  const walk = memoized(() => treePaths(list));
  const allPaths = (): readonly string[] => walk("");
  return uniqueBy(
    sources.filter((s) => !excluded(s.path)),
    (s) => s.path,
  ).flatMap((s) => deadIn(s, { ...tree, list }, allPaths));
}

/**
 * The literal entries of a `.gitignore`'s text: neither a comment, a negation
 * nor a pattern (`*`, `?`, `[`), so each one names exactly one path. A pattern
 * is left out rather than half-implemented: the cost is a missed silence, not
 * a wrong one.
 */
export function literalIgnores(
  gitignore: string | undefined,
): readonly string[] {
  return (gitignore ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#") && !l.startsWith("!"))
    .filter((l) => !/[*?[\\]/.test(l));
}
