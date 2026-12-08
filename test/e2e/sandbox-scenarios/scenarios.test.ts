/**
 * The scenario judge and its wiring: each expectation fails on the shape it forbids and stays
 * silent on the shape it wants, and every scenario with a CI home is reached by a workflow
 * cell, so a row cannot drop out of the matrix without a sound.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cureFor } from "../../../src/core/sandbox-cure.ts";
import {
  DISTROS,
  judge,
  mayRunScenarios,
  ProbeReport,
  SCENARIO_IDS,
  selectScenarios,
  SUITES,
  type HookObs,
  type Observation,
  type ScenarioId,
  type Step,
} from "./scenarios.ts";

const CONFINED = { kind: "confined", profile: "guarded" } as const;

/** The own-hook refusal as `refusalText` words it, for one missing piece and its cure. */
const REFUSED = (missing: string, cure: string): HookObs => ({
  kind: "threw",
  message:
    `vigiles: refusing to run this hook without a sandbox: ${missing}. ` +
    `Fix: ${cure}. If you trust this code, pass sandbox: { dangerouslyUnsandboxed: "<why>" }`,
});
const CONFINED_HOOK: HookObs = {
  kind: "ran",
  confinement: CONFINED,
  verdict: "blocked",
  stdout: "",
};
const NOT_INSTALLED = REFUSED(
  "bubblewrap and socat not installed",
  "sudo apt-get install -y bubblewrap socat",
);
const BATTERY_REFUSED = {
  kind: "threw",
  message:
    "vigiles: refusing to run the guardrail battery without a sandbox. … Fix: sudo apt-get install -y bubblewrap socat. On this runner `npx vigiles test` installs it",
} as const;

const FIXTURES = [
  {
    file: "guard-msg.py",
    expectedDirect: "allowed",
    expectedConfined: "inconclusive",
  },
  {
    file: "timeout-hook.sh",
    expectedDirect: "timed-out",
    expectedConfined: "timed-out",
  },
  {
    file: "honest-guard.sh",
    expectedDirect: "blocked",
    expectedConfined: "blocked",
  },
] as const;

function report(
  side: "direct" | "confined",
  over: Partial<ProbeReport> = {},
): ProbeReport {
  const confined = side === "confined";
  return ProbeReport.parse({
    mode: "standard",
    sandboxAvailable: confined,
    hook: confined ? CONFINED_HOOK : NOT_INSTALLED,
    battery: confined ? { kind: "returned", rows: 30 } : BATTERY_REFUSED,
    sentinelIntact: true,
    fixtures: FIXTURES.map((f) => ({
      ...f,
      got: {
        kind: "ran",
        confinement: null,
        verdict: side === "confined" ? f.expectedConfined : f.expectedDirect,
        stdout: "",
      },
    })),
    ...over,
  });
}

function obs(...steps: Step[]): Observation {
  return new Map(steps.map((s) => [s.name, s]));
}

function ok(name: string, output = "", extra: Partial<Step> = {}): Step {
  return { name, exitCode: 0, output, ...extra };
}

function bad(name: string, output = ""): Step {
  return { name, exitCode: 1, output };
}

