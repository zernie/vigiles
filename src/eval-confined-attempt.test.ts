/**
 * One sandboxed eval attempt (`./eval-confined-attempt.ts`): the request it
 * hands the confiner, how a result becomes a run's output, and the check
 * before trial 1 — against a fake confiner, and once through the real
 * sandbox (srt) on this machine, which CI runs on Linux and macOS alike.
 */
import { afterEach, test } from "vitest";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:net";

import type { ConfineRequest, Confiner } from "./core/confine.js";
import type { AgentRunArgs } from "./core/eval-driver.js";
import {
  confinedOut,
  confinedPreflight,
  confinedRequest,
  confinedRunner,
  confinedShell,
  confinedShellRequest,
} from "./eval-confined-attempt.js";
import type { ConfinedExecution } from "./eval-host-ready.js";
import { closedRun } from "./eval.js";
import { realConfiner } from "./host/real-confiner.io.js";

/** The check, run with this process's own node, as the host port wires it. */
const preflight = confinedPreflight(process.execPath);

const ARGS: AgentRunArgs = {
  task: "say hi",
  model: "haiku",
  tools: [],
  cwd: "/runs/1/project",
  timeoutMs: 1234,
  env: { HOME: "/runs/1/home" },
};

function fakeConfiner(
  seen: ConfineRequest[],
): Extract<Confiner, { kind: "usable" }> {
  return {
    kind: "usable",
    name: "fake",
    runSync: () => ({ launched: false, stderr: "" }),
    run: (req) => {
      seen.push(req);
      return Promise.resolve({
        launched: true,
        status: 0,
        signal: null,
        stdout: "out",
        stderr: "",
        filesWritten: [],
        createdDangerous: [],
        timedOut: false,
        egress: [],
      });
    },
  };
}

const exec = (seen: ConfineRequest[]): ConfinedExecution => ({
  kind: "confined",
  hosts: ["api.example.test"],
  processes: "contained",
  env: { NODE_EXTRA_CA_CERTS: "/ca.pem" },
  confiner: fakeConfiner(seen),
});

const PARTS = {
  binary: "agent",
  argv: () => ["-p", "it's"],
  env: (a: AgentRunArgs) => ({
    ...a.env,
    PATH: "/stubs:/bin",
    TMPDIR: "/host/tmp",
  }),
  closed: closedRun,
};

test("an attempt runs the agent in its project, reaching only the model hosts and writing only its dirs", () => {
  const req = confinedRequest(ARGS, {
    ex: exec([]),
    mounts: [
      { path: "/runs/1", mode: "rw" },
      { path: "/runs/1/ext", mode: "ro" },
      { path: "/stubs", mode: "rw" },
    ],
    parts: PARTS,
  });
  // Guards: the argv is quoted whole, so a task cannot become shell syntax.
  assert.equal(req.command, `'agent' '-p' 'it'\\''s'`);
  // Guards: the network is the model hosts and nothing else.
  assert.deepEqual(req.network, { kind: "allow", hosts: ["api.example.test"] });
  // Guards: it starts in the project and writes only the attempt's own rw
  // dirs; a read-only extension copy stays read-only.
  assert.deepEqual(req.writable, {
    kind: "throwaway",
    dirs: ["/runs/1/project", "/runs/1", "/stubs"],
  });
  // Guards: the scrubbed env plus the CA bundle; never the host's TMPDIR,
  // which points outside the sandbox; the HOME is the trial's.
  assert.deepEqual(req.env, {
    HOME: "/runs/1/home",
    PATH: "/stubs:/bin",
    NODE_EXTRA_CA_CERTS: "/ca.pem",
  });
  assert.equal(req.home, "/runs/1/home");
  assert.equal(req.baseEnv, "built");
  assert.equal(req.timeoutMs, 1234);
  const noHome = confinedRequest(
    { ...ARGS, env: {} },
    { ex: exec([]), mounts: [], parts: { ...PARTS, env: () => ({}) } },
  );
  assert.equal(noHome.home, undefined);
});

