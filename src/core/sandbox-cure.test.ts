import { describe, expect, test } from "vitest";

import type { Missing } from "./confinement.js";
import { cureFor, describeMissing, type OsRelease } from "./sandbox-cure.js";

const PACKAGES: Missing = { kind: "packages", names: ["bwrap", "socat"] };
const linux = (
  distro: Extract<OsRelease, { os: "linux" }>["distro"],
  root = false,
): OsRelease => ({
  os: "linux",
  distro,
  root,
});

describe("cureFor the tools srt looks up", () => {
  test.each<[OsRelease, string]>([
    [linux("debian", true), "apt-get install -y bash debianutils ripgrep"],
    [linux("fedora", true), "dnf install -y bash which ripgrep"],
    [linux("arch", true), "pacman -S --noconfirm bash which ripgrep"],
    [linux("alpine", true), "apk add bash busybox ripgrep"],
    [linux("opensuse", true), "zypper install -y bash which ripgrep"],
  ])("bash, which and ripgrep on %o", (release, want) => {
    // Guards: `which` ships in a differently named package on some distros.
    const m: Missing = {
      kind: "packages",
      names: ["bash", "which", "ripgrep"],
    };
    expect(cureFor(m, release)).toEqual([want]);
    expect(describeMissing(m)).toBe("bash, which and ripgrep not installed");
  });
});

describe("cureFor", () => {
  test.each<[OsRelease, string]>([
    [linux("ubuntu"), "sudo apt-get install -y bubblewrap socat"],
    [linux("debian"), "sudo apt-get install -y bubblewrap socat"],
    [linux("fedora"), "sudo dnf install -y bubblewrap socat"],
    [linux("arch"), "sudo pacman -S --noconfirm bubblewrap socat"],
    [linux("alpine"), "sudo apk add bubblewrap socat"],
    [linux("opensuse"), "sudo zypper install -y bubblewrap socat"],
    [linux("unknown"), "install bubblewrap socat with your package manager"],
  ])("packages on %o", (release, want) => {
    // Guards: each distro gets its own package manager's exact command.
    expect(cureFor(PACKAGES, release)).toEqual([want]);
  });

  test("AppArmor: the narrow bubblewrap profile first, the machine-wide sysctl last and marked", () => {
    const cure = cureFor({ kind: "userns-apparmor" }, linux("ubuntu"));
    expect(cure[0]).toContain("/etc/apparmor.d/bwrap");
    expect(cure[1]).toBe("sudo apparmor_parser -r /etc/apparmor.d/bwrap");
    expect(cure.at(-1)).toMatch(/^\(machine-wide/);
  });

  test("a sysctl knob gets its own value", () => {
    expect(
      cureFor(
        { kind: "userns-sysctl", knob: "kernel.unprivileged_userns_clone" },
        linux("debian"),
      ),
    ).toEqual(["sudo sysctl -w kernel.unprivileged_userns_clone=1"]);
  });

  test("as root, every cure runs as is: no sudo, which a container often lacks", () => {
    // Guards: `sudo apk add …` in a root Alpine container fails with "sudo: not found".
    const all = [
      ...cureFor(PACKAGES, linux("alpine", true)),
      ...cureFor({ kind: "userns-apparmor" }, linux("ubuntu", true)),
      ...cureFor(
        { kind: "userns-sysctl", knob: "user.max_user_namespaces" },
        linux("debian", true),
      ),
    ];
    expect(all[0]).toBe("apk add bubblewrap socat");
    expect(all.filter((c) => c.includes("sudo"))).toEqual([]);
  });

  test("Windows is pointed at WSL2; a container at its seccomp profile", () => {
    expect(
      cureFor({ kind: "unsupported-os", os: "win32" }, { os: "win32" })[0],
    ).toContain("WSL2");
    expect(
      cureFor({ kind: "container-forbids-userns" }, linux("ubuntu"))[0],
    ).toContain("seccomp");
  });
});

test("describeMissing shows the backend's own text verbatim", () => {
  expect(
    describeMissing({ kind: "probe-failed", detail: "bwrap: ENOSPC" }),
  ).toBe("the sandbox did not start: bwrap: ENOSPC");
});

test("a host's AppArmor is cured on the host, never inside the container", () => {
  const m: Missing = { kind: "host-apparmor-userns" };
  const [cure] = cureFor(m, linux("debian", true));
  // Guards: the cure names the host knob, and says the container cannot change it.
  expect(cure).toContain("on the host");
  expect(cure).toContain("kernel.apparmor_restrict_unprivileged_userns=0");
  expect(describeMissing(m)).toContain("AppArmor");
});
