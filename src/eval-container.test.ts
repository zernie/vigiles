/**
 * `env: { kind: "docker" }` (testbud#599): deciding a run can be a
 * container run (`planExecution`) and the checks before trial 1
 * (`readyExecution`), against a FAKE `ContainerHost` and a made-up harness —
 * no Docker, and the core names no real harness. The pipeline driving them is
 * in `./eval-container-wiring.test.ts`.
 */
import { parseEvalSandbox } from "./core/eval-sandbox.js";
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  ContainerRefusalError,
  planExecution,
  preflightRefusal,
  readyExecution,
  type ReadyMachine,
} from "./eval-container.js";
import { scrubbedAuthRefusal } from "./eval-host-ready.js";
import { macAuthRefusal } from "./eval-refusal.js";
import type { ContainerHost, ContainerPreflight } from "./core/container.js";
import type { EvalHost } from "./core/eval-host.js";
import type { ContainerImageDeclaration } from "./core/runtime.js";
import { evalHost } from "./host/workspace-host.io.js";

const VERSION = "2.1.300";

/** A fake container host that records what it was asked and answers `preflight`. */
function fakePort(preflight: ContainerPreflight = { kind: "ready" }): {
  readonly port: ContainerHost;
  readonly log: readonly string[];
  readonly asked: readonly Parameters<ContainerHost["preflight"]>[0][];
} {
  const log: string[] = [];
  const asked: Parameters<ContainerHost["preflight"]>[0][] = [];
  return {
    log,
    asked,
    port: {
      preflight: (args) => {
        log.push("preflight");
        asked.push(args);
        return Promise.resolve(preflight);
      },
      run: () => {
        log.push("run");
        return Promise.reject(new Error("planning never runs an attempt"));
      },
    },
  };
}

const hostWith = (port: ContainerHost): EvalHost => ({
  ...evalHost,
  engineFingerprint: () => ({ kind: "found", hash: "e1" }),
  container: port,
});

const IMAGE: ContainerImageDeclaration = {
  recipe: (raw) =>
    raw.startsWith(VERSION)
      ? {
          base: "node:24-slim",
          npmPackages: [`acme-agent@${VERSION}`],
          binary: "acme",
        }
      : undefined,
  egressProbe: (env) => env.ACME_BASE_URL ?? "https://api.acme.test",
  authEnv: ["ACME_TOKEN", "ACME_KEY"],
  authCure: "acme login --token",
};

/** A made-up harness runtime: the core names no real harness. */
const runtime = (
  containerImage?: ContainerImageDeclaration,
): Parameters<typeof planExecution>[1] => ({
  name: "acme",
  agentBinary: "acme",
  containerImage,
});

const CONTAINER = { kind: "docker" } as const;

test("a harness whose adapter declares no image refuses a container run at plan time", () => {
  // Guards: a harness without an image (Codex today) fails loudly, by the
  // absence of its declaration, never by a harness name in the core.
  assert.throws(
    () =>
      planExecution(CONTAINER, runtime(), {
        host: hostWith(fakePort().port),
      }),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message.includes("not supported for the acme harness"),
  );
});

test("a container run without the container adapter is refused, naming the door that wires it", () => {
  for (const host of [
    undefined,
    { ...hostWith(fakePort().port), container: undefined },
  ]) {
    // Guards: a run given no adapter refuses instead of running on the host.
    assert.throws(
      () => planExecution(CONTAINER, runtime(IMAGE), { host }),
      (err: unknown) =>
        err instanceof ContainerRefusalError &&
        err.message.includes("needs the container adapter"),
    );
  }
});

test("a local env, inheriting all or none, plans a host run", () => {
  for (const env of [
    { kind: "local", inherit: "all", reason: "my plugins" },
    { kind: "local", inherit: "none" },
  ] as const)
    // Guards: neither needs an image, an adapter or a host.
    assert.equal(planExecution(env, runtime()).kind, "host");
});

