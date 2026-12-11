/**
 * The macOS backend's process half (src/host/srt.io.ts) through the REAL srt
 * CLI. srt runs on Linux too (over bubblewrap + socat + ripgrep), so these run wherever
 * the probe confines; elsewhere they skip, and the macOS job lists the skip.
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { srtProbeScript } from "../core/srt-policy.js";
import { locateRipgrep, locateSrt, probeSrt, runSrtSync } from "./srt.io.js";

const where = locateSrt();
const cli = where.kind === "found" ? where.cli : "";
const PATH = process.env.PATH ?? "";
const usable = cli !== "" && probeSrt(cli, PATH).kind === "confined";

// Guards: CI sets TESTBUD_EXPECT_SANDBOX where srt must confine, so a runner
// change that breaks srt fails here by name instead of skipping every
// confined test in silence.
test.runIf(process.env.TESTBUD_EXPECT_SANDBOX === "1")(
  "srt confines on a machine that promises a sandbox",
  () => {
    assert.equal(where.kind, "found");
    assert.ok(usable, "srt is installed but its probe did not confine");
  },
);

function dirs(): { readonly root: string; readonly work: string } {
  const root = mkdtempSync(join(tmpdir(), "testbud-srt-"));
  const work = join(root, "work");
  mkdirSync(work);
  return { root, work };
}

test.skipIf(!usable)(
  "the caller's loader variables reach the command, never srt's own host process",
  () => {
    const { root, work } = dirs();
    // A preload that marks the file system with the pid of whoever loaded it.
    const preload = join(root, "preload.cjs");
    const marks = join(root, "marks");
    mkdirSync(marks);
    writeFileSync(
      preload,
      `require("fs").writeFileSync(${JSON.stringify(marks)} + "/" + process.pid, "")`,
    );
    const r = runSrtSync({
      cli,
      command: 'printf "[%s]" "$NODE_OPTIONS"',
      stdin: "",
      startDir: work,
      writable: [work, marks],
      denyWrite: [],
      ioDir: join(root, "io"),
      env: { NODE_OPTIONS: `--require=${preload}` },
      path: PATH,
      secretHomes: [join(root, "home")],
      harnessSecrets: [],
      timeoutMs: 30_000,
    });
    assert.equal(r.launched, true);
    // Guards: the command inside still gets the caller's NODE_OPTIONS.
    assert.equal(r.stdout, `[--require=${preload}]`);
    // Guards: srt runs on the host, outside the sandbox; a preload a hook can
    // rewrite must never run there (the command is a shell, so no node inside
    // loads it either).
    assert.deepEqual(readdirSync(marks), []);
  },
);

test("locateSrt reports a missing package as a broken install instead of throwing", () => {
  // Guards: srt is a regular dependency, so its absence means the testbud
  // install is broken; the cure is a reinstall, not a separate package.
  const r = locateSrt(() => {
    throw new Error("not found");
  });
  assert.equal(r.kind, "missing");
  const reason = r.kind === "missing" ? r.reason : "";
  assert.match(reason, /install is broken/);
  assert.match(reason, /Reinstall testbud/);
});

test.skipIf(!usable)(
  "a confined command gets stdin, its exit code and no host env",
  () => {
    process.env.VIG_FAKE_SECRET = "leaked";
    try {
      const { root, work } = dirs();
      const r = runSrtSync({
        cli,
        command: 'printf "[%s][%s]" "$VIG_FAKE_SECRET" "$GUARD"; cat; exit 3',
        stdin: "IN",
        startDir: work,
        writable: [work],
        denyWrite: [],
        ioDir: join(root, "io"),
        env: { GUARD: "ok" },
        path: PATH,
        secretHomes: [join(root, "home")],
        harnessSecrets: [],
        timeoutMs: 30_000,
      });
      assert.equal(r.launched, true);
      assert.equal(r.status, 3);
      assert.equal(r.stdout, "[][ok]IN");
    } finally {
      delete process.env.VIG_FAKE_SECRET;
    }
  },
);

test.skipIf(!usable)("the probe FAILS when a wall is missing", () => {
  // Guards: the probe is not green by construction. "outside" is made writable
  // here, so its write-outside check must catch it (exit 11).
  const { root, work } = dirs();
  const fakeHome = join(root, "home");
  mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
  writeFileSync(join(fakeHome, ".ssh", "canary"), "x");
  const outside = join(root, "io");
  const r = runSrtSync({
    cli,
    command: srtProbeScript({ work, fakeHome, outside }),
    stdin: "",
    startDir: work,
    writable: [work],
    denyWrite: [],
    ioDir: outside,
    env: {},
    path: PATH,
    secretHomes: [fakeHome],
    harnessSecrets: [],
    timeoutMs: 30_000,
  });
  assert.equal(r.status, 11);
});

test("srt failing to start reads as not launched", () => {
  // Guards: srt's own failure is told apart from the command's exit 1. A
  // stand-in "cli" that exits 1 before running anything plays srt failing.
  const { root, work } = dirs();
  const fake = join(root, "fake-cli.mjs");
  writeFileSync(fake, "process.exit(1)");
  const r = runSrtSync({
    cli: fake,
    command: "true",
    stdin: "",
    startDir: work,
    writable: [work],
    denyWrite: [],
    ioDir: join(root, "io"),
    env: {},
    path: PATH,
    secretHomes: [join(root, "home")],
    harnessSecrets: [],
    timeoutMs: 30_000,
  });
  assert.equal(r.launched, false);
  assert.equal(r.status, 1);
  assert.equal(existsSync(join(root, "io", "launched")), false);
});

test("srt scans with testbud's pinned ripgrep, not the PATH's", () => {
  const rg = locateRipgrep();
  // Guards: @vscode/ripgrep ships a binary for both CI platforms, so srt's
  // Linux scan never depends on a ripgrep the machine may lack.
  assert.ok(rg !== undefined && existsSync(rg), String(rg));
  assert.equal(
    locateRipgrep(() => {
      throw new Error("no package");
    }),
    undefined,
  );
});

/** A node client that prints CONNECTED, or REFUSED:<code>, for one Unix socket. */
const UNIX_CLIENT = [
  "const s = require('net').connect(process.argv[1]);",
  "s.on('connect', () => { process.stdout.write('CONNECTED'); process.exit(0); });",
  "s.on('error', (e) => { process.stdout.write('REFUSED:' + e.code); process.exit(0); });",
].join(" ");

