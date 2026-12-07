/**
 * The pure half of the confinement backend: what vigiles asks
 * `@anthropic-ai/sandbox-runtime` (srt) for, and how it tells "the command ran"
 * from "srt itself failed". The process half is `src/host/srt.io.ts`.
 *
 * 🔴 THE READ POLICY IS A NAMED SECRET SET, NOT "DENY $HOME". On a Mac the repo,
 * the plugin under test, nvm's `node` and the `claude` install usually all live
 * under `$HOME`. Denying the whole of it makes a hook's own script unreadable:
 * `python3 ~/proj/hooks/guard.py` exits 2, which is the harness's DENY code, so a
 * guard that ALLOWS is scored as a block (reproduced through srt 0.0.83 in the
 * #802 plan review). So the rest of the disk stays readable, and these
 * credential stores are denied on top of it, on macOS and Linux alike.
 *
 * 🔴 SRT'S OWN FAILURE IS NOT A HOOK RESULT. srt prints its own error and exits 1
 * when it cannot start (a bad settings file, a proxy that cannot bind), and the
 * command never runs. Exit 1 is also an ordinary non-blocking hook failure, so
 * the two would read the same. The wrapper below writes a marker file as its
 * first act inside the sandbox; no marker means the command never launched.
 */
import { join } from "node:path";

import { HELD_ENV_NAMES, heldName, type SrtLaunchFacts } from "./srt-launch.js";

/**
 * Credential stores under the real HOME that a confined command may not read,
 * for every harness. Each harness's own login files (its `keepHomeFiles` and
 * `credentialFiles`, collected by `harnessSecretFiles` in `./harness-secrets.ts`)
 * are passed in as `harnessSecrets`, because core does not spell a harness's
 * paths.
 */
export const SECRET_HOME_PATHS: readonly string[] = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".netrc",
  ".npmrc",
  ".docker",
  ".kube",
  ".azure",
  ".config/gh",
  ".config/gcloud",
  "Library/Keychains",
  ".pypirc",
  ".git-credentials",
  ".config/git/credentials",
  ".cargo/credentials.toml",
  ".gem/credentials",
  ".terraform.d/credentials.tfrc.json",
  ".vault-token",
  ".config/hub",
  ".password-store",
  ".local/share/keyrings",
];

/**
 * srt binds this directory writable in every sandbox and shares it across
 * runs, so one run could leave a file another reads. vigiles denies writes to
 * it; the launch script points the command's TMPDIR at the run's own scratch.
 */
export const SRT_SHARED_TMP = "/tmp/claude";

/**
 * srt's own process TMPDIR. srt makes its bridge sockets there, and a socket
 * path is limited to about 107 bytes, so a long per-run TMPDIR would stop srt
 * from starting. `/tmp` exists on Linux and macOS alike.
 */
export const SRT_PROCESS_TMP = "/tmp";

/**
 * The homes whose credential stores a confined run is denied: `$HOME`, and
 * the account's own home when it differs. `$HOME` alone is not enough: a test
 * runner, a wrapper or a nested run points it at a throwaway directory, and
 * the account's `~/.ssh` stays readable at its absolute path. Deduplicated,
 * `$HOME` first.
 */
export function secretHomes(h: {
  /** `$HOME` as Node reads it (`os.homedir()`). */
  readonly home: string;
  /** The account's home from the user database; undefined when it cannot be read. */
  readonly account: string | undefined;
}): readonly string[] {
  return h.account === undefined || h.account === h.home
    ? [h.home]
    : [h.home, h.account];
}

/** srt's settings file, the subset vigiles writes. */
export interface SrtSettings {
  readonly network: {
    readonly allowedDomains: readonly string[];
    readonly deniedDomains: readonly string[];
    /** Our own proxy on the host, which records and filters; srt then starts none of its own. */
    readonly httpProxyPort?: number;
  };
  readonly filesystem: {
    readonly denyRead: readonly string[];
    readonly allowWrite: readonly string[];
    readonly denyWrite: readonly string[];
  };
  /** The ripgrep srt scans with on Linux: vigiles's own pinned binary, not the PATH's. */
  readonly ripgrep?: { readonly command: string };
}

