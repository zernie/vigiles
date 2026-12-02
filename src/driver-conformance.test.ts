/**
 * The driver conformance kit fires on each broken promise and stays silent on
 * a correct driver. The shipped adapters' own runs are in
 * `adapter-contract.test.ts`; here each check gets a planted defect.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { defaultAdapter } from "./adapter-registry.js";
import type { HarnessAdapter } from "./core/adapter.js";
import type { HarnessTestDriver } from "./core/harness-driver.js";
import { runDriverConformance } from "./driver-conformance.js";

type Testable = Extract<HarnessAdapter, { readonly harnessTesting: true }>;

/** The default adapter, narrowed to its harness-testing arm. */
function testable(): Testable {
  if (!defaultAdapter.harnessTesting)
    throw new Error("the default adapter must be harness-testable");
  return defaultAdapter;
}

/** The default adapter with one driver method replaced. */
async function adapterWith(
  patch: Partial<HarnessTestDriver>,
): Promise<Testable> {
  const base = testable();
  const driver = await base.harnessTestDriver();
  return {
    ...base,
    harnessTestDriver: () => Promise.resolve({ ...driver, ...patch }),
  };
}

test("a correct driver draws no finding", async () => {
  // Guards: silent on correct, before any "fails on broken" below.
  assert.deepEqual(await runDriverConformance(defaultAdapter), {
    ok: true,
    failures: [],
  });
});

test("a write outside the run dir is a finding", async () => {
  // Guards: prepareWorld may never touch the user's world.
  const adapter = await adapterWith({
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

test("a fire invented from a silent run is a finding", async () => {
  // Guards: "none fired" is never confused with "fired".
  const adapter = await adapterWith({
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

test("an undelivered extension in an empty project is a finding", async () => {
  const adapter = await adapterWith({ declaredExtensions: () => ["ghost"] });
  assert.equal((await runDriverConformance(adapter)).ok, false);
});

test("a versionCheck that accepts text with no version is a finding", async () => {
  // Guards: an unparsable version becomes a refusal, never a run.
  const base = testable();
  const adapter = {
    ...base,
    runtime: {
      ...base.runtime,
      versionCheck: () => ({ kind: "supported", version: "0.0.0" }) as const,
    },
  };
  assert.equal((await runDriverConformance(adapter)).ok, false);
});