test("a confined trial's ctx.sh asks for the trial's own sandbox: its env, HOME, hosts and dirs", () => {
  const req = confinedShellRequest("npm test", {
    ex: exec([]),
    mounts: [
      { path: "/runs/1", mode: "rw" },
      { path: "/runs/1/ext", mode: "ro" },
    ],
    cwd: "/runs/1/project",
    env: { HOME: "/runs/1/home", PATH: "/stubs:/bin", TMPDIR: "/host/tmp" },
    timeoutMs: 99,
  });
  // Guards: the author's command, as written (srt runs it with `sh -c`).
  assert.equal(req.command, "npm test");
  assert.equal(req.cwd, "/runs/1/project");
  // Guards: the trial's network and writable set; a read-only copy stays so.
  assert.deepEqual(req.network, { kind: "allow", hosts: ["api.example.test"] });
  assert.deepEqual(req.writable, {
    kind: "throwaway",
    dirs: ["/runs/1/project", "/runs/1"],
  });
  // Guards: a built env from the trial's, never the host's TMPDIR.
  assert.equal(req.baseEnv, "built");
  assert.deepEqual(req.env, {
    HOME: "/runs/1/home",
    PATH: "/stubs:/bin",
    NODE_EXTRA_CA_CERTS: "/ca.pem",
  });
  assert.equal(req.home, "/runs/1/home");
  assert.equal(req.timeoutMs, 99);
});

test("a confined ctx.sh whose sandbox did not start throws, never answers empty", () => {
  const sh = confinedShell({
    ex: exec([]),
    mounts: [],
    cwd: "/runs/1/project",
    env: {},
    timeoutMs: 1,
  });
  // Guards: an empty answer would score as a command that printed nothing.
  assert.throws(() => sh("npm test"), /the sandbox did not start/);
});

test("a sandbox that never started is a failed start, never an exit 0", () => {
  // Guards: the start guard reads it as a failure to start, not a run.
  assert.deepEqual(
    confinedOut({ launched: false, stderr: "no bwrap" }, closedRun),
    {
      code: -1,
      stdout: "",
      stderr: "the sandbox did not start the agent: no bwrap",
    },
  );
  // Guards: a timeout the sandbox's own timer saw stays a timeout.
  assert.equal(
    confinedOut(
      {
        launched: true,
        status: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "",
        filesWritten: [],
        createdDangerous: [],
        timedOut: true,
        egress: [],
      },
      closedRun,
    ).timedOut,
    true,
  );
});

test("the runner hands each attempt to the confiner", async () => {
  const seen: ConfineRequest[] = [];
  const out = await confinedRunner(exec(seen), [], PARTS)(ARGS);
  assert.equal(out.stdout, "out");
  // Guards: the agent ran through the confiner, not a bare spawn.
  assert.equal(seen.length, 1);
});

test("the check before trial 1 runs inside the sandbox and refuses when it did not start", async () => {
  const seen: ConfineRequest[] = [];
  const refusal = await preflight({
    confiner: {
      ...fakeConfiner(seen),
      run: (req) => {
        seen.push(req);
        return Promise.resolve({ launched: false, stderr: "srt failed" });
      },
    },
    hosts: ["api.example.test"],
    env: { NODE_EXTRA_CA_CERTS: "/ca.pem" },
  });
  // Guards: the check runs under the same allowlist and env as the trials.
  assert.deepEqual(seen[0]?.network, {
    kind: "allow",
    hosts: ["api.example.test"],
  });
  assert.deepEqual(seen[0]?.env, { NODE_EXTRA_CA_CERTS: "/ca.pem" });
  assert.ok(refusal?.includes("srt failed"), refusal);
});

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function listen(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer((sock) => sock.end());
    server = s;
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      resolve(typeof a === "object" && a ? a.port : 0);
    });
  });
}

test(
  "through the real sandbox: a reachable host passes, an unreachable one names the egress proxy's hop",
  { timeout: 60_000 },
  async () => {
    const confiner = realConfiner();
    // Guards: CI installs the sandbox on both platforms; this machine must
    // have it too, or the eval sandbox is untested here.
    assert.equal(
      confiner.kind,
      "usable",
      confiner.kind === "unusable" ? confiner.reason : "",
    );
    if (confiner.kind !== "usable") return;
    const port = await listen();
    const open = `127.0.0.1:${String(port)}`;
    // Guards: the script really runs inside srt and gets through its proxy chain.
    assert.equal(
      await preflight({ confiner, hosts: [open], env: {} }),
      undefined,
    );
    server?.close();
    await new Promise((r) => setTimeout(r, 50));
    const refusal = await preflight({
      confiner,
      hosts: [open],
      env: {},
    });
    // Guards: a dead model host is named as the hop past testbud's proxy.
    assert.ok(refusal?.includes("could not reach it directly"), refusal);
  },
);
