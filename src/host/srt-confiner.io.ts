/**
 * The confinement port (`src/core/confine.ts`) implemented on
 * `@anthropic-ai/sandbox-runtime` (srt): Seatbelt on macOS, bubblewrap on
 * Linux. One backend for every OS and both tiers.
 *
 * The network goes through vigiles's own egress proxy on the host, handed to
 * srt as `httpProxyPort`: srt then starts no proxy of its own, so every
 * proxied request reaches ours, which records it and allows only the listed
 * hosts. Under `none` no proxy runs and srt gets no network at all.
 *
 * The proxy is injected (`EgressProxyStarter`), so this file does not depend
 * on how it is built, and a test can hand in a fake.
 */
import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { pick } from "remeda";

import {
  diffTrees,
  type ConfineNetwork,
  type ConfineRequest,
  type ConfineResult,
  type ConfinedEgress,
  type Confiner,
} from "../core/confine.js";
import type { HarnessSecretFiles } from "../core/harness-secrets.js";
import { secretHomes } from "../core/srt-policy.js";
import { makeTmpDir } from "../core/tmp-root.js";
import {
  createdDangerous,
  place,
  writableOf,
  type Placement,
} from "./run-placement.io.js";
import { stopOnSignal } from "./srt-launch.io.js";
import {
  runSrt,
  runSrtSync,
  type SrtRun,
  type SrtRunResult,
} from "./srt.io.js";

/** A running egress proxy: its port, what it saw so far, and how to stop it. */
export interface EgressProxyHandle {
  readonly port: number;
  readonly attempts: () => readonly ConfinedEgress[];
  readonly stop: () => void;
}

/** Start the egress proxy for one run; `allow` empty means record-only. */
export type EgressProxyStarter = (p: {
  readonly ioDir: string;
  readonly allow: readonly string[];
}) => EgressProxyHandle;

/** What the srt confiner needs from the machine. */
export interface SrtConfinerDeps {
  readonly cli: string;
  readonly path: string;
  /** Every home whose credential stores are denied (`secretHomes`). */
  readonly secretHomes: readonly string[];
  /** Every registered harness's login files, relative to HOME (`registeredHarnessSecrets`). */
  readonly harnessSecrets: HarnessSecretFiles;
  readonly startProxy: EgressProxyStarter;
}

type Signature = readonly (readonly [string, string])[];

/** One entry's signature: a link by itself (never followed), a dir by its contents. */
function signatureOf(full: string, rel: string): Signature {
  try {
    const st = lstatSync(full);
    return st.isDirectory()
      ? walkTree(full, rel)
      : [[rel, `${String(st.size)}:${String(st.mtimeMs)}`]];
  } catch {
    return []; // removed mid-walk
  }
}

function walkTree(dir: string, rel: string): Signature {
  try {
    return readdirSync(dir).flatMap((name) =>
      signatureOf(join(dir, name), rel ? `${rel}/${name}` : name),
    );
  } catch {
    return [];
  }
}

/**
 * Map every file under `dir` to a content signature (size:mtime), recursively.
 * A link is one entry and is never followed, so a dangling link costs nothing
 * and a link out of the tree is not walked.
 */
export function snapshotTree(dir: string): Readonly<Record<string, string>> {
  return Object.fromEntries(walkTree(dir, ""));
}

/** The hosts the proxy allows; `none` starts no proxy. */
function proxyAllowList(net: ConfineNetwork): readonly string[] | undefined {
  switch (net.kind) {
    case "none":
      return undefined;
    case "record":
      return [];
    case "allow":
      return net.hosts;
  }
}

/**
 * Names the sandbox sets, which an inherited environment must not replace:
 * the temp directory is the run's own. `HOME` and `PATH` are inherited on
 * purpose: your own code reads your git and tool config as it does outside,
 * and a write to the real HOME is refused by the sandbox, not hidden in a
 * scratch HOME where a hook that needs it would look healthy.
 */
const BUILT_NAMES = new Set(["TMPDIR", "TMP", "TEMP"]);

/** The host's own environment, for the caller's own code (`baseEnv: "inherited"`). */
function inheritedEnv(): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(process.env).flatMap(([k, v]) =>
      v === undefined || BUILT_NAMES.has(k) ? [] : [[k, v] as const],
    ),
  );
}

/** Everything one run holds while it runs, released by `release`. */
interface RunScope {
  readonly ioDir: string;
  readonly placement: Placement;
  readonly before: Readonly<Record<string, string>>;
  readonly proxy: EgressProxyHandle | undefined;
  readonly run: SrtRun;
}

function runEnv(
  req: ConfineRequest,
  proxied: boolean,
): Readonly<Record<string, string>> {
  const base = req.baseEnv === "inherited" ? inheritedEnv() : {};
  // Node's fetch ignores the proxy variables srt sets unless told to read
  // them; without this a hook's fetch() would bypass our proxy, unrecorded.
  const proxy: Readonly<Record<string, string>> = proxied
    ? { NODE_USE_ENV_PROXY: "1" }
    : {};
  return { ...base, ...proxy, ...req.env };
}

