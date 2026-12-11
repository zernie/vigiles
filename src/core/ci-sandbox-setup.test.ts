import { describe, expect, test } from "vitest";

import {
  ciSandboxSetup,
  GITHUB_HOSTED_INSTALL,
  type CiSandboxFacts,
} from "./ci-sandbox-setup.js";

const HOSTED: CiSandboxFacts = {
  githubActions: true,
  runnerEnvironment: "github-hosted",
  release: { os: "linux", distro: "ubuntu", root: false },
  inContainer: false,
  hasAptGet: true,
  canSudo: true,
  availability: {
    kind: "unusable",
    missing: [{ kind: "packages", names: ["bwrap", "socat"] }],
  },
};

describe("ciSandboxSetup", () => {
  test("a GitHub-hosted Linux runner missing packages installs them", () => {
    expect(ciSandboxSetup(HOSTED)).toEqual({
      kind: "install",
      commands: GITHUB_HOSTED_INSTALL,
    });
  });

  test("an AppArmor restriction is also ours to lift on a hosted runner", () => {
    expect(
      ciSandboxSetup({
        ...HOSTED,
        availability: {
          kind: "unusable",
          missing: [{ kind: "userns-apparmor" }],
        },
      }).kind,
    ).toBe("install");
  });

  test("a usable sandbox needs nothing (macOS-hosted included)", () => {
    expect(
      ciSandboxSetup({ ...HOSTED, availability: { kind: "usable" } }),
    ).toEqual({ kind: "nothing" });
    expect(
      ciSandboxSetup({
        ...HOSTED,
        release: { os: "darwin" },
        availability: { kind: "usable" },
      }).kind,
    ).toBe("nothing");
  });
});

describe("ciSandboxSetup off a GitHub-hosted Linux runner", () => {
  test.each<[string, Partial<CiSandboxFacts>]>([
    ["self-hosted", { runnerEnvironment: "self-hosted" }],
    ["not GitHub Actions", { githubActions: false }],
    ["a container job", { inContainer: true }],
    ["no apt-get", { hasAptGet: false }],
    ["no sudo", { canSudo: false }],
    [
      "a kernel without user namespaces",
      {
        availability: {
          kind: "unusable",
          missing: [{ kind: "container-forbids-userns" }],
        },
      },
    ],
  ])("%s gets a notice, never an install", (_n, change) => {
    const r = ciSandboxSetup({ ...HOSTED, ...change });
    expect(r.kind).toBe("notice");
    const line = r.kind === "notice" ? r.line : "";
    // Guards: the preflight prints before any file ran, so it never reports a run.
    expect(line).toMatch(/^testbud: no sandbox here: /);
    expect(line).not.toMatch(/\bran\b/);
  });
});

type Vary = (f: CiSandboxFacts) => readonly CiSandboxFacts[];

const AXES: readonly Vary[] = [
  (f) => [true, false].map((githubActions) => ({ ...f, githubActions })),
  (f) =>
    (["github-hosted", "self-hosted", undefined] as const).map(
      (runnerEnvironment) => ({ ...f, runnerEnvironment }),
    ),
  (f) => [true, false].map((inContainer) => ({ ...f, inContainer })),
  (f) => [true, false].map((canSudo) => ({ ...f, canSudo })),
  (f) =>
    [HOSTED.availability, { kind: "usable" } as const].map((availability) => ({
      ...f,
      availability,
    })),
];

/** Every way the five facts that steer the preflight can combine. */
const COMBINATIONS = AXES.reduce<readonly CiSandboxFacts[]>(
  (acc, vary) => acc.flatMap(vary),
  [HOSTED],
);

test("no combination of facts refuses", () => {
  const kinds = new Set(COMBINATIONS.map((f) => ciSandboxSetup(f).kind));
  // Guards: the preflight never decides the exit code; only a run's route refuses.
  expect([...kinds].sort((a, b) => a.localeCompare(b))).toEqual([
    "install",
    "nothing",
    "notice",
  ]);
});
