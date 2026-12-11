/**
 * Which harness a repository's OWN files point at — the evidence the CLI picks
 * a harness by when neither `--harness=` nor `.testbudrc.json#harnesses` says.
 *
 * 🔴 A SHARED FILE NEVER DECIDES. `AGENTS.md` is a cross-tool standard and
 * `.mcp.json` is read by more than one registered harness, so a repository
 * holding only such files does not say which harness it targets, and the
 * answer is `shared-only`, never a guess. Guessing is how an `AGENTS.md`-only
 * repository was graded as one harness and then written into that harness's
 * config for good (#1011, #1025).
 *
 * OWN evidence is a path that is all three of:
 *  - harness-NAMESPACED: a root-level file one layout reads (`CLAUDE.md`), or a
 *    file under a dot-directory a layout reads (`.claude/…`, `.codex/…`).
 *    Generic plugin-root directories (`skills/`, `hooks/`, `commands/`, …) are
 *    never evidence: a repository for any harness may have them;
 *  - not SHARED: read by more than one of the given layouts (derived), or
 *    listed in some layout's `sharedPaths` (declared);
 *  - a FILE that exists: an empty dot-directory is not evidence.
 *
 * STRENGTH is the adapter's own `detect` score for that one path (a manifest
 * outranks settings, settings outrank any other own file), floored at 1 — the
 * ladder `detect` already defines, asked about one file at a time rather than
 * written out a second time here.
 *
 * Pure: the filesystem arrives as two injected questions.
 *
 * 🔴 NO `remeda` HERE, on purpose: `adapter-registry` imports this module and
 * the registry is on every compiled hook's path, where a collection library is
 * a per-call cost (`src/hook-runtime-graph.test.ts` pins it). The few list
 * operations below are plain arrays; `Array#sort` is stable, so ties keep the
 * registry's order exactly as `firstBy`/`sortBy` would.
 */
import type { AnyNonEmptyArray } from "ts-essentials";

import type { HarnessAdapter } from "./adapter.js";
import { layoutLocations } from "./surface-discovery.js";

/**
 * A list that holds at least one item.
 *
 * @public
 */
export type NonEmpty<T> = Readonly<AnyNonEmptyArray<T>>;

/** One harness's strongest own file. */
export interface OwnEvidence<A extends HarnessAdapter = HarnessAdapter> {
  readonly adapter: A;
  /** The adapter's `detect` score for {@link path} alone, at least 1. */
  readonly strength: number;
  /** The repo-relative file that is the evidence. */
  readonly path: string;
}

/**
 * What a repository's files say about its harness. A tagged union because the
 * three answers lead to three different actions: run, ask, or say so.
 */
export type HarnessEvidence<A extends HarnessAdapter = HarnessAdapter> =
  /** At least one harness has its own files; strongest first, ties in the given order. */
  | { readonly kind: "own"; readonly found: NonEmpty<OwnEvidence<A>> }
  /** Only shared files: each candidate reads one of `paths`. */
  | {
      readonly kind: "shared-only";
      readonly candidates: NonEmpty<A>;
      readonly paths: NonEmpty<string>;
    }
  /** Nothing any of the given harnesses reads. */
  | { readonly kind: "none" };

/** The filesystem, as the two questions evidence asks. */
export interface EvidenceReader {
  /** Does this repo-relative path exist? */
  readonly exists: (repoRelative: string) => boolean;
  /**
   * Every FILE under this repo-relative directory, repo-relative, in a stable
   * order. Absent means directories are not looked into, so only the exact
   * files a layout names count.
   */
  readonly listFiles?: (repoRelativeDir: string) => readonly string[];
}

const firstSegment = (path: string): string => path.split("/")[0] ?? path;

/** A root-level file, or a path under a dot-directory: something one harness names. */
const isNamespaced = (path: string): boolean =>
  !path.includes("/") || firstSegment(path).startsWith(".");

const under = (path: string, base: string): boolean =>
  path === base || path.startsWith(`${base}/`);

/** The exact files a layout names, in the order its `detect` ranks them. */
function namedFiles(adapter: HarnessAdapter): readonly string[] {
  const l = adapter.layout;
  const named = [
    l.manifestPath,
    l.settingsPath,
    l.marketplacePath,
    l.instructionFile,
    ...layoutLocations(l).files,
  ].filter((f): f is string => f !== undefined && f !== "");
  return [...new Set(named)].filter(isNamespaced);
}

