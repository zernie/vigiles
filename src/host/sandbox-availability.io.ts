/**
 * Whether this machine can confine, and if not, every reason why: the reads
 * (PATH, the user-namespace switches, container markers, `/etc/os-release`)
 * come first, then a real confined probe. The decisions are pure in
 * `src/core/sandbox-availability.ts`.
 *
 * A probe launches srt (about 300 ms), so a USABLE answer is cached per user
 * and reused while nothing it depends on changed. The cache lives in a
 * per-user directory that must be a real directory owned by this user with
 * mode 0700; anything else is not trusted and the probe runs again. An
 * unusable answer is never cached: the cure is usually one command away.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, release } from "node:os";
import { delimiter, join } from "node:path";
import { parseEnv } from "node:util";
import { hasAtLeast } from "remeda";

import type { SandboxAvailability, SandboxTool } from "../core/confinement.js";
import {
  availabilityOf,
  missingBeforeProbe,
  releaseOf,
  type HostSandboxFacts,
  type UsernsCheck,
} from "../core/sandbox-availability.js";
import type { OsRelease } from "../core/sandbox-cure.js";
import { once } from "../core/once.js";
import { SRT_PACKAGE, locateRipgrep, locateSrt, probeSrt } from "./srt.io.js";

/** The sandbox here: usable with the srt CLI that confines, or every reason it cannot. */
export type HostSandbox =
  | { readonly kind: "usable"; readonly cli: string }
  | Extract<SandboxAvailability, { kind: "unusable" }>;

/** An executable's path on PATH, or undefined. */
function onPath(bin: string): string | undefined {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .map((d) => join(d, bin))
    .find((p) => existsSync(p));
}

/** A numeric `/proc/sys` value, when the file exists. */
function sysctl(path: string): number | undefined {
  try {
    return Number.parseInt(readFileSync(path, "utf-8"), 10);
  } catch {
    return undefined;
  }
}

/**
 * Which tools srt will find. It looks each one up by running `which`, so
 * without `which` every other tool reads as absent too; ripgrep is testbud's
 * own pinned copy when its platform has one.
 */
function readTools(): Readonly<Record<SandboxTool, boolean>> {
  const has = (bin: string): boolean => onPath(bin) !== undefined;
  return {
    bwrap: has("bwrap"),
    socat: has("socat"),
    bash: has("bash"),
    which: has("which"),
    ripgrep: locateRipgrep() !== undefined || has("rg"),
  };
}

/** The facts the decision reads, from this machine. */
export function readHostFacts(): HostSandboxFacts {
  return {
    platform: process.platform,
    tools: readTools(),
    maxUserNamespaces: sysctl("/proc/sys/user/max_user_namespaces"),
    unprivilegedUsernsClone: sysctl(
      "/proc/sys/kernel/unprivileged_userns_clone",
    ),
    apparmorRestrictsUserns: sysctl(
      "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
    ),
    inContainer: ["/.dockerenv", "/run/.containerenv"].some((p) =>
      existsSync(p),
    ),
  };
}

/** This machine's OS and Linux distro, for the cure. */
export function readOsRelease(): OsRelease {
  const root = process.getuid?.() === 0;
  try {
    return releaseOf(
      process.platform,
      parseEnv(readFileSync("/etc/os-release", "utf-8")),
      root,
    );
  } catch {
    return releaseOf(process.platform, {}, root);
  }
}

/** The per-user cache directory, made 0700 if absent. */
export function cacheDir(): string {
  const xdg = process.env.XDG_CACHE_HOME;
  if (xdg !== undefined && xdg !== "") return join(xdg, "testbud");
  const base =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Caches")
      : join(homedir(), ".cache");
  return join(base, "testbud");
}

/** Whether `dir` may hold the cache: a real dir, this user's, mode 0700. */
export function trustedCacheDir(dir: string): boolean {
  try {
    const st = lstatSync(dir);
    const mine = process.getuid === undefined || st.uid === process.getuid();
    return st.isDirectory() && mine && (st.mode & 0o777) === 0o700;
  } catch {
    return false;
  }
}

