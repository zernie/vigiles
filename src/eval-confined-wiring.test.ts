/**
 * A local eval in the sandbox (vigiles#1062) through the trial pipeline of
 * `./eval.ts`, driven by `runEvalWith` against a FAKE confiner registered for
 * the runner — no srt. What the fake records is what the real sandbox would
 * be asked: one check before trial 1, then one confined run per attempt,
 * never the injected runner; and what the run says about it: the report's
 * `sandbox`, one printed line, the cache key, and a lock that stays fresh.
 */
import { afterEach, beforeEach, test, vi } from "vitest";
import assert from "node:assert/strict";

import {
  registerAgentSandbox,
  registerAgentVersion,
  runEvalReporting,
  runEvalWith,
  type EvalSpec,
} from "./eval.js";
import { HOST_CONTAINMENT_LINE } from "./eval-container-attempt.js";
import type { MachineSandbox } from "./eval-host-ready.js";
import type { ConfineRequest, Confiner } from "./core/confine.js";
import type { AgentRunner, RunOut } from "./core/eval-driver.js";
import type { RouteFacts } from "./core/sandbox-route.js";
import { makeTmpDir } from "./core/test-utils.js";
import { lockPath, readLock } from "./eval-lock.js";
import { ADAPTERS } from "./adapter-registry.js";

