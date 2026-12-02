/**
 * The minimum-version gate a harness runtime's `versionCheck` is built on:
 * which raw `--version` strings run, which are refused as too old, and which
 * are refused because no version can be read from them.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { checkMinimumVersion, versionAtLeast } from "./version-check.js";

const cure = "update the binary";

test("a version at or above the minimum is ok, and names the version read", () => {
  // Guards: the run goes ahead only with a version the caller can report.
  assert.deepEqual(
    checkMinimumVersion("2.1.89 (Claude Code)", "2.1.89", cure),
    {
      kind: "supported",
      version: "2.1.89",
    },
  );
  assert.deepEqual(checkMinimumVersion("tool 0.160.2", "0.153.0", cure), {
    kind: "supported",
    version: "0.160.2",
  });
});

test("a version below the minimum is too old, with the minimum and the cure", () => {
  // Guards: a patch, a minor and a major below are all refused.
  for (const raw of ["2.1.88", "2.0.99", "1.9.200"]) {
    assert.deepEqual(checkMinimumVersion(raw, "2.1.89", cure), {
      kind: "too-old",
      version: raw,
      minimum: "2.1.89",
      cure,
    });
  }
});

test("a string with no version in it is unparsable, never ok", () => {
  // Guards: an unknown binary is not a test result.
  assert.deepEqual(checkMinimumVersion("garbage", "2.1.89", cure), {
    kind: "unparsable",
    raw: "garbage",
  });
});

test("versionAtLeast compares numerically, not as text", () => {
  // Guards: "0.153.0" vs "0.99.0" as text would order them the wrong way.
  assert.equal(versionAtLeast("0.153.0", "0.99.0"), true);
  assert.equal(versionAtLeast("0.99.0", "0.153.0"), false);
  assert.equal(versionAtLeast("2.1.89", "2.1.89"), true);
});