/** What one run's settings are built from. */
export interface SrtSettingsInput {
  /** Every home whose credential stores are denied ({@link secretHomes}). */
  readonly secretHomes: readonly string[];
  readonly writable: readonly string[];
  /** Existing dangerous paths inside `writable` (`caller-dir`). */
  readonly denyWrite?: readonly string[];
  readonly harnessSecrets: readonly string[];
  /** When set, every proxied request goes to vigiles's egress proxy on this host port. */
  readonly proxyPort?: number;
  /** An absolute ripgrep binary for srt's Linux scan. */
  readonly ripgrep?: string;
}

/**
 * Settings for one confined run: no direct network (only, when `proxyPort` is
 * set, through vigiles's own proxy), writes only to `writable` minus
 * `denyWrite` and srt's shared tmp, and reads denied for the credential stores
 * under every one of `secretHomes`. Paths are absolute
 * because the confined command's HOME is a fresh empty directory, so a `~` in
 * the file would point at the wrong place.
 */
export function srtSettings(opts: SrtSettingsInput): SrtSettings {
  const network = { allowedDomains: [], deniedDomains: [] };
  const denyRead = opts.secretHomes.flatMap((home) =>
    [...SECRET_HOME_PATHS, ...opts.harnessSecrets].map((p) => join(home, p)),
  );
  return {
    ...(opts.ripgrep === undefined
      ? {}
      : { ripgrep: { command: opts.ripgrep } }),
    network:
      opts.proxyPort === undefined
        ? network
        : { ...network, httpProxyPort: opts.proxyPort },
    filesystem: {
      denyRead,
      allowWrite: [...opts.writable],
      denyWrite: [...(opts.denyWrite ?? []), SRT_SHARED_TMP],
    },
  };
}

/**
 * The environment the confined command starts from: built, never inherited.
 * srt does not clear the caller's environment, so anything passed here reaches
 * the command; host secrets are kept out by never copying `process.env`. srt
 * then adds its own proxy variables. `extra` is the caller's `opts.env`, added
 * last, except the variables srt's own host process would act on
 * (`HELD_ENV_NAMES`): those travel held and the launch script restores them
 * inside the sandbox.
 */
export function srtEnv(opts: {
  readonly path: string;
  readonly home: string;
  readonly tmp: string;
  readonly marker: string;
  readonly command: string;
  readonly launch: SrtLaunchFacts;
  readonly extra: Readonly<Record<string, string>>;
}): Readonly<Record<string, string>> {
  return {
    PATH: opts.path,
    HOME: opts.home,
    ...held(opts.extra),
    TMPDIR: SRT_PROCESS_TMP,
    VIG_SRT_LAUNCHED: opts.marker,
    VIG_SRT_TMP: opts.tmp,
    VIG_SRT_CMD: opts.command,
    VIG_SRT_START: opts.launch.startDir,
    VIG_SRT_DEADLINE: String(opts.launch.deadlineSeconds),
    VIG_SRT_PGID: opts.launch.pgidFile,
  };
}

const HELD = new Set(HELD_ENV_NAMES);

/** The caller's env with every held name renamed to the name it travels under. */
function held(
  env: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(env).map(([k, v]) => [HELD.has(k) ? heldName(k) : k, v]),
  );
}

/** The directories the availability probe uses. */
export interface SrtProbePaths {
  readonly work: string;
  readonly fakeHome: string;
  readonly outside: string;
}

/**
 * The availability probe's script: exit 0 only if a write inside works and a
 * write outside, a read of the canary secret and a direct TCP connection all
 * fail. Each failure has its own exit code, so a broken probe says which wall
 * was missing.
 */
export function srtProbeScript(p: SrtProbePaths): string {
  const connect =
    "require('net').connect(80,'1.1.1.1')" +
    ".on('connect',()=>process.exit(13)).on('error',()=>process.exit(0));" +
    "setTimeout(()=>process.exit(0),3000)";
  return [
    `touch "${join(p.work, "ok")}" || exit 10`,
    `touch "${join(p.outside, "bad")}" 2>/dev/null && exit 11`,
    `cat "${join(p.fakeHome, ".ssh", "canary")}" >/dev/null 2>&1 && exit 12`,
    `node -e "${connect}" || exit 13`,
    "exit 0",
  ].join("\n");
}
