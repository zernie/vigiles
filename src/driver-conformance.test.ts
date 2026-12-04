/**
 * The driver conformance kit fires on each broken promise and stays silent on
 * a correct driver. The shipped adapters' own runs are in
 * `adapter-contract.test.ts`; here each check gets a planted defect, on every
 * registered harness's driver.
 */
import { it } from "vitest";
import assert from "node:assert/strict";

import type { HarnessTestDriver } from "./core/harness-driver.js";
import type { TestableAdapter } from "./core/harness-test-spec.js";
import { runDriverConformance } from "./driver-conformance.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";

/** `base` with one driver method replaced. */
async function adapterWith(
  base: TestableAdapter,
  patch: Partial<HarnessTestDriver>,
): Promise<TestableAdapter> {
  const driver = await base.harnessTestDriver();
  return {
    ...base,
    harnessTestDriver: () => Promise.resolve({ ...driver, ...patch }),
  };
}

const plantedDefects = (base: TestableAdapter): void => {
  it("a correct driver draws no finding", async () => {
    // Guards: silent on correct, before any "fails on broken" below.
    assert.deepEqual(await runDriverConformance(base), {
      ok: true,
      failures: [],
    });
  });

  it("a write outside the run dir is a finding", async () => {
    // Guards: prepareWorld may never touch the user's world.
    const adapter = await adapterWith(base, {
      prepareWorld: () => ({
        kind: "ready",
        writes: [{ path: "/etc/evil", text: "" }],
        env: {},
      }),
    });
    const r = await runDriverConformance(adapter);
    assert.equal(r.ok, false);
    assert.ok(r.failures.some((f) => f.includes("/etc/evil")));
  });
};

const plantedObservations = (base: TestableAdapter): void => {
  it("a fire invented from a silent run is a finding", async () => {
    // Guards: "none fired" is never confused with "fired".
    const adapter = await adapterWith(base, {
      observeHooks: ({ declared }) => ({
        observable: true,
        declared,
        fired: [
          {
            name: "x",
            event: "Stop",
            exit: { reported: false },
            blocked: false,
            output: "",
          },
        ],
      }),
    });
    assert.equal((await runDriverConformance(adapter)).ok, false);
  });

  it("an undelivered extension in an empty project is a finding", async () => {
    const adapter = await adapterWith(base, {
      declaredExtensions: () => ["ghost"],
    });
    assert.equal((await runDriverConformance(adapter)).ok, false);
  });

  it("a versionCheck that accepts text with no version is a finding", () => {
    // Guards: an unparsable version becomes a refusal, never a run.
    const adapter = {
      ...base,
      runtime: {
        ...base.runtime,
        versionCheck: () => ({ kind: "supported", version: "0.0.0" }) as const,
      },
    };
    return runDriverConformance(adapter).then((r) => {
      assert.equal(r.ok, false);
    });
  });
};

sharedSuite(
  "driver conformance: silent on correct, fires on a planted write",
  plantedDefects,
);

sharedSuite(
  "driver conformance: a planted observation or version is a finding",
  plantedObservations,
);
