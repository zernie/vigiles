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
import {
  DISTROS,
  judge,
  ProbeReport,
  SCENARIO_IDS,
  selectScenarios,
  SUITES,
  type ConfinementObs,
  type Observation,
  type ScenarioId,
  type Step,
} from "./scenarios.ts";

const CONFINED = { kind: "confined", profile: "guarded" } as const;
const UNAVAILABLE = (kind: string): ConfinementObs => ({
  kind: "unconfined",
  why: { kind: "unavailable", missing: [{ kind }] },
});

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
  return ProbeReport.parse({
    mode: "standard",
    hook: {
      kind: "ran",
      confinement: side === "confined" ? CONFINED : UNAVAILABLE("packages"),
      verdict: "blocked",
      stdout: "",
    },
    battery: {
      kind: "returned",
      confinement: side === "confined" ? CONFINED : null,
      rows: 30,
    },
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
          hook: report("confined").hook,
          battery: report("confined").battery,
        }),
      },
    );
    expect(judge("4a", obs(run, ok("bwrap-after")))).not.toEqual([]);
  });

  it("4b wants the notice and a battery refusal naming the commands and `npx vigiles test`", () => {
    const refusal =
      "vigiles: refusing to run the guardrail battery without a sandbox. … Fix: sudo apt-get install -y bubblewrap socat. On this runner `npx vigiles test` installs it";
    const good = report("direct", {
      battery: { kind: "threw", message: refusal },
    });
    const notice =
      "vigiles: ran runHook WITHOUT a sandbox: bubblewrap and socat not installed.";
    expect(judge("4b", obs(ok("probe", notice, { report: good })))).toEqual([]);
    expect(judge("4b", obs(ok("probe", "", { report: good })))).not.toEqual([]);
    const ran = report("direct");
    expect(judge("4b", obs(ok("probe", notice, { report: ran })))).not.toEqual(
      [],
    );
  });

  it("4c wants exactly one preflight notice and the battery file to fail by name", () => {
    const notice = "vigiles: ran sandboxed tests WITHOUT a sandbox: …";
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
      hook: {
        kind: "ran",
        confinement: UNAVAILABLE("container-forbids-userns"),
        verdict: "blocked",
        stdout: "",
      },
    });
    const out =
      "vigiles: ran runHook WITHOUT a sandbox: this container forbids user namespaces.";
    expect(
      judge("4d", obs(ok("bwrap-present"), ok("probe", out, { report: r }))),
    ).toEqual([]);
    const other = report("direct");
    expect(
      judge(
        "4d",
        obs(ok("bwrap-present"), ok("probe", out, { report: other })),
      ),
    ).not.toEqual([]);
  });

  it("4e fails when the preflight tried to install inside a container", () => {
    const quiet = ok(
      "vigiles-test",
      "vigiles: ran sandboxed tests WITHOUT a sandbox",
    );
    expect(judge("4e", obs(quiet, bad("bwrap-after")))).toEqual([]);
    const loud = ok(
      "vigiles-test",
      "WITHOUT a sandbox\n::group::sudo apt-get update",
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

  it("a distro row wants its exact cure, then a confined run", () => {
    for (const id of Object.keys(DISTROS) as (keyof typeof DISTROS)[]) {
      const cure = DISTROS[id].cure;
      const before = ok(
        "before",
        `vigiles: ran runHook WITHOUT a sandbox: … Fix: ${cure}.`,
        {
          report: report("direct"),
        },
      );
      const after = ok("after", "", { report: report("confined") });
      expect(judge(id, obs(before, ok("cure"), after))).toEqual([]);
      const wrong = ok(
        "before",
        "vigiles: ran runHook WITHOUT a sandbox: … Fix: install it.",
        {
          report: report("direct"),
        },
      );
      expect(judge(id, obs(wrong, ok("cure"), after))).not.toEqual([]);
    }
  });

  it("6 wants userns-apparmor named first, then a confined run with the restriction loaded", () => {
    const before = ok("before", "WITHOUT a sandbox", {
      report: report("direct", {
        hook: {
          kind: "ran",
          confinement: UNAVAILABLE("userns-apparmor"),
          verdict: "blocked",
          stdout: "",
        },
      }),
    });
    const after = ok("after", "", { report: report("confined") });
    expect(
      judge(
        "6",
        obs(before, ok("narrow-profile"), ok("restrict-still-loaded"), after),
      ),
    ).toEqual([]);
    expect(
      judge(
        "6",
        obs(before, ok("narrow-profile"), bad("restrict-still-loaded"), after),
      ),
    ).not.toEqual([]);
  });

  it("7 accepts a named Missing but not a bare probe failure", () => {
    const with_ = (kind: string) =>
      ok("probe", "", {
        report: report("direct", {
          hook: {
            kind: "ran",
            confinement: UNAVAILABLE(kind),
            verdict: "blocked",
            stdout: "",
          },
        }),
      });
    expect(judge("7", obs(ok("enforcing"), with_("userns-sysctl")))).toEqual(
      [],
    );
    expect(judge("7", obs(ok("enforcing"), with_("probe-failed")))).not.toEqual(
      [],
    );
  });

  it("8 wants every run back with its own token, confined, in both processes", () => {
    const r = (matched: number) =>
      ProbeReport.parse({
        mode: "concurrency",
        tokens: { matched, confined: 20, total: 20 },
        battery: { kind: "returned", confinement: CONFINED, rows: 30 },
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
