/**
 * The environment a child agent run inherits — the one place the runners turn
 * a caller's `process.env` into a spawn env.
 *
 * Two shapes, both driven by the harness's declared {@link RunEnvPolicy}:
 *
 * - SCRUBBED (`scrubbedRunEnv`): a throwaway HOME/TMPDIR, the OS essentials, the
 *   harness's declared auth, and the caller's own named extras. Everything else
 *   is dropped. The eval tier's `env: { kind: "local", inherit: "none" }`, the
 *   harness tier's unconfined run (without the auth) and the preflight of
 *   `experimental_outputStyleArms` use it.
 * - INHERITED (`withoutSessionIdentity`): the caller's env as-is, minus the
 *   harness's declared session identity. The eval tier's `inherit: "all"` and
 *   the Claude Code `measureTriggerRate` run use it.
 *
 * In both, the parent session's identity never reaches the child. The core
 * names no harness: which variables are auth and which are identity is the
 * adapter's declaration.
 *
 * Pure — no fs, no spawn.
 */
import * as Result from "effect/Result";

import type { ContainerOptions } from "./container.js";
import type {
  KeptHomeFile,
  RunEnvPolicy,
  SanitizedHomeFile,
} from "./runtime.js";

type EnvLike = Readonly<Record<string, string | undefined>>;

/**
 * What ANY spawned process needs to function, whatever the harness: resolve
 * binaries (`PATH`) and keep the locale and terminal (`LANG`, `LC_*`, `TERM`).
 * The sandbox's own environment (`srtEnv` in `src/core/srt-policy.ts`) is a
 * separate, smaller set.
 */
export const OS_ESSENTIAL_ENV: readonly string[] = ["PATH", "LANG", "TERM"];
const OS_ESSENTIAL_PREFIXES: readonly string[] = ["LC_"];

/**
 * Build a SCRUBBED run environment: a NEW env with `HOME`/`TMPDIR` set to the
 * throwaway `opts.home`, the {@link OS_ESSENTIAL_ENV}, the harness's
 * `policy.keep`, and the caller's `opts.allow`, taken from `base`. Everything
 * else is dropped, and `policy.sessionIdentity` is dropped even when listed in
 * `keep` or `allow`.
 *
 * Without a policy only the essentials pass: right for a run against a scripted
 * mock, which needs no auth.
 */
export function scrubbedRunEnv(
  base: EnvLike,
  opts: {
    readonly home: string;
    readonly policy?: RunEnvPolicy;
    readonly allow?: readonly string[];
  },
): Readonly<Record<string, string>> {
  const identity = new Set(opts.policy?.sessionIdentity ?? []);
  const exact = new Set([
    ...OS_ESSENTIAL_ENV,
    ...(opts.policy?.keep ?? []),
    ...(opts.allow ?? []),
  ]);
  const passes = (k: string): boolean =>
    !identity.has(k) &&
    (exact.has(k) || OS_ESSENTIAL_PREFIXES.some((p) => k.startsWith(p)));
  return {
    ...defined(base, passes),
    // Last, so they win over anything passed through.
    HOME: opts.home,
    TMPDIR: opts.home,
  };
}

/**
 * The caller's env with the harness's declared session identity removed — the
 * INHERITED shape. Unset (`undefined`) values are dropped too, so the result is
 * a plain spawn env. Without a policy nothing is removed.
 */
export function withoutSessionIdentity(
  base: EnvLike,
  policy?: RunEnvPolicy,
): Readonly<Record<string, string>> {
  const identity = new Set(policy?.sessionIdentity ?? []);
  return defined(base, (k) => !identity.has(k));
}

/**
 * Variables that point a client at a CA bundle. A confined run reaches the
 * model through testbud's proxy and, behind a corporate proxy, that proxy's
 * own; a proxy that decrypts HTTPS signs with a CA only these name, so a run
 * without them fails its TLS handshake. They name files, never hold secrets.
 */
export const CA_PATH_ENV: readonly string[] = [
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
];

/** The {@link CA_PATH_ENV} variables `base` sets, for a built environment. */
export function caPathEnv(base: EnvLike): Readonly<Record<string, string>> {
  return defined(base, (k) => CA_PATH_ENV.includes(k) && base[k] !== "");
}

/**
 * What a built environment takes from the host: with a network (`record` or
 * `allow`), the {@link CA_PATH_ENV} variables, since behind a proxy that signs
 * with its own CA an allowed host fails its TLS handshake without them; with
 * none, nothing.
 */
