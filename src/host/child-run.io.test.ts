/**
 * The host's child-process primitive on real processes: Node itself is the
 * child (`process.execPath -e ...`), so the same test runs on macOS and Linux
 * with no shell in between. Each case pins one way a child ends.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { ChildRequest, ChildRun } from "../core/child-run.js";
import { makeTmpDir } from "../core/tmp-root.js";
import { runChild, textOf } from "./child-run.io.js";

/** A run of `node -e script` with `timeoutMs`. */
function node(script: string, timeoutMs: number): ChildRequest {
  return {
    binary: process.execPath,
    args: ["-e", script],
    cwd: makeTmpDir("child-run"),
    env: {},
    timeoutMs,
  };
}

/** The run's termination, failing when it never started. */
function terminationOf(r: ChildRun): unknown {
  assert.equal(r.kind, "ran");
  return r.kind === "ran" ? r.termination : undefined;
}

test("a child that exits reads exited with its code, and both streams are read", async () => {
  const r = await runChild(
    node(
      'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)',
      30_000,
    ),
  );
  assert.deepEqual(r, {
    kind: "ran",
    termination: { kind: "exited", code: 3 },
    stdout: "out",
    stderr: "err",
  });
});

test("a child past the deadline is killed and reads timed-out, never exit 0", async () => {
  const r = await runChild(node("setTimeout(() => {}, 30000)", 300));
  // Guards: vigiles#743 — the timer's kill is a timeout, not a clean exit.
  assert.deepEqual(terminationOf(r), { kind: "timed-out", afterMs: 300 });
});

test("a child a signal kills, not the timer, reads signalled", async () => {
  const r = await runChild(
    node('process.kill(process.pid, "SIGKILL")', 30_000),
  );
  assert.deepEqual(terminationOf(r), { kind: "signalled", signal: "SIGKILL" });
});

test("a child that exited 0 before the deadline, with its close after it, reads exited 0", async () => {
  // The review's race, made deterministic: the timer fires on a child that
  // already exited and has not closed yet. Here a grandchild holds stdout
  // open past the deadline; in the review the host's event loop was busy.
  const grandchild =
    'require("node:child_process").spawn(process.execPath, ' +
    '["-e", "setTimeout(() => {}, 1500)"], ' +
    '{ stdio: ["ignore", "inherit", "inherit"] }).unref()';
  const r = await runChild(node(grandchild, 300));
  // Guards: a run that finished is never read as killed, though the timer fired.
  assert.deepEqual(terminationOf(r), { kind: "exited", code: 0 });
});

test("a child a signal kills before the deadline, with its close after it, reads signalled", async () => {
  // The child dies of its own SIGKILL at once; a grandchild holds the pipes
  // past the deadline, so the timer fires on a child already dead.
  const grandchild =
    'require("node:child_process").spawn(process.execPath, ' +
    '["-e", "setTimeout(() => {}, 1500)"], ' +
    '{ stdio: ["ignore", "inherit", "inherit"] }).unref(); ' +
    'process.kill(process.pid, "SIGKILL")';
  const r = await runChild(node(grandchild, 300));
  // Guards: a timer that sent no kill never turns an earlier crash into a timeout.
  assert.deepEqual(terminationOf(r), { kind: "signalled", signal: "SIGKILL" });
});

test("a binary that does not exist is not-started with its code, never an exit and never a crash", async () => {
  const missing = join(makeTmpDir("child-run"), "no-such-binary");
  const r = await runChild({ ...node("", 30_000), binary: missing });
  // Guards: vigiles#743 — a spawn failure is its own result, settled once.
  assert.equal(r.kind, "not-started");
  assert.ok(r.kind === "not-started");
  assert.equal(r.binary, missing);
  assert.equal(r.code, "ENOENT");
});

test("a stream that errors reads as no output, never an unhandled rejection", async () => {
  const broken = new Readable({
    read() {
      this.destroy(new Error("the pipe broke"));
    },
  });
  // Guards: a child's stream that errors cannot crash the run that reads it.
  assert.equal(await textOf(broken), "");
});
