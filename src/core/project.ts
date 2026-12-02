/**
 * The project a harness test runs in, as a MINTED value: `repo()` names a git
 * work tree on this machine, `fixture()` names a small world written from a
 * record. A raw string never reaches the runner, so "is this the project or a
 * plugin?" is never guessed: the role is stated by which builder made it.
 *
 * Pure. What a `Project` means on disk — the copy recipe — is planned in
 * `./harness-world.ts` and carried out by `src/host/snapshot.io.ts`.
 */
import { posix } from "node:path";

/**
 * A path relative to a copy root, parsed once: not absolute, no `..` segment
 * that leaves the root, no empty segment. Only {@link relPath} makes one.
 *
 * @public
 */
export type RelPath = string & { readonly [relPathBrand]: "rel-path" };
declare const relPathBrand: unique symbol;

/**
 * Parse `raw` as a {@link RelPath}, or undefined when it is absolute, empty,
 * or leaves its root. Backslashes are refused rather than read as separators,
 * so a path means the same on every OS.
 */
export function relPath(raw: string): RelPath | undefined {
  if (raw === "" || raw.includes("\\") || raw.includes("\0")) return undefined;
  if (posix.isAbsolute(raw)) return undefined;
  // `normalize` keeps at most one trailing separator.
  const normal = posix.normalize(raw);
  const norm = normal.endsWith("/") ? normal.slice(0, -1) : normal;
  return staysInside(norm) ? norm : undefined;
}

/** A normalized relative path that does not climb out of its root. */
function staysInside(norm: string): norm is RelPath {
  return norm !== "." && norm !== ".." && !norm.startsWith("../");
}

/**
 * How `repo()` copies a work tree.
 *
 * @public
 */
export interface RepoOptions {
  /**
   * Paths the user's git IGNORES that the run needs anyway — build output a
   * hook runs (`"dist"`), installed dependencies (`"node_modules"`,
   * `".venv"`). Byte-copied, never linked; their bytes count in the digest.
   * Nothing ignored is copied unless named here. A path git tracks is refused
   * (it is already in the copy).
   */
  readonly includeIgnored?: readonly string[];
  /** Files written over the copy after the snapshot (relative path → text). */
  readonly overlay?: Readonly<Record<string, string>>;
  /**
   * Copy this commit's stored bytes instead of the working tree. A path a
   * filter (LFS) owns is refused in this mode: its stored bytes are a pointer.
   */
  readonly ref?: string;
}

/**
 * What a {@link Project} was minted from.
 *
 * @public
 */
export type ProjectSource =
  | {
      readonly kind: "repo";
      readonly dir: string;
      readonly includeIgnored: readonly string[];
      readonly overlay: Readonly<Record<string, string>>;
      readonly ref?: string;
    }
  | {
      readonly kind: "fixture";
      readonly files: Readonly<Record<string, string>>;
    };

/**
 * The brand key. `Symbol.for`, so a `Project` minted by the ESM build is
 * still recognised by the CJS build of the same package.
 */
const projectBrand: unique symbol = Symbol.for("vigiles.project");

/**
 * The one project of a harness-test run. Minted only by {@link repo} and
 * {@link fixture}; `project: "."` does not compile.
 *
 * @public
 */
export interface Project {
  readonly [projectBrand]: ProjectSource;
  readonly kind: ProjectSource["kind"];
}

/**
 * A git work tree as the project: the working tree as the user's git sees it
 * (tracked plus untracked-not-ignored files, the edited bytes, not a commit),
 * byte-copied into a run directory. Ignored paths stay out unless named in
 * `includeIgnored`.
 *
 * @public
 */
export function repo(dir: string, opts: RepoOptions = {}): Project {
  return mint({
    kind: "repo",
    dir,
    includeIgnored: opts.includeIgnored ?? [],
    overlay: opts.overlay ?? {},
    ...(opts.ref === undefined ? {} : { ref: opts.ref }),
  });
}

/**
 * A small world of its own as the project: each key is a path relative to
 * the copy root, each value the file's text.
 *
 * @public
 */
export function fixture(files: Readonly<Record<string, string>>): Project {
  return mint({ kind: "fixture", files: { ...files } });
}

function mint(source: ProjectSource): Project {
  return Object.freeze({ [projectBrand]: source, kind: source.kind });
}

/** Whether `x` is a minted {@link Project} (a JS caller may hand anything in). */
export function isProject(x: unknown): x is Project {
  return typeof x === "object" && x !== null && projectBrand in x;
}

/** What `p` was minted from. */
export function projectSource(p: Project): ProjectSource {
  return p[projectBrand];
}

/**
 * An extension loaded for one run beside the project — a Claude Code plugin
 * dir. `kind` is the adapter's own word, from its `harnessTest.extensionKinds`.
 * The dir is snapshotted the same way as a `repo()` project, never loaded in
 * place.
 *
 * @public
 */
export interface Extension<K extends string = string> {
  readonly kind: K;
  readonly dir: string;
  /** Ignored paths of the extension's own work tree to carry, as in {@link RepoOptions}. */
  readonly includeIgnored?: readonly string[];
}
