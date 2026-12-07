/**
 * The `vigiles test` sandbox preflight over injected facts: it installs only
 * where the pure decision says so, re-probes after, and every failure ends as
 * a notice rather than a refusal or a throw.
 */
import { describe, expect, test } from "vitest";

import {
  GITHUB_HOSTED_INSTALL,
  type CiSandboxFacts,
} from "../core/ci-sandbox-setup.js";
import type { SandboxAvailability } from "../core/confinement.js";
import {
  ciRunnerOf,
  mayInstallHere,
  runInstallCommand,
  sandboxPreflight,
  type SandboxPreflightDeps,
} from "./ci-sandbox-setup.io.js";

const UNUSABLE: SandboxAvailability = {
  kind: "unusable",
  missing: [{ kind: "packages", names: ["bwrap", "socat"] }],
};

const HOSTED: CiSandboxFacts = {
  githubActions: true,
  runnerEnvironment: "github-hosted",
  release: { os: "linux", distro: "ubuntu", root: false },
  inContainer: false,
  hasAptGet: true,
  canSudo: true,
  availability: UNUSABLE,
};

interface Recorder {
  readonly deps: SandboxPreflightDeps;
  readonly ran: string[];
  readonly said: string[];
}

function recorder(
  facts: () => CiSandboxFacts,
  opts: {
    readonly status?: (cmd: string) => number | null;
    readonly after?: () => SandboxAvailability;
  } = {},
): Recorder {
  const ran: string[] = [];
  const said: string[] = [];
  return {
    ran,
    said,
    deps: {
      facts,
      run: (cmd) => {
        ran.push(cmd);
        return opts.status === undefined ? 0 : opts.status(cmd);
      },
      reprobe: opts.after ?? (() => ({ kind: "usable" })),
      say: (line) => said.push(line),
    },
  };
}

describe("ciRunnerOf / mayInstallHere", () => {
  test("only a GitHub-hosted Linux runner may install", () => {
    const linux = { os: "linux", distro: "ubuntu", root: false } as const;
    const hosted = ciRunnerOf({
      GITHUB_ACTIONS: "true",
      RUNNER_ENVIRONMENT: "github-hosted",
    });
    // Guards: the two env facts that name a GitHub-hosted runner both count.
    expect(mayInstallHere(hosted, linux)).toBe(true);
    expect(mayInstallHere(hosted, { os: "darwin" })).toBe(false);
    expect(
      mayInstallHere(
        ciRunnerOf({
          GITHUB_ACTIONS: "true",
          RUNNER_ENVIRONMENT: "self-hosted",
        }),
        linux,
      ),
    ).toBe(false);
    expect(
      mayInstallHere(
        ciRunnerOf({ RUNNER_ENVIRONMENT: "github-hosted" }),
        linux,
      ),
    ).toBe(false);
    expect(mayInstallHere(ciRunnerOf({}), linux)).toBe(false);
  });
});

describe("sandboxPreflight", () => {
  test("a usable sandbox runs nothing and prints nothing", () => {
    const r = recorder(() => ({ ...HOSTED, availability: { kind: "usable" } }));
    expect(sandboxPreflight(r.deps)).toEqual({ kind: "ready" });
    // Guards: nothing is installed where the sandbox already works.
    expect(r.ran).toEqual([]);
    expect(r.said).toEqual([]);
  });

  test("a GitHub-hosted runner runs the proven recipe, then re-probes", () => {
    const probes: number[] = [];
    const r = recorder(() => HOSTED, {
      after: () => {
        probes.push(1);
        return { kind: "usable" };
      },
    });
    expect(sandboxPreflight(r.deps)).toEqual({ kind: "installed" });
    // Guards: exactly the recipe the workflow proves, in order, and one re-probe.
    expect(r.ran).toEqual([...GITHUB_HOSTED_INSTALL]);
    expect(probes).toHaveLength(1);
    // Guards: each command sits in its own GitHub log group.
    expect(r.said.filter((l) => l.startsWith("::group::"))).toHaveLength(
      GITHUB_HOSTED_INSTALL.length,
    );
  });
});

describe("sandboxPreflight off a GitHub-hosted runner, or when an install fails", () => {
  test.each<[string, Partial<CiSandboxFacts>]>([
    ["self-hosted", { runnerEnvironment: "self-hosted" }],
    ["another CI", { githubActions: false, runnerEnvironment: undefined }],
    ["a container job", { inContainer: true }],
    ["no sudo", { canSudo: false }],
    ["no apt-get", { hasAptGet: false }],
  ])("%s gets one notice and no install", (_name, over) => {
    const r = recorder(() => ({ ...HOSTED, ...over }));
    const out = sandboxPreflight(r.deps);
    // Guards: off a GitHub-hosted runner the preflight never runs a command.
    expect(r.ran).toEqual([]);
    expect(out.kind).toBe("notice");
    expect(r.said).toHaveLength(1);
  });

  test("a failed command stops the install and ends as a notice", () => {
    const r = recorder(() => HOSTED, {
      status: (cmd) => (cmd === GITHUB_HOSTED_INSTALL[0] ? 100 : 0),
      after: () => UNUSABLE,
    });
    const out = sandboxPreflight(r.deps);
    // Guards: the commands after the failing one do not run.
    expect(r.ran).toEqual([GITHUB_HOSTED_INSTALL[0]]);
    // Guards: a failed install is a notice, never a refusal.
    expect(out.kind).toBe("notice");
  });

  test("an install that leaves the sandbox unusable is a notice", () => {
    const r = recorder(() => HOSTED, { after: () => UNUSABLE });
    expect(sandboxPreflight(r.deps).kind).toBe("notice");
  });

  test("a throwing re-probe is a notice, not a throw", () => {
    const r = recorder(() => HOSTED, {
      after: () => {
        throw new Error("srt vanished");
      },
    });
    expect(sandboxPreflight(r.deps).kind).toBe("notice");
  });

  test("a throw while reading the facts is a notice, not a throw", () => {
    const r = recorder(() => {
      throw new Error("no /proc");
    });
    // Guards: the preflight cannot crash `vigiles test` or change its exit code.
    expect(sandboxPreflight(r.deps).kind).toBe("notice");
    expect(r.ran).toEqual([]);
  });

  test("a command that did not exit counts as failed", () => {
    const r = recorder(() => HOSTED, { status: () => null });
    // Guards: a signalled `apt-get` is not read as success.
    expect(sandboxPreflight(r.deps).kind).toBe("notice");
    expect(r.ran).toHaveLength(1);
  });
});

describe("runInstallCommand", () => {
  test("returns the shell command's exit status", () => {
    // Guards: success and failure are told apart by the real shell's status.
    expect(runInstallCommand("true", "stderr")).toBe(0);
    expect(runInstallCommand("exit 3", "stderr")).toBe(3);
  });
});
