/**
 * What `vigiles test` does about the sandbox before it runs any harness file:
 * install it, print a notice, or nothing. Pure; the machine's facts come in.
 *
 * 🔴 IT NEVER REFUSES. A refusal happens only inside a run whose route needs a
 * sandbox (`resolveRoute`), at that file, with its own message. A preflight
 * stricter than the route would fail a CI job of mock-model harness tests that
 * the route itself would have run unconfined with a notice.
 *
 * It installs only where installing is ours to do: a GitHub-hosted Linux
 * runner, outside a container, with apt-get and root or password-less sudo.
 * Anywhere else (self-hosted runners, other CI, containers, a laptop) it
 * prints the cure and changes nothing.
 */
import type { SandboxAvailability } from "./confinement.js";
import type { OsRelease } from "./sandbox-cure.js";
import { noticeText } from "./sandbox-texts.js";

/** The machine, as the CI preflight reads it. */
export interface CiSandboxFacts {
  /** `GITHUB_ACTIONS === "true"`. */
  readonly githubActions: boolean;
  /** `RUNNER_ENVIRONMENT`: `github-hosted` or `self-hosted`. */
  readonly runnerEnvironment: string | undefined;
  readonly release: OsRelease;
  readonly inContainer: boolean;
  readonly hasAptGet: boolean;
  /** uid 0, or `sudo -n true` exits 0. */
  readonly canSudo: boolean;
  readonly availability: SandboxAvailability;
}

/** The preflight's decision. */
export type CiSandboxSetup =
  | { readonly kind: "install"; readonly commands: readonly string[] }
  | { readonly kind: "notice"; readonly line: string }
  | { readonly kind: "nothing" };

/**
 * The install recipe `.github/workflows/ci.yml` proves on `ubuntu-24.04`: the
 * packages, then the two AppArmor steps that let bubblewrap make namespaces.
 * Each is best-effort, as in the workflow: the re-probe after them decides.
 */
export const GITHUB_HOSTED_INSTALL: readonly string[] = [
  "sudo apt-get update",
  "sudo apt-get install -y bubblewrap socat",
  "sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 || true",
  "sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict 2>/dev/null || true",
];

/** Whether installing here is ours to do. */
function ours(f: CiSandboxFacts): boolean {
  return (
    f.githubActions &&
    f.runnerEnvironment === "github-hosted" &&
    f.release.os === "linux" &&
    !f.inContainer &&
    f.hasAptGet &&
    f.canSudo
  );
}

/** The CI preflight's decision for this machine. */
export function ciSandboxSetup(f: CiSandboxFacts): CiSandboxSetup {
  const a = f.availability;
  if (a.kind === "usable") return { kind: "nothing" };
  const fixable = a.missing.every(
    (m) => m.kind === "packages" || m.kind === "userns-apparmor",
  );
  if (ours(f) && fixable)
    return { kind: "install", commands: GITHUB_HOSTED_INSTALL };
  return {
    kind: "notice",
    line: noticeText("sandboxed tests", {
      missing: a.missing,
      release: f.release,
    }),
  };
}
