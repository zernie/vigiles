/**
 * The route of one `runHarnessTest` run (`harnessExecution`): the shared
 * router's verdict on the harness surface, then the runtime's own
 * `confinedRun` capability. Pure: a fake confiner and fake machine facts.
 */
import assert from "node:assert/strict";
import { omit } from "remeda";
import { expect, it } from "vitest";

import type { Confiner } from "./core/confine.js";
import type { HarnessRuntime } from "./core/runtime.js";
import type { EnvRouteFacts } from "./core/env-route-facts.js";
import type { RouteFacts } from "./core/sandbox-route.js";
import {
  AUTO_SANDBOX,
  parseSandboxOption,
  type ParsedSandbox,
} from "./core/script-options.js";
import {
  harnessExecution,
  type Execution,
  type HarnessRun,
  type HarnessRouteHost,
} from "./harness-route.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";

const USABLE: Confiner = {
  kind: "usable",
  name: "fake",
  runSync: () => {
    throw new Error("never run");
  },
  run: () => Promise.reject(new Error("never run")),
};
const UNUSABLE: Confiner = {
  kind: "unusable",
  reason: "no backend on this box",
};

/** A machine with no sandbox, as the real probe reports one. */
const NO_SANDBOX_HERE: RouteFacts = {
  availability: {
    kind: "unusable",
    missing: [{ kind: "packages", names: ["bwrap"] }],
  },
  platform: "linux",
  release: { os: "other", name: "linux" },
  expectSandbox: false,
  githubHosted: false,
  inContainer: false,
};

/** An env with no promise, no container and no hosted runner. */
const PLAIN_ENV: EnvRouteFacts = {
  expectSandbox: false,
  githubHosted: false,
  inContainer: false,
};

/** A caller's `sandbox` option, parsed as every door parses it. */
const mode = (raw: unknown): ParsedSandbox =>
  parseSandboxOption(raw, "runHarnessTest");

interface Routed {
  readonly exec: Execution;
  readonly probes: number;
}

/** Route a run on `confiner`, counting the probes. */
function route(
  run: HarnessRun,
  confiner: Confiner,
  routeFacts?: () => RouteFacts,
): Routed {
  return routeOn({ run, confiner, routeFacts, env: PLAIN_ENV });
}

/** Route a run on `confiner` under the env facts `env`. */
function routeIn(env: EnvRouteFacts, run: HarnessRun, confiner: Confiner) {
  return routeOn({ run, confiner, env });
}

function routeOn(at: {
  readonly run: HarnessRun;
  readonly confiner: Confiner;
  readonly routeFacts?: () => RouteFacts;
  readonly env: EnvRouteFacts;
}): Routed {
  const { run, confiner, routeFacts, env } = at;
  let probes = 0;
  const host: HarnessRouteHost = {
    confiner: () => {
      probes += 1;
      return confiner;
    },
    envFacts: () => env,
    ...(routeFacts === undefined ? {} : { routeFacts }),
  };
  return { exec: harnessExecution(run, host), probes };
}

function runOf(
  runtime: HarnessRuntime,
  over: Partial<HarnessRun> = {},
): HarnessRun {
  return {
    extension: false,
    mode: AUTO_SANDBOX,
    runtime,
    runDir: "/run",
    ...over,
  };
}

const capable = (r: HarnessRuntime): HarnessRuntime => ({
  ...r,
  confinedRun: true,
});
const incapable = (r: HarnessRuntime): HarnessRuntime =>
  omit(r, ["confinedRun"]);

sharedSuite("the route of a harness-test opt-out", (adapter) => {
  it("never probes the machine for an opt-out, and prints its statement", () => {
    for (const [raw, line] of [
      [
        { dangerouslyUnsandboxed: "a VM I throw away" },
        "vigiles: sandbox: none (a VM I throw away)",
      ],
      [
        { external: "the CI container" },
        "vigiles: sandbox: external (the CI container)",
      ],
    ] as const) {
      for (const extension of [false, true]) {
        const { exec, probes } = routeIn(
          { ...PLAIN_ENV, inContainer: true },
          runOf(capable(adapter.runtime), { mode: mode(raw), extension }),
          UNUSABLE,
        );
        // Guards: an opt-out runs direct with the caller's own statement, a
        // plugin extension included, whatever the machine has.
        expect(exec).toEqual({ kind: "direct", lines: [line] });
        // Guards: an opt-out never starts the sandbox probe.
        expect(probes).toBe(0);
      }
    }
  });

  it("adds the unconfirmed line for an external opt-out nothing confirms", () => {
    const { exec } = route(
      runOf(capable(adapter.runtime), { mode: mode({ external: "a VM" }) }),
      USABLE,
    );
    if (exec.kind !== "direct") throw new Error(`got ${exec.kind}`);
    // Guards: the statement stands, and one more line says nothing here backs it.
    expect(exec.lines).toHaveLength(2);
    expect(exec.lines[1]).toContain("could not be confirmed");
  });

  it("refuses an unconfirmed external opt-out under VIGILES_EXPECT_SANDBOX", () => {
    const run = runOf(capable(adapter.runtime), {
      mode: mode({ external: "a VM" }),
    });
    const promised = { ...PLAIN_ENV, expectSandbox: true };
    const refused = routeIn(promised, run, USABLE);
    if (refused.exec.kind !== "refuse")
      throw new Error(`got ${refused.exec.kind}`);
    // Guards: the refusal names the promise and what would have confirmed it.
    expect(refused.exec.reason).toContain("VIGILES_EXPECT_SANDBOX=1");
    expect(refused.exec.reason).toContain("/.dockerenv");
    // Guards: a hosted runner, or a container marker, confirms it.
    for (const marker of [{ githubHosted: true }, { inContainer: true }])
      expect(routeIn({ ...promised, ...marker }, run, USABLE).exec.kind).toBe(
        "direct",
      );
  });
});

