import { chmodSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";

import { makeTmpDir } from "../core/tmp-root.js";
import {
  decideHostSandbox,
  probeKey,
  readHostFacts,
  trustedCacheDir,
} from "./sandbox-availability.io.js";

describe("the probe cache directory", () => {
  test("a 0700 directory of this user is trusted", () => {
    const dir = join(makeTmpDir("cache"), "vigiles");
    mkdirSync(dir, { mode: 0o700 });
    expect(trustedCacheDir(dir)).toBe(true);
  });

  test("a group-readable directory or a link is not", () => {
    const root = makeTmpDir("cache");
    const open = join(root, "open");
    mkdirSync(open);
    chmodSync(open, 0o755);
    const real = join(root, "real");
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, join(root, "link"));
    // Guards: a cache another user could write must not say "usable".
    expect(trustedCacheDir(open)).toBe(false);
    expect(trustedCacheDir(join(root, "link"))).toBe(false);
  });
});

const facts = readHostFacts();

describe.runIf(process.platform === "linux")("the tool facts", () => {
  test("ripgrep is found as vigiles's own pinned copy", () => {
    // Guards: srt is pointed at vigiles's ripgrep, so a PATH without rg is not a miss.
    expect(facts.tools.ripgrep).toBe(true);
  });

  test("a PATH without which reads which as missing", () => {
    // Guards: srt finds bwrap, socat, rg and bash by running `which`; a minimal
    // image (Fedora, Arch, openSUSE) has none, and the miss must be named.
    vi.stubEnv("PATH", makeTmpDir("empty-path"));
    try {
      const empty = readHostFacts().tools;
      expect(empty.which).toBe(false);
      expect(empty.bash).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
const usableHere =
  decideHostSandbox(facts, makeTmpDir("cache-probe")).kind === "usable";

describe.skipIf(!usableHere)("a usable answer is cached", () => {
  test("in a trusted dir, under the key of what it depends on", () => {
    const dir = join(makeTmpDir("cache"), "vigiles");
    expect(decideHostSandbox(facts, dir).kind).toBe("usable");
    expect(
      JSON.parse(readFileSync(join(dir, "sandbox-probe.json"), "utf-8")),
    ).toEqual({
      usable: probeKey(facts),
    });
  });

  test("a changed fact changes the key", () => {
    // Guards: installing or removing bwrap, or flipping a sysctl, re-probes.
    const tools = { ...facts.tools, socat: !facts.tools.socat };
    expect(probeKey({ ...facts, tools })).not.toBe(probeKey(facts));
  });
});
