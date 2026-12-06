/**
 * The sandbox step of `vigiles test`'s preflight, and the install runner `init`
 * shares with it. The decision is pure (`ciSandboxSetup` in
 * `src/core/ci-sandbox-setup.ts`); this file reads the machine's facts, runs
 * the commands that decision names, and re-probes.
 *
 * 🔴 THE PREFLIGHT NEVER CHANGES THE EXIT CODE. It returns what happened and
 * the caller prints it; a failed install, a missing sudo or a throw while
 * reading the facts all end as a notice. Only a run whose route needs a
 * sandbox refuses, at that file, with its own message. A preflight stricter
 * than the route would fail a self-hosted job of mock-model harness tests that
 * the route itself runs unconfined with a notice.
 *
 * It installs only on a GitHub-hosted Linux runner (`GITHUB_ACTIONS=true` and
 * `RUNNER_ENVIRONMENT=github-hosted`): a machine thrown away after the job,
 * where `sudo apt-get` is ours to run. A self-hosted runner, another CI, a
 * container or a laptop gets the cure printed and nothing run.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

import {
  ciSandboxSetup,
  type CiSandboxFacts,
} from "../core/ci-sandbox-setup.js";
import type { SandboxAvailability } from "../core/confinement.js";
import type { OsRelease } from "../core/sandbox-cure.js";
import { unusableWhy } from "../core/sandbox-texts.js";
import {
  cacheDir,
  decideHostSandbox,
  readHostFacts,
  readOsRelease,
} from "./sandbox-availability.io.js";

/** Which CI runner this is, as far as the environment says. */
export interface CiRunner {
  /** `GITHUB_ACTIONS === "true"`. */
  readonly githubActions: boolean;
  /** `RUNNER_ENVIRONMENT`: `github-hosted`, `self-hosted`, or unset. */
  readonly runnerEnvironment: string | undefined;
}

/** The runner facts from an environment. Pure: the environment is an input. */
export function ciRunnerOf(env: Readonly<NodeJS.ProcessEnv>): CiRunner {
  return {
    githubActions: env.GITHUB_ACTIONS === "true",
    runnerEnvironment: env.RUNNER_ENVIRONMENT,
  };
}

/** Whether installing could be ours at all, before anything is spawned. */
export function mayInstallHere(runner: CiRunner, release: OsRelease): boolean {
  return (
    runner.githubActions &&
    runner.runnerEnvironment === "github-hosted" &&
    release.os === "linux"
  );
}

/** What the preflight did. */
export type SandboxPreflight =
  | { readonly kind: "ready" }
  | { readonly kind: "installed" }
  | { readonly kind: "notice"; readonly line: string };

/** Everything the preflight touches, injected so each branch is a unit test. */
export interface SandboxPreflightDeps {
  /** The machine's facts; may throw (the throw becomes a notice). */
  readonly facts: () => CiSandboxFacts;
  /** Run one shell command; its exit status (`null` when it did not exit). */
  readonly run: (command: string) => number | null;
  /** The sandbox's availability afresh, after an install. */
  readonly reprobe: () => SandboxAvailability;
  /** Print one line (stderr under `--json`). */
  readonly say: (line: string) => void;
}

/** One line for a preflight that could not even read the machine. */
export function preflightErrorText(error: unknown): string {
  const why = error instanceof Error ? error.message : String(error);
  return `vigiles: could not check the sandbox before the tests (${why}); the tests run anyway.`;
}

/** One line for an install that left the sandbox unusable. */
export function installFailedText(
  failed: string | undefined,
  after: SandboxAvailability,
  release: OsRelease,
): string {
  const step =
    failed === undefined ? "the install ran" : `\`${failed}\` failed`;
  const why =
    after.kind === "usable"
      ? "the sandbox is usable now"
      : unusableWhy({ missing: after.missing, release });
  return `vigiles: installing the sandbox on this GitHub-hosted runner did not make it usable: ${step}; ${why}. The tests run anyway; a run that needs the sandbox refuses at its file.`;
}