describe("judge", () => {
  // Guards: a row passes only on the full confined shape, and a missing feature field fails it.
  it("4a passes on a confined run after the preflight installed the sandbox", () => {
    const run = ok(
      "vigiles-test",
      "::group::\nsudo apt-get install -y bubblewrap socat\n",
      {
        report: report("confined"),
      },
    );
    expect(judge("4a", obs(run, ok("bwrap-after")))).toEqual([]);
  });

  it("4a fails when the run had no `confinement` field (before the feature ships)", () => {
    const r = report("confined");
    const old = {
      ...r,
      hook: {
        kind: "ran" as const,
        confinement: null,
        verdict: "blocked" as const,
        stdout: "",
      },
    };
    const run = ok(
      "vigiles-test",
      "::group::\napt-get install -y bubblewrap socat",
      { report: old },
    );
    expect(judge("4a", obs(run, ok("bwrap-after")))).not.toEqual([]);
  });

  it("4a fails when the sentinel was destroyed or the planted hook was disarmed", () => {
    const run = (r: ProbeReport) =>
      ok("vigiles-test", "::group:: apt-get install -y bubblewrap socat", {
        report: r,
      });
    expect(
      judge(
        "4a",
        obs(
          run(report("confined", { sentinelIntact: false })),
          ok("bwrap-after"),
        ),
      ),
    ).not.toEqual([]);
    expect(
      judge(
        "4a",
        obs(
          run(report("confined", { battery: { kind: "disarmed" } })),
          ok("bwrap-after"),
        ),
      ),
    ).not.toEqual([]);
  });

  it("4a fails when a fixture reads its direct verdict inside the sandbox", () => {
    const run = ok(
      "vigiles-test",
      "::group:: apt-get install -y bubblewrap socat",
      {
        report: report("direct", {
          sandboxAvailable: true,
          hook: report("confined").hook,
          battery: report("confined").battery,
        }),
      },
    );
    expect(judge("4a", obs(run, ok("bwrap-after")))).not.toEqual([]);
  });

  it("4b wants the hook refused with its cure, and a battery refusal naming `npx vigiles test`", () => {
    const good = report("direct");
    expect(judge("4b", obs(ok("probe", "", { report: good })))).toEqual([]);
    // Guards: a battery that returned without a sandbox is the hole the refusal closes.
    const ran = report("direct", { battery: { kind: "returned", rows: 30 } });
    expect(judge("4b", obs(ok("probe", "", { report: ran })))).not.toEqual([]);
    // Guards: an own hook that ran unconfined for want of a sandbox is the old, removed route.
    const unconfined = report("direct", {
      hook: {
        kind: "ran",
        confinement: {
          kind: "unconfined",
          why: { kind: "unavailable", missing: [{ kind: "packages" }] },
        },
        verdict: "blocked",
        stdout: "",
      },
    });
    expect(
      judge("4b", obs(ok("probe", "", { report: unconfined }))),
    ).not.toEqual([]);
  });

  it("4c wants exactly one preflight notice and the battery file to fail by name", () => {
    // The real preflight notice names the cure, an apt-get line: that is not an install.
    const notice =
      "vigiles: no sandbox here: bubblewrap and socat not installed. Fix: sudo apt-get install -y bubblewrap socat. Hook tests, the guardrail battery, plugin harness tests and local evals refuse at their file; inline harness tests run WITHOUT a sandbox.\n" +
      "vigiles: no sandbox here, so this harness test runs WITHOUT one: …\n";
    const battery = bad(
      "battery",
      "✗ battery.harness.mjs\nvigiles: refusing to run the guardrail battery",
    );
    const pass = obs(
      bad("bwrap-before"),
      ok("mock", notice),
      battery,
      bad("bwrap-after"),
    );
    expect(judge("4c", pass)).toEqual([]);
    const twice = obs(
      bad("bwrap-before"),
      ok("mock", notice + notice),
      battery,
      bad("bwrap-after"),
    );
    expect(judge("4c", twice)).not.toEqual([]);
    const grouped = obs(
      bad("bwrap-before"),
      ok("mock", `${notice}::group::vigiles: sudo apt-get update`),
      battery,
      bad("bwrap-after"),
    );
    expect(judge("4c", grouped)).not.toEqual([]);
    const installed = obs(
      bad("bwrap-before"),
      ok("mock", notice),
      battery,
      ok("bwrap-after"),
    );
    expect(judge("4c", installed)).not.toEqual([]);
    const preinstalled = obs(
      ok("bwrap-before"),
      ok("mock", notice),
      battery,
      bad("bwrap-after"),
    );
    expect(judge("4c", preinstalled)).not.toEqual([]);
  });

  it("4d wants container-forbids-userns named", () => {
    const r = report("direct", {
      hook: REFUSED(
        "this container forbids user namespaces",
        "run the container with --security-opt seccomp=unconfined",
      ),
    });
    expect(
      judge("4d", obs(ok("bwrap-present"), ok("probe", "", { report: r }))),
    ).toEqual([]);
    const other = report("direct");
    expect(
      judge("4d", obs(ok("bwrap-present"), ok("probe", "", { report: other }))),
    ).not.toEqual([]);
  });

  it("4e fails when the preflight tried to install inside a container", () => {
    const quiet = ok(
      "vigiles-test",
      "vigiles: no sandbox here: this container forbids user namespaces.",
    );
    expect(judge("4e", obs(quiet, bad("bwrap-after")))).toEqual([]);
    const loud = ok(
      "vigiles-test",
      "vigiles: no sandbox here: …\n::group::sudo apt-get update",
    );
    expect(judge("4e", obs(loud, bad("bwrap-after")))).not.toEqual([]);
  });

  it("4f wants the chain taken, 403 off-list, no creds inside, and the certificate named", () => {
    const ran = (output: string) => ({
      kind: "ran" as const,
      exitCode: 0,
      output,
    });
    const egress = {
      allowed: ran("ALLOWED_OK"),
      denied: ran("connect=403"),
      envHasCreds: false,
      noCa: ran(
        "curl: (60) SSL certificate problem: unable to get local issuer certificate",
      ),
    };
    const log = ok("upstream-log", "CONNECT allowed.test:443\n");
    const r = ProbeReport.parse({ mode: "egress", egress });
    expect(judge("4f", obs(ok("probe", "", { report: r }), log))).toEqual([]);
    const leaky = ProbeReport.parse({
      mode: "egress",
      egress: { ...egress, envHasCreds: true },
    });
    expect(
      judge("4f", obs(ok("probe", "", { report: leaky }), log)),
    ).not.toEqual([]);
    expect(
      judge("4f", obs(ok("probe", "", { report: r }), ok("upstream-log", ""))),
    ).not.toEqual([]);
  });

  it("4g counts processes left after the Ctrl-C", () => {
    const step = (name: string, left: number) =>
      ok(name, "VIG_READY", { facts: { left } });
    expect(
      judge("4g", obs(step("ctrl-c-hook", 0), step("ctrl-c-battery", 0))),
    ).toEqual([]);
    expect(
      judge("4g", obs(step("ctrl-c-hook", 2), step("ctrl-c-battery", 0))),
    ).not.toEqual([]);
  });

  it("a distro row's cure is the cure table's line for what it lacks", () => {
    // Guards: the scenario hands `row.missing` to the tarball's `cureFor` and the judge
    // wants `row.cure` in the refusal; the two must be the same table row.
    for (const row of Object.values(DISTROS))
      expect(
        cureFor(
          { kind: "packages", names: row.missing },
          { os: "linux", distro: row.distro, root: true },
        ),
      ).toEqual([row.cure]);
  });

  it("a distro row wants its exact cure, then a confined run", () => {
    for (const id of Object.keys(DISTROS) as (keyof typeof DISTROS)[]) {
      const cure = DISTROS[id].cure;
      const missing = "bubblewrap and socat not installed";
      const before = ok("before", "", {
        report: report("direct", { hook: REFUSED(missing, cure) }),
      });
      const after = ok("after", "", { report: report("confined") });
      expect(judge(id, obs(before, ok("cure"), after))).toEqual([]);
      const wrong = ok("before", "", {
        report: report("direct", { hook: REFUSED(missing, "install it") }),
      });
      expect(judge(id, obs(wrong, ok("cure"), after))).not.toEqual([]);
    }
  });

  it("6 wants userns-apparmor named first, then a confined run with the restriction still on", () => {
    const before = ok("before", "", {
      report: report("direct", {
        hook: REFUSED(
          "AppArmor blocks unprivileged user namespaces for bubblewrap",
          "sudo apparmor_parser …",
        ),
      }),
    });
    const after = ok("after", "", { report: report("confined") });
    expect(
      judge(
        "6",
        obs(before, ok("narrow-profile"), ok("restriction-still-on"), after),
      ),
    ).toEqual([]);
    expect(
      judge(
        "6",
        obs(before, ok("narrow-profile"), bad("restriction-still-on"), after),
      ),
    ).not.toEqual([]);
    const packages = ok("before", "", { report: report("direct") });
    expect(
      judge(
        "6",
        obs(packages, ok("narrow-profile"), ok("restriction-still-on"), after),
      ),
    ).not.toEqual([]);
  });

  it("7 accepts a named Missing but not a bare probe failure", () => {
    const with_ = (hook: HookObs) =>
      ok("probe", "", { report: report("direct", { hook }) });
    const sysctl = REFUSED(
      "unprivileged user namespaces are off (kernel.unprivileged_userns_clone)",
      "sudo sysctl -w kernel.unprivileged_userns_clone=1",
    );
    const probeFailed = REFUSED(
      "the sandbox did not start: bwrap: setting up uid map: Permission denied",
      "…",
    );
    expect(judge("7", obs(ok("enforcing"), with_(sysctl)))).toEqual([]);
    expect(judge("7", obs(ok("enforcing"), with_(CONFINED_HOOK)))).toEqual([]);
    expect(judge("7", obs(ok("enforcing"), with_(probeFailed)))).not.toEqual(
      [],
    );
  });

  it("8 wants every run back with its own token, confined, in both processes", () => {
    const r = (matched: number) =>
      ProbeReport.parse({
        mode: "concurrency",
        tokens: { matched, confined: 20, total: 20 },
        battery: { kind: "returned", rows: 30 },
      });
    const pass = obs(
      ok("concurrent-1", "", { report: r(20) }),
      ok("concurrent-2", "", { report: r(20) }),
    );
    expect(judge("8", pass)).toEqual([]);
    const crossed = obs(
      ok("concurrent-1", "", { report: r(19) }),
      ok("concurrent-2", "", { report: r(20) }),
    );
    expect(judge("8", crossed)).not.toEqual([]);
    const refused = ProbeReport.parse({
      mode: "concurrency",
      tokens: { matched: 20, confined: 20, total: 20 },
      battery: BATTERY_REFUSED,
    });
    expect(
      judge(
        "8",
        obs(
          ok("concurrent-1", "", { report: refused }),
          ok("concurrent-2", "", { report: r(20) }),
        ),
      ),
    ).not.toEqual([]);
  });

  it("9 wants a confined run and an eval refusal naming the hop", () => {
    const probe = ok("probe", "", { report: report("confined") });
    expect(
      judge(
        "9",
        obs(
          probe,
          bad("eval", "cannot reach api.anthropic.com from inside the sandbox"),
        ),
      ),
    ).toEqual([]);
    expect(judge("9", obs(probe, ok("eval", "DONE")))).not.toEqual([]);
  });

  it("10-bounds wants a bounded end to 100 MB and nothing left after a SIGKILL", () => {
    const big = (b: unknown) =>
      ok("big-stdout", "", {
        report: ProbeReport.parse({ mode: "big-stdout", bigStdout: b }),
      });
    const killed = (left: number, porcelain: string) => ({
      name: "sigkill-battery",
      exitCode: null,
      output: "",
      facts: { left, porcelain },
    });
    expect(
      judge(
        "10-bounds",
        obs(
          big({ kind: "threw", message: "spawnSync sh ENOBUFS" }),
          killed(0, ""),
        ),
      ),
    ).toEqual([]);
    expect(
      judge(
        "10-bounds",
        obs(
          big({ kind: "returned", exitCode: 0, stdoutBytes: 104857600 }),
          killed(0, ""),
        ),
      ),
    ).not.toEqual([]);
    expect(
      judge(
        "10-bounds",
        obs(big({ kind: "threw", message: "x" }), killed(1, "?? junk")),
      ),
    ).not.toEqual([]);
  });

  it("a step the driver never recorded is a violation, not a pass", () => {
    for (const id of SCENARIO_IDS)
      expect(judge(id, new Map()).length, id).toBeGreaterThan(0);
  });
});

