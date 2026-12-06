/**
 * The confinement backend on every OS: run one shell command under
 * `@anthropic-ai/sandbox-runtime` (srt), which wraps Seatbelt (`sandbox-exec`)
 * on macOS and bubblewrap + socat + ripgrep on Linux. The policy (settings, environment, launch marker) is pure in
 * `src/core/srt-policy.ts`; this file only finds srt, probes it and spawns it.
 *
 * Why the srt CLI and not its library: srt's network proxies run inside the
 * process that calls `SandboxManager.initialize`. `runScript` is synchronous,
 * and a `spawnSync` from that process freezes those proxies, so the confined
 * command hangs on any network call (#802 spike). The CLI runs the proxies in
 * its own process, so a synchronous caller cannot freeze them.
 *
 * srt is a regular dependency of vigiles: it is resolved on first use, and an
 * install that lacks it is broken, so the refusal says to reinstall vigiles.
 * It is never a reason to run unconfined.
 *
 * What it does not cover: macOS has no process namespace, so a background
 * child the command starts can outlive the run (and write after the
 * `filesWritten` snapshot). `docs/safety.md` says so.
 */
import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnSyncReturns,
} from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";

import {
  SRT_LAUNCH_SCRIPT,
  srtEnv,
  srtProbeScript,
  srtSettings,
  type SrtProbePaths,
} from "../core/srt-policy.js";
import { once } from "../core/once.js";
import { makeTmpDir } from "../core/tmp-root.js";

/** The package the backend needs, named in every refusal. */
export const SRT_PACKAGE = "@anthropic-ai/sandbox-runtime";

/** Where srt's CLI is, or why it is not usable here. */
export type SrtLocation =
  | { readonly kind: "found"; readonly cli: string }
  | { readonly kind: "missing"; readonly reason: string };

/** Resolve the installed srt CLI without loading the library. */
export function locateSrt(
  resolve: (id: string) => string = createRequire(import.meta.url).resolve,
): SrtLocation {
  try {
    const cli = join(
      dirname(resolve(`${SRT_PACKAGE}/package.json`)),
      "dist",
      "cli.js",
    );
    return existsSync(cli)
      ? { kind: "found", cli }
      : {
          kind: "missing",
          reason: `vigiles's install is broken: ${SRT_PACKAGE} has no dist/cli.js. Reinstall vigiles`,
        };
  } catch {
    return {
      kind: "missing",
      reason: `vigiles's install is broken: its dependency ${SRT_PACKAGE} is missing. Reinstall vigiles`,
    };
  }
}

/** One confined run's inputs. */
export interface SrtRun {
  readonly cli: string;
  readonly command: string;
  readonly stdin: string;
  /** The command's working directory; writable. */
  readonly cwd: string;
  /** A scratch directory for this run: settings, marker, fresh HOME and TMPDIR. */
  readonly ioDir: string;
  readonly env: Readonly<Record<string, string>>;
  /** A caller-prepared HOME, writable; absent means a fresh one in `ioDir`. */
  readonly home?: string;
  readonly path: string;
  /** The HOME whose credential stores are denied; the real one outside the probe. */
  readonly realHome: string;
  readonly harnessSecrets: readonly string[];
  readonly timeoutMs: number;
  /** vigiles's egress proxy on the host; unset means no network at all. */
  readonly proxyPort?: number;
}