test("a container env's options reach the plan, without its kind or seed", () => {
  const plan = planExecution(
    {
      kind: "docker",
      home: { kind: "files", files: { ".gitconfig": "x" } },
      networkMode: "none",
    },
    runtime(IMAGE),
    { host: hostWith(fakePort().port) },
  );
  // Guards: the container adapter is handed only `ContainerOptions` — the
  // seed is laid into the mounted HOME, never passed as a container setting.
  assert.deepEqual(plan.kind === "container" ? plan.options : undefined, {
    networkMode: "none",
  });
});

const machine = (
  over: Partial<ReadyMachine> = {},
): ReadyMachine & {
  disposed: () => boolean;
} => {
  let disposed = false;
  return {
    rawVersion: () => `${VERSION}\n`,
    platform: "linux",
    env: {},
    envFacts: { expectSandbox: false, githubHosted: false, inContainer: false },
    readHomeFile: () => undefined,
    nowMs: 0,
    budgetMs: 0,
    sandbox: { kind: "passed-in" },
    probeMounts: () => ({
      mounts: [{ path: "/tmp/p", mode: "rw" }],
      dispose: () => {
        disposed = true;
      },
    }),
    disposed: () => disposed,
    ...over,
  };
};

const planned = (port: ContainerHost) =>
  planExecution(CONTAINER, runtime(IMAGE), { host: hostWith(port) });

test("readiness: a runner that names no binary refuses before Docker is asked", async () => {
  const fake = fakePort();
  // Guards: with no binary there is no version for the image to install, so
  // the run is refused with the door that drives one, not built blind.
  await assert.rejects(
    readyExecution(planned(fake.port), machine({ rawVersion: undefined })),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message.includes("names no binary"),
  );
  // Guards: the container host was not asked anything.
  assert.deepEqual(fake.log, []);
});

test("readiness: an unreadable binary version refuses before Docker is asked", async () => {
  const fake = fakePort();
  // Guards: the image installs the host's version, so none means no image.
  await assert.rejects(
    readyExecution(
      planned(fake.port),
      machine({ rawVersion: () => "unknown" }),
    ),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message.includes("acme --version"),
  );
  // Guards: the container host was not asked anything.
  assert.deepEqual(fake.log, []);
});

test("readiness: on macOS without a token variable the run names the adapter's cure", async () => {
  const fake = fakePort();
  // Guards: the Keychain login is unreachable in a Linux container; the cure
  // and variable names come from the adapter's declaration.
  await assert.rejects(
    readyExecution(planned(fake.port), machine({ platform: "darwin" })),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message.includes("ACME_TOKEN or ACME_KEY") &&
      err.message.includes("acme login --token"),
  );
  // Guards: a set token variable lets the run proceed.
  const ready = await readyExecution(
    planned(fake.port),
    machine({ platform: "darwin", env: { ACME_KEY: "k" } }),
  );
  assert.equal(ready.kind, "container");
});

test("readiness: the preflight probes the URL the harness names for this env", async () => {
  const fake = fakePort();
  await readyExecution(
    planned(fake.port),
    machine({ env: { ACME_BASE_URL: "https://gw.example.test" } }),
  );
  // Guards: the URL follows the env the run gets, so a gateway user is asked about the gateway, not a fixed host.
  assert.equal(fake.asked[0]?.egressProbe, "https://gw.example.test");
});

test("readiness: the probe dirs are removed whatever the preflight answers", async () => {
  const m = machine();
  await assert.rejects(
    readyExecution(planned(fakePort({ kind: "ryuk-disabled" }).port), m),
  );
  // Guards: a refused preflight leaves no probe directory behind.
  assert.equal(m.disposed(), true);
});

test("macAuthRefusal is silent off macOS", () => {
  // Guards: a Linux host reads its auth file, no token variable needed.
  assert.equal(
    macAuthRefusal({ platform: "linux", env: {} }, IMAGE),
    undefined,
  );
  // Guards: an empty variable is not a token.
  assert.notEqual(
    macAuthRefusal({ platform: "darwin", env: { ACME_TOKEN: "" } }, IMAGE),
    undefined,
  );
});