sharedSuite("the route of a harness test", (adapter) => {
  it("runs confined exactly when the runtime declares confinedRun", () => {
    const { exec } = route(runOf(adapter.runtime), USABLE);
    // Guards: the capability decides, read off the adapter, not its name.
    expect(exec.kind).toBe(
      adapter.runtime.confinedRun === true ? "confined" : "direct",
    );
  });

  it("confines your own inline world by default where a sandbox works", () => {
    const { exec } = route(runOf(capable(adapter.runtime)), USABLE);
    expect(exec.kind).toBe("confined");
  });

  it("runs an inline world unconfined with one line where no sandbox works", () => {
    const { exec } = route(runOf(capable(adapter.runtime)), UNUSABLE);
    if (exec.kind !== "direct") throw new Error(`got ${exec.kind}`);
    // Guards: the line names why, from the confiner's own reason.
    expect(exec.lines.join("\n")).toContain("no backend on this box");
    // Guards: it prints before the run, and names the option a harness test takes.
    expect(exec.lines.join("\n")).toContain("runs WITHOUT one");
    expect(exec.lines.join("\n")).toContain(
      'sandbox: { dangerouslyUnsandboxed: "<why>" }',
    );
  });

  it("refuses a plugin, and sandbox: strict, where no sandbox works", () => {
    for (const over of [{ extension: true }, { mode: mode("strict") }]) {
      const { exec } = route(runOf(capable(adapter.runtime), over), UNUSABLE);
      if (exec.kind !== "refuse") throw new Error(`got ${exec.kind}`);
      expect(exec.reason).toContain("no backend on this box");
    }
  });
});

sharedSuite(
  "the route of a harness test on a machine with no sandbox",
  (adapter) => {
    it("reads the machine's missing pieces when it agrees there is no sandbox", () => {
      const { exec } = route(
        runOf(capable(adapter.runtime)),
        UNUSABLE,
        () => NO_SANDBOX_HERE,
      );
      if (exec.kind !== "direct") throw new Error(`got ${exec.kind}`);
      expect(exec.lines.join("\n")).toContain("bubblewrap not installed");
    });

    it("lets a fake confiner's word win over the machine's", () => {
      const usable = route(
        runOf(capable(adapter.runtime)),
        USABLE,
        () => NO_SANDBOX_HERE,
      );
      expect(usable.exec.kind).toBe("confined");
      const unusable = route(runOf(capable(adapter.runtime)), UNUSABLE, () => ({
        ...NO_SANDBOX_HERE,
        availability: { kind: "usable" },
      }));
      if (unusable.exec.kind !== "direct") throw new Error("expected direct");
      expect(unusable.exec.lines.join("\n")).toContain(
        "no backend on this box",
      );
    });

    it("refuses an unconfined inline run under VIGILES_EXPECT_SANDBOX", () => {
      const { exec } = route(runOf(capable(adapter.runtime)), UNUSABLE, () => ({
        ...NO_SANDBOX_HERE,
        expectSandbox: true,
      }));
      expect(exec.kind).toBe("refuse");
    });
  },
);

sharedSuite(
  "the route of a runtime that declares no confined run",
  (adapter) => {
    it("runs an inline world of a runtime with no confined run unconfined, with one line", () => {
      const runtime = { ...incapable(adapter.runtime), name: "other" };
      const { exec } = route(runOf(runtime), USABLE);
      assert.deepEqual(exec, {
        kind: "direct",
        lines: [
          "vigiles: sandbox: none (the other adapter declares no confined run)",
        ],
      });
    });

    it("refuses an inline world it cannot confine under VIGILES_EXPECT_SANDBOX", () => {
      const promised = (): RouteFacts => ({
        ...NO_SANDBOX_HERE,
        availability: { kind: "usable" },
        expectSandbox: true,
      });
      const { exec } = route(
        runOf(incapable(adapter.runtime)),
        USABLE,
        promised,
      );
      if (exec.kind !== "refuse") throw new Error(`got ${exec.kind}`);
      // Guards: the promise refuses the run the runtime would have taken off
      // the sandbox, and the refusal names both the promise and the reason.
      expect(exec.reason).toContain("VIGILES_EXPECT_SANDBOX=1");
      expect(exec.reason).toContain("declares no confined run");
      // Guards: the adapter as it ships runs confined, or refuses: never direct.
      const shipped = route(runOf(adapter.runtime), USABLE, promised);
      expect(shipped.exec.kind).toBe(
        adapter.runtime.confinedRun === true ? "confined" : "refuse",
      );
    });

    it("refuses a plugin, and sandbox: strict, of a runtime with no confined run", () => {
      const runtime = { ...incapable(adapter.runtime), name: "other" };
      for (const over of [{ extension: true }, { mode: mode("strict") }]) {
        const { exec } = route(runOf(runtime, over), USABLE);
        if (exec.kind !== "refuse") throw new Error(`got ${exec.kind}`);
        expect(exec.reason).toContain(
          "the other adapter declares no confined run",
        );
      }
    });
  },
);
