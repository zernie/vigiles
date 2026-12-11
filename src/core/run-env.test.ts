/**
 * The environment a child agent run inherits, decided by the harness's declared
 * `RunEnvPolicy` and nothing else. The harness here is MADE UP on purpose: the
 * point is that any adapter can declare its own auth names and its own session
 * identity, and the core applies them without knowing a single harness.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  builtBaseEnv,
  normalizeRunEnv,
  runHome,
  scrubbedRunEnv,
  withoutSessionIdentity,
} from "./run-env.js";
import type { RunEnvPolicy } from "./runtime.js";

/** A harness that authenticates with ACME_TOKEN and marks its session with two vars. */
const acme: RunEnvPolicy = {
  keep: ["ACME_TOKEN", "ACME_REGION"],
  keepHomeFiles: [".acme/token"],
  sessionIdentity: ["ACME_SESSION_ID", "ACME_PARENT_SOCKET"],
};

/** What the parent process looks like while an ACME session is running. */
const parent = {
  HOME: "/home/real",
  TMPDIR: "/var/real-tmp",
  PATH: "/usr/bin:/bin",
  LANG: "en_US.UTF-8",
  LC_ALL: "en_US.UTF-8",
  TERM: "xterm",
  ACME_TOKEN: "secret-auth",
  ACME_REGION: "eu",
  ACME_CONFIG_DIR: "/home/real/.acme",
  ACME_SESSION_ID: "parent-session",
  ACME_PARENT_SOCKET: "/tmp/parent.sock",
  GH_TOKEN: "ghp_x",
  UNSET: undefined,
};

test("scrubbedRunEnv: a fresh HOME/TMPDIR, the OS essentials, and only the auth the harness declared", () => {
  const env = scrubbedRunEnv(parent, { home: "/tmp/h", policy: acme });
  assert.deepEqual(env, {
    PATH: "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    TERM: "xterm",
    ACME_TOKEN: "secret-auth",
    ACME_REGION: "eu",
    HOME: "/tmp/h",
    TMPDIR: "/tmp/h",
  });
});

test("scrubbedRunEnv: the parent's session identity never passes, even when the caller allows it by name", () => {
  const env = scrubbedRunEnv(parent, {
    home: "/tmp/h",
    policy: acme,
    allow: ["ACME_SESSION_ID", "TESTBUD_X"],
  });
  assert.equal(env.ACME_SESSION_ID, undefined);
  assert.equal(env.ACME_PARENT_SOCKET, undefined);
});

test("scrubbedRunEnv: the caller's extra names pass (the eval's own TESTBUD_* overlay)", () => {
  const env = scrubbedRunEnv(
    { ...parent, TESTBUD_X: "1" },
    { home: "/tmp/h", policy: acme, allow: ["TESTBUD_X"] },
  );
  assert.equal(env.TESTBUD_X, "1");
});

test("scrubbedRunEnv: a config-dir var the harness did not declare is dropped — it would point the child back at the real config", () => {
  const env = scrubbedRunEnv(parent, { home: "/tmp/h", policy: acme });
  assert.equal(env.ACME_CONFIG_DIR, undefined);
});

test("scrubbedRunEnv without a policy: only the OS essentials (a mock run needs no auth)", () => {
  const env = scrubbedRunEnv(parent, { home: "/tmp/h" });
  assert.deepEqual(Object.keys(env).sort(), [
    "HOME",
    "LANG",
    "LC_ALL",
    "PATH",
    "TERM",
    "TMPDIR",
  ]);
});

test("withoutSessionIdentity: drops exactly the declared identity, keeps the rest of the inherited env", () => {
  const env = withoutSessionIdentity(parent, acme);
  assert.equal(env.ACME_SESSION_ID, undefined);
  assert.equal(env.ACME_PARENT_SOCKET, undefined);
  assert.equal("ACME_SESSION_ID" in env, false);
  // Everything else is the inherited env, unchanged — this is the overlay path.
  assert.equal(env.HOME, "/home/real");
  assert.equal(env.GH_TOKEN, "ghp_x");
  assert.equal(env.ACME_TOKEN, "secret-auth");
  assert.equal("UNSET" in env, false);
});

test("withoutSessionIdentity without a policy: the inherited env, minus unset values", () => {
  const env = withoutSessionIdentity(parent);
  assert.equal(env.ACME_SESSION_ID, "parent-session");
  assert.equal("UNSET" in env, false);
});

// --- which HOME a run gets ----------------------------------------------------

const SEED = { kind: "files", files: { ".gitconfig": "x" } } as const;

test("runHome: inherit none and docker get a throwaway HOME with their seed; inherit all gets your real one", () => {
  // Guards: a container's HOME is the local throwaway one, seed included.
  assert.deepEqual(runHome({ kind: "docker", home: SEED }), {
    kind: "throwaway",
    seed: SEED,
  });
  assert.deepEqual(runHome({ kind: "local", inherit: "none" }), {
    kind: "throwaway",
    seed: undefined,
  });
  // Guards: `inherit: "all"` is the one case that runs on your real HOME.
  assert.deepEqual(runHome({ kind: "local", inherit: "all", reason: "r" }), {
    kind: "real",
  });
});

test("normalizeRunEnv: the deprecated kinds become their local forms; the current ones pass as they are", () => {
  // Guards: an old spelling and its new one are the same run after the parse.
  assert.deepEqual(normalizeRunEnv({ kind: "inherit", reason: "r" }), {
    kind: "local",
    inherit: "all",
    reason: "r",
  });
  assert.deepEqual(normalizeRunEnv({ kind: "ephemeral", home: SEED }), {
    kind: "local",
    inherit: "none",
    home: SEED,
  });
  // Guards: a seedless ephemeral gains no `home: undefined` key.
  assert.deepEqual(normalizeRunEnv({ kind: "ephemeral" }), {
    kind: "local",
    inherit: "none",
  });
  const docker = { kind: "docker", image: "img" } as const;
  // Guards: a current spelling is returned as given.
  assert.equal(normalizeRunEnv(docker), docker);
});

test("a built env with a network keeps the host's CA files and nothing else", () => {
  const host = {
    CURL_CA_BUNDLE: "/certs/ca.pem",
    NODE_EXTRA_CA_CERTS: "/certs/ca.pem",
    HTTPS_PROXY: "http://proxy.test:3128",
    API_KEY: "k",
  };
  const ca = {
    CURL_CA_BUNDLE: "/certs/ca.pem",
    NODE_EXTRA_CA_CERTS: "/certs/ca.pem",
  };
  // Guards: behind a proxy that signs with its own CA, an allowed host failed its TLS
  // handshake because the built env dropped the CA variables safety.md promises.
  assert.deepEqual(builtBaseEnv({ kind: "allow" }, host), ca);
  assert.deepEqual(builtBaseEnv({ kind: "record" }, host), ca);
  // Guards: with no network there is no TLS to verify, so no host variable at all.
  assert.deepEqual(builtBaseEnv({ kind: "none" }, host), {});
  assert.deepEqual(builtBaseEnv({ kind: "mock-model" }, host), {});
});
