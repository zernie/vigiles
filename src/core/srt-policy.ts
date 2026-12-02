/**
 * The pure half of the macOS confinement backend: what vigiles asks
 * `@anthropic-ai/sandbox-runtime` (srt) for, and how it tells "the command ran"
 * from "srt itself failed". The process half is `src/host/srt.io.ts`.
 *
 * 🔴 THE READ POLICY IS A NAMED SECRET SET, NOT "DENY $HOME". On a Mac the repo,
 * the plugin under test, nvm's `node` and the `claude` install usually all live
 * under `$HOME`. Denying the whole of it makes a hook's own script unreadable:
 * `python3 ~/proj/hooks/guard.py` exits 2, which is the harness's DENY code, so a
 * guard that ALLOWS is scored as a block (reproduced through srt 0.0.83 in the
 * #802 plan review). So the rest of the disk stays readable, the same reach as
 * the Linux backend's `--ro-bind / /`, and these credential stores are denied on
 * top of it. The Linux backend denies none of them today.
 *
 * 🔴 SRT'S OWN FAILURE IS NOT A HOOK RESULT. srt prints its own error and exits 1
 * when it cannot start (a bad settings file, a proxy that cannot bind), and the
 * command never runs. Exit 1 is also an ordinary non-blocking hook failure, so
 * the two would read the same. The wrapper below writes a marker file as its
 * first act inside the sandbox; no marker means the command never launched.
 */
import { join } from "node:path";

/**
 * Credential stores under the real HOME that a confined command may not read,
 * for every harness. Each harness adds its own (its `keepHomeFiles`), passed in
 * as `harnessSecrets`, because core does not spell a harness's paths.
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
];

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
}

/**
 * Settings for one confined run: no direct network (only, when `proxyPort` is
 * set, through vigiles's own proxy), writes only to `writable`, and
 * reads denied for the credential stores under `realHome`. Paths are absolute
 * because the confined command's HOME is a fresh empty directory, so a `~` in
 * the file would point at the wrong place.
 */
export function srtSettings(opts: {
  readonly realHome: string;
  readonly writable: readonly string[];
  readonly harnessSecrets: readonly string[];
  /** When set, every proxied request goes to vigiles's egress proxy on this host port. */
  readonly proxyPort?: number;
}): SrtSettings {
  const network = { allowedDomains: [], deniedDomains: [] };
  return {
    network:
      opts.proxyPort === undefined
        ? network
        : { ...network, httpProxyPort: opts.proxyPort },
    filesystem: {
      denyRead: [...SECRET_HOME_PATHS, ...opts.harnessSecrets].map((p) =>
        join(opts.realHome, p),
      ),
      allowWrite: [...opts.writable],
      denyWrite: [],
    },
  };
}

/**
 * The environment the confined command starts from: built, never inherited.
 * srt does not clear the caller's environment, so anything passed here reaches
 * the command; host secrets are kept out by never copying `process.env`. srt
 * then adds its own proxy variables. `extra` is the caller's `opts.env`, added
 * last, as the Linux backend adds it back after `--clearenv`.
 */
export function srtEnv(opts: {
  readonly path: string;
  readonly home: string;
  readonly tmp: string;
  readonly marker: string;
  readonly command: string;
  readonly extra: Readonly<Record<string, string>>;
}): Readonly<Record<string, string>> {
  return {
    PATH: opts.path,
    HOME: opts.home,
    TMPDIR: opts.tmp,
    ...opts.extra,
    VIG_SRT_LAUNCHED: opts.marker,
    VIG_SRT_TMP: opts.tmp,
    VIG_SRT_CMD: opts.command,
  };
}

/**
 * The script srt runs: write the launch marker, then run the command in a
 * fresh shell so its exit code is the run's. The command and the paths come in
 * through the environment, so nothing here is quoted by hand.
 *
 * It also undoes two things srt sets, for the command and every child:
 * - TMPDIR: srt points it at a fixed path that is read-only on Linux, so the
 *   run's own scratch tmp is put back (the port promises a fresh TMPDIR).
 * - `no_proxy`/`NO_PROXY`: srt lists the loopback names, so a client would
 *   skip the proxy for them and land on the sandbox's own empty loopback,
 *   unrecorded. Without them every request goes through vigiles's proxy,
 *   which is how an allowed `127.0.0.1:<port>` reaches the host.
 */
export const SRT_LAUNCH_SCRIPT =
  ': > "$VIG_SRT_LAUNCHED" && export TMPDIR="$VIG_SRT_TMP" && ' +
  'unset VIG_SRT_LAUNCHED VIG_SRT_TMP no_proxy NO_PROXY && exec sh -c "$VIG_SRT_CMD"';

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
