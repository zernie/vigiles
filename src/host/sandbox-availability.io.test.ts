import { chmodSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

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
    expect(probeKey({ ...facts, hasSocat: !facts.hasSocat })).not.toBe(
      probeKey(facts),
    );
  });
});