const NONE = { kind: "local", inherit: "none" } as const;
const IMAGE_RUNTIME = {
  ...runtime(IMAGE),
  runEnv: {
    keep: ["ACME_TOKEN", "ACME_KEY", "ACME_USE_CLOUD"],
    keepHomeFiles: [".acme/login.json"],
    sessionIdentity: [],
  },
};
/** These machines pass a runner in, which testbud cannot confine: the spec opts out. */
const MOCK_OFF = {
  sandbox: parseEvalSandbox(
    { dangerouslyUnsandboxed: "a mock backend" },
    "runEval",
  ),
} as const;
const scrubbedPlan = () => planExecution(NONE, IMAGE_RUNTIME, MOCK_OFF);

test("a scrubbed local run on macOS with no login file and no token is refused with the cure", async () => {
  // Guards: the Keychain login does not reach inherit "none", so the run is refused before trial 1, naming the cure.
  await assert.rejects(
    readyExecution(scrubbedPlan(), machine({ platform: "darwin" })),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message.includes("acme login --token") &&
      err.message.includes("ACME_TOKEN or ACME_KEY") &&
      err.message.includes('inherit: "none"'),
  );
});

test("a scrubbed local run stays silent wherever it can authenticate", async () => {
  const silent = async (over: Partial<ReadyMachine>, plan = scrubbedPlan()) =>
    (await readyExecution(plan, machine(over))).kind;
  // Guards: Linux reads its login file, no token needed.
  assert.equal(await silent({ platform: "linux" }), "host");
  // Guards: a login file under the real HOME is copied into the throwaway HOME.
  assert.equal(
    await silent({ platform: "darwin", readHomeFile: () => "{}" }),
    "host",
  );
  // Guards: a token variable the harness accepts authenticates the run.
  assert.equal(
    await silent({ platform: "darwin", env: { ACME_KEY: "k" } }),
    "host",
  );
  // Guards: another login route the scrubbed run keeps (a cloud backend switch, a gateway token) is not refused.
  assert.equal(
    await silent({ platform: "darwin", env: { ACME_USE_CLOUD: "1" } }),
    "host",
  );
  // Guards: inherit "all" uses the real HOME and Keychain, so nothing is refused.
  const all = planExecution(
    { kind: "local", inherit: "all", reason: "r" },
    IMAGE_RUNTIME,
  );
  assert.equal(await silent({ platform: "darwin" }, all), "host");
  // Guards: a harness that declares no auth (no image) has nothing to check.
  const bare = planExecution(NONE, runtime(), MOCK_OFF);
  assert.equal(await silent({ platform: "darwin" }, bare), "host");
});

test("a scrubbed macOS run through a runner that names no binary is not refused", async () => {
  const ready = await readyExecution(
    scrubbedPlan(),
    machine({ platform: "darwin", rawVersion: undefined }),
  );
  // Guards: an injected runner (a test's mock backend) needs no login testbud knows of, so the preflight stays out of its way.
  assert.equal(ready.kind, "host");
});

test("scrubbedAuthRefusal reuses the container wording's cure line", async () => {
  const scrubbed = { auth: IMAGE, homeFiles: [], keptEnv: [] };
  const m = {
    platform: "darwin",
    env: {},
    envFacts: { expectSandbox: false, githubHosted: false, inContainer: false },
    readHomeFile: () => undefined,
    nowMs: 0,
    budgetMs: 0,
  };
  // Guards: one check, two scopes: the cure and the variables are the container refusal's.
  assert.ok(
    ((await scrubbedAuthRefusal(scrubbed, m)) ?? "").includes(
      "Run `acme login --token`, export the token it prints",
    ),
  );
  // Guards: the container scope still names the container.
  assert.ok(
    (macAuthRefusal({ platform: "darwin", env: {} }, IMAGE) ?? "").includes(
      "Linux container",
    ),
  );
});

