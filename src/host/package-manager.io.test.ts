/**
 * `host/package-manager.io.ts`: detection, the facts it reads from disk and the
 * command a step prints, which is what a user retries with. The installs
 * themselves run in the e2e tier.
 */
import { afterEach, describe, expect, test } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTmpDir, makeTmpDir } from "../core/test-utils.js";
import {
  changedLockfiles,
  detectManager,
  lockfileSnapshot,
  lockfileToCreate,
  managerFacts,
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
