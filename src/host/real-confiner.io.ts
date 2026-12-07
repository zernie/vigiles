/**
 * The sandbox this machine offers, assembled from its parts: srt located and
 * probed, our egress proxy as srt's network, and every registered harness's
 * login files denied. The composition of the real confiner lives here, so the
 * app layer that routes a run takes it as a value and does no I/O of its own.
 *
 * 🔴 A COMPOSITION ROOT INSIDE `src/host/`. It is listed in `CLI_ROOT`
 * (`eslint.config.mjs`) because it is the one place that knows both the
 * machine's sandbox and the registered harnesses: the deny list is collected
 * from the adapter registry (`registeredHarnessSecrets`), never written here.
 * Every confined run, from every caller, gets its confiner from this file.
 */
import { writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { registeredHarnessSecrets } from "../adapter-registry.js";
import { BATTERY_DRIVER_SOURCE } from "../core/battery-batch.js";
import type { Confiner } from "../core/confine.js";
import { once } from "../core/once.js";
import { cleanupTmpDir, makeTmpDir } from "../core/tmp-root.js";
import { expectsSandbox, type RouteFacts } from "../core/sandbox-route.js";
import { describeMissing } from "../core/sandbox-cure.js";
import { startEgressProxySync } from "./egress-proxy.io.js";
import { hostSandbox, readOsRelease } from "./sandbox-availability.io.js";
import {
  hostSrtDeps,
  srtConfiner,
  type SrtConfinerDeps,
} from "./srt-confiner.io.js";
import { SRT_PACKAGE } from "./srt.io.js";
import type { ScriptHost } from "../core/script-options.js";

export { SRT_PACKAGE };

/**
 * What the real confiner runs srt with, on the srt CLI at `cli`: this
 * machine's PATH and HOME, our egress proxy, and every registered harness's
 * login files denied. A test reads the deny list off this, so the list the
 * real confiner uses is the list the test checks.
 */
export function realSrtDeps(cli: string): SrtConfinerDeps {
  return {
    cli,
    ...hostSrtDeps(),
    harnessSecrets: registeredHarnessSecrets(),
    startProxy: startEgressProxySync,
  };
}

/* v8 ignore start -- the real machine: its probe launches the sandbox */
export function realConfiner(): Confiner {
  const a = hostSandbox();
  if (a.kind === "unusable")
    return {
      kind: "unusable",
      reason: a.missing.map(describeMissing).join("; "),
    };
  return srtConfiner(realSrtDeps(a.cli));
}

/** This process's directory, home, temp dir and platform, as a route reads them. */
export function realScriptHost(): ScriptHost {
  return {
    platform: process.platform,
    cwd: process.cwd(),
    home: homedir(),
    tmp: tmpdir(),
    credentialFiles: registeredHarnessSecrets(),
  };
}

/** An inner `'`, for `sh`: close the quote, an escaped quote, reopen it. */
const CLOSED_QUOTE = "'\\''";

/** A path quoted for `sh`: single quotes, each inner one closed and escaped. */
function shQuote(path: string): string {
  return `'${path.split("'").join(CLOSED_QUOTE)}'`;
}

/**
 * The command that starts the battery's driver: this `node` on a copy of the
 * driver written once per process, removed when the process exits.
 */
export const batteryDriverCommand: () => string = once(() => {
  const dir = makeTmpDir("battery-driver");
  const file = join(dir, "driver.cjs");
  writeFileSync(file, BATTERY_DRIVER_SOURCE);
  process.once("exit", () => {
    cleanupTmpDir(dir);
  });
  return `${shQuote(process.execPath)} ${shQuote(file)}`;
});

/** Where a run's one-line sandbox notice goes: stderr. */
export function printNotice(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** This machine as the route reads it: the sandbox, the OS, and the env's promises. */
export function realRouteFacts(): RouteFacts {
  const a = hostSandbox();
  return {
    availability: a.kind === "usable" ? { kind: "usable" } : a,
    platform: process.platform,
    release: readOsRelease(),
    expectSandbox: expectsSandbox(process.env),
    githubHosted:
      process.env.GITHUB_ACTIONS === "true" &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted",
  };
}
/* v8 ignore stop */

/**
 * Whether this machine can confine an untrusted run:
 * `@anthropic-ai/sandbox-runtime` is installed and its OS backend works
 * (Seatbelt on macOS; bubblewrap, socat and ripgrep with unprivileged user namespaces on
 * Linux). It runs a real confined probe, not a version check, so a host that
 * ships bubblewrap but disables user namespaces answers `false`, and untrusted
 * code there is refused rather than run in a sandbox that does not sandbox.
 * The answer is cached for the process.
 *
 * @public
 */
export function sandboxAvailable(): boolean {
  return realConfiner().kind === "usable";
}
