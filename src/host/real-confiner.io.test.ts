/**
 * The real confiner denies every registered harness's login files: the deny
 * list it hands srt holds each file every adapter declares, and srt's settings
 * built from it deny each one under the real HOME. Whether srt then refuses the
 * read on this machine is in `srt-confiner.io.test.ts`.
 */
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import { ADAPTERS } from "../adapter-registry.js";
import { declaredSecretFiles } from "../core/harness-secrets.js";
import { srtSettings } from "../core/srt-policy.js";
import { realSrtDeps } from "./real-confiner.io.js";

const declared = ADAPTERS.map((a) => ({
  name: a.name,
  files: declaredSecretFiles(a.runtime),
}));

describe("the real confiner's deny list", () => {
  test.each(declared)(
    "every built-in adapter declares its login ($name)",
    ({ files }) => {
      // Guards: an adapter that declares nothing leaves its login readable in
      // every confined run, which is how the list shipped empty once.
      expect(files.length).toBeGreaterThan(0);
    },
  );

  test.each(declared)("holds each file $name declares", ({ files }) => {
    // Guards: the list srt gets is collected from every registered adapter,
    // not written by hand and not only the detected harness's.
    expect(realSrtDeps("srt").harnessSecrets).toEqual(
      expect.arrayContaining([...files]),
    );
  });

  test.each(declared)(
    "srt's settings deny each file $name declares under the real HOME",
    ({ files }) => {
      const realHome = "/home/someone";
      const s = srtSettings({
        secretHomes: [realHome],
        writable: [],
        harnessSecrets: realSrtDeps("srt").harnessSecrets,
      });
      // Guards: the declared paths reach the read policy as absolute paths
      // under the real HOME, the only form srt can match.
      expect(s.filesystem.denyRead).toEqual(
        expect.arrayContaining(files.map((f) => join(realHome, f))),
      );
    },
  );
});
