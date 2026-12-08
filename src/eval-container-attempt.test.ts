/**
 * The pure pieces of one container attempt (`./eval-container-attempt.ts`):
 * its mounts, its launcher, the hook exits that refuse it, and how the report
 * names its image. The attempt driven through the pipeline is in
 * `./eval-container-wiring.test.ts`.
 */
import { parseEvalSandbox } from "./core/eval-sandbox.js";
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  attemptMounts,
  containmentOf,
  executionCacheView,
  executionLockView,
  hookCouldNotRun,
  interceptCommand,
  launcherFor,
  sandboxReportOf,
} from "./eval-container-attempt.js";
import { planExecution, type ContainerPlan } from "./eval-container.js";
import type { ConfinedExecution } from "./eval-host-ready.js";

/** A container plan whose port is never called by the pieces under test. */
const plan: ContainerPlan = {
  kind: "container",
  options: {},
  image: {
    recipe: () => undefined,
    egressProbe: () => undefined,
    authEnv: [],
    authCure: "login",
  },
  homeFiles: [],
  binary: "acme",
  port: {
    preflight: () => Promise.reject(new Error("not asked")),
    run: () => Promise.reject(new Error("not asked")),
  },
  engine: { kind: "found", hash: "e1" },
};

test("attemptMounts: the agent writes its dirs and reads the extensions and the base", () => {
  const mounts = attemptMounts({
    runDir: "/r",
    extensionDirs: ["/r/ext/0"],
    baseDir: "/b",
    stubRoot: "/s",
    captureDirs: ["/c"],
  });
  // Guards: an extension copy and the workspace base are read-only to the agent.
  assert.deepEqual(Object.fromEntries(mounts.map((m) => [m.path, m.mode])), {
    "/r": "rw",
    "/r/ext/0": "ro",
    "/b": "ro",
    "/s": "rw",
    "/c": "rw",
  });
});

test("the host keeps its launcher and intercept command; a container uses the image's", () => {
  const host = { node: "/usr/bin/node", cli: "/pkg/dist/cli.js" };
  // Guards: the host path is the launcher it was given, unchanged.
  assert.equal(launcherFor(HOST, host), host);
  // Guards: a sandboxed attempt runs on the host's own files, so it calls
  // back into this node and CLI too.
  assert.equal(launcherFor(confined(["api.acme.test"]), host), host);
  // Guards: the host intercept command keeps its exact shape.
  assert.equal(
    interceptCommand(host),
    '"/usr/bin/node" "/pkg/dist/cli.js" hook-runtime intercept-tool',
  );
});

const HOST = {
  kind: "host",
  why: { kind: "opted-out", reason: "r" },
} as const;

const confined = (hosts: readonly string[]): ConfinedExecution => ({
  kind: "confined",
  hosts,
  processes: "contained",
  env: {},
  confiner: {
    kind: "usable",
    name: "fake",
    runSync: () => ({ launched: false, stderr: "" }),
    run: () => Promise.resolve({ launched: false, stderr: "" }),
  },
});

test("a sandboxed attempt keys the cache by its allowlist; an unconfined host run keeps its old key", () => {
  // Guards: an unconfined host run adds nothing, so every cached attempt
  // recorded before the sandbox keeps replaying.
  assert.equal(executionCacheView(HOST), undefined);
  // Guards: an attempt cached unconfined, or under another allowlist, is not
  // replayed as a sandboxed one.
  assert.notDeepEqual(executionCacheView(confined(["a.test"])), undefined);
  assert.notDeepEqual(
    executionCacheView(confined(["a.test"])),
    executionCacheView(confined(["b.test"])),
  );
});

test("the sandbox stays out of the lock: a lock recorded unconfined is fresh under the sandbox", () => {
  const runtime = {
    name: "acme",
    agentBinary: "acme",
    modelEgress: () => ({ kind: "hosts", hosts: ["api.acme.test"] }) as const,
  };
  const none = { kind: "local", inherit: "none" } as const;
  // Guards: confinement must not turn a committed lock stale, whichever
  // sandbox option a spec writes or a machine offers.
  for (const option of [
    undefined,
    "auto",
    "strict",
    { dangerouslyUnsandboxed: "x" },
  ] as const)
    assert.equal(
      executionLockView(
        planExecution(none, runtime, {
          sandbox: parseEvalSandbox(option, "runEval"),
        }),
      ),
      undefined,
    );
});

test("sandboxReportOf: srt with its egress, or none with why; nothing for a container", () => {
  // Guards: the report says which hosts a sandboxed run could reach.
  assert.deepEqual(sandboxReportOf(confined(["api.acme.test"])), {
    kind: "srt",
    egress: ["api.acme.test"],
    processes: "contained",
  });
  // Guards: an unconfined run reports why, never a silent absence.
  assert.deepEqual(sandboxReportOf(HOST), {
    kind: "none",
    why: { kind: "opted-out", reason: "r" },
  });
  assert.equal(
    sandboxReportOf({
      kind: "container",
      plan,
      recipe: { base: "b", npmPackages: [], binary: "acme" },
      checkShell: "host",
    }),
    undefined,
  );
  // Guards: the host-runner containment stays as it was for a sandboxed run.
  assert.deepEqual(containmentOf(confined(["a"])), {
    kind: "none",
    why: "host-runner",
  });
});

test("hookCouldNotRun: only a missing or non-executable command refuses", () => {
  const fire = (exitCode: number | undefined) => ({
    name: "h",
    event: "PreToolUse",
    exit:
      exitCode === undefined
        ? ({ reported: false } as const)
        : ({ reported: true, code: exitCode } as const),
    blocked: exitCode !== 0,
    output: "",
  });
  // Guards: 126 and 127 mean the command is not in the image.
  assert.ok(hookCouldNotRun([fire(126)])?.includes("exit 126"));
  assert.ok(hookCouldNotRun([fire(127)])?.includes("exit 127"));
  // Guards: a hook that ran and blocked (2) or passed is the harness measured.
  assert.equal(hookCouldNotRun([fire(0), fire(2), fire(undefined)]), undefined);
});

test("containmentOf: a named image is reported as named", () => {
  const named = containmentOf({
    kind: "container",
    plan: { ...plan, options: { image: "acme/agent:1" } },
    recipe: { base: "b", npmPackages: [], binary: "acme" },
    checkShell: "host",
  });
  // Guards: the report says the image that ran, not the recipe it bypassed.
  assert.deepEqual(named, { kind: "container", image: "acme/agent:1" });
});

test("a lock ignores which vigiles the built image carries; the cache does not", () => {
  const rebuilt: ContainerPlan = {
    ...plan,
    engine: { kind: "found", hash: "e2" },
  };
  const recipe = { base: "b", npmPackages: [], binary: "acme" };
  // Guards: a vigiles upgrade (a new engine hash) leaves a committed container
  // lock fresh, so CI's lock check does not go red on every engine change.
  assert.deepEqual(executionLockView(rebuilt), executionLockView(plan));
  // Guards: the local cache never replays an attempt recorded under another build.
  assert.notDeepEqual(
    executionCacheView({
      kind: "container",
      plan: rebuilt,
      recipe,
      checkShell: "host",
    }),
    executionCacheView({ kind: "container", plan, recipe, checkShell: "host" }),
  );
});

test("a lock tells a named image from a built one", () => {
  const named: ContainerPlan = { ...plan, options: { image: "acme/agent:1" } };
  // Guards: swapping the built image for a named one makes the lock stale.
  assert.notDeepEqual(executionLockView(named), executionLockView(plan));
});
