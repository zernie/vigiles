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
import type { RouteFacts } from "./core/sandbox-route.js";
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
};

/** Route a run on `confiner`, counting the probes. */
function route(
  run: HarnessRun,
  confiner: Confiner,
  routeFacts?: () => RouteFacts,
): { readonly exec: Execution; readonly probes: number } {
  let probes = 0;
  const host: HarnessRouteHost = {
    confiner: () => {
      probes += 1;
      return confiner;
    },
    ...(routeFacts === undefined ? {} : { routeFacts }),
  };
  return { exec: harnessExecution(run, host), probes };
}

function runOf(
  runtime: HarnessRuntime,
  over: Partial<HarnessRun> = {},
): HarnessRun {
  return { extension: false, mode: "auto", runtime, runDir: "/run", ...over };
}

const capable = (r: HarnessRuntime): HarnessRuntime => ({
  ...r,
  confinedRun: true,
});
const incapable = (r: HarnessRuntime): HarnessRuntime =>
  omit(r, ["confinedRun"]);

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

  it("never probes the machine for an opt-out", () => {
    for (const over of [
      { mode: false as const },
      { mode: { off: "a VM I throw away" }, extension: true },
    ]) {
      const { exec, probes } = route(
        runOf(capable(adapter.runtime), over),
        UNUSABLE,
      );
      // Guards: an opt-out runs direct, with no line, whatever the machine has.
      expect(exec).toEqual({ kind: "direct" });
      // Guards: an opt-out never starts the sandbox probe.
      expect(probes).toBe(0);
    }
  });

  it("refuses sandbox: false beside an extension: the opt-out must name a reason", () => {
    const { exec, probes } = route(
      runOf(capable(adapter.runtime), { mode: false, extension: true }),
      USABLE,
    );
    if (exec.kind !== "refuse") throw new Error(`got ${exec.kind}`);
    // Guards: the refusal names the spelling that runs the extension unconfined.
    expect(exec.reason).toContain('sandbox: { off: "<why>" }');
    // Guards: the refusal comes before any probe of the machine.
    expect(probes).toBe(0);
  });

  it("runs an inline world unconfined with one line where no sandbox works", () => {
    const { exec } = route(runOf(capable(adapter.runtime)), UNUSABLE);
    if (exec.kind !== "direct") throw new Error(`got ${exec.kind}`);
    // Guards: the line names why, from the confiner's own reason.
    expect(exec.line).toContain("no backend on this box");
    // Guards: it prints before the run, and names the option a harness test takes.
    expect(exec.line).toContain("runs WITHOUT one");
    expect(exec.line).toContain("Silence: sandbox: false");
  });

  it("refuses a plugin, and sandbox: strict, where no sandbox works", () => {
    for (const over of [{ extension: true }, { mode: "strict" as const }]) {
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
      expect(exec.line).toContain("bubblewrap not installed");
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
      expect(unusable.exec.line).toContain("no backend on this box");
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
        line: "vigiles: sandbox: none (the other adapter declares no confined run)",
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
      for (const over of [{ extension: true }, { mode: "strict" as const }]) {
        const { exec } = route(runOf(runtime, over), USABLE);
        if (exec.kind !== "refuse") throw new Error(`got ${exec.kind}`);
        expect(exec.reason).toContain(
          "the other adapter declares no confined run",
        );
      }
    });
  },
);
