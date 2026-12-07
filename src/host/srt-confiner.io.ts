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
import { lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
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
import type { Writable } from "../core/confinement.js";
import type { HarnessSecretFiles } from "../core/harness-secrets.js";
import { makeTmpDir } from "../core/tmp-root.js";
import { existingDangerousPaths } from "./dangerous-paths.io.js";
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
  readonly realHome: string;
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

/** Where a run starts, what it may write, and what is denied inside that. */
interface Placement {
  readonly startDir: string;
  readonly writable: readonly string[];
  readonly denyWrite: readonly string[];
  /** The writable start dir whose writes are reported; none for scratch-only. */
  readonly watched: string | undefined;
  /** `caller-dir`: report dangerous paths the run created, which could not be denied. */
  readonly guardsDangerous: boolean;
}

/** A placement with no denies, watching its start dir. */
function at(
  startDir: string,
  writable: readonly string[],
  more: Partial<Placement> = {},
): Placement {
  return {
    startDir,
    writable,
    denyWrite: [],
    watched: startDir,
    guardsDangerous: false,
    ...more,
  };
}

function place(w: Writable, ioDir: string): Placement {
  switch (w.kind) {
    case "scratch-only":
      return at(w.startDir, [], { watched: undefined });
    case "caller-dir":
      return at(w.dir, [w.dir], {
        denyWrite: existingDangerousPaths(w.dir),
        guardsDangerous: true,
      });
    case "fresh": {
      const work = join(ioDir, "work");
      mkdirSync(work, { recursive: true });
      return at(work, [work]);
    }
    case "throwaway":
      return at(w.dirs[0], w.dirs);
  }
}

/** The request's placement; an old caller's bare `cwd` is a throwaway dir, as it always was. */
function writableOf(req: ConfineRequest): Writable {
  if (req.writable !== undefined) return req.writable;
  return req.cwd === undefined
    ? { kind: "fresh" }
    : { kind: "throwaway", dirs: [req.cwd] };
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

/** Everything one run holds while it runs, released by `finish`. */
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
    ...pick(deps, ["cli", "path", "realHome", "harnessSecrets"]),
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

function openScope(deps: SrtConfinerDeps, req: ConfineRequest): RunScope {
  const ioDir = makeTmpDir("confine");
  const placement = place(writableOf(req), ioDir);
  const allow = proxyAllowList(req.network);
  const proxy =
    allow === undefined ? undefined : deps.startProxy({ ioDir, allow });
  const run = srtRunFor(deps, req, {
    ioDir,
    placement,
    proxyPort: proxy?.port,
  });
  const before =
    placement.watched === undefined ? {} : snapshotTree(placement.watched);
  return { ioDir, placement, before, proxy, run };
}

/** Dangerous paths in a caller dir the run created: they did not exist to be denied. */
function createdDangerous(p: Placement): readonly string[] {
  if (!p.guardsDangerous) return [];
  const had = new Set(p.denyWrite);
  return existingDangerousPaths(p.startDir).filter((x) => !had.has(x));
}

function finish(scope: RunScope, res: SrtRunResult): ConfineResult {
  const egress = scope.proxy?.attempts() ?? [];
  scope.proxy?.stop();
  const { watched } = scope.placement;
  const filesWritten =
    watched === undefined ? [] : diffTrees(scope.before, snapshotTree(watched));
  const created = createdDangerous(scope.placement);
  rmSync(scope.ioDir, { recursive: true, force: true });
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
    runSync: (req) => {
      const scope = openScope(deps, req);
      return finish(scope, runSrtSync(scope.run));
    },
    run: async (req) => {
      const scope = openScope(deps, req);
      return finish(scope, await runSrt(scope.run));
    },
  };
}

/** This machine's PATH and HOME, for the root to pass in. */
export function hostSrtDeps(): Pick<SrtConfinerDeps, "path" | "realHome"> {
  return {
    path: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    realHome: homedir(),
  };
}
