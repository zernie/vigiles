/**
 * `resolveExternal`: `sandbox: { external }` runs unconfined whatever the
 * machine, and only `TESTBUD_EXPECT_SANDBOX=1` with no container or
 * hosted-runner marker refuses it.
 */
import { expect, test } from "vitest";

import type { EnvRouteFacts } from "./env-route-facts.js";
import { resolveExternal } from "./external-route.js";

const BOOLS = [false, true] as const;
const ROWS: readonly EnvRouteFacts[] = BOOLS.flatMap((expectSandbox) =>
  BOOLS.flatMap((inContainer) =>
    BOOLS.map((githubHosted) => ({ expectSandbox, inContainer, githubHosted })),
  ),
);

test.each(ROWS)(
  "expect=$expectSandbox container=$inContainer hosted=$githubHosted",
  (f) => {
    const confirmed = f.inContainer || f.githubHosted;
    const route = resolveExternal("a VM", f);
    // Guards: the route table: refuse only at expect=1 with no marker; else
    // run, carrying the statement and whether a marker confirmed it.
    if (f.expectSandbox && !confirmed) {
      expect(route.kind).toBe("refuse");
      return;
    }
    expect(route).toEqual({
      kind: "run",
      confinement: {
        kind: "unconfined",
        why: { kind: "external", reason: "a VM", confirmed },
      },
    });
  },
);

test("the refusal names the promise and the markers it checked", () => {
  const route = resolveExternal("a VM", {
    expectSandbox: true,
    inContainer: false,
    githubHosted: false,
  });
  const message = route.kind === "refuse" ? route.message : "";
  // Guards: the user learns which promise refused it and what would confirm it.
  expect(message).toContain("TESTBUD_EXPECT_SANDBOX=1");
  expect(message).toContain("/.dockerenv");
});
