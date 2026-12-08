/**
 * Whether a run on this machine starts and where (`readyHost`, reached
 * through `readyExecution`): confined to the model hosts the adapter names,
 * unconfined with the reason, or refused; and the login check of a scrubbed
 * run, which is the same confined or not. Against a FAKE sandbox and a
 * made-up harness: the core names no real harness. The real sandbox is
 * exercised in `./eval-confined-attempt.test.ts`.
 */
import { parseEvalSandbox } from "./core/eval-sandbox.js";
import { test } from "vitest";
import assert from "node:assert/strict";

import type { Confiner } from "./core/confine.js";
import type { ContainerImageDeclaration } from "./core/runtime.js";
import type { RouteFacts } from "./core/sandbox-route.js";
import {
  planExecution,
  readyExecution,
  type ReadyMachine,
} from "./eval-container.js";
import { modelEgressOf, type MachineSandboxSlot } from "./eval-host-ready.js";
import { ContainerRefusalError } from "./eval-refusal.js";

const IMAGE: ContainerImageDeclaration = {
  recipe: () => undefined,
  egressProbe: () => "https://api.acme.test",
  authEnv: ["ACME_TOKEN", "ACME_KEY"],
  authCure: "acme login --token",
};

/** A made-up harness runtime: the core names no real harness. */
const runtime = (): Parameters<typeof planExecution>[1] => ({
  name: "acme",
  agentBinary: "acme",
});

const machine = (over: Partial<ReadyMachine> = {}): ReadyMachine => ({
  rawVersion: () => "2.1.300\n",
  platform: "linux",
  env: {},
  envFacts: { expectSandbox: false, githubHosted: false, inContainer: false },
  readHomeFile: () => undefined,
  nowMs: 0,
  budgetMs: 0,
  sandbox: { kind: "passed-in" },
  probeMounts: () => ({ mounts: [], dispose: () => undefined }),
  ...over,
});

const NONE = { kind: "local", inherit: "none" } as const;
const IMAGE_RUNTIME = {
  ...runtime(),
  containerImage: IMAGE,
  runEnv: {
    keep: ["ACME_TOKEN", "ACME_KEY", "ACME_USE_CLOUD"],
    keepHomeFiles: [".acme/login.json"],
    sessionIdentity: [],
  },
};

const USABLE_FACTS: RouteFacts = {
  availability: { kind: "usable" },
  platform: "linux",
  release: { os: "linux", distro: "ubuntu", root: false },
  expectSandbox: false,
  githubHosted: false,
  inContainer: false,
};

/** A fake sandbox: a confiner that runs nothing, and a preflight that answers `refusal`. */
function fakeSandbox(
  over: {
    facts?: Partial<RouteFacts>;
    confiner?: Confiner;
    refusal?: string;
  } = {},
): Extract<MachineSandboxSlot, { kind: "port" }> & { asked: unknown[] } {
  const asked: unknown[] = [];
  const confiner: Confiner = over.confiner ?? {
    kind: "usable",
    name: "fake",
    runSync: () => ({ launched: false, stderr: "never" }),
    run: () => Promise.resolve({ launched: false, stderr: "never" }),
  };
  return {
    kind: "port",
    asked,
    port: {
      facts: () => ({ ...USABLE_FACTS, ...over.facts }),
      confiner: () => confiner,
      preflight: (p) => {
        asked.push({ hosts: p.hosts, env: p.env });
        return Promise.resolve(over.refusal);
      },
    },
  };
}

/** A made-up harness that names its model host and a switch for confined runs. */
const NAMED = {
  ...runtime(),
  modelEgress: (env: Readonly<Record<string, string | undefined>>) =>
    env.ACME_CLOUD === "1"
      ? ({ kind: "cannot-name", why: "acme cloud hosts vary" } as const)
      : ({ kind: "hosts", hosts: ["api.acme.test"] } as const),
  confinedEnv: { ACME_QUIET: "1" },
};

