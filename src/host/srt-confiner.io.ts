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
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  diffTrees,
  type ConfineNetwork,
  type ConfineRequest,
  type ConfineResult,
  type ConfinedEgress,
  type Confiner,
} from "../core/confine.js";
import { makeTmpDir } from "../core/tmp-root.js";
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
  /** Each harness adapter's own credential files, relative to HOME. */
  readonly harnessSecrets: readonly string[];
  readonly startProxy: EgressProxyStarter;
}

/** Map every file under `dir` to a content signature (size:mtime), recursively. */
export function snapshotTree(dir: string): Readonly<Record<string, string>> {
  const walk = (
    d: string,
    rel: string,
  ): readonly (readonly [string, string])[] =>
    readdirSync(d).flatMap((name) => {
      const full = join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = statSync(full);
      return st.isDirectory()
        ? walk(full, r)
        : [[r, `${String(st.size)}:${String(st.mtimeMs)}`] as const];
    });
  try {
    return Object.fromEntries(walk(dir, ""));
  } catch {
    return {}; // removed mid-walk: best effort, as the Linux path always was
  }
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

/** Everything one run holds while it runs, released by `finish`. */
interface RunScope {
  readonly ioDir: string;
  readonly before: Readonly<Record<string, string>>;
  readonly proxy: EgressProxyHandle | undefined;
  readonly run: SrtRun;
}

function openScope(deps: SrtConfinerDeps, req: ConfineRequest): RunScope {
  const ioDir = makeTmpDir("confine");
  // No cwd: a fresh work dir inside ioDir, so it goes when ioDir does.
  const cwd = req.cwd ?? join(ioDir, "work");
  mkdirSync(cwd, { recursive: true });
  const allow = proxyAllowList(req.network);
  const proxy =
    allow === undefined ? undefined : deps.startProxy({ ioDir, allow });
  const run: SrtRun = {
    cli: deps.cli,
    command: req.command,
    stdin: req.stdin,
    cwd,
    ioDir: join(ioDir, "io"),
    // Node's fetch ignores the proxy variables srt sets unless told to read
    // them; without this a hook's fetch() would bypass our proxy, unrecorded.
    env:
      proxy === undefined ? req.env : { NODE_USE_ENV_PROXY: "1", ...req.env },
    home: req.home,
    path: deps.path,
    realHome: deps.realHome,
    harnessSecrets: deps.harnessSecrets,
    timeoutMs: req.timeoutMs,
    proxyPort: proxy?.port,
  };
  return { ioDir, before: snapshotTree(cwd), proxy, run };
}

function finish(scope: RunScope, res: SrtRunResult): ConfineResult {
  const egress = scope.proxy?.attempts() ?? [];
  scope.proxy?.stop();
  const filesWritten = diffTrees(scope.before, snapshotTree(scope.run.cwd));
  rmSync(scope.ioDir, { recursive: true, force: true });
  if (!res.launched) return { launched: false, stderr: res.stderr };
  return {
    launched: true,
    status: res.status,
    signal: res.signal,
    stdout: res.stdout,
    stderr: res.stderr,
    filesWritten,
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
