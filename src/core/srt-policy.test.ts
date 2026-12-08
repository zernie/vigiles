/**
 * Tests for the macOS backend's pure policy (src/core/srt-policy.ts): what a
 * confined run may read, write and inherit.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { SandboxRuntimeConfigSchema } from "@anthropic-ai/sandbox-runtime";

import {
  secretHomes,
  SECRET_HOME_PATHS,
  SRT_PROCESS_TMP,
  SRT_SHARED_TMP,
  srtEnv,
  srtSettings,
} from "./srt-policy.js";
import { heldName } from "./srt-launch.js";

test("settings deny the credential stores under the real HOME, not HOME itself", () => {
  const s = srtSettings({
    secretHomes: ["/Users/a"],
    writable: ["/w"],
    harnessSecrets: [".acme/token"],
  });
  // Guards: a hook's own script under HOME stays readable (the P0 of the plan review).
  assert.ok(!s.filesystem.denyRead.includes("/Users/a"));
  assert.ok(s.filesystem.denyRead.includes("/Users/a/.ssh"));
  // Guards: a harness's own credential file is denied too.
  assert.ok(s.filesystem.denyRead.includes("/Users/a/.acme/token"));
  assert.equal(s.filesystem.denyRead.length, SECRET_HOME_PATHS.length + 1);
});

test("settings allow writes only where asked, and no network", () => {
  const s = srtSettings({
    secretHomes: ["/h"],
    writable: ["/w", "/io"],
    harnessSecrets: [],
  });
  assert.deepEqual(s.filesystem.allowWrite, ["/w", "/io"]);
  assert.deepEqual(s.network.allowedDomains, []);
});

test("the env is built from its inputs alone; the caller's env goes last but under the marker", () => {
  const env = srtEnv({
    path: "/bin",
    home: "/h",
    tmp: "/t",
    marker: "/m",
    command: "c",
    launch: { startDir: "/s", deadlineSeconds: 3, pgidFile: "/p" },
    extra: { GUARD: "ok", VIG_SRT_CMD: "hijack", TMPDIR: "/long/tmp" },
  });
  // Guards: nothing from process.env leaks in.
  assert.deepEqual(
    Object.keys(env).sort((a, b) => a.localeCompare(b)),
    [
      "GUARD",
      "HOME",
      "PATH",
      "TMPDIR",
      "VIG_SRT_CMD",
      "VIG_SRT_DEADLINE",
      "VIG_SRT_LAUNCHED",
      "VIG_SRT_PGID",
      "VIG_SRT_START",
      "VIG_SRT_TMP",
    ],
  );
  // Guards: a caller's env cannot replace the command or the launch marker.
  assert.equal(env.VIG_SRT_CMD, "c");
  assert.equal(env.GUARD, "ok");
  // Guards: srt's own TMPDIR stays short, whatever the caller's is; the
  // command gets the run's tmp back from the launch script.
  assert.equal(env.TMPDIR, SRT_PROCESS_TMP);
  assert.equal(env.VIG_SRT_TMP, "/t");
  assert.equal(env.VIG_SRT_START, "/s");
});

test("a loader variable from the caller reaches srt only under its held name", () => {
  const env = srtEnv({
    path: "/bin",
    home: "/h",
    tmp: "/t",
    marker: "/m",
    command: "c",
    launch: { startDir: "/s", deadlineSeconds: 3, pgidFile: "/p" },
    extra: { NODE_OPTIONS: "--require=/w/x.cjs", PATH: "/w/bin", GUARD: "ok" },
  });
  // Guards: srt runs on the host; it must not preload a file a hook can rewrite,
  // nor look up its helpers on a PATH the caller chose.
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.PATH, "/bin");
  assert.equal(env[heldName("NODE_OPTIONS")], "--require=/w/x.cjs");
  assert.equal(env[heldName("PATH")], "/w/bin");
  assert.equal(env.GUARD, "ok");
});

test("settings deny writes to srt's shared tmp and the given dangerous paths", () => {
  const s = srtSettings({
    secretHomes: ["/h"],
    writable: ["/w"],
    denyWrite: ["/w/.git/hooks"],
    harnessSecrets: [],
  });
  // Guards: no run leaves a file in the directory srt shares between runs.
  assert.deepEqual(s.filesystem.denyWrite, ["/w/.git/hooks", SRT_SHARED_TMP]);
});

test("the credential stores the plan names are all denied", () => {
  const s = srtSettings({
    secretHomes: ["/h"],
    writable: [],
    harnessSecrets: [],
  });
  for (const p of [
    ".pypirc",
    ".git-credentials",
    ".config/git/credentials",
    ".cargo/credentials.toml",
    ".gem/credentials",
    ".terraform.d/credentials.tfrc.json",
    ".vault-token",
    ".config/hub",
    ".password-store",
    ".local/share/keyrings",
  ])
    assert.ok(s.filesystem.denyRead.includes(`/h/${p}`), p);
});

test("srt's own schema keeps every key vigiles writes", () => {
  const s = srtSettings({
    secretHomes: ["/h"],
    writable: ["/w"],
    denyWrite: ["/w/.bashrc"],
    harnessSecrets: [".acme"],
    proxyPort: 4000,
    ripgrep: "/opt/rg",
  });
  // Guards: srt's schema strips a key it does not know, so a misspelt or
  // retired setting would silently do nothing; the round trip catches it.
  assert.deepEqual(SandboxRuntimeConfigSchema.parse(s), s);
  const planted = { ...s, filesystem: { ...s.filesystem, denyWrites: ["/x"] } };
  assert.notDeepEqual(SandboxRuntimeConfigSchema.parse(planted), planted);
});

test("the credential stores are denied under every home a run could find them in", () => {
  const s = srtSettings({
    secretHomes: ["/tmp/vitest-home", "/home/account"],
    writable: [],
    harnessSecrets: [".acme/login.json"],
  });
  // Guards: under a HOME override the account's own stores stay denied at
  // their absolute paths, the generic ones and each harness login alike.
  for (const home of ["/tmp/vitest-home", "/home/account"]) {
    assert.ok(s.filesystem.denyRead.includes(`${home}/.ssh`));
    assert.ok(s.filesystem.denyRead.includes(`${home}/.acme/login.json`));
  }
});

test("secretHomes adds the account's home only when it differs from $HOME", () => {
  // Guards: a HOME override keeps the account's home in the deny list.
  assert.deepEqual(secretHomes({ home: "/tmp/h", account: "/home/a" }), [
    "/tmp/h",
    "/home/a",
  ]);
  // Guards: no duplicate deny entries when the two agree.
  assert.deepEqual(secretHomes({ home: "/home/a", account: "/home/a" }), [
    "/home/a",
  ]);
  // Guards: an account with no readable home still denies under $HOME.
  assert.deepEqual(secretHomes({ home: "/tmp/h", account: undefined }), [
    "/tmp/h",
  ]);
});
