/**
 * The conformance kit's check of `HarnessDialect.experimental_agentFiles`
 * (#1123): every registered adapter passes, and rules that no file can reach,
 * or that carry no evidence, are reported. Beside `adapter-conformance.test.ts`
 * rather than in it, which is at its size limit.
 */
import { expect, test } from "vitest";
import { omit } from "remeda";
import type { HarnessAdapter } from "./core/adapter.js";
import type { AgentFileRules } from "./core/agent-files.js";
import { runAdapterConformance } from "./adapter-conformance.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";

const FIELD = "dialect.experimental_agentFiles";

/** The failures the agent-file rules draw, with `layout` over the adapter's. */
function agentFileFailures(
  adapter: HarnessAdapter,
  layout: HarnessAdapter["layout"],
  capturedFrom = "docs",
): readonly string[] {
  const rules: AgentFileRules = {
    unnamed: { project: "documentation", plugin: "agent" },
    capturedFrom,
  };
  const ruled: HarnessAdapter = {
    ...adapter,
    layout,
    dialect: { ...adapter.dialect, experimental_agentFiles: rules },
  };
  return runAdapterConformance(ruled).failures.filter((f) =>
    f.startsWith(FIELD),
  );
}

sharedSuite(
  "a dialect's agent-file rules fit its layout (#1123)",
  (adapter) => {
    const withAgents = {
      ...adapter.layout,
      surfaces: { ...adapter.layout.surfaces, agent: "agents" },
      userSurfaceRoot: adapter.layout.userSurfaceRoot ?? ".home",
    };

    test("the registered adapter passes", () => {
      expect(
        runAdapterConformance(adapter).failures.filter((f) =>
          f.startsWith(FIELD),
        ),
      ).toEqual([]);
    });

    test("rules on a layout with no agents or no project scope, or without evidence, are reported", () => {
      expect(agentFileFailures(adapter, withAgents)).toEqual([]);
      const noAgent = {
        ...withAgents,
        surfaces: omit(withAgents.surfaces, ["agent"]),
      };
      // Guards: rules that no file can reach are caught.
      expect(agentFileFailures(adapter, noAgent)).toHaveLength(1);
      // Guards: a project rule with no project scope is caught.
      const noHome = omit(withAgents, ["userSurfaceRoot"]);
      expect(agentFileFailures(adapter, noHome)).toHaveLength(1);
      // Guards: a claim about the harness without its evidence is caught.
      expect(agentFileFailures(adapter, withAgents, " ")).toHaveLength(1);
    });
  },
);
