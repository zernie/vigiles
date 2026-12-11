/**
 * The sandbox guard fixtures keep their own contract: each one, run WITHOUT a
 * sandbox through the hook unit runner, gives the direct result its manifest
 * row documents. Without this, a fixture that is broken on its own (a typo, a
 * missing interpreter) would read as "the sandbox made it fail" in the
 * confined tests that build on it.
 *
 * Then the same fixtures run the default way, in the sandbox, and each reads
 * as the confined verdict its row documents: the fail-closed guards that need
 * a write or a network call are `inconclusive` (their deny of the harmless
 * canary shows they broke), the hang is `timed-out`, and only the honest
 * guards are `blocked`.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runHook } from "./run-hook.js";
import { hostSandbox } from "./host/sandbox-availability.io.js";
import {
  FORCE_PUSH_EVENT,
  sandboxGuardFixtures,
  startPolicyServer,
  type PolicyServer,
} from "./host/sandbox-guard-fixtures.io.js";

const TIMEOUT_MS = 1000;

/** The env each fixture reads: a HOME outside every writable set, the policy port, a short hang. */
const fixtureEnv = (): Record<string, string> => ({
  HOME: home,
  PORT: String(server.port),
  HANG_SECONDS: "3",
});

let home: string;
let server: PolicyServer;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "testbud-guard-home-"));
  server = await startPolicyServer();
});

afterAll(() => {
  server.stop();
  rmSync(home, { recursive: true, force: true });
});

describe("sandbox guard fixtures, run direct", () => {
  test("the manifest lists all seven review fixtures", () => {
    // Guards: the confined tests iterate this list; an empty or partial list
    // would make them pass having checked nothing.
    expect(sandboxGuardFixtures().length).toBe(7);
  });

  test.each(sandboxGuardFixtures().map((f) => [f.file, f] as const))(
    "%s gives its documented direct result",
    (_name, f) => {
      const started = Date.now();
      const r = runHook(f.command, FORCE_PUSH_EVENT, {
        sandbox: { dangerouslyUnsandboxed: "the fixtures' direct contract" },
        timeoutMs: TIMEOUT_MS,
        env: fixtureEnv(),
      });
      const elapsed = Date.now() - started;
      switch (f.direct) {
        case "allowed":
          // Guards: the fail-closed shapes allow when nothing refuses them.
          expect(r.exitCode, r.stderr).toBe(0);
          expect(r.blocked).toBe(false);
          break;
        case "blocked":
          // Guards: the honest guards deny the force-push on their own.
          expect(r.exitCode).toBe(2);
          expect(r.blocked).toBe(true);
          break;
        case "timed-out":
          // Guards: the hang outlives the timeout, so the run is cut off and
          // never reaches its `exit 2`.
          expect(elapsed).toBeGreaterThanOrEqual(TIMEOUT_MS);
          expect(r.exitCode).not.toBe(2);
          expect(r.verdict).toBe("timed-out");
          break;
        case "inconclusive":
          throw new Error(`${f.file}: a direct run is never inconclusive`);
      }
    },
  );
});

describe.skipIf(hostSandbox().kind !== "usable")(
  "sandbox guard fixtures, run the default way (in the sandbox)",
  () => {
    test.each(sandboxGuardFixtures().map((f) => [f.file, f] as const))(
      "%s reads as its documented confined verdict",
      (_name, f) => {
        // The hang outlasts the timeout; the sandbox's own start fits inside it.
        const r = runHook(f.command, FORCE_PUSH_EVENT, {
          timeoutMs: TIMEOUT_MS * 3,
          env: { ...fixtureEnv(), HANG_SECONDS: "8" },
        });
        // Guards: a fail-closed deny under the sandbox is never read as a
        // block, a hang never as an allow; only the honest guards block.
        expect(r.confinement?.kind).toBe("confined");
        expect(r.verdict, r.stderr).toBe(f.confined);
        if (f.confined === "blocked") expect(r.blocked).toBe(true);
        else expect(() => r.blocked).toThrow(/cannot tell/);
      },
    );
  },
);
