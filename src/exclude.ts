/**
 * The ONE exclusion policy for every walk that polices the user's repository (#192) — the parsed `.vigilesrc.json#exclude` as an `ExcludeSet`, built ONCE where `loadConfig()` runs and taken as a REQUIRED parameter by every in-scope discovery (`findSpecs`, `findInstructionFiles`, `discoverNestedBundles`, `collectDocumentedRules`, `gatherInstructionFiles` in cli.ts; the `globIgnore` face handed to `findDocRefs`, `findOrphanDocs` (`repoExclude`), `discoverScripts`, `computeScriptCoverage`; the whole set to `findUntestedSurfaces`/`skillTestNudge`/`scanPlugin`).
 * Faces: `globIgnore` (an `IgnoreTest`, the shape glob takes as its `IgnoreLike`, keyed on the path's position relative to the REPO root, so a glob rooted anywhere — `vigiles lint some/dir`, a nested bundle — still applies a root-relative exclude), `matches`/`explain` (a root-relative path), and `excludedBy` below (an absolute path).
 * 🔴 There is deliberately NO string-list face any more (#281). It was `ignore`, correct only for a glob rooted AT `root` — a precondition that lived in a comment, and two callers that globbed from a nested bundle broke it: the repo exclude never reached the bundle, and a root-relative pattern aliased into it. `core/glob-ignore.ts` unions a detector's own string floor with `globIgnore` instead.
 * A bare directory name excludes its subtree, as tsconfig/ESLint do — measured 2026-09-03: glob's own string `ignore` treated `bench` and `bench/` as matching NOTHING while the minimatch helper in `discoverNestedBundles` accepted them, so the two walks that honoured `exclude` disagreed.
 * The floor (node_modules/dist/.git/.vigiles) lives here, not per walk.
 * `exclude` filters DISCOVERY only: an explicitly named path is processed and ONE line names the pattern it matched (rg/tsc semantics with ESLint's loudness; never prettier's silent 'all clean').
 * "Do not report rule X for these paths" is not an exclusion: it is `overrides` with the rule off (`overrides.ts`). `exclude` means vigiles does not read the path at all, so an override cannot re-include it.
 * The header carries the exception table — `validateGlobRef` (reference verification), `specReferencedElsewhere` (eject safety), surface walks inside a bundle, and internal machinery — so the next reader does not 'fix' them.
 * Enforced by the ESLint discovery guard (eslint.config.mjs: `globSync` without `ignore`, a literal in an ignore list, a raw `readdirSync` in cli.ts) and the source gate in exclude-cli.test.ts
 */
import { relative } from "node:path";
import { normalizeRel, rootGlobMatcher } from "./root-globs.js";
import type { IgnoreTest } from "./core/file-view.js";

/** Always excluded, whatever the config says. Root-relative, like `exclude`. */
export const EXCLUDE_FLOOR: readonly string[] = [
  "node_modules/**",
  "dist/**",
  ".git/**",
  ".vigiles/**",
];

/** The parsed `.vigilesrc.json#exclude`, in the forms a walk consumes. */
export interface ExcludeSet {
  /** Absolute repo root every pattern is relative to. */
  readonly root: string;
  /** The user's patterns, as written (for messages). */
  readonly patterns: readonly string[];
  /**
   * The function face for `globSync`, correct whatever the glob's `cwd` is. A
   * bare directory name excludes its subtree (`bench` → `bench`, `bench/**`),
   * which is what "tsconfig-style" promises.
   */
  readonly globIgnore: IgnoreTest;
  /** Is this root-relative path excluded (floor or user pattern)? */
  matches(rel: string): boolean;
  /** The pattern that excludes this root-relative path, or null when none does. */
  explain(rel: string): string | null;
}

/** Parse `.vigilesrc.json#exclude` once, against `root`. The glob semantics
 * (root-relative, a bare directory covers its subtree, dotfiles match) are
 * `root-globs.ts`'s — the same ones `overrides[].files` uses. */
export function excludeSet(
  root: string,
  patterns: readonly string[] | undefined,
): ExcludeSet {
  const user = (patterns ?? []).map(normalizeRel).filter((p) => p !== "");
  const explain = rootGlobMatcher([...EXCLUDE_FLOOR, ...user]);
  const matches = (rel: string): boolean => explain(rel) !== null;
  const relOf = (p: { fullpath(): string }): string =>
    normalizeRel(relative(root, p.fullpath()));
  return {
    root,
    patterns: user,
    globIgnore: {
      ignored: (p) => matches(relOf(p)),
      childrenIgnored: (p) => matches(relOf(p)),
    },
    matches,
    explain,
  };
}

/**
 * Is this ABSOLUTE path dropped by `.vigilesrc.json#exclude`?
 *
 * The PREDICATE face, for a hand-rolled recursive walk that has an absolute path
 * in hand and no glob (`readTree` in `src/plugin-loader.ts`, the bounded root
 * walk in `src/surface-discovery-fs.ts`). A predicate rather than an
 * `ExcludeSet` so the walk never has to remember which root the patterns are
 * relative to: {@link excludedBy} closes over `excludes.root`, which is the REPO
 * root and NOT the audited dir — `vigiles audit some/dir` must still honour a
 * root-relative `exclude`.
 *
 * Lives HERE, beside the other two faces, because this file is the one
 * exclusion policy (#192) and this was its third face living in one caller's
 * private scope — which is how a second walk ends up writing a fourth.
 */
export type Excluded = (absPath: string) => boolean;

/** The default: exclude nothing (every caller that passes no `ExcludeSet`). */
export const excludesNothing: Excluded = () => false;

/** The {@link Excluded} face of an `ExcludeSet`, or {@link excludesNothing}. */
export function excludedBy(excludes: ExcludeSet | undefined): Excluded {
  if (!excludes) return excludesNothing;
  return (abs) => excludes.matches(relative(excludes.root, abs));
}
