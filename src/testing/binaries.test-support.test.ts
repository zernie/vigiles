/**
 * The real-binary gate (binaries.test-support.ts): the decision on every arm,
 * the probe on a real, a missing and a broken binary, both vitest call shapes,
 * and the CI contract that the required list covers every harness the registry
 * can drive.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { filter, flatMap, pipe } from "remeda";
import { expect, test } from "vitest";

import { ADAPTERS } from "../adapter-registry.js";
import {
  REQUIRE_BINARIES_ENV,
  decideBinaryGate,
  probeBinary,
  requiredBinaries,
  testWithBinary,
} from "./binaries.test-support.js";

test("requiredBinaries reads a trimmed comma list and drops empties and repeats", () => {
  expect(requiredBinaries({})).toEqual([]);
  expect(requiredBinaries({ [REQUIRE_BINARIES_ENV]: "" })).toEqual([]);
  expect(requiredBinaries({ [REQUIRE_BINARIES_ENV]: " a, b,,a ,c " })).toEqual([
    "a",
    "b",
    "c",
  ]);
});

test("decideBinaryGate: a binary that answers runs, required or not", () => {
  const answers = { kind: "answers", version: "1.0.0" } as const;
  expect(decideBinaryGate("x", answers, [])).toEqual({ kind: "run" });
  expect(decideBinaryGate("x", answers, ["x"])).toEqual({ kind: "run" });
});

test("decideBinaryGate: missing or broken skips with the cause when not required", () => {
  for (const kind of ["missing", "broken"] as const) {
    const gate = decideBinaryGate("x", { kind, detail: "the cause" }, ["y"]);
    expect(gate).toEqual({ kind: "skip", why: "the cause" });
  }
});

test("decideBinaryGate: missing or broken FAILS with the cause when required", () => {
  for (const kind of ["missing", "broken"] as const) {
    const gate = decideBinaryGate("x", { kind, detail: "the cause" }, ["x"]);
    // Guards: testbud#984 — a required binary that does not answer is red, and
    // the message names both the cause and the setting that made it required.
    expect(gate.kind).toBe("fail");
    expect(gate.kind === "fail" ? gate.why : "").toContain("the cause");
    expect(gate.kind === "fail" ? gate.why : "").toContain(
      REQUIRE_BINARIES_ENV,
    );
  }
});

test("probeBinary: a binary that answers --version answers, with what it printed", () => {
  const probe = probeBinary(process.execPath);
  expect(probe.kind).toBe("answers");
  expect(probe.kind === "answers" ? probe.version : "").toBe(process.version);
});

test("probeBinary: a binary not on PATH is missing", () => {
  expect(probeBinary("testbud-no-such-binary-984").kind).toBe("missing");
});

test("probeBinary: a binary whose --version fails is broken, not missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "testbud-binprobe-"));
  try {
    const failing = join(dir, "fails");
    writeFileSync(failing, "#!/bin/sh\necho 'cannot start' >&2\nexit 1\n");
    chmodSync(failing, 0o755);
    const probe = probeBinary(failing);
    // Guards: testbud#984 — the CI case: the install "worked" but the binary
    // does not run. It must not read as an absent binary.
    expect(probe.kind).toBe("broken");
    expect(probe.kind === "broken" ? probe.detail : "").toContain(
      "cannot start",
    );
    const notExecutable = join(dir, "plain");
    writeFileSync(notExecutable, "not a program");
    expect(probeBinary(notExecutable).kind).toBe("broken");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The run arm, in both vitest call shapes: node always answers `--version`.
const withNode = testWithBinary(process.execPath, {});
withNode(
  "testWithBinary runs a (name, fn, timeout) test",
  () => {
    expect(true).toBe(true);
  },
  10_000,
);
withNode(
  "testWithBinary runs a (name, options, fn) test",
  { timeout: 10_000 },
  () => {
    expect(true).toBe(true);
  },
);

// Guards: the required list is checked against the registry, not trusted as
// hand-typed: a harness that becomes drivable must be required in CI too, or
// its real-binary tests could skip there in silence again.
test.runIf(process.env.CI !== undefined && process.env.CI !== "")(
  `in CI, ${REQUIRE_BINARIES_ENV} names every drivable harness's binary`,
  () => {
    const required = requiredBinaries(process.env);
    const unrequired = pipe(
      ADAPTERS,
      flatMap((adapter) =>
        adapter.harnessTesting ? [adapter.runtime.agentBinary] : [],
      ),
      filter((bin) => !required.includes(bin)),
    );
    expect(unrequired).toEqual([]);
  },
);