/** The outermost dot-directories a layout reads (`.claude`, not `.claude/skills`). */
function namespacedDirs(adapter: HarnessAdapter): readonly string[] {
  const dotted = layoutLocations(adapter.layout).dirs.filter((d) =>
    firstSegment(d).startsWith("."),
  );
  return dotted.filter(
    (d) => !dotted.some((other) => other !== d && under(d, other)),
  );
}

/** `xs` as a non-empty list, or `undefined` when it holds nothing. */
function nonEmpty<T>(xs: readonly T[]): NonEmpty<T> | undefined {
  if (xs.length === 0) return undefined;
  const [head, ...tail] = xs;
  return [head, ...tail];
}

/** Does `adapter` list `path` (or a directory holding it) as shared? */
const declaresShared = (adapter: HarnessAdapter, path: string): boolean =>
  (adapter.layout.sharedPaths ?? []).some((s) => under(path, s));

/** Is `path` read by more than one of `adapters`, or declared shared by one? */
const sharedAmong =
  (adapters: readonly HarnessAdapter[]) =>
  (path: string): boolean =>
    adapters.some((a) => declaresShared(a, path)) ||
    adapters.filter((a) => a.claims(path)).length > 1;

/** The adapter's `detect` score for `path` alone, floored at 1. */
const strengthOf = (adapter: HarnessAdapter, path: string): number =>
  Math.max(1, adapter.detect((p) => p === path).specificity);

/** One adapter's existing files, split into own and shared. */
interface AdapterFiles<A> {
  readonly adapter: A;
  readonly own: readonly string[];
  readonly shared: readonly string[];
}

/**
 * The files `adapter` names that exist; its dot-directories are looked into
 * only when no named file is its own (a settings file already settles it, and
 * a dot-directory can be large).
 */
function filesOf<A extends HarnessAdapter>(
  adapter: A,
  io: EvidenceReader,
  isShared: (path: string) => boolean,
): AdapterFiles<A> {
  const named = namedFiles(adapter).filter((f) => io.exists(f));
  const scanned = named.some((f) => !isShared(f))
    ? []
    : namespacedDirs(adapter).flatMap((d) => io.listFiles?.(d) ?? []);
  const all = [...new Set([...named, ...scanned])];
  return {
    adapter,
    own: all.filter((f) => !isShared(f)),
    shared: all.filter(isShared),
  };
}

/** The adapter's strongest own file, if it has one. */
function strongest<A extends HarnessAdapter>(
  files: AdapterFiles<A>,
): readonly OwnEvidence<A>[] {
  const path = [...files.own]
    .sort((a, b) => strengthOf(files.adapter, b) - strengthOf(files.adapter, a))
    .at(0);
  return path === undefined
    ? []
    : [
        {
          adapter: files.adapter,
          strength: strengthOf(files.adapter, path),
          path,
        },
      ];
}

/** Only shared files exist: who reads them, or `none` when nothing exists. */
function sharedOnly<A extends HarnessAdapter>(
  adapters: readonly A[],
  found: readonly string[],
): HarnessEvidence<A> {
  const paths = nonEmpty(
    [...new Set(found)].sort((a, b) => a.localeCompare(b)),
  );
  const readers = nonEmpty(
    adapters.filter((a) =>
      found.some((p) => a.claims(p) || declaresShared(a, p)),
    ),
  );
  return paths === undefined || readers === undefined
    ? { kind: "none" }
    : { kind: "shared-only", candidates: readers, paths };
}

/**
 * Evidence for a repository, judged against `adapters` — the registered set,
 * since a path is shared exactly when more than one of them reads it.
 */
export function harnessEvidence<A extends HarnessAdapter>(
  adapters: readonly A[],
  io: EvidenceReader,
): HarnessEvidence<A> {
  const isShared = sharedAmong(adapters);
  const perAdapter = adapters.map((a) => filesOf(a, io, isShared));
  const found = nonEmpty(
    [...perAdapter.flatMap(strongest)].sort((a, b) => b.strength - a.strength),
  );
  return found === undefined
    ? sharedOnly(
        adapters,
        perAdapter.flatMap((f) => f.shared),
      )
    : { kind: "own", found };
}