test.skipIf(!usable)(
  "a confined command cannot connect to a Unix socket listening on the host",
  async () => {
    // A short root: macOS caps a socket path at 104 bytes.
    const root = mkdtempSync(join(tmpdir(), "vs-"));
    const work = join(root, "w");
    mkdirSync(work);
    // A listening AF_UNIX socket outside the writable dirs, like docker.sock
    // or SSH_AUTH_SOCK: the kernel accepts a connect into its backlog even
    // while this process is blocked in runSrtSync.
    const sock = join(root, "s");
    const server = createServer();
    await new Promise<void>((done) => server.listen(sock, done));
    try {
      const r = runSrtSync({
        cli,
        command: `node -e "${UNIX_CLIENT}" '${sock}'`,
        stdin: "",
        startDir: work,
        writable: [work],
        denyWrite: [],
        ioDir: join(root, "io"),
        env: {},
        path: PATH,
        secretHomes: [join(root, "home")],
        harnessSecrets: [],
        timeoutMs: 30_000,
      });
      assert.equal(r.launched, true);
      // Guards: a socket on the host is a door out of the sandbox (a docker
      // daemon or an SSH agent acts with the user's rights). If this reads
      // CONNECTED, the confinement has a hole: fix the policy, never this test.
      assert.notEqual(
        r.stdout,
        "CONNECTED",
        "the sandbox reached a host Unix socket",
      );
      // Guards: the client ran and was refused, so a client that never
      // started cannot pass as a refusal.
      assert.match(r.stdout, /^REFUSED:/);
    } finally {
      await new Promise<void>((done) =>
        server.close(() => {
          done();
        }),
      );
    }
  },
);
