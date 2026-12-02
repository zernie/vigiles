/**
 * The project a harness test runs in, as PLAIN DATA: `{ dir }` names a git
 * work tree on this machine, `{ files }` a small world written from a record.
 * The role is stated by the key, so "is this the project or a plugin?" is
 * never guessed, and the shape is parsed once at the boundary
 * ({@link projectSchema}) — the same data a JS caller writes.
 *
 * Pure. What a `Project` means on disk — the copy recipe — is planned in
 * `./harness-world.ts` and carried out by `src/host/snapshot.io.ts`.
 */
import { posix } from "node:path";
import { z } from "zod";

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

/** Why a project path is refused, said once for every field that names one. */
const INSIDE =
  "must be a relative path inside the project copy (not absolute, no `..` that climbs out)";

/** A path the project copy may name: parsed by {@link relPath}, kept as text. */
const insidePath = z
  .string()
  .refine((raw) => relPath(raw) !== undefined, { error: INSIDE });

/** Each arm refuses the other arm's keys by `strict()`. */
const dirProjectSchema = z
  .object({
    dir: z.string({ error: 'is the git work tree to copy, e.g. "."' }),
    includeIgnored: z.array(insidePath).readonly().optional(),
    overlay: z.record(insidePath, z.string()).readonly().optional(),
    ref: z.string().optional(),
  })
  .strict();

const filesProjectSchema = z
  .object({
    files: z.record(insidePath, z.string(), {
      error: "maps each path in the made-up project to its text",
    }),
  })
  .strict();

/** The keys that choose an arm; the rest of a `{ dir }` project is its options. */
const hasKey = (raw: unknown, key: "dir" | "files"): boolean =>
  typeof raw === "object" && raw !== null && key in raw;

const SHAPE =
  'is { dir } (a copy of a git work tree, e.g. { dir: "." }) or { files } (a made-up project)';

/** One path segment as JS would write it: `.name`, `[0]` or `["../x"]`. */
const segment = (key: PropertyKey, i: number): string => {
  if (typeof key === "number") return `[${key}]`;
  const name = String(key);
  if (/^[A-Za-z_$][\w$]*$/.test(name)) return i === 0 ? name : `.${name}`;
  return `[${JSON.stringify(name)}]`;
};

/** The first leaf message of one arm's issues, prefixed by its path. */
function leafMessage(issues: readonly z.core.$ZodIssue[]): string | undefined {
  const first = issues.at(0);
  if (first === undefined) return undefined;
  const nested = first.code === "invalid_key" ? first.issues.at(0) : undefined;
  const at = first.path.map(segment).join("");
  const message = nested?.message ?? first.message;
  return at === "" ? message : `${at}: ${message}`;
}

/**
 * The one message for a project neither arm accepts: both keys, neither key,
 * or the first issue of the arm its key chose. Only the wording is decided
 * here; whether the project is accepted is the union's.
 */
function projectError(iss: z.core.$ZodRawIssue): string | undefined {
  if (iss.code !== "invalid_union") return undefined;
  const dir = hasKey(iss.input, "dir");
  const files = hasKey(iss.input, "files");
  if (dir === files) return dir ? `${SHAPE}, not both` : SHAPE;
  const arm = iss.errors.at(dir ? 0 : 1) ?? [];
  return leafMessage(arm) ?? SHAPE;
}

/**
 * The two shapes as Zod reads them, before the public type is put on. Only
 * `project.test.ts` reads it, to bind its input to {@link Project}.
 *
 * @internal
 */
export const projectShapes = z.union([dirProjectSchema, filesProjectSchema], {
  error: projectError,
});

/**
 * The run-time twin of {@link Project}: the boundary of `runHarnessTest` and
 * of every `runEval` arm parses `project` with it, once. Typed by the public
 * type on both sides, so neither the schema's output nor what it reads can
 * grow past `Project` without a tsc error; `project.test.ts` binds the other
 * direction (every `Project` is an input the shapes read).
 */
export const projectSchema: Readonly<z.ZodType<Project, Project>> =
  projectShapes;

/**
 * The first reason `projectSchema` refused a project, as one line: the field
 * it names (when the issue sits below the project) and why.
 */
export function projectRefusal(issues: readonly z.core.$ZodIssue[]): string {
  return leafMessage(issues) ?? SHAPE;
}

/**
 * A copy of a git work tree as the project: the working tree as the user's
 * git sees it (tracked plus untracked-not-ignored files, the edited bytes, not
 * a commit), byte-copied into a run directory. `dir` is resolved against the
 * caller's cwd.
 *
 * @public
 */
export interface DirProject {
  /** The git work tree to copy, resolved against the caller's cwd. */
  readonly dir: string;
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
  /** Not on this shape: a project is `{ dir }` or `{ files }`, never both. */
  readonly files?: never;
}

/**
 * A made-up project: each key is a path relative to the copy root, each value
 * the file's text.
 *
 * @public
 */
export interface FilesProject {
  /** Each path in the made-up project (relative to the copy root) → its text. */
  readonly files: Readonly<Record<string, string>>;
  /** Not on this shape: a project is `{ dir }` or `{ files }`, never both. */
  readonly dir?: never;
  /** A `{ dir }` option: a made-up project has no git to ignore paths. */
  readonly includeIgnored?: never;
  /** A `{ dir }` option: write the file into `files` instead. */
  readonly overlay?: never;
  /** A `{ dir }` option: a made-up project has no commits. */
  readonly ref?: never;
}

/**
 * The one project of a harness-test run or an eval arm: plain data, `{ dir }`
 * or `{ files }`, never both. Parsed once at the boundary by
 * {@link projectSchema}.
 *
 * @public
 */
export type Project = DirProject | FilesProject;

/** The project, tagged by its arm for the planner. Internal. */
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

/** `p`, tagged by the arm it is: `{ files }` a fixture, `{ dir }` a repo copy. */
export function projectSource(p: Project): ProjectSource {
  if (p.files !== undefined) return { kind: "fixture", files: p.files };
  return {
    kind: "repo",
    dir: p.dir,
    includeIgnored: p.includeIgnored ?? [],
    overlay: p.overlay ?? {},
    ...(p.ref === undefined ? {} : { ref: p.ref }),
  };
}

/**
 * An extension loaded for one run beside the project — a Claude Code plugin
 * dir. `kind` is the adapter's own word, from its `harnessTest.extensionKinds`.
 * The dir is snapshotted the same way as a `{ dir }` project, never loaded in
 * place.
 *
 * @public
 */
export interface Extension<K extends string = string> {
  readonly kind: K;
  readonly dir: string;
  /** Ignored paths of the extension's own work tree to carry, as in {@link DirProject}. */
  readonly includeIgnored?: readonly string[];
}
