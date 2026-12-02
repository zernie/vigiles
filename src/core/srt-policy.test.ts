/**
 * Tests for the macOS backend's pure policy (src/core/srt-policy.ts): what a
 * confined run may read, write and inherit.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { SECRET_HOME_PATHS, srtEnv, srtSettings } from "./srt-policy.js";

test("settings deny the credential stores under the real HOME, not HOME itself", () => {
  const s = srtSettings({
    realHome: "/Users/a",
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
    realHome: "/h",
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
    extra: { GUARD: "ok", VIG_SRT_CMD: "hijack" },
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
      "VIG_SRT_LAUNCHED",
      "VIG_SRT_TMP",
    ],
  );
  // Guards: a caller's env cannot replace the command or the launch marker.
  assert.equal(env.VIG_SRT_CMD, "c");
  assert.equal(env.GUARD, "ok");
});