/** srt's inputs for one placed run. */
function srtRunFor(
  deps: SrtConfinerDeps,
  req: ConfineRequest,
  ctx: {
    readonly ioDir: string;
    readonly placement: Placement;
    readonly proxyPort: number | undefined;
  },
): SrtRun {
  return {
    ...pick(deps, ["cli", "path", "secretHomes", "harnessSecrets"]),
    command: req.command,
    stdin: req.stdin,
    startDir: ctx.placement.startDir,
    writable: [...ctx.placement.writable, ...(req.extraWritable ?? [])],
    denyWrite: ctx.placement.denyWrite,
    ioDir: join(ctx.ioDir, "io"),
    env: runEnv(req, ctx.proxyPort !== undefined),
    home: req.home,
    timeoutMs: req.timeoutMs,
    proxyPort: ctx.proxyPort,
  };
}

function startProxyFor(
  deps: SrtConfinerDeps,
  req: ConfineRequest,
  ioDir: string,
): EgressProxyHandle | undefined {
  const allow = proxyAllowList(req.network);
  return allow === undefined ? undefined : deps.startProxy({ ioDir, allow });
}

/** The scope in `ioDir`. The proxy starts last: nothing after it can throw. */
function scopeIn(
  deps: SrtConfinerDeps,
  req: ConfineRequest,
  ioDir: string,
): RunScope {
  const placement = place(writableOf(req), ioDir);
  const before =
    placement.watched === undefined ? {} : snapshotTree(placement.watched);
  const proxy = startProxyFor(deps, req, ioDir);
  const ctx = { ioDir, placement, proxyPort: proxy?.port };
  return { ioDir, placement, before, proxy, run: srtRunFor(deps, req, ctx) };
}

/**
 * Open what one run holds. 🔴 A throw half way (the proxy did not start)
 * removes the scratch dir; from here on `release` owns it and the proxy.
 */
function openScope(deps: SrtConfinerDeps, req: ConfineRequest): RunScope {
  const ioDir = makeTmpDir("confine");
  try {
    return scopeIn(deps, req, ioDir);
  } catch (e) {
    rmSync(ioDir, { recursive: true, force: true });
    throw e;
  }
}

/** Stop the run's proxy and remove its scratch dir; after the run, or after a throw. */
function release(scope: RunScope): void {
  scope.proxy?.stop();
  rmSync(scope.ioDir, { recursive: true, force: true });
}

/** Release `scope` if this process is signalled mid-run; the returned call releases it after. */
function held(scope: RunScope): () => void {
  const unhold = stopOnSignal(() => {
    release(scope);
  });
  return () => {
    unhold();
    release(scope);
  };
}

/** The run's result, read before `release` removes the scratch dir it was logged in. */
function finish(scope: RunScope, res: SrtRunResult): ConfineResult {
  const egress = scope.proxy?.attempts() ?? [];
  const { watched } = scope.placement;
  const filesWritten =
    watched === undefined ? [] : diffTrees(scope.before, snapshotTree(watched));
  const created = createdDangerous(scope.placement);
  if (!res.launched) return { launched: false, stderr: res.stderr };
  return {
    launched: true,
    status: res.status,
    signal: res.signal,
    stdout: res.stdout,
    stderr: res.stderr,
    filesWritten,
    createdDangerous: created,
    timedOut: res.timedOut,
    egress,
  };
}

/** The srt confiner over the given machine. */
export function srtConfiner(deps: SrtConfinerDeps): Confiner {
  return {
    kind: "usable",
    name: "sandbox-runtime",
    // A blocked spawnSync runs no signal handler: the proxy's stdin pipe
    // stops it if this process dies mid-run.
    runSync: (req) => {
      const scope = openScope(deps, req);
      try {
        return finish(scope, runSrtSync(scope.run));
      } finally {
        release(scope);
      }
    },
    run: async (req) => {
      const scope = openScope(deps, req);
      const done = held(scope);
      try {
        return finish(scope, await runSrt(scope.run));
      } finally {
        done();
      }
    },
  };
}

/** Where this machine's homes are read from; a test passes fakes. */
export interface HomeReads {
  /** `$HOME`, as `os.homedir()` reads it. */
  readonly home: () => string;
  /** The account's home from the user database; throws where there is none. */
  readonly accountHome: () => string;
}

const HOST_HOMES: HomeReads = {
  home: homedir,
  accountHome: () => userInfo().homedir,
};

/** The account's home, when the user database has one that exists here. */
function accountHomeOf(reads: HomeReads): string | undefined {
  try {
    const home = reads.accountHome();
    return home !== "" && existsSync(home) ? home : undefined;
  } catch {
    return undefined;
  }
}

/** This machine's PATH and its homes, for the root to pass in. */
export function hostSrtDeps(
  reads: HomeReads = HOST_HOMES,
): Pick<SrtConfinerDeps, "path" | "secretHomes"> {
  return {
    path: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    secretHomes: secretHomes({
      home: reads.home(),
      account: accountHomeOf(reads),
    }),
  };
}
