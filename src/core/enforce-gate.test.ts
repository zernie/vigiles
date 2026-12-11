/**
 * `enforceGate` is the ONE decision "does this `enforce()` reference fail?",
 * read by `lint`, `compile` and the adoptability preview (#780). The pure cases
 * pin every enabled state; the integration cases run the real installed ESLint
 * against tmp projects, side by side, because the bug was a rule ESLint never
 * runs reading as a pass, and the P0 on the other side is a CORRECT setup
 * (a config only in a subdirectory, a rule turned on by a shared config) going
 * red.
 */
import { describe, it, afterAll } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { enforceGate } from "./enforce-gate.js";
import type { ConfigEnabledStatus } from "./linter-adapter.js";
import { checkLinterRule } from "./linters.js";
import { makeEslintProject, cleanupTmpDir } from "./test-utils.js";

const result = (
  enabled: ConfigEnabledStatus,
  exists = true,
): Parameters<typeof enforceGate>[1] => ({
  exists,
  enabled,
  linter: "eslint",
  rule: "no-var",
});

describe("enforceGate (pure): one verdict per enabled state", () => {
  it("passes only an enabled rule", () => {
    assert.deepEqual(enforceGate("eslint/no-var", result("enabled"), "/r"), {
      kind: "pass",
    });
  });

  it("fails a rule that does not exist, a rule turned off, and a rule set nowhere", () => {
    const cases: readonly (readonly [ConfigEnabledStatus, boolean, RegExp])[] =
      [
        ["enabled", false, /not found/],
        ["disabled", true, /exists but is disabled/],
        ["unconfigured", true, /exists but is not enabled/],
      ];
    for (const [enabled, exists, message] of cases) {
      const gate = enforceGate("eslint/no-var", result(enabled, exists), "/r");
      assert.equal(gate.kind, "fail", enabled);
      assert.match(gate.kind === "fail" ? gate.message : "", message);
    }
  });

  it("does not fail what it could not check, and says so", () => {
    const noConfig = enforceGate("eslint/no-var", result("no-config"), "/r");
    // Guards: no config found from the lint root is "could not check", never a
    // failure (#780: a monorepo whose config lives in packages/app).
    assert.equal(noConfig.kind, "unchecked");
    assert.match(
      noConfig.kind === "unchecked" ? noConfig.message : "",
      /could not check.*no eslint config found from \/r/,
    );
    const unknown = enforceGate("eslint/no-var", result("unknown"), "/r");
    assert.equal(unknown.kind, "unchecked");
  });
});

const dirs: string[] = [];
afterAll(() => {
  dirs.forEach((d) => {
    cleanupTmpDir(d);
  });
});
const project = (config: string): string => {
  const dir = makeEslintProject(config);
  dirs.push(dir);
  return dir;
};
const gateFor = (ref: string, dir: string): ReturnType<typeof enforceGate> =>
  enforceGate(ref, checkLinterRule(ref, dir), dir);

describe("enforceGate on a real ESLint config, side by side (#780)", () => {
  const CONFIG = `
import { defineConfig } from "eslint/config";
const shared = [{ rules: { eqeqeq: "error" } }];
export default defineConfig([
  ...shared,
  { files: ["**/*.js"], extends: [{ rules: { "no-eval": "error" } }] },
  { rules: { "no-console": "error", "no-debugger": "off" } },
]);
`;

  it("fails a rule absent from a config read whole", () => {
    const gate = gateFor("eslint/no-var", project(CONFIG));
    assert.equal(gate.kind, "fail");
    assert.match(gate.kind === "fail" ? gate.message : "", /not enabled/);
  });

  it("fails a rule set to off", () => {
    assert.equal(gateFor("eslint/no-debugger", project(CONFIG)).kind, "fail");
  });

  it("passes a rule set to error", () => {
    assert.equal(gateFor("eslint/no-console", project(CONFIG)).kind, "pass");
  });

  it("passes a rule turned on by a spread shared config and by `extends`", () => {
    const dir = project(CONFIG);
    assert.equal(gateFor("eslint/eqeqeq", dir).kind, "pass");
    assert.equal(gateFor("eslint/no-eval", dir).kind, "pass");
  });
});

describe("enforceGate never turns a correct setup red (#780)", () => {
  it("does not fail a rule `extends` turns on for files no probe reaches", () => {
    // A block whose `files` testbud cannot probe: the rule still RUNS on the
    // matching files, so a config read "whole" must not call it set nowhere.
    const dir = project(`
import { defineConfig } from "eslint/config";
export default defineConfig([
  { files: [(f) => f.endsWith(".special.js")], extends: [{ rules: { "no-var": "error" } }] },
]);
`);
    assert.notEqual(gateFor("eslint/no-var", dir).kind, "fail");
  });

  it("does not fail when the only config is in a subdirectory", () => {
    const dir = project("export default [];\n");
    rmSync(join(dir, "eslint.config.mjs"));
    mkdirSync(join(dir, "packages", "app"), { recursive: true });
    writeFileSync(
      join(dir, "packages", "app", "eslint.config.mjs"),
      'export default [{ rules: { "no-var": "error" } }];\n',
    );
    const r = checkLinterRule("eslint/no-var", dir);
    assert.equal(r.enabled, "no-config");
    assert.equal(enforceGate("eslint/no-var", r, dir).kind, "unchecked");
  });

  it("does not fail a rule set only in a nested config beside a root one", () => {
    // ESLint 10 looks a config up per file, so packages/app's config runs
    // there even though the root config never mentions the rule.
    const dir = project('export default [{ rules: { eqeqeq: "error" } }];\n');
    mkdirSync(join(dir, "packages", "app"), { recursive: true });
    writeFileSync(
      join(dir, "packages", "app", "eslint.config.mjs"),
      'export default [{ files: ["**/*.ts"], rules: { "no-var": "error" } }];\n',
    );
    assert.notEqual(gateFor("eslint/no-var", dir).kind, "fail");
  });
});
