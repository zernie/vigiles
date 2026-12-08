/**
 * How a confined harness test reaches the mock (`mockReach`), per runtime
 * route: `base-url` wires the mock's URL and allows only its loopback
 * `host:port`; `impersonate-host` keeps the binary's own model host, asks for
 * a `mock-model` network with the bundle in the run's directory, sets only the
 * runtime's trust and dummy key, and keeps a CA file the run already trusted.
 * Run for every shipped adapter, each by the route it declares, and for both
 * routes on each. Pure.
 */
import { join } from "node:path";
import { expect, it } from "vitest";

import type { HarnessRuntime, MockRoute } from "./core/runtime.js";
import { MODEL_CA_FILE, mockReach } from "./harness-mock-reach.js";
import { sharedSuite } from "./testing/harnesses.test-support.js";

const MOCK = "http://127.0.0.1:41234";
const RUN_DIR = "/run";

const STAND_IN: MockRoute = {
  kind: "impersonate-host",
  modelHost: "api.model.test",
  trust: (caPath) => ({
    env: { TRUST_CA: caPath },
    args: ["--ca", caPath],
  }),
};

const withRoute = (r: HarnessRuntime, route: MockRoute): HarnessRuntime => ({
  ...r,
  confinedMockRoute: route,
});

const reach = (runtime: HarnessRuntime, env: Record<string, string> = {}) =>
  mockReach({ runtime, mockUrl: MOCK, runDir: RUN_DIR, env });

sharedSuite("how a confined harness test reaches the mock", (adapter) => {
  it("follows the route the runtime declares, base-url when it declares none", () => {
    const r = reach(adapter.runtime);
    const route = adapter.runtime.confinedMockRoute ?? { kind: "base-url" };
    // Guards: the adapter's declaration decides, never the harness's name.
    expect(r.network.kind).toBe(
      route.kind === "base-url" ? "allow" : "mock-model",
    );
  });

  it("base-url: the runtime's own wiring, and the mock's loopback host:port as the one allowed host", () => {
    const runtime = withRoute(adapter.runtime, { kind: "base-url" });
    const r = reach(runtime);
    const wired = runtime.wireMock(MOCK);
    expect(r).toEqual({
      args: wired.args,
      env: wired.env,
      network: { kind: "allow", hosts: ["127.0.0.1:41234"] },
    });
  });

  it("impersonate-host: the model host stands in, the bundle is in the run dir, and only trust and the dummy key are set", () => {
    const runtime = withRoute(adapter.runtime, STAND_IN);
    const r = reach(runtime);
    const path = join(RUN_DIR, MODEL_CA_FILE);
    expect(r).toEqual({
      args: ["--ca", path],
      env: { [runtime.modelApiKeyEnv]: runtime.mockApiKey, TRUST_CA: path },
      network: {
        kind: "mock-model",
        host: "api.model.test",
        mockUrl: MOCK,
        caBundle: { path, include: [] },
      },
    });
    // Guards: no base URL reaches the binary; the stand-in is the only way to the mock.
    expect(Object.values(r.env)).not.toContain(MOCK);
  });

  it("impersonate-host: a CA file the run already trusted under that variable goes into the bundle", () => {
    const runtime = withRoute(adapter.runtime, STAND_IN);
    const r = reach(runtime, { TRUST_CA: "/etc/corp-ca.pem", OTHER: "/x" });
    expect(r.network).toMatchObject({
      caBundle: { include: ["/etc/corp-ca.pem"] },
    });
    // Guards: the run's variable now names the bundle, never the user's file.
    expect(r.env.TRUST_CA).toBe(join(RUN_DIR, MODEL_CA_FILE));
    // Guards: an empty value names no file.
    expect(reach(runtime, { TRUST_CA: "" }).network).toMatchObject({
      caBundle: { include: [] },
    });
  });
});