/** What came back. `launched: false` means srt failed before the command ran. */
export interface SrtRunResult {
  readonly launched: boolean;
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface SrtScratch {
  readonly home: string;
  readonly tmp: string;
  readonly marker: string;
  readonly settingsFile: string;
}

/** Lay out the run's scratch directory and write its srt settings file. */
function prepareScratch(run: SrtRun): SrtScratch {
  const scratch = {
    home: run.home ?? join(run.ioDir, "home"),
    tmp: join(run.ioDir, "tmp"),
    marker: join(run.ioDir, "launched"),
    settingsFile: join(run.ioDir, "srt-settings.json"),
  };
  mkdirSync(scratch.home, { recursive: true });
  mkdirSync(scratch.tmp, { recursive: true });
  const settings = srtSettings({
    realHome: run.realHome,
    writable: [
      run.cwd,
      run.ioDir,
      ...(run.home === undefined ? [] : [run.home]),
    ],
    harnessSecrets: run.harnessSecrets,
    proxyPort: run.proxyPort,
  });
  writeFileSync(scratch.settingsFile, JSON.stringify(settings));
  return scratch;
}

/** The srt CLI's argv and environment for one prepared run. */
function srtInvocation(
  run: SrtRun,
  s: SrtScratch,
): {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
} {
  const srtArgs = [run.cli, "--settings", s.settingsFile, "--"];
  return {
    argv: [...srtArgs, "sh", "-c", SRT_LAUNCH_SCRIPT],
    env: srtEnv({
      path: run.path,
      home: s.home,
      tmp: s.tmp,
      marker: s.marker,
      command: run.command,
      extra: run.env,
    }),
  };
}

/** The srt CLI invocation for one prepared run, waited for. */
function srtSpawn(
  run: SrtRun,
  s: SrtScratch,
): Readonly<SpawnSyncReturns<string>> {
  const { argv, env } = srtInvocation(run, s);
  return spawnSync(process.execPath, [...argv], {
    cwd: run.cwd,
    env,
    input: run.stdin,
    encoding: "utf-8",
    timeout: run.timeoutMs,
  });
}

/** Run `command` confined under srt and wait for it. */
export function runSrtSync(run: SrtRun): SrtRunResult {
  const scratch = prepareScratch(run);
  const res = srtSpawn(run, scratch);
  return {
    launched: existsSync(scratch.marker),
    status: res.status,
    signal: res.signal,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

/** The exit of a spawned child: its code and signal, or nulls if it never started. */
function exited(
  child: Readonly<ChildProcess>,
): Promise<readonly [number | null, NodeJS.Signals | null]> {
  return new Promise((resolve) => {
    child.once("error", () => {
      resolve([null, null]);
    });
    child.once("close", (code, signal) => {
      resolve([code, signal]);
    });
  });
}

/**
 * Run `command` confined under srt without blocking the event loop, so a
 * server in this process (the harness tier's mock model) keeps answering.
 */
export async function runSrt(run: SrtRun): Promise<SrtRunResult> {
  const scratch = prepareScratch(run);
  const { argv, env } = srtInvocation(run, scratch);
  const child = spawn(process.execPath, [...argv], {
    cwd: run.cwd,
    env,
    timeout: run.timeoutMs,
    killSignal: "SIGKILL",
  });
  child.stdin.end(run.stdin);
  const [stdout, stderr, [status, signal]] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    exited(child),
  ]);
  return {
    launched: existsSync(scratch.marker),
    status,
    signal,
    stdout,
    stderr,
  };
}

/** A probe fixture: a work dir, a fake HOME holding a canary secret, an outside dir. */
function probeFixture(io: string): SrtProbePaths {
  const paths = {
    work: join(io, "work"),
    fakeHome: join(io, "real-home"),
    outside: join(io, "outside"),
  };
  mkdirSync(paths.work);
  mkdirSync(join(paths.fakeHome, ".ssh"), { recursive: true });
  writeFileSync(join(paths.fakeHome, ".ssh", "canary"), "x");
  mkdirSync(paths.outside);
  return paths;
}

/**
 * Whether srt ACTUALLY confines here: a command runs, and inside it a write
 * outside the work dir, a read of a denied path and a direct connection all
 * fail. Never claim confinement the probe did not see.
 */
export function probeSrt(cli: string, path: string): boolean {
  const io = makeTmpDir("srt-probe");
  try {
    const paths = probeFixture(io);
    const res = runSrtSync({
      cli,
      command: srtProbeScript(paths),
      stdin: "",
      cwd: paths.work,
      ioDir: join(io, "io"),
      env: {},
      path,
      realHome: paths.fakeHome,
      harnessSecrets: [],
      timeoutMs: 30_000,
    });
    return res.launched && res.status === 0;
  } finally {
    rmSync(io, { recursive: true, force: true });
  }
}

/** Whether srt can confine on this machine, or why not. */
export type SrtAvailability =
  | { readonly kind: "usable"; readonly cli: string }
  | { readonly kind: "unusable"; readonly reason: string };

/**
 * Probed on first call and cached: the probe launches srt (about 300 ms), so
 * importing vigiles must not pay it.
 */
export const srtAvailability: () => SrtAvailability = once(probeHere);

/* v8 ignore start -- the machine's own install; the parts are tested above */
function probeHere(): SrtAvailability {
  const where = locateSrt();
  if (where.kind === "missing")
    return { kind: "unusable", reason: where.reason };
  return probeSrt(where.cli, process.env.PATH ?? "")
    ? { kind: "usable", cli: where.cli }
    : {
        kind: "unusable",
        reason:
          `${SRT_PACKAGE} is installed but did not confine a probe command ` +
          "(on Linux it needs bubblewrap, socat and ripgrep)",
      };
}
/* v8 ignore stop */
