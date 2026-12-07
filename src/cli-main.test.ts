/**
 * `run(argv)`, the in-process entry of the CLI (#607), keeps the two endings a
 * spawned CLI has apart, and leaves the process it runs in as it found it.
 *
 * "stopped" is the old `process.exit`: nothing after it ran. "finished" is a verb
 * that returned, maybe with `process.exitCode` set. The bin exits on "stopped",
 * so if the two were one, a verb that used to stop would keep its event loop
 * alive and hang. Each in-process case is checked against a real spawn of the
 * built bin, so the in-process result cannot drift from what a user gets.
 *
 * The starter harness test `init` writes runs green on its own example guard,
 * against this repo's source, so a reader it teaches cannot rot unnoticed.
 */
import { describe, test, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { makeTmpDir, cleanupTmpDir } from "./core/test-utils.js";
import { runCliInProcess } from "./host/cli-in-process.io.js";
import { STARTER_HARNESS } from "./cli-main.js";
import { sandboxGuardFixtures } from "./host/sandbox-guard-fixtures.io.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN = resolve(REPO_ROOT, "dist", "cli.js");

const spawnedExit = (argv: readonly string[], cwd: string): number | null =>
  spawnSync("node", [BIN, ...argv], { cwd, encoding: "utf-8" }).status;

describe("run(argv) ends the way the spawned bin does", () => {
  test("a verb that stops (unknown command) is `stopped` with exit 2", async () => {
    const r = await runCliInProcess(["no-such-verb"]);
    // Guards: a stop is reported as a stop, so the bin still exits on it.
    expect([r.end, r.exitCode]).toEqual(["stopped", 2]);
    expect(spawnedExit(["no-such-verb"], REPO_ROOT)).toBe(2);
  });

  test("a verb that returns with `process.exitCode` set is `finished` with that code", async () => {
    const dir = makeTmpDir();
    try {
      const r = await runCliInProcess(["eject", "missing.md"], { cwd: dir });
      // Guards: a code left in `process.exitCode` is read, not lost as 0.
      expect([r.end, r.exitCode]).toEqual(["finished", 1]);
      expect(spawnedExit(["eject", "missing.md"], dir)).toBe(1);
    } finally {
      cleanupTmpDir(dir);
    }
  });

  test("a verb that returns cleanly is `finished` with exit 0", async () => {
    const r = await runCliInProcess(["--version"]);
    expect([r.end, r.exitCode]).toEqual(["finished", 0]);
  });

  test("a thrown error reads as the bin's `✗ <message>` and exit 2", async () => {
    const r = await runCliInProcess(["audit", ".", "--harness=bogus"], {
      cwd: REPO_ROOT,
    });
    expect([r.end, r.exitCode]).toEqual(["threw", 2]);
    expect(r.stderr.startsWith("✗ ")).toBe(true);
    expect(spawnedExit(["audit", ".", "--harness=bogus"], REPO_ROOT)).toBe(2);
  });
});

describe("run(argv) leaves the process as it found it", () => {
  test("the exit code is restored", async () => {
    const dir = makeTmpDir();
    const cwd = process.cwd();
    const exitCode = process.exitCode;
    try {
      process.chdir(dir);
      process.exitCode = 0;
      // `eject` sets `process.exitCode = 1`; it may not leak out of the run.
      await runCliInProcess(["eject", "missing.md"]);
      // Guards: a test process is not marked failed by a CLI run inside it.
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = exitCode;
      process.chdir(cwd);
      cleanupTmpDir(dir);
    }
  });
});

/** Run `source` as a user's harness file, with `vigiles` resolving to this repo's source. */
function runAsHarness(
  dir: string,
  source: string,
  env: Readonly<Record<string, string>> = {},
): ReturnType<typeof spawnSync> {
  const pkg = join(dir, "node_modules", "vigiles");
  mkdirSync(pkg, { recursive: true });
  const entry = pathToFileURL(resolve(REPO_ROOT, "src/entries/index.ts"));
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "vigiles", type: "module", exports: "./index.ts" }),
  );
  writeFileSync(join(pkg, "index.ts"), `export * from "${entry.href}";\n`);
  writeFileSync(join(dir, "starter.harness.mjs"), source);
  const tsx = pathToFileURL(
    resolve(REPO_ROOT, "node_modules/tsx/dist/loader.mjs"),
  );
  return spawnSync(
    process.execPath,
    ["--import", tsx.href, "starter.harness.mjs"],
    {
      cwd: dir,
      encoding: "utf-8",
      env: { ...process.env, ...env },
    },
  );
}

/** The starter with its example guard swapped for `command`. */
function starterWith(command: string): string {
  const swapped = STARTER_HARNESS.replace(
    /const guard =[\s\S]*?exit 0`;/,
    `const guard = ${JSON.stringify(command)};`,
  );
  // Guards: the swap happened, so the run below tests the fixture.
  expect(swapped).not.toBe(STARTER_HARNESS);
  return swapped;
}

describe("the starter harness test init writes", () => {
  test("passes on its own example guard", () => {
    const dir = makeTmpDir();
    try {
      const r = runAsHarness(dir, STARTER_HARNESS);
      // Guards: what init teaches a new user runs green on the guard it ships with.
      expect(r.status, String(r.stderr)).toBe(0);
    } finally {
      cleanupTmpDir(dir);
    }
  }, 30_000);

  test.each(["timeout-hook.sh", "guard-msg.py"])(
    "fails on %s, a guard whose deny is no decision",
    (file) => {
      const fixture = sandboxGuardFixtures().find((f) => f.file === file);
      expect(fixture).toBeDefined();
      const dir = makeTmpDir();
      try {
        const r = runAsHarness(dir, starterWith(fixture?.command ?? ""), {
          HOME: dir,
          HANG_SECONDS: "12",
        });
        // Guards: the starter's verdict asserts turn a timeout or a
        // fail-closed deny red, where `blocked` read them as a pass or a quiet false.
        expect(r.status).not.toBe(0);
      } finally {
        cleanupTmpDir(dir);
      }
    },
    60_000,
  );
});

/**
 * `vigiles test` on a machine with no sandbox packages and no apt-get: PATH
 * holds `node` alone, and the env claims a GitHub-hosted runner, the one place
 * the preflight would install. It must not try, and must not touch the exit
 * code either way.
 */
function testWithoutSandbox(script: string): ReturnType<typeof spawnSync> {
  const dir = makeTmpDir();
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "node"));
    writeFileSync(join(dir, "case.harness.mjs"), script);
    return spawnSync(process.execPath, [BIN, "test"], {
      cwd: dir,
      encoding: "utf-8",
      env: {
        ...process.env,
        PATH: bin,
        GITHUB_ACTIONS: "true",
        RUNNER_ENVIRONMENT: "github-hosted",
      },
    });
  } finally {
    cleanupTmpDir(dir);
  }
}

describe("vigiles test's sandbox preflight", () => {
  test("reports, and leaves a passing run at 0 and a failing run at 1", () => {
    const pass = testWithoutSandbox("process.exit(0);\n");
    const fail = testWithoutSandbox("process.exit(1);\n");
    // Guards: the preflight never sets the exit code, in either direction.
    expect(pass.status).toBe(0);
    expect(fail.status).toBe(1);
    const out = `${String(pass.stdout)}${String(pass.stderr)}`;
    // Guards: with no apt-get on PATH, nothing is installed even on a hosted runner.
    expect(out).not.toContain("::group::");
    // Guards: on Linux the missing packages are reported with their cure.
    if (process.platform === "linux") expect(out).toContain("bubblewrap");
  }, 60_000);
});
