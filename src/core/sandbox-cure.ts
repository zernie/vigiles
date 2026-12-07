/**
 * How to fix each reason the sandbox cannot run, per OS and Linux distro: one
 * pure table, read by the notice, the refusals, `init` and the CI preflight,
 * so every place that names a cure names the same one.
 */
import type { Missing } from "./confinement.js";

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

/** The package names bubblewrap goes by in every distro listed above. */
const PACKAGE_NAME: Readonly<Record<"bwrap" | "socat", string>> = {
  bwrap: "bubblewrap",
  socat: "socat",
};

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
    ? ["run vigiles inside WSL2 (Ubuntu), where bubblewrap works"]
    : [`vigiles has no sandbox for ${os}; run on macOS or Linux`];
}

/** The commands or steps that fix one missing piece on this machine. */
export function cureFor(m: Missing, release: OsRelease): readonly string[] {
  switch (m.kind) {
    case "unsupported-os":
      return osCure(m.os);
    case "packages":
      return [
        INSTALL[distroOf(release)](
          m.names.map((n) => PACKAGE_NAME[n]).join(" "),
          sudoFor(release),
        ),
      ];
    case "userns-sysctl":
      return [`${sudoFor(release)}sysctl -w ${m.knob}=${SYSCTL_VALUE[m.knob]}`];
    case "userns-apparmor":
      return apparmorCure(sudoFor(release));
    case "container-forbids-userns":
      return [
        "run the container with a seccomp profile that allows user namespaces " +
          "(docker run --security-opt seccomp=unconfined), " +
          'or pass sandbox: { off: "<why>" } inside a container you throw away',
      ];
    case "probe-failed":
      return ["fix what the sandbox's own message names"];
  }
}

/** One missing piece in a few plain words. */
export function describeMissing(m: Missing): string {
  switch (m.kind) {
    case "unsupported-os":
      return `no sandbox backend for ${m.os}`;
    case "packages":
      return `${m.names.map((n) => PACKAGE_NAME[n]).join(" and ")} not installed`;
    case "userns-sysctl":
      return `unprivileged user namespaces are off (${m.knob})`;
    case "userns-apparmor":
      return "AppArmor blocks unprivileged user namespaces for bubblewrap";
    case "container-forbids-userns":
      return "this container forbids user namespaces";
    case "probe-failed":
      return `the sandbox did not start: ${m.detail}`;
  }
}
