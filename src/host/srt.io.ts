/**
 * The confinement backend on every OS: run one shell command under
 * `@anthropic-ai/sandbox-runtime` (srt), which wraps Seatbelt (`sandbox-exec`)
 * on macOS and bubblewrap + socat + ripgrep on Linux. The policy (settings,
 * environment, launch marker) is pure in `src/core/srt-policy.ts` and the
 * launch script in `src/core/srt-launch.ts`; this file finds srt, lays out a
 * run's scratch and probes; `srt-launch.io.ts` spawns it and owns the stop.
 *
 * srt starts in the run's scratch (`<ioDir>/srt-cwd`), never in the user's
 * directory: srt puts stub files for its protections in its own cwd, and a
 * SIGKILLed run would leave them behind. The launch script `cd`s to the start
 * directory instead.
 *
 * Why the srt CLI and not its library: srt's network proxies run inside the
 * process that calls `SandboxManager.initialize`. `runScript` is synchronous,
 * and a `spawnSync` from that process freezes those proxies, so the confined
 * command hangs on any network call (#802 spike). The CLI runs the proxies in
 * its own process, so a synchronous caller cannot freeze them.
 *
 * srt is a regular dependency of testbud: it is resolved on first use, and an
 * install that lacks it is broken, so the refusal says to reinstall testbud.
 * It is never a reason to run unconfined.
 *
 * What it does not cover: macOS has no process namespace, so a child that
 * leaves the command's job group (`setsid`) can outlive the run (and write
 * after the `filesWritten` snapshot). `docs/safety.md` says so.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import {
  deadlineSeconds,
  launchArgv,
  launcherFor,
  type SrtLauncher,
} from "../core/srt-launch.js";
import {
  srtEnv,
  srtProbeScript,
  srtSettings,
  type SrtProbePaths,
} from "../core/srt-policy.js";
import { makeTmpDir } from "../core/tmp-root.js";
import { spawnSrt, spawnSrtSync, type SrtSpawn } from "./srt-launch.io.js";

/** The package the backend needs, named in every refusal. */
export const SRT_PACKAGE = "@anthropic-ai/sandbox-runtime";

const requireHere = createRequire(import.meta.url);

/** Where srt's CLI is, or why it is not usable here. */
export type SrtLocation =
  | { readonly kind: "found"; readonly cli: string }
  | { readonly kind: "missing"; readonly reason: string };

/** Resolve the installed srt CLI without loading the library. */
export function locateSrt(
  resolve: (id: string) => string = requireHere.resolve,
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
          reason: `testbud's install is broken: ${SRT_PACKAGE} has no dist/cli.js. Reinstall testbud`,
        };
  } catch {
    return {
      kind: "missing",
      reason: `testbud's install is broken: its dependency ${SRT_PACKAGE} is missing. Reinstall testbud`,
    };
  }
}

/**
 * testbud's pinned ripgrep for srt's Linux scan (`@vscode/ripgrep`'s platform
 * package), or undefined when this platform has none, and srt uses the PATH's.
 */
export function locateRipgrep(
  resolve: (id: string) => string = requireHere.resolve,
): string | undefined {
  const bin = process.platform === "win32" ? "rg.exe" : "rg";
  try {
    return resolve(
      `@vscode/ripgrep-${process.platform}-${process.arch}/bin/${bin}`,
    );
  } catch {
    return undefined;
  }
}

/** One confined run's inputs. */
export interface SrtRun {
  readonly cli: string;
  readonly command: string;
  readonly stdin: string;
  /** Where the command starts; it may write there only if `writable` lists it. */
  readonly startDir: string;
  /** Absolute directories the command may write, besides this run's `ioDir`. */
  readonly writable: readonly string[];
  /** Existing paths inside `writable` it may not write (`caller-dir` denies). */
  readonly denyWrite: readonly string[];
  /** A scratch directory for this run: settings, marker, srt's cwd, fresh HOME and TMPDIR. */
  readonly ioDir: string;
  readonly env: Readonly<Record<string, string>>;
  /** A caller-prepared HOME, writable; absent means a fresh one in `ioDir`. */
  readonly home?: string;
  readonly path: string;
  /** The homes whose credential stores are denied; the real ones outside the probe. */
  readonly secretHomes: readonly string[];
  readonly harnessSecrets: readonly string[];
  readonly timeoutMs: number;
  /** testbud's egress proxy on the host; unset means no network at all. */
  readonly proxyPort?: number;
  /** Defaults to this platform's (`launcherFor`). */
  readonly launcher?: SrtLauncher;
  /** Defaults to testbud's pinned ripgrep. */
  readonly ripgrep?: string;
}

/** What came back. `launched: false` means srt failed before the command ran. */
export interface SrtRunResult {
  readonly launched: boolean;
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  /** testbud's timer stopped the run; never inferred from the exit code. */
  readonly timedOut: boolean;
}

