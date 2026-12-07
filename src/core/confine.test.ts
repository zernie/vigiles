/**
 * Proves a backend's failure to launch always carries a reason: its stderr when it wrote
 * one, else how it ended.
 */
import { describe, expect, test } from "vitest";

import { notLaunchedReason, type NotLaunched } from "./confine.js";

const silent: NotLaunched = {
  stderr: "",
  stdout: "",
  status: null,
  signal: null,
  timedOut: false,
};

describe("notLaunchedReason", () => {
  test("the backend's own stderr is the reason, as it wrote it", () => {
    expect(
      notLaunchedReason({ ...silent, stderr: "  srt did not start: x\n" }),
    ).toBe("srt did not start: x");
  });

  test.each([
    [{ ...silent, status: 1 }, "it exited 1"],
    [{ ...silent, stderr: " \n", signal: "SIGKILL" }, "stopped by SIGKILL"],
    [{ ...silent, timedOut: true }, "timed out"],
    [{ ...silent, spawnError: "spawnSync node E2BIG" }, "E2BIG"],
    [silent, "no exit status"],
  ] as const)("an empty stderr still says how it ended: %o", (r, said) => {
    // Guards: the Alpine row printed "the sandbox failed before the battery ran: " with
    // nothing after the colon; a launch failure must never read as an empty reason.
    const reason = notLaunchedReason(r);
    expect(reason).toContain(said);
    expect(reason).toContain("before the command started");
  });

  test("with no stderr, what it printed on stdout is kept", () => {
    expect(
      notLaunchedReason({ ...silent, status: 2, stdout: "bwrap: oops" }),
    ).toContain("stdout: bwrap: oops");
  });
});
