/**
 * How to fix each reason the sandbox cannot run, per OS and Linux distro: one
 * pure table, read by the notice, the refusals, `init` and the CI preflight,
 * so every place that names a cure names the same one.
 */
import type { Missing, SandboxTool } from "./confinement.js";

/** The machine, as far as a cure depends on it. */
export type OsRelease =
  | {
      readonly os: "linux";
      readonly distro:
        | "ubuntu"
        | "debian"
        | "fedora"
        | "arch"
        | "alpine"
        | "opensuse"
        | "unknown";
      /** uid 0, as in most containers: a cure runs as is, since `sudo` may not exist. */
      readonly root: boolean;
    }
  | { readonly os: "darwin" }
  | { readonly os: "win32" }
  | { readonly os: "other"; readonly name: string };

type Distro = Extract<OsRelease, { os: "linux" }>["distro"];

/** `sudo ` for a user, nothing for root (a root shell in a container often has no sudo). */
type Sudo = "sudo " | "";

const INSTALL: Readonly<Record<Distro, (pkgs: string, s: Sudo) => string>> = {
  ubuntu: (p, s) => `${s}apt-get install -y ${p}`,
  debian: (p, s) => `${s}apt-get install -y ${p}`,
  fedora: (p, s) => `${s}dnf install -y ${p}`,
  arch: (p, s) => `${s}pacman -S --noconfirm ${p}`,
  alpine: (p, s) => `${s}apk add ${p}`,
  opensuse: (p, s) => `${s}zypper install -y ${p}`,
  unknown: (p) => `install ${p} with your package manager`,
};

/** Each tool in plain words, the same on every distro. */
const TOOL_LABEL: Readonly<Record<SandboxTool, string>> = {
  bwrap: "bubblewrap",
  socat: "socat",
  bash: "bash",
  which: "which",
  ripgrep: "ripgrep",
};

/**
 * The package that ships a tool, where a distro names it differently: `which`
 * is in debianutils on Debian and Ubuntu and in busybox on Alpine.
 */
const PACKAGE_EXCEPTION: Readonly<
  Partial<Record<Distro, Partial<Record<SandboxTool, string>>>>
> = {
  debian: { which: "debianutils" },
  ubuntu: { which: "debianutils" },
  alpine: { which: "busybox" },
};

function packageName(tool: SandboxTool, distro: Distro): string {
  return PACKAGE_EXCEPTION[distro]?.[tool] ?? TOOL_LABEL[tool];
}

/**
 * The narrow AppArmor profile: it lets bubblewrap alone create user
 * namespaces, so nothing else on the machine changes.
 */
export const BWRAP_APPARMOR_PROFILE = [
  "abi <abi/4.0>,",
  "include <tunables/global>",
  "profile bwrap /usr/bin/bwrap flags=(unconfined) {",
  "  userns,",
  "  include if exists <local/bwrap>",
  "}",
].join("\n");

function apparmorCure(s: Sudo): readonly string[] {
  return [
    `printf '%s\\n' '${BWRAP_APPARMOR_PROFILE.replaceAll("\n", "' '")}' | ${s}tee /etc/apparmor.d/bwrap >/dev/null`,
    `${s}apparmor_parser -r /etc/apparmor.d/bwrap`,
    `(machine-wide alternative, for a machine you throw away: ${s}sysctl -w kernel.apparmor_restrict_unprivileged_userns=0)`,
  ];
}

const SYSCTL_VALUE: Readonly<
  Record<Extract<Missing, { kind: "userns-sysctl" }>["knob"], string>
> = {
  "user.max_user_namespaces": "15000",
  "kernel.unprivileged_userns_clone": "1",
};

function distroOf(release: OsRelease): Distro {
  return release.os === "linux" ? release.distro : "unknown";
}

function sudoFor(release: OsRelease): Sudo {
  return release.os === "linux" && release.root ? "" : "sudo ";
}

function osCure(os: string): readonly string[] {
  return os === "win32"
    ? ["run testbud inside WSL2 (Ubuntu), where bubblewrap works"]
    : [`testbud has no sandbox for ${os}; run on macOS or Linux`];
}

const OFF_IN_A_THROWAWAY =
  'or pass sandbox: { external: "<what isolates it>" } inside a container you throw away';

/** The cures for a container's own limit, which no command inside it changes. */
const CONTAINER_CURE: Readonly<
  Record<"host-apparmor-userns" | "container-forbids-userns", string>
> = {
  "host-apparmor-userns":
    "on the host, which the container cannot change (machine-wide): " +
    "sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0, " +
    OFF_IN_A_THROWAWAY,
  "container-forbids-userns":
    "run the container with a seccomp profile that allows user namespaces " +
    "(docker run --security-opt seccomp=unconfined), " +
    OFF_IN_A_THROWAWAY,
};

/** The commands or steps that fix one missing piece on this machine. */
export function cureFor(m: Missing, release: OsRelease): readonly string[] {
  switch (m.kind) {
    case "unsupported-os":
      return osCure(m.os);
    case "packages":
      return [
        INSTALL[distroOf(release)](
          m.names.map((n) => packageName(n, distroOf(release))).join(" "),
          sudoFor(release),
        ),
      ];
    case "userns-sysctl":
      return [`${sudoFor(release)}sysctl -w ${m.knob}=${SYSCTL_VALUE[m.knob]}`];
    case "userns-apparmor":
      return apparmorCure(sudoFor(release));
    case "host-apparmor-userns":
    case "container-forbids-userns":
      return [CONTAINER_CURE[m.kind]];
    case "probe-failed":
      return ["fix what the sandbox's own message names"];
  }
}

/** "a", "a and b", "a, b and c". */
function listed(words: readonly string[]): string {
  const last = words.at(-1) ?? "";
  return words.length < 2
    ? last
    : `${words.slice(0, -1).join(", ")} and ${last}`;
}

/** One missing piece in a few plain words. */
export function describeMissing(m: Missing): string {
  switch (m.kind) {
    case "unsupported-os":
      return `no sandbox backend for ${m.os}`;
    case "packages":
      return `${listed(m.names.map((n) => TOOL_LABEL[n]))} not installed`;
    case "userns-sysctl":
      return `unprivileged user namespaces are off (${m.knob})`;
    case "userns-apparmor":
      return "AppArmor blocks unprivileged user namespaces for bubblewrap";
    case "container-forbids-userns":
      return "this container forbids user namespaces";
    case "host-apparmor-userns":
      return "the host's AppArmor blocks the nested user namespace the sandbox needs";
    case "probe-failed":
      return `the sandbox did not start: ${m.detail}`;
  }
}
