/**
 * `core/package-install.ts`: the install, workspace and Plug'n'Play decisions,
 * and the files `init` creates. The commands and the real installs are the
 * host's (`src/host/package-manager.io.test.ts`).
 */
import { describe, expect, test } from "vitest";
import {
  atWorkspaceRoot,
  gitignoreWithNodeModules,
  installStep,
  PNP_ISSUE,
  pnpRefusal,
  privatePackageJson,
  type ManagerFacts,
} from "./package-install.js";

const facts = (over: Partial<ManagerFacts>): ManagerFacts => ({
  name: "npm",
  yarnrcYml: null,
  pnpmWorkspace: false,
  workspacesField: false,
  ...over,
});

describe("installStep", () => {
  const known = { spec: "^1", workspaceRoot: false };

  test("adds an undeclared testbud, installs a declared one, keeps an installed one", () => {
    // Guards: #750 (a declared version rewritten) and a needless install.
    expect(
      installStep({ ...known, declared: false, installed: false }),
    ).toEqual({ kind: "add", spec: "^1", workspace: false });
    expect(installStep({ ...known, declared: true, installed: false })).toEqual(
      { kind: "install" },
    );
    expect(installStep({ ...known, declared: true, installed: true })).toEqual({
      kind: "none",
    });
  });
});

describe("Yarn Plug'n'Play is refused before any write", () => {
  test("Yarn 2+ without nodeLinker: node-modules is refused, naming the fix and the issue", () => {
    const refusal =
      pnpRefusal(
        facts({
          name: "yarn",
          majorVersion: "4",
          yarnrcYml: "enableTelemetry: false\n",
        }),
      ) ?? "";
    // Guards: rows written into a repo with no node_modules to run them from.
    expect(refusal).toContain("nodeLinker: node-modules");
    expect(refusal).toContain(PNP_ISSUE);
  });

  test("nodeLinker: node-modules, Yarn 1 and other managers pass", () => {
    const linked = "nodeLinker: node-modules\n";
    // Guards: refusing a repo whose installs do make node_modules.
    expect(
      pnpRefusal(facts({ name: "yarn", majorVersion: "4", yarnrcYml: linked })),
    ).toBeNull();
    expect(pnpRefusal(facts({ name: "yarn", majorVersion: "1" }))).toBeNull();
    expect(pnpRefusal(facts({ name: "pnpm", majorVersion: "9" }))).toBeNull();
  });

  test("a Yarn with no known major is Yarn 2+ when .yarnrc.yml exists", () => {
    // Guards: an undetected major treated as Yarn 1, so PnP slips through.
    expect(
      pnpRefusal(facts({ name: "yarn", yarnrcYml: "nodeLinker: pnp\n" })),
    ).not.toBeNull();
  });
});

describe("atWorkspaceRoot", () => {
  test("pnpm and Yarn 1 at a workspace root need the flag; npm never gets it", () => {
    // Guards: npm's --workspaces adding testbud to every member.
    expect(atWorkspaceRoot(facts({ name: "pnpm", pnpmWorkspace: true }))).toBe(
      true,
    );
    expect(
      atWorkspaceRoot(
        facts({ name: "yarn", majorVersion: "1", workspacesField: true }),
      ),
    ).toBe(true);
    expect(atWorkspaceRoot(facts({ workspacesField: true }))).toBe(false);
    expect(atWorkspaceRoot(facts({ name: "pnpm" }))).toBe(false);
  });
});

describe("the files init creates", () => {
  test("a private package.json declaring only testbud", () => {
    // Guards: a created package.json that could be published, or declares more.
    expect(JSON.parse(privatePackageJson("^2"))).toEqual({
      private: true,
      devDependencies: { testbud: "^2" },
    });
  });

  test(".gitignore gains node_modules/ once, appended to what is there", () => {
    // Guards: a clobbered .gitignore, or node_modules committed.
    expect(gitignoreWithNodeModules(null)).toBe("node_modules/\n");
    expect(gitignoreWithNodeModules("dist")).toBe("dist\nnode_modules/\n");
    expect(gitignoreWithNodeModules("/node_modules\r\n")).toBeNull();
  });
});