// A scrubbed run on macOS with no token is refused before trial 1 (tested in
// ./eval-container.test.ts); a dummy token keeps this wiring on every OS. No
// base URL or cloud backend from the machine running the test either.
beforeEach(() => {
  for (const a of ADAPTERS)
    for (const name of a.runtime.containerImage?.authEnv ?? [])
      vi.stubEnv(name, "test-dummy-token");
  for (const name of [
    // eslint-disable-next-line local/no-harness-names -- the variables the real adapter's model hosts follow: the machine running the test must not choose them
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ])
    vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const RESULT: RunOut = {
  code: 0,
  stdout: JSON.stringify({ type: "result", result: "ok", num_turns: 1 }),
};

interface Box {
  readonly sandbox: MachineSandbox;
  readonly runs: ConfineRequest[];
  readonly preflights: (readonly string[])[];
}

function fakeBox(
  facts: Partial<RouteFacts> = {},
  processes: "linux" | "darwin" = "linux",
): Box {
  const runs: ConfineRequest[] = [];
  const preflights: (readonly string[])[] = [];
  const confiner: Confiner = {
    kind: "usable",
    name: "fake",
    runSync: () => ({ launched: false, stderr: "" }),
    run: (req) => {
      runs.push(req);
      return Promise.resolve({
        launched: true,
        status: 0,
        signal: null,
        stdout: RESULT.stdout,
        stderr: "",
        filesWritten: [],
        createdDangerous: [],
        timedOut: false,
        egress: [],
      });
    },
  };
  return {
    runs,
    preflights,
    sandbox: {
      facts: () => ({
        availability: { kind: "usable" },
        platform: processes,
        release: { os: "linux", distro: "ubuntu", root: false },
        expectSandbox: false,
        githubHosted: false,
        ...facts,
      }),
      confiner: () => confiner,
      preflight: (p) => {
        preflights.push(p.hosts);
        return Promise.resolve(undefined);
      },
    },
  };
}

/** A runner vigiles "starts": it has a version and a sandbox, and is never called when confined. */
function boxedRunner(box: Box | undefined): {
  readonly run: AgentRunner;
  readonly calls: () => number;
} {
  let calls = 0;
  const run: AgentRunner = () => {
    calls += 1;
    return Promise.resolve(RESULT);
  };
  registerAgentVersion(run, () => "2.1.300 (agent)\n");
  if (box !== undefined) registerAgentSandbox(run, box.sandbox);
  return { run, calls: () => calls };
}

type Spec = Extract<
  EvalSpec,
  { readonly arms: object; readonly measure: object }
>;

const spec = (extra: Partial<Spec> = {}): Spec => ({
  name: "sbx",
  env: { kind: "local", inherit: "none" },
  arms: { a: { project: { files: { "x.txt": "1" } } } },
  task: "do it",
  trials: 2,
  model: "claude-sonnet-4-6-20260101",
  spacingSec: 0,
  experimental_contextCheck: false,
  measure: () => ({ ok: true }),
  ...extra,
});

test("each attempt runs in the sandbox after one check, never through the injected runner", async () => {
  const box = fakeBox();
  const runner = boxedRunner(box);
  const report = await runEvalWith(spec(), runner.run);
  // Guards: the model hosts were checked once, before trial 1.
  assert.equal(box.preflights.length, 1);
  // Guards: every attempt went through the confiner, none around it.
  assert.equal(box.runs.length, 2);
  assert.equal(runner.calls(), 0);
  // Guards: each attempt could reach only its model host.
  assert.deepEqual(box.runs[0]?.network, {
    kind: "allow",
    hosts: ["api.anthropic.com"],
  });
  // Guards: the report says what ran and what it could reach.
  assert.deepEqual(report.sandbox, {
    kind: "srt",
    egress: ["api.anthropic.com"],
    processes: "contained",
  });
  assert.equal(report.arms.a?.runs, 2);
});

test("a run prints one sandbox line, and the host-runner warning only where processes can outlive it", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const lines = (): string[] => errors.mock.calls.map(([line]) => String(line));
  try {
    await runEvalReporting(spec(), boxedRunner(fakeBox()).run);
    // Guards: one sandbox line per run, never one per trial.
    assert.equal(
      lines().filter((l) => l.startsWith("ℹ runEval: sandbox: srt")).length,
      1,
    );
    // Guards: on Linux srt ends what an attempt started: nothing to warn.
    assert.ok(!lines().includes(`ℹ runEval: ${HOST_CONTAINMENT_LINE}`));
    errors.mockClear();
    await runEvalReporting(spec(), boxedRunner(fakeBox({}, "darwin")).run);
    // Guards: on macOS a background process can outlive the attempt, so the
    // warning stays.
    assert.ok(lines().includes(`ℹ runEval: ${HOST_CONTAINMENT_LINE}`));
    errors.mockClear();
    const off = await runEvalReporting(
      spec({ sandbox: { off: "needs the GPU" } }),
      boxedRunner(fakeBox()).run,
    );
    // Guards: an unconfined run says so and why, in the report and the line.
    assert.deepEqual(off.sandbox, {
      kind: "none",
      why: { kind: "opted-out", reason: "needs the GPU" },
    });
    assert.ok(
      lines().some(
        (l) => l.startsWith("ℹ runEval: sandbox: none") && l.includes("GPU"),
      ),
    );
    assert.ok(lines().includes(`ℹ runEval: ${HOST_CONTAINMENT_LINE}`));
  } finally {
    errors.mockRestore();
  }
});

test("a runner passed in, with no sandbox of its own, runs unconfined and says why", async () => {
  const runner = boxedRunner(undefined);
  const report = await runEvalWith(spec(), runner.run);
  // Guards: an injected runner is called as before.
  assert.equal(runner.calls(), 2);
  assert.equal(report.sandbox?.kind, "none");
});

test("an unconfined cache record is never replayed into a sandboxed run", async () => {
  const cacheDir = makeTmpDir("sbx-cache");
  await runEvalWith(
    spec({ cache: "readwrite", cacheDir, sandbox: { off: "record" } }),
    boxedRunner(fakeBox()).run,
  );
  const box = fakeBox();
  await runEvalWith(spec({ cache: "read", cacheDir }), boxedRunner(box).run);
  // Guards: the sandboxed attempt's key carries its allowlist, so the
  // unconfined record misses and the attempts run in the sandbox.
  assert.equal(box.runs.length, 2);
});

test("a lock recorded unconfined stays fresh when the run is sandboxed", async () => {
  const dir = makeTmpDir("sbx-lock");
  await runEvalWith(
    spec({
      lock: { mode: "update", dir, evalApiVersion: 1 },
      sandbox: { off: "recorded before the sandbox" },
    }),
    boxedRunner(fakeBox()).run,
  );
  const recorded = readLock(dir, "sbx")?.inputsHash;
  assert.ok(recorded !== undefined, lockPath(dir, "sbx"));
  const box = fakeBox();
  const checked = await runEvalWith(
    spec({ lock: { mode: "check", dir, evalApiVersion: 1 } }),
    boxedRunner(box).run,
  );
  // Guards: confinement is not a lock input, so turning it on does not make
  // a committed lock stale; the check replays without running anything.
  assert.equal(checked.arms.a?.runs, 2);
  assert.equal(box.runs.length, 0);
});

test("a malformed sandbox option is refused before a token is spent", async () => {
  const box = fakeBox();
  // A plain-JS file can still write it; the type rules it out, so the spec
  // reaches runEvalWith through a guard, not a cast.
  const raw: unknown = { ...spec(), sandbox: "always" };
  const isSpec = (v: unknown): v is Spec => typeof v === "object" && v !== null;
  if (!isSpec(raw)) throw new Error("unreachable: a literal is an object");
  await assert.rejects(runEvalWith(raw, boxedRunner(box).run), TypeError);
  // Guards: nothing ran.
  assert.equal(box.runs.length + box.preflights.length, 0);
});
