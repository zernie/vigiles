import {
  chmodSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";

import { makeTmpDir } from "../core/tmp-root.js";
import {
  checkUserns,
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

describe("the user-namespace check after a failed probe", () => {
  function fakeBwrap(exit: number): string {
    const bin = join(makeTmpDir("fake-bwrap"), "bwrap");
    writeFileSync(bin, `#!/bin/sh\nexit ${String(exit)}\n`, { mode: 0o755 });
    return bin;
  }

  test("reads only bubblewrap's exit status", () => {
    // Guards: a bubblewrap that can make a namespace clears the namespace blame.
    expect(checkUserns(fakeBwrap(0))).toBe("creates");
    expect(checkUserns(fakeBwrap(1))).toBe("refused");
  });

  test("a namespace inside a namespace is checked as srt's helper makes it", () => {
    // A bubblewrap that runs one level but not a second, as a privileged container on
    // an AppArmor-restricted host does for srt's seccomp helper.
    const bin = join(makeTmpDir("fake-bwrap"), "bwrap");
    const log = `${bin}.argv`;
    writeFileSync(
      bin,
      `#!/bin/sh\necho "$*" >> ${log}\ncase "$*" in *${bin}*) exit 1;; esac\nexit 0\n`,
      { mode: 0o755 },
    );
    // Guards: one level working is not "creates" when the second level fails.
    expect(checkUserns(bin, 0)).toBe("nested-refused");
    expect(checkUserns(bin, 1000)).toBe("nested-refused");
    // Guards: root keeps CAP_SETFCAP as srt does, a user drops every capability.
    const calls = readFileSync(log, "utf-8");
    expect(calls).toContain("--cap-drop ALL --cap-add CAP_SETFCAP");
    expect(
      calls.split("\n").filter((l) => l.includes("CAP_SETFCAP")),
    ).toHaveLength(1);
  });

  test("no bubblewrap, or one that will not start, is never 'creates'", () => {
    expect(checkUserns(undefined)).toBe("not-checked");
    expect(checkUserns(join(makeTmpDir("no-bwrap"), "bwrap"))).toBe("refused");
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