function mtimeOf(path: string | undefined): number | undefined {
  try {
    return path === undefined ? undefined : statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

/** The installed srt's version, part of the cache key. */
function srtVersion(): string {
  try {
    const pkg: unknown = createRequire(import.meta.url)(
      `${SRT_PACKAGE}/package.json`,
    );
    return typeof pkg === "object" && pkg !== null && "version" in pkg
      ? String(pkg.version)
      : "";
  } catch {
    return "";
  }
}

/** Everything a usable answer depends on; a change in any re-probes. */
export function probeKey(facts: HostSandboxFacts): string {
  const bins = ["bwrap", "socat", "bash", "which", "rg"].map(onPath);
  return createHash("sha256")
    .update(
      JSON.stringify([
        srtVersion(),
        release(),
        process.getuid?.(),
        bins,
        bins.map(mtimeOf),
        facts,
        mtimeOf("/etc/apparmor.d"),
      ]),
    )
    .digest("hex");
}

const CACHE_FILE = "sandbox-probe.json";

function cachedUsable(dir: string, key: string): boolean {
  if (!trustedCacheDir(dir)) return false;
  try {
    const got: unknown = JSON.parse(
      readFileSync(join(dir, CACHE_FILE), "utf-8"),
    );
    return (
      typeof got === "object" &&
      got !== null &&
      "usable" in got &&
      got.usable === key
    );
  } catch {
    return false;
  }
}

function rememberUsable(dir: string, key: string): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (trustedCacheDir(dir))
      writeFileSync(join(dir, CACHE_FILE), JSON.stringify({ usable: key }), {
        mode: 0o600,
      });
  } catch {
    // A cache that cannot be written only costs the next probe.
  }
}

/** Whether bubblewrap exits 0 with these arguments; only the status is read. */
function bwrapRuns(bwrap: string, args: readonly string[]): boolean {
  return (
    spawnSync(bwrap, args, { stdio: "ignore", timeout: 5000 }).status === 0
  );
}

/**
 * After a failed probe: can this bubblewrap create a user namespace, and one
 * inside it? The outer run is the command srt uses to test a root caller; the
 * inner one stands for srt's seccomp helper, which makes its own namespace
 * inside bubblewrap's, under the capabilities srt leaves it.
 */
export function checkUserns(
  bwrap: string | undefined,
  euid: number | undefined = process.geteuid?.(),
): UsernsCheck {
  if (bwrap === undefined) return "not-checked";
  const ns = ["--unshare-user", "--dev-bind", "/", "/"];
  if (!bwrapRuns(bwrap, [...ns, "true"])) return "refused";
  // srt keeps CAP_SETFCAP for root: mapping uid 0 in the inner namespace needs it.
  const caps =
    euid === 0
      ? ["--cap-drop", "ALL", "--cap-add", "CAP_SETFCAP"]
      : ["--cap-drop", "ALL"];
  return bwrapRuns(bwrap, [...ns, ...caps, bwrap, ...ns, "true"])
    ? "creates"
    : "nested-refused";
}

/** The probe's answer, with the namespace check a failure is judged by. */
function probed(cli: string): Parameters<typeof availabilityOf>[1] {
  const p = probeSrt(cli, process.env.PATH ?? "");
  if (p.kind === "confined") return p;
  const bwrap = process.platform === "linux" ? onPath("bwrap") : undefined;
  return { ...p, userns: checkUserns(bwrap) };
}

/** Decide from fresh facts, probing only when the reads left it open. */
export function decideHostSandbox(
  facts: HostSandboxFacts,
  dir: string,
): HostSandbox {
  const certain = missingBeforeProbe(facts);
  if (hasAtLeast(certain, 1)) return { kind: "unusable", missing: certain };
  const where = locateSrt();
  if (where.kind === "missing")
    return {
      kind: "unusable",
      missing: [{ kind: "probe-failed", detail: where.reason }],
    };
  const key = probeKey(facts);
  if (cachedUsable(dir, key)) return { kind: "usable", cli: where.cli };
  const a = availabilityOf(facts, probed(where.cli));
  if (a.kind === "unusable") return a;
  rememberUsable(dir, key);
  return { kind: "usable", cli: where.cli };
}

/** This machine's sandbox, decided once per process. */
export const hostSandbox: () => HostSandbox = once(() =>
  decideHostSandbox(readHostFacts(), cacheDir()),
);