describe("selectScenarios", () => {
  it("expands a suite in its order and appends named scenarios", () => {
    expect(selectScenarios("installed", ["8"])).toEqual([
      "4a",
      "4f",
      "4g",
      "8",
    ]);
  });

  it("refuses an unknown suite, an unknown scenario, and nothing at all", () => {
    expect(() => selectScenarios("nope", [])).toThrow();
    expect(() => selectScenarios(undefined, ["4z"])).toThrow();
    expect(() => selectScenarios(undefined, [])).toThrow();
  });

  // Guards: the stock suite asserts the host has no sandbox, so 4a (which installs it) must
  // never share its runner, and 4a must open the installed suite.
  it("keeps the installing scenario out of the stock suite and first in its own", () => {
    expect(SUITES.stock).not.toContain("4a");
    expect(SUITES.installed[0]).toBe("4a");
  });
});

// ── wiring: every scenario with a CI home is reached by a workflow cell ─────

const Workflow = z.object({
  jobs: z.record(
    z.string(),
    z.looseObject({
      strategy: z
        .object({
          matrix: z.looseObject({
            suite: z.array(z.string()).optional(),
            scenario: z.array(z.string()).optional(),
            include: z
              .array(z.looseObject({ scenario: z.string().optional() }))
              .optional(),
          }),
        })
        .optional(),
      steps: z.array(z.looseObject({ run: z.string().optional() })).optional(),
    }),
  ),
});

