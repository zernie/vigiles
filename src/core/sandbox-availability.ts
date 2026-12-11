/**
 * Why the sandbox cannot run here, decided from facts the host layer read
 * (`src/host/sandbox-availability.io.ts`). Pure.
 *
 * Reads come first and decide only what they can decide for certain: a
 * missing package, a user-namespace switch that is off, an OS srt does not
 * support. Anything else is left to the probe, which actually starts a
 * sandbox; when it fails, the facts say why as far as they can (an AppArmor
 * restriction, a container), and srt's own words are kept beside that.
 */
import { hasAtLeast } from "remeda";

import type {
  Missing,
  SandboxAvailability,
  SandboxTool,
} from "./confinement.js";
import type { NonEmpty } from "./harness-evidence.js";
import type { OsRelease } from "./sandbox-cure.js";

/** What the host layer reads before it probes. */
export interface HostSandboxFacts {
  readonly platform: NodeJS.Platform;
  /** Each tool the Linux sandbox needs, found (on PATH, or testbud's own ripgrep) or not. */
  readonly tools: Readonly<Record<SandboxTool, boolean>>;
  /** `/proc/sys/user/max_user_namespaces`, when the file exists. */
  readonly maxUserNamespaces: number | undefined;
  /** `/proc/sys/kernel/unprivileged_userns_clone` (Debian kernels), when it exists. */
  readonly unprivilegedUsernsClone: number | undefined;
  /** `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` (Ubuntu 23.10+), when it exists. */
  readonly apparmorRestrictsUserns: number | undefined;
  /** A container marker (`/.dockerenv`, `/run/.containerenv`) is present. */
  readonly inContainer: boolean;
}

const SYSCTLS = [
  ["maxUserNamespaces", "user.max_user_namespaces"],
  ["unprivilegedUsernsClone", "kernel.unprivileged_userns_clone"],
] as const;

/** The order the tools are named in, and so installed in. */
export const SANDBOX_TOOLS: readonly SandboxTool[] = [
  "bwrap",
  "socat",
  "bash",
  "which",
  "ripgrep",
];

function linuxMisses(f: HostSandboxFacts): readonly Missing[] {
  const names = SANDBOX_TOOLS.filter((n) => !f.tools[n]);
  const packages: readonly Missing[] = hasAtLeast(names, 1)
    ? [{ kind: "packages", names }]
    : [];
  const sysctls = SYSCTLS.filter(([field]) => f[field] === 0).map(
    ([, knob]): Missing => ({ kind: "userns-sysctl", knob }),
  );
  return [...packages, ...sysctls];
}

/** What is missing for certain, before any probe: empty means "probe it". */
export function missingBeforeProbe(f: HostSandboxFacts): readonly Missing[] {
  switch (f.platform) {
    case "darwin":
      return [];
    case "linux":
      return linuxMisses(f);
    default:
      return [{ kind: "unsupported-os", os: f.platform }];
  }
}

/**
 * Whether bubblewrap can create a user namespace here, and one inside it as the
 * sandbox's seccomp helper does; checked only after a failed probe. Where both
 * work the failure has another cause, which srt's own words name.
 */
export type UsernsCheck =
  | "creates"
  | "nested-refused"
  | "refused"
  | "not-checked";

/** A namespace bubblewrap itself cannot make: the container or AppArmor, as the facts tell. */
function refusedOuter(f: HostSandboxFacts): Missing | undefined {
  // A container sees its host's AppArmor sysctl but cannot apply the AppArmor cure, so it wins.
  if (f.inContainer) return { kind: "container-forbids-userns" };
  return f.apparmorRestrictsUserns === 1
    ? { kind: "userns-apparmor" }
    : undefined;
}

/** Only the nested one refused: AppArmor's restriction, the host's when in a container. */
function refusedNested(f: HostSandboxFacts): Missing | undefined {
  if (f.apparmorRestrictsUserns !== 1) return undefined;
  return f.inContainer
    ? { kind: "host-apparmor-userns" }
    : { kind: "userns-apparmor" };
}

const BLAME: Readonly<
  Record<UsernsCheck, (f: HostSandboxFacts) => Missing | undefined>
> = {
  // Namespaces work, so blaming them would hand out a cure that changes nothing.
  creates: () => undefined,
  "nested-refused": refusedNested,
  refused: refusedOuter,
  "not-checked": refusedOuter,
};

/** Why a probe failed, as far as the facts tell, with srt's own words last. */
export function missingAfterProbe(
  f: HostSandboxFacts,
  detail: string,
  userns: UsernsCheck,
): NonEmpty<Missing> {
  const failed: Missing = { kind: "probe-failed", detail };
  const blamed = f.platform === "linux" ? BLAME[userns](f) : undefined;
  return blamed === undefined ? [failed] : [blamed, failed];
}

/** The availability for a probe result, or for the certain misses alone. */
export function availabilityOf(
  f: HostSandboxFacts,
  probe:
    | { readonly kind: "confined" }
    | {
        readonly kind: "failed";
        readonly detail: string;
        readonly userns: UsernsCheck;
      },
): SandboxAvailability {
  return probe.kind === "confined"
    ? { kind: "usable" }
    : {
        kind: "unusable",
        missing: missingAfterProbe(f, probe.detail, probe.userns),
      };
}

/** The Linux distro from os-release's `ID` and `ID_LIKE`; `root` is uid 0. */
export function releaseOf(
  platform: NodeJS.Platform,
  osRelease: Readonly<Record<string, string | undefined>>,
  root: boolean,
): OsRelease {
  if (platform === "darwin") return { os: "darwin" };
  if (platform === "win32") return { os: "win32" };
  if (platform !== "linux") return { os: "other", name: platform };
  const ids = [osRelease.ID ?? "", ...(osRelease.ID_LIKE ?? "").split(" ")];
  const known = [
    "ubuntu",
    "debian",
    "fedora",
    "arch",
    "alpine",
    "opensuse",
  ] as const;
  const distro =
    known.find((d) => ids.some((id) => id === d || id.startsWith(`${d}-`))) ??
    (ids.some((id) => id === "rhel" || id === "centos") ? "fedora" : "unknown");
  return { os: "linux", distro, root };
}
