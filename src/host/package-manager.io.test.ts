/**
 * `host/package-manager.io.ts`: detection, the facts it reads from disk and the
 * command a step prints, which is what a user retries with. The installs
 * themselves run in the e2e tier.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { cleanupTmpDir, makeTmpDir } from "../core/test-utils.js";
import {
  changedLockfiles,
  detectManager,
  lockfileSnapshot,
  lockfileToCreate,
  managerFacts,
  runStep,
  stepCommand,
} from "./package-manager.io.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) cleanupTmpDir(d);
});

function project(files: Readonly<Record<string, string>>): string {
  const dir = makeTmpDir("package-manager");
  dirs.push(dir);
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(dir, name), text);
  return dir;
}

describe("detection", () => {
  test("a lockfile names the manager; nothing names npm", async () => {
    // Guards: the CLI's own npx path (argv) or a parent repo deciding the manager.
    expect((await detectManager(project({ "pnpm-lock.yaml": "" }))).name).toBe(
      "pnpm",
    );
    expect((await detectManager(project({}))).name).toBe("npm");
  });

  test("the facts are read from the directory", async () => {
    const yarn = project({
      "yarn.lock": "",
      ".yarnrc.yml": "nodeLinker: pnp\n",
    });
    const pnpm = project({ "pnpm-workspace.yaml": "packages: []\n" });
    const yarnFacts = managerFacts(await detectManager(yarn), yarn, true);
    const pnpmFacts = managerFacts(await detectManager(pnpm), pnpm, false);
    // Guards: the PnP and workspace decisions fed stale or empty facts.
    expect(yarnFacts.name).toBe("yarn");
    expect(yarnFacts.yarnrcYml).toContain("nodeLinker");
    expect(yarnFacts.workspacesField).toBe(true);
    expect(pnpmFacts.name).toBe("pnpm");
    expect(pnpmFacts.pnpmWorkspace).toBe(true);
    expect(pnpmFacts.yarnrcYml).toBeNull();
  });

  test("a lockfile that exists is not one the install creates", async () => {
    const fresh = project({ "package.json": "{}" });
    const locked = project({ "package-lock.json": "{}" });
    // Guards: a dry run promising a lockfile that is already there, or hiding a new one.
    expect(lockfileToCreate(await detectManager(fresh), fresh)).toBe(
      "package-lock.json",
    );
    expect(lockfileToCreate(await detectManager(locked), locked)).toBeNull();
  });

  test("an install's lockfile is reported when it changed, created or not", async () => {
    const dir = project({ "package-lock.json": "{}" });
    const pm = await detectManager(dir);
    const before = lockfileSnapshot(pm, dir);
    // Guards: the summary omitting a lockfile the install rewrote (it must be committed).
    expect(changedLockfiles(pm, dir, before)).toEqual([]);
    writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3}');
    expect(changedLockfiles(pm, dir, before)).toEqual(["package-lock.json"]);
  });
});

describe("the printed command", () => {
  const facts = {
    yarnrcYml: null,
    pnpmWorkspace: true,
    workspacesField: false,
  };

  test("adds vigiles as a dev dependency, at the workspace root only when asked", async () => {
    const add = { kind: "add", spec: "^1", workspace: true } as const;
    const pnpmCmd = await stepCommand(add, { ...facts, name: "pnpm" });
    // Guards: a retry command that differs from what init ran.
    expect(pnpmCmd).toContain("vigiles@^1");
    expect(pnpmCmd).toContain("--save-dev");
    expect(pnpmCmd).toContain("--workspace-root");
    expect(
      await stepCommand({ kind: "install" }, { ...facts, name: "npm" }),
    ).toBe("npm install");
  });
});

describe("the binary a step runs", () => {
  afterEach(() => vi.unstubAllEnvs());

  /** A yarn repo with a `yarn` running `script` in each of its `bins`. */
  function yarnRepo(bins: Readonly<Record<string, string>>): string {
    const dir = project({ "package.json": "{}", "yarn.lock": "" });
    for (const [bin, script] of Object.entries(bins)) {
      mkdirSync(join(dir, bin), { recursive: true });
      const text = `#!/bin/sh\n${script}\n`;
      writeFileSync(join(dir, bin, "yarn"), text, { mode: 0o755 });
    }
    return dir;
  }

  /** Install in `dir` with PATH set to `bins` under it, as the user's shell has it. */
  async function install(dir: string, ...bins: string[]) {
    vi.stubEnv("PATH", bins.map((b) => join(dir, b)).join(delimiter));
    return runStep({ kind: "install" }, await detectManager(dir), dir);
  }

  test("the user's PATH order decides, not node_modules/.bin or node's directory (#943)", async () => {
    // tinyexec puts `<cwd>/node_modules/.bin` and node's directory in front of
    // PATH by default; a Yarn there must not beat the one the user's shell runs.
    const dir = yarnRepo({
      "node_modules/.bin": 'echo prepended "$@" > ran.log',
      "user-bin": 'echo user "$@" > ran.log',
    });
    // Guards: a Yarn 1 beside node running a Yarn 4 repo's install.
    expect(await install(dir, "user-bin")).toEqual({ kind: "done" });
    expect(readFileSync(join(dir, "ran.log"), "utf-8")).toBe("user install\n");
  });

  test("a non-zero exit or a missing manager is a failure naming the command", async () => {
    const exits = await install(yarnRepo({ "user-bin": "exit 3" }), "user-bin");
    const missing = await install(yarnRepo({}), "no-such-bin");
    // Guards: a failed install reported as done, or init crashing instead of falling back.
    for (const outcome of [exits, missing]) {
      expect(outcome.kind).toBe("failed");
      expect(outcome.kind === "failed" && outcome.why).toContain(
        "`yarn install` failed",
      );
    }
  });
});