export function builtBaseEnv(
  network: { readonly kind: string },
  host: EnvLike,
): Readonly<Record<string, string>> {
  const networked = network.kind === "record" || network.kind === "allow";
  return networked ? caPathEnv(host) : {};
}

// Lives in the light module the adapter registry loads (a compiled hook's path
// reaches the registry and must not load `effect`, which this file imports).
export { keptHomePaths } from "./harness-secrets.js";

/**
 * The copy a throwaway HOME gets of one kept file: as it is for a plain path,
 * as its sanitiser returns it (or refuses it) otherwise. Async because the
 * sanitiser is loaded on first use (see {@link KeptHomeFile}).
 */
export async function keptHomeCopy(
  file: KeptHomeFile,
  contents: string,
  at: { readonly nowMs: number; readonly budgetMs: number },
): Promise<SanitizedHomeFile> {
  if (typeof file === "string") return { kind: "copy", contents };
  const sanitize = await file.sanitizer();
  return sanitize(contents, at);
}

function defined(
  base: EnvLike,
  keep: (name: string) => boolean,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(base).filter(
      (e): e is [string, string] => e[1] !== undefined && keep(e[0]),
    ),
  );
}

// --- the run environment a spec declares ----------------------------------------

/**
 * Files to write under a throwaway HOME: HOME-relative POSIX path → contents.
 *
 * @public
 */
export type HomeFiles = Readonly<Record<string, string>>;

/**
 * Where a throwaway HOME's starting contents come from. A FILE map, so an empty
 * directory cannot be expressed — Claude Code's startup housekeeping removes
 * empty task directories, and a seed that could hold one would lose it.
 *
 * @public
 */
export interface HomeSeed {
  readonly kind: "files";
  readonly files: HomeFiles;
}

/**
 * A run in its own container per attempt: the same throwaway HOME and scrubbed
 * environment as `{ kind: "local", inherit: "none" }` (seeded from `home`, then
 * given the harness's own auth files), plus the {@link ContainerOptions} that
 * cannot break the containment. It has no `inherit`: a container never sees
 * your real HOME or environment.
 *
 * @public
 */
export interface DockerRunEnv extends ContainerOptions {
  readonly kind: "docker";
  readonly home?: HomeSeed;
}

/**
 * Where a run executes. `home` exists only where the HOME is a throwaway one:
 * there is no way to write "seed my real HOME", and no way to put a container
 * around your real one.
 *
 * - `{ kind: "local", inherit: "all", reason }` — your real HOME and
 *   environment, minus the parent session's identity, on your machine. `reason`
 *   says why, and is printed with the report.
 * - `{ kind: "local", inherit: "none", home? }` — a throwaway HOME (seeded from
 *   `home`, then given the harness's own auth files) and a scrubbed
 *   environment, on your machine.
 * - `{ kind: "docker", home?, …options }` — the same throwaway HOME and
 *   environment, in a fresh container per attempt, stopped before the attempt
 *   is scored.
 *
 * `{ kind: "inherit" }` and `{ kind: "ephemeral" }` still parse, as the first
 * two, and print one deprecation warning naming the new spelling.
 *
 * @public
 */
export type RunEnv =
  | {
      readonly kind: "local";
      readonly inherit: "all";
      readonly reason: string;
    }
  | {
      readonly kind: "local";
      readonly inherit: "none";
      readonly home?: HomeSeed;
    }
  | DockerRunEnv
  | /** @deprecated Use `{ kind: "local", inherit: "all", reason }`. */ {
      readonly kind: "inherit";
      readonly reason: string;
    }
  | /** @deprecated Use `{ kind: "local", inherit: "none", home? }`. */ {
      readonly kind: "ephemeral";
      readonly home?: HomeSeed;
    };

/**
 * A {@link RunEnv} after the parse: only the current spellings. Everything past
 * the parse boundary takes this, so no code can branch on a deprecated kind.
 */
export type NormalizedRunEnv = Exclude<
  RunEnv,
  { readonly kind: "inherit" | "ephemeral" }
>;

/** A run on your machine: one of the two `local` cases. */
export type LocalRunEnv = Extract<NormalizedRunEnv, { readonly kind: "local" }>;

