/**
 * How a CONFINED harness test reaches the host's mock model: the argv and env
 * the agent gets, and the network the sandbox is asked for. Which of the two
 * routes applies is the runtime's fact (`HarnessRuntime.confinedMockRoute`),
 * so this module names no harness, no variable and no host.
 *
 * - `base-url`: `wireMock(mockUrl)`, and the mock's loopback `host:port` as
 *   the one allowed host.
 * - `impersonate-host`: the binary keeps its own model host; the sandbox's
 *   proxy answers it (`ConfineNetwork` `mock-model`) with a CA made for the
 *   run, written to `model-ca.pem` in the run's directory, which the runtime's
 *   `trust` points the binary at. A CA file the run's env already named under
 *   that variable goes into the bundle first, so it is extended, not replaced.
 *
 * Pure: the bundle is written by the backend's proxy, not here.
 */
import { join } from "node:path";
import type { ConfineNetwork } from "./core/confine.js";
import type { HarnessRuntime, MockRoute } from "./core/runtime.js";

/** What the agent is launched with to reach the mock, and the network it needs. */
export interface MockReach {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly network: ConfineNetwork;
}

/** The facts one confined run reaches the mock from. */
export interface MockReachRun {
  readonly runtime: HarnessRuntime;
  /** The mock's loopback URL, e.g. `http://127.0.0.1:41234`. */
  readonly mockUrl: string;
  /** The run's own directory, where the trust bundle is written. */
  readonly runDir: string;
  /** The env the run carries before the mock is wired in. */
  readonly env: Readonly<Record<string, string>>;
}

/** The bundle's name in the run's directory. */
export const MODEL_CA_FILE = "model-ca.pem";

const BASE_URL: MockRoute = { kind: "base-url" };

/** How this run reaches the mock, by its runtime's declared route. */
export function mockReach(run: MockReachRun): MockReach {
  const route = run.runtime.confinedMockRoute ?? BASE_URL;
  switch (route.kind) {
    case "base-url": {
      const wired = run.runtime.wireMock(run.mockUrl);
      return {
        args: wired.args,
        env: wired.env,
        network: { kind: "allow", hosts: [new URL(run.mockUrl).host] },
      };
    }
    case "impersonate-host":
      return impersonated(run, route);
  }
}

function impersonated(
  run: MockReachRun,
  route: Extract<MockRoute, { kind: "impersonate-host" }>,
): MockReach {
  const { runtime } = run;
  const path = join(run.runDir, MODEL_CA_FILE);
  const trust = route.trust(path);
  return {
    args: trust.args,
    env: { [runtime.modelApiKeyEnv]: runtime.mockApiKey, ...trust.env },
    network: {
      kind: "mock-model",
      host: route.modelHost,
      mockUrl: run.mockUrl,
      caBundle: { path, include: alreadyTrusted(run.env, trust.env) },
    },
  };
}

/** The CA files `env` already names under a variable the trust sets. */
function alreadyTrusted(
  env: Readonly<Record<string, string>>,
  trustEnv: Readonly<Record<string, string>>,
): readonly string[] {
  return Object.keys(trustEnv).flatMap((name) => {
    const file = env[name] ?? "";
    return file === "" ? [] : [file];
  });
}
