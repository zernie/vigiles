/**
 * The CI install step per package manager (#753), from the facts the host reads.
 */
import { describe, expect, test } from "vitest";
import { ciInstall, ciInstallYaml } from "./ci-install.js";
import type { ManagerFacts } from "./package-install.js";

function facts(over: Partial<ManagerFacts>): ManagerFacts {
  return {
    name: "npm",
    yarnrcYml: null,
    pnpmWorkspace: false,
    workspacesField: false,
    ...over,
  };
}

describe("ciInstall", () => {
  test.each([
    [{ name: "npm" }, "npm"],
    [{ name: "pnpm" }, "pnpm"],
    [{ name: "bun" }, "bun"],
    [{ name: "yarn", majorVersion: "1" }, "yarn-classic"],
    [{ name: "yarn", majorVersion: "4" }, "yarn-berry"],
    // No declared major: `.yarnrc.yml` is Yarn 2+'s file, and absent means Yarn 1.
    [{ name: "yarn" }, "yarn-classic"],
    [{ name: "yarn", yarnrcYml: "nodeLinker: node-modules" }, "yarn-berry"],
    // A manager the workflow has no install for keeps the npm default.
    [{ name: "deno" }, "npm"],
  ])("%j is %s", (over, kind) => {
    expect(ciInstall(facts(over)).kind).toBe(kind);
  });
});

describe("ciInstallYaml", () => {
  test("npm is the unchanged `npm install` step", () => {
    // Guards: a repo with only package-lock.json gets the same bytes as before #753.
    expect(ciInstallYaml({ kind: "npm" }, "      ")).toBe(
      "      - run: npm install",
    );
  });

  test.each([
    ["pnpm", "pnpm install --frozen-lockfile"],
    ["yarn-classic", "yarn install --frozen-lockfile"],
    ["yarn-berry", "yarn install --immutable"],
    ["bun", "bun install --frozen-lockfile"],
  ] as const)("%s installs with a frozen lockfile", (kind, command) => {
    const lines = ciInstallYaml({ kind }, "  ").split("\n");
    expect(lines.at(-1)).toBe(`  - run: ${command}`);
  });

  test("pnpm and Yarn 2+ enable corepack first, bun gets its setup action", () => {
    expect(ciInstallYaml({ kind: "pnpm" }, "")).toContain("corepack enable");
    expect(ciInstallYaml({ kind: "yarn-berry" }, "")).toContain(
      "corepack enable",
    );
    expect(ciInstallYaml({ kind: "bun" }, "")).toContain(
      "oven-sh/setup-bun@v2",
    );
    expect(ciInstallYaml({ kind: "yarn-classic" }, "")).not.toContain(
      "corepack",
    );
  });
});
