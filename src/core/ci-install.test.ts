/**
 * The CI install step per package manager (#753), from the facts the host reads.
 * The frozen install command itself is nypm's and is passed in; these tests
 * stub it to see which manager asked for it.
 */
import { describe, expect, test } from "vitest";
import { ciInstall, ciInstallYaml, type FrozenManager } from "./ci-install.js";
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

const stub = (name: FrozenManager): string => `frozen-${name}`;

describe("ciInstall", () => {
  test.each([
    [{ name: "npm" }, { kind: "npm" }],
    [{ name: "pnpm" }, { kind: "corepack", command: "frozen-pnpm" }],
    [{ name: "yarn" }, { kind: "corepack", command: "frozen-yarn" }],
    [{ name: "bun" }, { kind: "bun", command: "frozen-bun" }],
    // A manager the workflow has no setup for keeps the npm default.
    [{ name: "deno" }, { kind: "npm" }],
  ])("%j installs as %j", (over, expected) => {
    expect(ciInstall(facts(over), stub)).toEqual(expected);
  });
});

describe("ciInstallYaml", () => {
  test("npm is the unchanged `npm install` step", () => {
    // Guards: a repo with only package-lock.json gets the same bytes as before #753.
    expect(ciInstallYaml({ kind: "npm" }, "      ")).toBe(
      "      - run: npm install",
    );
  });

  test("corepack managers enable corepack, then run the given command", () => {
    // Guards: pnpm and Yarn need corepack on a runner whose Node may not bundle it.
    expect(
      ciInstallYaml({ kind: "corepack", command: "pnpm i --x" }, "  "),
    ).toBe(
      "  - run: npm install -g corepack && corepack enable\n  - run: pnpm i --x",
    );
  });

  test("bun gets its setup action, then the given command", () => {
    expect(ciInstallYaml({ kind: "bun", command: "bun i --x" }, "")).toBe(
      "- uses: oven-sh/setup-bun@v2\n- run: bun i --x",
    );
  });
});