/** The current spelling of `env`, the deprecated `inherit`/`ephemeral` included. */
export function normalizeRunEnv(env: RunEnv): NormalizedRunEnv {
  switch (env.kind) {
    case "inherit":
      return { kind: "local", inherit: "all", reason: env.reason };
    case "ephemeral":
      return env.home === undefined
        ? { kind: "local", inherit: "none" }
        : { kind: "local", inherit: "none", home: env.home };
    case "local":
    case "docker":
      return env;
  }
}

/** The HOME a run gets: a throwaway one, seeded from `seed`, or your real one. */
export type RunHome =
  | { readonly kind: "throwaway"; readonly seed: HomeSeed | undefined }
  | { readonly kind: "real" };

/** Which HOME `env` runs with. The one place that decides it. */
export function runHome(env: NormalizedRunEnv): RunHome {
  switch (env.kind) {
    case "docker":
      return { kind: "throwaway", seed: env.home };
    case "local":
      return localHome(env);
  }
}

function localHome(env: LocalRunEnv): RunHome {
  switch (env.inherit) {
    case "none":
      return { kind: "throwaway", seed: env.home };
    case "all":
      return { kind: "real" };
  }
}

/** One file a seed writes, HOME-relative. */
export interface HomeFile {
  readonly path: string;
  readonly contents: string;
}

/** The files a seed writes, sorted by path — or why the seed is refused. */
export type HomePlan = Result.Result<readonly HomeFile[], string>;

/** Why `path` cannot be a HOME-relative seed path, or undefined when it can. */
function seedPathProblem(
  path: string,
  keepHomeFiles: readonly string[],
): string | undefined {
  if (path === "") return "an empty path";
  if (path.startsWith("/") || path.includes("\\"))
    return `${JSON.stringify(path)} is not a HOME-relative POSIX path`;
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".."))
    return `${JSON.stringify(path)} must stay inside HOME and be spelled plainly (no "", ".", or ".." segments)`;
  if (keepHomeFiles.includes(path))
    return `${JSON.stringify(path)} is the harness's own auth file, which the run copies in itself; a seed may not replace it`;
  return undefined;
}

/**
 * The pairs that cannot both exist: one path written as a FILE while another
 * needs it to be a DIRECTORY (`a` and `a/b`). Over the seed's paths and the
 * harness's auth files, as a seed file standing on an auth file's parent
 * (`.claude`) would fail the same way. Auth files among themselves are the
 * harness's own business. Without this the run fails mid-trial with a raw
 * `EEXIST`/`ENOTDIR`, after the trial's directories were built.
 */
function seedConflicts(
  paths: readonly string[],
  keepHomeFiles: readonly string[],
): readonly string[] {
  const isSeed = (p: string): boolean => paths.includes(p);
  const label = (p: string): string =>
    isSeed(p)
      ? JSON.stringify(p)
      : `${JSON.stringify(p)} (the harness's own auth file)`;
  const all = [...paths, ...keepHomeFiles];
  return all.flatMap((file) =>
    all
      .filter((under) => under.startsWith(`${file}/`))
      .filter((under) => isSeed(file) || isSeed(under))
      .map(
        (under) =>
          `${label(file)} is written as a file but ${label(under)} needs it to be a directory`,
      ),
  );
}

/**
 * Validate a seed and list the files it writes. Pure. `keepHomeFiles` are the
 * harness's auth files (`RunEnvPolicy.keepHomeFiles`), copied in after the seed.
 */
export function planHome(
  seed: HomeSeed | undefined,
  keepHomeFiles: readonly string[],
  // eslint-disable-next-line functional/prefer-immutable-types -- effect/Result is a library class instance; its shape is not ours to freeze.
): HomePlan {
  if (seed === undefined) return Result.succeed([]);
  const paths = Object.keys(seed.files).sort();
  if (paths.length === 0)
    return Result.fail(
      "a files seed with no files — omit `home` for an empty HOME",
    );
  const problems = paths.flatMap((p) => {
    const why = seedPathProblem(p, keepHomeFiles);
    return why === undefined ? [] : [why];
  });
  // Conflicts are read over well-formed paths only: a "" or "/x" would pair with everything.
  const refusals =
    problems.length > 0 ? problems : seedConflicts(paths, keepHomeFiles);
  if (refusals.length > 0) return Result.fail(refusals.join("; "));
  return Result.succeed(
    paths.map((path) => ({ path, contents: seed.files[path] ?? "" })),
  );
}
