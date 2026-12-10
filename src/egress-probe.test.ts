/**
 * Tests for the egress probe's classifier (src/egress-probe.ts). The probe
 * gates the e2e allowlist tests; one that does not route must name the step
 * that stopped it, so a strict CI failure diagnoses itself. The run itself
 * reaches the network and is exercised by `src/run-hook.e2e.test.ts`.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { egressProbeLine, egressProbeOf } from "./egress-probe.js";

type ProbeRun = Parameters<typeof egressProbeOf>[1];

const probeRun = (over: Partial<ProbeRun>): ProbeRun => ({
  exitCode: 0,
  stdout: "200",
  stderr: "",
  egress: [{ host: "example.com", port: 443, ts: 1, allowed: true }],
  ...over,
});

const stepOf = (over: Partial<ProbeRun>): string => {
  const p = egressProbeOf("example.com", probeRun(over));
  return p.kind === "routes" ? "routes" : p.step;
};

test("an allowed request that got an HTTP status routes", () => {
  // Guards: the one shape that lets the e2e allowlist tests run.
  assert.equal(stepOf({}), "routes");
});

test("each way it does not route names its own step", () => {
  // Guards: curl never reached the proxy (another host's record does not count).
  assert.equal(
    stepOf({
      exitCode: 7,
      stdout: "000",
      egress: [{ host: "other.test", port: 443, ts: 1, allowed: true }],
    }),
    "proxy-saw-nothing",
  );
  // Guards: the proxy saw the allowlisted host and refused it.
  assert.equal(
    stepOf({
      exitCode: 56,
      stdout: "000",
      egress: [{ host: "example.com", port: 443, ts: 1, allowed: false }],
    }),
    "proxy-refused",
  );
  // Guards: allowed, but no status came back: the host is unreachable from here.
  assert.equal(stepOf({ exitCode: 28, stdout: "000" }), "upstream");
});

test("the line names the step and carries what curl said", () => {
  const p = egressProbeOf(
    "example.com",
    probeRun({
      exitCode: 7,
      stdout: "",
      stderr: "Failed to connect",
      egress: [],
    }),
  );
  assert.equal(p.kind, "not-routed");
  const line = p.kind === "not-routed" ? egressProbeLine(p) : "";
  // Guards: the step and what curl said reach the one line a skip or a strict
  // failure prints, so the first CI run that fails names where egress stopped.
  assert.ok(line.includes("proxy-saw-nothing"), line);
  assert.ok(line.includes("Failed to connect"), line);
});
