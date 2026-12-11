/**
 * The pure mappings from what a spawn reports to a `Termination`: a child we
 * watched (its own exit code wins) and a run a wrapper reports (its timer
 * wins). Neither reads a run with no exit code as exit 0 (vigiles#743).
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { terminationOfClose, terminationOfReport } from "./child-run.js";

test("terminationOfClose: the child's own exit code wins, even when the timer fired", () => {
  // Guards: the race the review reproduced: the child exited 0 just as the
  // timer fired, `close` came late, and the kill landed on an exited child.
  assert.deepEqual(
    terminationOfClose({ code: 0, signal: null, timerSignal: "SIGKILL" }, 50),
    { kind: "exited", code: 0 },
  );
  assert.deepEqual(terminationOfClose({ code: 3, signal: null }, 50), {
    kind: "exited",
    code: 3,
  });
});

test("terminationOfClose: timed-out only when the child died of the timer's own signal", () => {
  // Guards: vigiles#743 — a run the timer killed reads timed-out, not exit 0.
  assert.deepEqual(
    terminationOfClose(
      { code: null, signal: "SIGKILL", timerSignal: "SIGKILL" },
      50,
    ),
    { kind: "timed-out", afterMs: 50 },
  );
  // Guards: a signal the timer did not send is the child's own death.
  assert.deepEqual(terminationOfClose({ code: null, signal: "SIGKILL" }, 50), {
    kind: "signalled",
    signal: "SIGKILL",
  });
  assert.deepEqual(
    terminationOfClose(
      { code: null, signal: "SIGSEGV", timerSignal: "SIGKILL" },
      50,
    ),
    { kind: "signalled", signal: "SIGSEGV" },
  );
});

test("terminationOfClose: a close with no code and no signal is refused, not read as exit 0", () => {
  assert.throws(() => terminationOfClose({ code: null, signal: null }, 50));
});

test("terminationOfReport: the wrapper's timer wins over the status it exited with", () => {
  // Guards: srt exits 0 on the SIGTERM that stops it; that 0 is not the run's.
  assert.deepEqual(
    terminationOfReport({ status: 0, signal: null, timedOut: true }, 10),
    { kind: "timed-out", afterMs: 10 },
  );
  assert.deepEqual(terminationOfReport({ status: 4, signal: null }, 10), {
    kind: "exited",
    code: 4,
  });
});

test("terminationOfReport: a signal with a spawn error stays signalled", () => {
  // Guards: output past spawnSync's buffer is ENOBUFS with SIGTERM: an honest
  // `signalled`, not a refusal that would abort the caller.
  assert.deepEqual(
    terminationOfReport(
      { status: null, signal: "SIGTERM", error: "spawnSync /bin/sh ENOBUFS" },
      10,
    ),
    { kind: "signalled", signal: "SIGTERM" },
  );
});

test("terminationOfReport: no status and no signal is refused, naming the spawn error", () => {
  // Guards: vigiles#743 — a command that never ran is not exit 0.
  const error = "spawnSync /bin/sh ENOENT";
  assert.throws(
    () => terminationOfReport({ status: null, signal: null, error }, 10),
    (e: unknown) => e instanceof Error && e.message.includes(error),
  );
  assert.throws(() => terminationOfReport({ status: null, signal: null }, 10));
});
