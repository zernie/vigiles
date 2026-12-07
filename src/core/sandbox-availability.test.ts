import { describe, expect, test } from "vitest";

import {
  availabilityOf,
  missingBeforeProbe,
  releaseOf,
  type HostSandboxFacts,
} from "./sandbox-availability.js";

const LINUX: HostSandboxFacts = {
  platform: "linux",
  tools: { bwrap: true, socat: true, bash: true, which: true, ripgrep: true },
  maxUserNamespaces: 15000,
  unprivilegedUsernsClone: undefined,
  apparmorRestrictsUserns: undefined,
  inContainer: false,
};

describe("missingBeforeProbe", () => {
  test("a complete Linux leaves it to the probe", () => {
    expect(missingBeforeProbe(LINUX)).toEqual([]);
  });

  test("names every certain miss at once", () => {
    // Guards: the user gets every cure in one go, not one per rerun.
    expect(
      missingBeforeProbe({
        ...LINUX,
        tools: { ...LINUX.tools, bwrap: false, socat: false },
        maxUserNamespaces: 0,
        unprivilegedUsernsClone: 0,
      }),
    ).toEqual([
      { kind: "packages", names: ["bwrap", "socat"] },
      { kind: "userns-sysctl", knob: "user.max_user_namespaces" },
      { kind: "userns-sysctl", knob: "kernel.unprivileged_userns_clone" },
    ]);
  });

  test("a shell, which or ripgrep srt cannot find is a package miss, in install order", () => {
    // Guards: Alpine has no bash and the Fedora, Arch and openSUSE images no
    // `which` (srt finds every tool with it); each must be named with its cure,
    // not left to a probe whose failure reads as "bwrap not installed".
    expect(
      missingBeforeProbe({
        ...LINUX,
        tools: {
          bwrap: false,
          socat: true,
          bash: false,
          which: false,
          ripgrep: false,
        },
      }),
    ).toEqual([
      { kind: "packages", names: ["bwrap", "bash", "which", "ripgrep"] },
    ]);
  });

  test("macOS needs no package; another OS is unsupported", () => {
    expect(missingBeforeProbe({ ...LINUX, platform: "darwin" })).toEqual([]);
    expect(missingBeforeProbe({ ...LINUX, platform: "win32" })).toEqual([
      { kind: "unsupported-os", os: "win32" },
    ]);
  });
});

const failed = {
  kind: "failed",
  detail: "bwrap: setting up uid map",
  userns: "refused",
} as const;

describe("availabilityOf a failed probe", () => {
  test("an AppArmor restriction is named before srt's own words", () => {
    expect(
      availabilityOf({ ...LINUX, apparmorRestrictsUserns: 1 }, failed),
    ).toEqual({
      kind: "unusable",
      missing: [
        { kind: "userns-apparmor" },
        { kind: "probe-failed", detail: failed.detail },
      ],
    });
  });

  test("a container is named; otherwise only srt's words", () => {
    const inBox = availabilityOf({ ...LINUX, inContainer: true }, failed);
    expect(inBox.kind === "unusable" && inBox.missing[0]).toEqual({
      kind: "container-forbids-userns",
    });
    expect(availabilityOf(LINUX, failed)).toEqual({
      kind: "unusable",
      missing: [{ kind: "probe-failed", detail: failed.detail }],
    });
  });

  // Guards: inside a container the host's AppArmor sysctl is visible but its cure (a profile
  // under /etc/apparmor.d, apparmor_parser) cannot run there, so the container is named first.
  test("a container on an AppArmor-restricted host is told the container cause", () => {
    const inBox = availabilityOf(
      { ...LINUX, inContainer: true, apparmorRestrictsUserns: 1 },
      failed,
    );
    expect(inBox.kind === "unusable" && inBox.missing[0]).toEqual({
      kind: "container-forbids-userns",
    });
  });

  test("a confined probe is usable", () => {
    expect(availabilityOf(LINUX, { kind: "confined" })).toEqual({
      kind: "usable",
    });
  });
});

describe("availabilityOf when bubblewrap could make a namespace", () => {
  test.each([
    "srt did not start: Error: Shell 'bash' not found in PATH",
    "srt did not start: Error: Sandbox dependencies not available: socat not installed",
    "srt did not start: /usr/bin/bash: line 21: /w/node_modules/x/apply-seccomp: Permission denied",
  ])(
    "where bubblewrap creates a namespace, %s is srt's words alone",
    (detail) => {
      // Guards: in a container whose namespaces work, a failure with another cause was
      // reported as "this container forbids user namespaces" with a seccomp cure that
      // changes nothing; the cause is in srt's words, never in a guess.
      const p = { kind: "failed", detail, userns: "creates" } as const;
      for (const f of [
        { ...LINUX, inContainer: true },
        { ...LINUX, apparmorRestrictsUserns: 1 },
      ])
        expect(availabilityOf(f, p)).toEqual({
          kind: "unusable",
          missing: [{ kind: "probe-failed", detail }],
        });
    },
  );

  test("an unchecked namespace keeps the facts' diagnosis", () => {
    const p = { ...failed, userns: "not-checked" } as const;
    const inBox = availabilityOf({ ...LINUX, inContainer: true }, p);
    expect(inBox.kind === "unusable" && inBox.missing[0]).toEqual({
      kind: "container-forbids-userns",
    });
  });
});

describe("availabilityOf when only the nested namespace is refused", () => {
  const nested = { ...failed, userns: "nested-refused" } as const;
  const blamed = (f: HostSandboxFacts): unknown => {
    const a = availabilityOf(f, nested);
    return a.kind === "unusable" ? a.missing[0] : a;
  };

  test("an AppArmor-restricted host is named, inside a container or not", () => {
    // Guards: srt's helper failed on setgroups inside a privileged container because
    // the HOST's AppArmor restricts the nested namespace; the cure is on the host.
    const aa = { ...LINUX, apparmorRestrictsUserns: 1 } as const;
    expect(blamed({ ...aa, inContainer: true })).toEqual({
      kind: "host-apparmor-userns",
    });
    expect(blamed(aa)).toEqual({ kind: "userns-apparmor" });
  });

  test("without the AppArmor restriction it is srt's words alone", () => {
    // Guards: a container is not blamed for a namespace it let bubblewrap make.
    expect(availabilityOf({ ...LINUX, inContainer: true }, nested)).toEqual({
      kind: "unusable",
      missing: [{ kind: "probe-failed", detail: failed.detail }],
    });
  });
});

test.each([
  [{ ID: "ubuntu", ID_LIKE: "debian" }, "ubuntu"],
  [{ ID: "debian" }, "debian"],
  [{ ID: "linuxmint", ID_LIKE: "ubuntu debian" }, "ubuntu"],
  [{ ID: "opensuse-leap", ID_LIKE: "suse opensuse" }, "opensuse"],
  [{ ID: "rocky", ID_LIKE: "rhel centos fedora" }, "fedora"],
  [{ ID: "nixos" }, "unknown"],
  [{}, "unknown"],
] as const)("os-release %o is %s", (osRelease, distro) => {
  expect(releaseOf("linux", osRelease, false)).toEqual({
    os: "linux",
    distro,
    root: false,
  });
});

test("uid 0 is carried on the release, so a cure can drop sudo", () => {
  // Guards: a root shell (most containers) is told so, not handed a `sudo` it may lack.
  expect(releaseOf("linux", { ID: "alpine" }, true)).toEqual({
    os: "linux",
    distro: "alpine",
    root: true,
  });
});