/** The line printed after a successful install. */
export const INSTALLED_TEXT =
  "vigiles: installed the sandbox on this GitHub-hosted runner; hook tests and evals run confined.";

/** Run one install command inside a GitHub log group; its exit status. */
function runGrouped(command: string, deps: SandboxPreflightDeps): number {
  deps.say(`::group::vigiles: ${command}`);
  const status = deps.run(command);
  deps.say("::endgroup::");
  return status ?? 1;
}

/** Re-probe; a throw counts as still unusable, with its message as the detail. */
function safeReprobe(deps: SandboxPreflightDeps): SandboxAvailability {
  try {
    return deps.reprobe();
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    return { kind: "unusable", missing: [{ kind: "probe-failed", detail }] };
  }
}

function install(
  commands: readonly string[],
  release: OsRelease,
  deps: SandboxPreflightDeps,
): SandboxPreflight {
  // Stop at the first failing command: a failed `apt-get update` makes the
  // install after it fail too, and its own message is the useful one.
  const failed = commands.find((c) => runGrouped(c, deps) !== 0);
  const after = safeReprobe(deps);
  if (after.kind === "usable" && failed === undefined) {
    deps.say(INSTALLED_TEXT);
    return { kind: "installed" };
  }
  const line = installFailedText(failed, after, release);
  deps.say(line);
  return { kind: "notice", line };
}

function readFacts(
  deps: SandboxPreflightDeps,
): CiSandboxFacts | { readonly error: unknown } {
  try {
    return deps.facts();
  } catch (error) {
    return { error };
  }
}

/**
 * The sandbox step of `vigiles test`'s preflight. Prints what it did through
 * `say` and returns it; it never throws and never decides an exit code.
 */
export function sandboxPreflight(deps: SandboxPreflightDeps): SandboxPreflight {
  const facts = readFacts(deps);
  if ("error" in facts) {
    const line = preflightErrorText(facts.error);
    deps.say(line);
    return { kind: "notice", line };
  }
  const decision = ciSandboxSetup(facts);
  switch (decision.kind) {
    case "nothing":
      return { kind: "ready" };
    case "notice":
      deps.say(decision.line);
      return { kind: "notice", line: decision.line };
    case "install":
      return install(decision.commands, facts.release, deps);
  }
}

/** The sandbox here, decided afresh: never the per-process memo, which an install outdates. */
export function probeSandbox(): SandboxAvailability {
  const h = decideHostSandbox(readHostFacts(), cacheDir());
  return h.kind === "usable" ? { kind: "usable" } : h;
}

function onPath(bin: string): boolean {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .some((d) => d !== "" && existsSync(join(d, bin)));
}

/** uid 0, or password-less sudo. Spawns `sudo -n true`, so ask only where it matters. */
function canSudo(): boolean {
  if (process.getuid?.() === 0) return true;
  return spawnSync("sudo", ["-n", "true"], { stdio: "ignore" }).status === 0;
}

/**
 * This machine's facts for the preflight. Spawns `sudo -n true` only on a
 * GitHub-hosted Linux runner whose sandbox is unusable.
 */
export function readCiSandboxFacts(): CiSandboxFacts {
  const runner = ciRunnerOf(process.env);
  const release = readOsRelease();
  const availability = probeSandbox();
  const ours =
    availability.kind === "unusable" && mayInstallHere(runner, release);
  return {
    ...runner,
    release,
    inContainer: readHostFacts().inContainer,
    hasAptGet: ours && onPath("apt-get"),
    canSudo: ours && canSudo(),
    availability,
  };
}

/**
 * Run one install command through the shell with the terminal's stdin and
 * stderr; stdout goes where the caller says (stderr under `--json`, so the
 * JSON document stays alone on stdout). Its exit status.
 */
export function runInstallCommand(
  command: string,
  stdout: "inherit" | "stderr",
): number | null {
  return spawnSync("sh", ["-c", command], {
    stdio: ["inherit", stdout === "stderr" ? 2 : "inherit", "inherit"],
  }).status;
}