test("every preflight answer but ready stops the run with its own cure", () => {
  const cures: readonly [ContainerPreflight, string][] = [
    [
      { kind: "no-docker", detail: "x" },
      "Start Docker Desktop (macOS) or the docker service (Linux)",
    ],
    [{ kind: "no-testcontainers" }, "npm i -D testcontainers"],
    [{ kind: "testcontainers-failed", detail: "x" }, "Reinstall it"],
    [
      { kind: "node-too-old", have: "20.19.5", need: "22.22" },
      "Node 22.22 or newer",
    ],
    [{ kind: "ryuk-disabled" }, "TESTCONTAINERS_RYUK_DISABLED"],
    [{ kind: "mount-failed", path: "/p", detail: "x" }, "File sharing"],
    [
      { kind: "no-egress", url: "https://x.example", detail: "E" },
      "NODE_EXTRA_CA_CERTS",
    ],
    [{ kind: "image-failed", detail: "x" }, "Check the image name"],
  ];
  for (const [answer, cure] of cures) {
    const line = preflightRefusal(answer) ?? "";
    // Guards: each answer names the cure for ITS cause.
    assert.ok(line.includes(cure), `${answer.kind}: ${line}`);
    // Guards: one line, so the CLI prints it as one refusal.
    assert.ok(!line.includes("\n"), answer.kind);
  }
  // Guards: ready lets the run go on.
  assert.equal(preflightRefusal({ kind: "ready" }), undefined);
});

test("no-egress names the URL, the error and both cures on one line", () => {
  const line =
    preflightRefusal({
      kind: "no-egress",
      url: "https://api.example.test",
      detail: "SELF_SIGNED_CERT_IN_CHAIN\n",
    }) ?? "";
  // Guards: the user sees which URL a container could not reach.
  assert.ok(line.includes("https://api.example.test"), line);
  // Guards: and the error code the request failed with, so a TLS failure reads as one.
  assert.ok(line.includes("SELF_SIGNED_CERT_IN_CHAIN"), line);
  // Guards: the cure for a proxy that decrypts HTTPS is its CA in NODE_EXTRA_CA_CERTS.
  assert.ok(line.includes("NODE_EXTRA_CA_CERTS"), line);
  // Guards: an offline network mode is named as a cause too.
  assert.ok(line.includes('networkMode: "none"'), line);
  // Guards: one line even when the detail carried a newline.
  assert.ok(!line.includes("\n"), line);
});

test("a sandbox option on a docker env is refused, not ignored", () => {
  // Guards: a setting that cannot apply is never silently dropped.
  assert.throws(
    () =>
      planExecution(CONTAINER, runtime(IMAGE), {
        host: hostWith(fakePort().port),
        sandbox: parseEvalSandbox("strict", "runEval"),
      }),
    (err: unknown) =>
      err instanceof ContainerRefusalError && err.message.includes("sandbox"),
  );
});

/** A harness whose login file is sanitised: refused when `expiresAt` is before the run ends. */
const SANITISED = {
  ...IMAGE_RUNTIME,
  containerImage: IMAGE,
  runEnv: {
    ...IMAGE_RUNTIME.runEnv,
    keepHomeFiles: [
      {
        path: ".acme/login.json",
        sanitizer: () =>
          Promise.resolve(
            (contents: string, at: { nowMs: number; budgetMs: number }) =>
              Number(contents) - at.nowMs < at.budgetMs
                ? ({
                    kind: "refuse",
                    why: "it expires first",
                    cure: "Log in again",
                  } as const)
                : ({ kind: "copy", contents } as const),
          ),
      },
    ],
  },
};

test("a container run refuses a login file that would expire before it ends", async () => {
  const fake = fakePort();
  const plan = planExecution(CONTAINER, SANITISED, {
    host: hostWith(fake.port),
  });
  // Guards: the container HOME is seeded with the same sanitised copy, so the
  // same refusal applies, naming the container.
  await assert.rejects(
    readyExecution(
      plan,
      machine({ readHomeFile: () => "1100", nowMs: 1000, budgetMs: 500 }),
    ),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message.includes("it expires first") &&
      !err.message.includes('inherit: "none"'),
  );
  assert.deepEqual(fake.log, []);
  // Guards: a token variable skips the file check.
  const ok = await readyExecution(
    plan,
    machine({
      readHomeFile: () => "1100",
      nowMs: 1000,
      budgetMs: 500,
      env: { ACME_KEY: "k" },
    }),
  );
  assert.equal(ok.kind, "container");
});