interface SrtScratch {
  readonly home: string;
  readonly tmp: string;
  /** srt's own cwd: its stubs and denies land here, never in the user's tree. */
  readonly srtCwd: string;
  readonly marker: string;
  readonly pgidFile: string;
  readonly settingsFile: string;
}

/** Lay out the run's scratch directory and write its srt settings file. */
function prepareScratch(run: SrtRun): SrtScratch {
  const scratch = {
    home: run.home ?? join(run.ioDir, "home"),
    tmp: join(run.ioDir, "tmp"),
    srtCwd: join(run.ioDir, "srt-cwd"),
    marker: join(run.ioDir, "launched"),
    pgidFile: join(run.ioDir, "job.pgid"),
    settingsFile: join(run.ioDir, "srt-settings.json"),
  };
  [scratch.home, scratch.tmp, scratch.srtCwd].forEach((d) => {
    mkdirSync(d, { recursive: true });
  });
  writeSettings(run, scratch.settingsFile);
  return scratch;
}

/** The run's srt settings file. */
function writeSettings(run: SrtRun, file: string): void {
  const settings = srtSettings({
    secretHomes: run.secretHomes,
    writable: [
      ...run.writable,
      run.ioDir,
      ...(run.home === undefined ? [] : [run.home]),
    ],
    denyWrite: run.denyWrite,
    harnessSecrets: run.harnessSecrets,
    proxyPort: run.proxyPort,
    ripgrep: run.ripgrep ?? locateRipgrep(),
  });
  writeFileSync(file, JSON.stringify(settings));
}

/** The environment srt starts with (and hands the command). */
function envOf(run: SrtRun, s: SrtScratch): Readonly<Record<string, string>> {
  return srtEnv({
    path: run.path,
    home: s.home,
    tmp: s.tmp,
    marker: s.marker,
    command: run.command,
    launch: {
      startDir: run.startDir,
      deadlineSeconds: deadlineSeconds(run.timeoutMs),
      pgidFile: s.pgidFile,
    },
    extra: run.env,
  });
}

/** The srt process for one prepared run. */
function srtSpawnOf(run: SrtRun, s: SrtScratch): SrtSpawn {
  const launcher = run.launcher ?? launcherFor(process.platform);
  return {
    argv: [
      run.cli,
      "--settings",
      s.settingsFile,
      "--",
      ...launchArgv(launcher),
    ],
    cwd: s.srtCwd,
    env: envOf(run, s),
    stdin: run.stdin,
    timeoutMs: run.timeoutMs,
    launcher,
    pgidFile: s.pgidFile,
  };
}

/** Run `command` confined under srt and wait for it. */
export function runSrtSync(run: SrtRun): SrtRunResult {
  const scratch = prepareScratch(run);
  const res = spawnSrtSync(srtSpawnOf(run, scratch));
  return { launched: existsSync(scratch.marker), ...res };
}

/**
 * Run `command` confined under srt without blocking the event loop, so a
 * server in this process (the harness tier's mock model) keeps answering.
 */
export async function runSrt(run: SrtRun): Promise<SrtRunResult> {
  const scratch = prepareScratch(run);
  const res = await spawnSrt(srtSpawnOf(run, scratch));
  return { launched: existsSync(scratch.marker), ...res };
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

/** The probe's run: its script over a fresh fixture in `io`. */
function probeRun(cli: string, path: string, io: string): SrtRun {
  const paths = probeFixture(io);
  return {
    cli,
    command: srtProbeScript(paths),
    stdin: "",
    startDir: paths.work,
    writable: [paths.work],
    denyWrite: [],
    ioDir: join(io, "io"),
    env: {},
    path,
    secretHomes: [paths.fakeHome],
    harnessSecrets: [],
    timeoutMs: 30_000,
  };
}

/** The probe's answer: it confined, or srt's own words for why not. */
export type SrtProbe =
  | { readonly kind: "confined" }
  | { readonly kind: "failed"; readonly detail: string };

/**
 * Whether srt ACTUALLY confines here: a command runs, and inside it a write
 * outside the work dir, a read of a denied path and a direct connection all
 * fail. Never claim confinement the probe did not see.
 */
export function probeSrt(cli: string, path: string): SrtProbe {
  const io = makeTmpDir("srt-probe");
  try {
    const res = runSrtSync(probeRun(cli, path, io));
    if (res.launched && res.status === 0) return { kind: "confined" };
    const why = res.launched
      ? `the probe ran but a wall was missing (exit ${String(res.status)})`
      : "srt did not start";
    return { kind: "failed", detail: `${why}: ${res.stderr.trim()}` };
  } finally {
    rmSync(io, { recursive: true, force: true });
  }
}