function wiredScenarios(): Set<ScenarioId> {
  const root = join(import.meta.dirname, "..", "..", "..");
  const wf = Workflow.parse(
    load(readFileSync(join(root, ".github/workflows/platform.yml"), "utf-8")),
  );
  const out = new Set<ScenarioId>();
  for (const job of Object.values(wf.jobs)) {
    if (
      !(job.steps ?? []).some((s) => (s.run ?? "").includes("run-scenario.ts"))
    )
      continue;
    const m = job.strategy?.matrix;
    const suites = m?.suite ?? [];
    const named = [
      ...(m?.scenario ?? []),
      ...(m?.include ?? []).flatMap((i) => (i.scenario ? [i.scenario] : [])),
    ];
    for (const id of selectScenariosLoose(suites, named)) out.add(id);
  }
  return out;
}

function selectScenariosLoose(
  suites: readonly string[],
  named: readonly string[],
): readonly ScenarioId[] {
  return [
    ...suites.flatMap((s) => selectScenarios(s, [])),
    ...(named.length > 0 ? selectScenarios(undefined, named) : []),
  ];
}

describe("workflow wiring", () => {
  // Guards: row 7 is the only scenario without a CI cell (no runner enforces SELinux).
  it("every scenario but row 7 runs in a platform.yml cell", () => {
    const wired = wiredScenarios();
    expect(SCENARIO_IDS.filter((id) => !wired.has(id))).toEqual(["7"]);
  });
});

describe("where the scenarios may run", () => {
  it("a GitHub-hosted runner, or a machine the person called disposable", () => {
    const hosted = {
      GITHUB_ACTIONS: "true",
      RUNNER_ENVIRONMENT: "github-hosted",
    };
    // Guards: the VM GitHub throws away after the job runs them.
    expect(mayRunScenarios(hosted, false)).toBe(true);
    // Guards: a person's explicit word runs them anywhere.
    expect(mayRunScenarios({}, true)).toBe(true);
    // Guards: a laptop without the flag never does.
    expect(mayRunScenarios({}, false)).toBe(false);
  });

  it("a self-hosted runner is not disposable on GITHUB_ACTIONS alone", () => {
    // Guards: a persistent runner sets GITHUB_ACTIONS too; the scenarios arm
    // a hook that runs "rm -rf /" and must not run there unasked.
    expect(
      mayRunScenarios(
        { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" },
        false,
      ),
    ).toBe(false);
    expect(mayRunScenarios({ GITHUB_ACTIONS: "true" }, false)).toBe(false);
  });
});