const ready = (
  plan: ReturnType<typeof planExecution>,
  over: Partial<ReadyMachine>,
) => readyExecution(plan, machine(over));

test("a scrubbed local run on a machine with the sandbox is confined to the model hosts", async () => {
  const box = fakeSandbox();
  const ex = await ready(planExecution(NONE, NAMED), {
    sandbox: box,
    env: { NODE_EXTRA_CA_CERTS: "/corp/ca.pem", SSL_CERT_DIR: "", SECRET: "s" },
  });
  // Guards: the run reaches only what the adapter named, plus the CA bundle a
  // decrypting proxy needs and the adapter's confined-run switches.
  assert.deepEqual(
    ex.kind === "confined" ? { hosts: ex.hosts, env: ex.env } : ex,
    {
      hosts: ["api.acme.test"],
      env: { NODE_EXTRA_CA_CERTS: "/corp/ca.pem", ACME_QUIET: "1" },
    },
  );
  // Guards: the hosts are checked from inside the sandbox before trial 1.
  assert.deepEqual(box.asked, [
    {
      hosts: ["api.acme.test"],
      env: { NODE_EXTRA_CA_CERTS: "/corp/ca.pem", ACME_QUIET: "1" },
    },
  ]);
});

test("a preflight that cannot reach a model host refuses the run with its own line", async () => {
  // Guards: an unreachable model is one refusal before trial 1, never N
  // failed trials.
  await assert.rejects(
    ready(planExecution(NONE, NAMED), {
      sandbox: fakeSandbox({ refusal: "the hop that failed" }),
    }),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message === "the hop that failed",
  );
});

/** A run that goes unconfined on purpose, the machine it meets, and the reason kind it must carry. */
const UNCONFINED: readonly [
  string,
  ReturnType<typeof planExecution>,
  Partial<ReadyMachine>,
  string,
][] = [
  [
    "the spec opted out",
    planExecution(NONE, NAMED, {
      sandbox: parseEvalSandbox(
        { dangerouslyUnsandboxed: "needs my GPU" },
        "runEval",
      ),
    }),
    { sandbox: fakeSandbox() },
    "opted-out",
  ],
  [
    "inherit all",
    planExecution({ kind: "local", inherit: "all", reason: "r" }, NAMED),
    { sandbox: fakeSandbox() },
    "opted-out",
  ],
  [
    "a runner passed in, inherit all",
    planExecution({ kind: "local", inherit: "all", reason: "r" }, NAMED),
    { sandbox: { kind: "passed-in" } },
    "opted-out",
  ],
  [
    "a runner passed in, with the spec's opt-out",
    planExecution(NONE, NAMED, {
      sandbox: parseEvalSandbox(
        { dangerouslyUnsandboxed: "a mock backend" },
        "runEval",
      ),
    }),
    { sandbox: { kind: "passed-in" } },
    "opted-out",
  ],
];

const NO_BWRAP = {
  availability: {
    kind: "unusable",
    missing: [{ kind: "packages", names: ["bwrap"] }],
  },
} as const;

/** A scrubbed run the sandbox cannot confine, and the machine it meets: each is refused. */
const REFUSED: readonly [string, Partial<ReadyMachine>][] = [
  [
    "the adapter cannot name the model hosts",
    { sandbox: fakeSandbox(), env: { ACME_CLOUD: "1" } },
  ],
  ["no sandbox on this machine", { sandbox: fakeSandbox({ facts: NO_BWRAP }) }],
  [
    "a backend that fails to start",
    {
      sandbox: fakeSandbox({
        confiner: { kind: "unusable", reason: "srt missing" },
      }),
    },
  ],
];

test("a run that opts out goes unconfined and carries the reason", async () => {
  for (const [name, plan, over, why] of UNCONFINED) {
    const ex = await ready(plan, over);
    // Guards: never silently unconfined: every such run carries why, which
    // the report and its printed line show.
    assert.equal(ex.kind === "host" ? ex.why.kind : ex.kind, why, name);
  }
});

test("a scrubbed run the sandbox cannot confine is refused, never run on the host", async () => {
  for (const [name, over] of REFUSED)
    // Guards: the agent's actions are the model's, so no sandbox means no run.
    await assert.rejects(
      ready(planExecution(NONE, NAMED), over),
      ContainerRefusalError,
      name,
    );
  // Guards: an adapter that names no hosts is refused with its own words.
  await assert.rejects(
    ready(planExecution(NONE, runtime()), { sandbox: fakeSandbox() }),
    (e: unknown) =>
      e instanceof ContainerRefusalError &&
      e.message.includes("the acme adapter declares no model hosts"),
  );
  for (const [name, over] of REFUSED) {
    const plan = planExecution(NONE, NAMED, {
      sandbox: parseEvalSandbox({ dangerouslyUnsandboxed: "a VM" }, "runEval"),
    });
    const ex = await ready(plan, over);
    // Guards: the caller's named opt-out runs each of them unconfined.
    assert.equal(ex.kind === "host" ? ex.why.kind : ex.kind, "opted-out", name);
  }
});

test("strict refuses a run on a machine without the sandbox", async () => {
  const box = fakeSandbox({
    facts: {
      availability: {
        kind: "unusable",
        missing: [{ kind: "packages", names: ["bwrap"] }],
      },
    },
  });
  // Guards: "strict" is never answered with an unconfined run.
  await assert.rejects(
    ready(
      planExecution(NONE, NAMED, {
        sandbox: parseEvalSandbox("strict", "runEval"),
      }),
      { sandbox: box },
    ),
    ContainerRefusalError,
  );
});

test("strict and VIGILES_EXPECT_SANDBOX refuse when the backend fails after the facts said usable", async () => {
  const broken: Confiner = { kind: "unusable", reason: "srt did not load" };
  const cases = [
    [
      "strict",
      { sandbox: parseEvalSandbox("strict", "runEval") } as const,
      fakeSandbox({ confiner: broken }),
    ],
    [
      "expect",
      {},
      fakeSandbox({ confiner: broken, facts: { expectSandbox: true } }),
    ],
  ] as const;
  for (const [name, opts, box] of cases)
    // Guards: a run that was to be confined is never answered with an
    // unconfined one where the caller demanded the sandbox.
    await assert.rejects(
      ready(planExecution(NONE, NAMED, opts), { sandbox: box }),
      ContainerRefusalError,
      name,
    );
  // Guards: under "auto" the same machine refuses too: no silent host run.
  await assert.rejects(
    ready(planExecution(NONE, NAMED), {
      sandbox: fakeSandbox({ confiner: broken }),
    }),
    ContainerRefusalError,
  );
});

test("modelEgressOf names the adapter that declares no hosts", () => {
  // Guards: the cannot-name reason says whose hosts are missing.
  assert.deepEqual(modelEgressOf({ name: "acme" }, {}), {
    kind: "cannot-name",
    why: "the acme adapter declares no model hosts",
  });
});

/** A harness whose login file is sanitised: refused when `expiresAt` is before the run ends. */
const SANITISED = {
  ...IMAGE_RUNTIME,
  ...NAMED,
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

test("a confined scrubbed run checks its login exactly as an unconfined one does", async () => {
  const plan = planExecution(NONE, SANITISED);
  const box = fakeSandbox();
  // Guards: a Keychain-only Mac is refused before the sandbox is asked: the
  // sandbox denies the Keychain too, so confinement is no way around it.
  await assert.rejects(
    ready(plan, { platform: "darwin", sandbox: box }),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message.includes("acme login --token"),
  );
  assert.deepEqual(box.asked, []);
  const login = (expiresAt: number): Partial<ReadyMachine> => ({
    platform: "darwin",
    sandbox: box,
    readHomeFile: () => String(expiresAt),
    nowMs: 1000,
    budgetMs: 500,
  });
  // Guards: a login file that outlives the run logs it in, confined.
  assert.equal((await ready(plan, login(2000))).kind, "confined");
  // Guards: one that expires first is refused with the sanitiser's cure, on
  // any OS, before a token is spent.
  await assert.rejects(
    ready(plan, { ...login(1200), platform: "linux" }),
    (err: unknown) =>
      err instanceof ContainerRefusalError &&
      err.message.includes("it expires first") &&
      err.message.includes("Log in again"),
  );
  // Guards: a token variable logs the run in whatever the file says.
  assert.equal(
    (await ready(plan, { ...login(1200), env: { ACME_TOKEN: "t" } })).kind,
    "confined",
  );
  // Guards: a cloud backend the run keeps passes the login check, then is
  // refused because its hosts cannot be named.
  await assert.rejects(
    ready(plan, {
      platform: "darwin",
      sandbox: box,
      env: { ACME_USE_CLOUD: "1", ACME_CLOUD: "1" },
    }),
    (e: unknown) =>
      e instanceof ContainerRefusalError &&
      e.message.includes("acme cloud hosts vary"),
  );
});

test("strict beside inherit all is refused before the run, naming both options", () => {
  // Guards: "strict" demands the sandbox and `inherit: "all"` hands the run
  // the real machine; the contradiction is a refusal, never an unconfined run.
  assert.throws(
    () =>
      planExecution({ kind: "local", inherit: "all", reason: "r" }, NAMED, {
        sandbox: parseEvalSandbox("strict", "runEval"),
      }),
    (e: unknown) =>
      e instanceof ContainerRefusalError &&
      /sandbox: "strict"/.test(e.message) &&
      /inherit: "all"/.test(e.message),
  );
});

test("a run with no sandbox port wired is routed as a machine without the sandbox", async () => {
  const unwired = { sandbox: { kind: "unwired" } } as const;
  // Guards: "strict" and the promise refuse a run vigiles would start with no
  // sandbox port, instead of reading it as a runner passed in.
  await assert.rejects(
    ready(
      planExecution(NONE, NAMED, {
        sandbox: parseEvalSandbox("strict", "runEval"),
      }),
      unwired,
    ),
    ContainerRefusalError,
  );
  await assert.rejects(
    ready(planExecution(NONE, NAMED), {
      ...unwired,
      env: { VIGILES_EXPECT_SANDBOX: "1" },
    }),
    ContainerRefusalError,
  );
  // Guards: under "auto" it is refused too: vigiles would start the agent.
  await assert.rejects(
    ready(planExecution(NONE, NAMED), unwired),
    ContainerRefusalError,
  );
});

test("a runner passed in is refused unless the spec opts out", async () => {
  const passedIn = { sandbox: { kind: "passed-in" } } as const;
  for (const sandbox of ["auto", "strict"] as const)
    // Guards: vigiles cannot confine an agent it does not start, so "auto"
    // refuses it as "strict" does, and the refusal names the opt-out.
    await assert.rejects(
      ready(
        planExecution(NONE, NAMED, {
          sandbox: parseEvalSandbox(sandbox, "runEval"),
        }),
        passedIn,
      ),
      /runner was passed in[\s\S]*sandbox: \{ dangerouslyUnsandboxed: "<why>" \}/,
    );
  const opted = await ready(
    planExecution(NONE, NAMED, {
      sandbox: parseEvalSandbox(
        { dangerouslyUnsandboxed: "a mock backend" },
        "runEval",
      ),
    }),
    { ...passedIn, env: { VIGILES_EXPECT_SANDBOX: "1" } },
  );
  // Guards: the spec's own opt-out runs it, with its reason, even under the
  // promise of a sandbox.
  assert.deepEqual(opted.kind === "host" ? opted.why : opted.kind, {
    kind: "opted-out",
    reason: "a mock backend",
  });
});
