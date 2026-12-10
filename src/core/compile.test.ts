/**
 * `compileInstructionFile` renders "**Enforced by:**" ONLY for a reference it verified
 * (#351). The words are the product's promise that a machine holds the rule, so
 * an `enforce()` testbud did not or could not check renders as
 * "**Claimed (unverified):**" instead, and the compile result says why.
 *
 * Reproduced before the fix (fresh build of e459ab6):
 *   - `enforce("eslint/kb/does-not-exist", …, { verify: false })` compiled to
 *     `**Enforced by:** \`eslint/kb/does-not-exist\`` with exit 0;
 *   - `enforce("eslint/no-restricted-imports", …)` against a config that never
 *     sets it read `enabled: "unknown"` and compiled to `**Enforced by:**` too.
 *
 * Siblings through the same `checkLinterRule` path: a custom `rulesDir` linter
 * (existence only, its config state is never read), the global and per-linter switches,
 * catalog-only mode, and the always-enabled kinds (`testbud/*`) that must keep
 * rendering "Enforced by".
 */
import { describe, it, afterAll } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  compileInstructionFile,
  readNpmProject,
  validateCommandRef,
} from "./compile.js";
import { enforce, instructionFile } from "./spec.js";
import { makeEslintProject, makeTmpDir, cleanupTmpDir } from "./test-utils.js";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) cleanupTmpDir(d);
});

const RULE = 'meta: { type: "problem" }, create() { return {}; }';
const CONFIG = `
const kb = { rules: { "real-rule": { ${RULE} } } };
export default [
  { files: ["**/*.js"], plugins: { kb }, rules: { "kb/real-rule": "error", "no-unused-vars": "error" } },
];
`;

function project(): string {
  const dir = makeEslintProject(CONFIG);
  dirs.push(dir);
  return dir;
}

const ENFORCED = (ref: string): string => `**Enforced by:** \`${ref}\``;
const CLAIMED = (ref: string): string => `**Claimed (unverified):** \`${ref}\``;

describe("compileInstructionFile: the issue's two reproduced cases (#351)", () => {
  it("issue case 1: an inline-plugin rule verifies with no verify:false", async () => {
    const res = await compileInstructionFile(
      instructionFile({
        rules: { real: enforce("eslint/kb/real-rule", "Real inline rule.") },
      }),
      { basePath: project() },
    );
    assert.deepEqual(res.errors, []);
    assert.ok(res.markdown.includes(ENFORCED("eslint/kb/real-rule")));
    assert.deepEqual(res.enforceVerdicts, [
      { ref: "eslint/kb/real-rule", verdict: { kind: "verified" } },
    ]);
  });

  it("issue case 1: verify:false compiles but renders as a claim, never Enforced by", async () => {
    const res = await compileInstructionFile(
      instructionFile({
        rules: {
          invented: enforce("eslint/kb/does-not-exist", "Invented.", {
            verify: false,
          }),
        },
      }),
      { basePath: project() },
    );
    assert.deepEqual(res.errors, []);
    assert.ok(res.markdown.includes(CLAIMED("eslint/kb/does-not-exist")));
    assert.ok(!res.markdown.includes("**Enforced by:**"));
    assert.deepEqual(res.enforceVerdicts, [
      {
        ref: "eslint/kb/does-not-exist",
        verdict: { kind: "unverified", reason: "verify-false" },
      },
    ]);
  });

  it("issue case 2: a core rule set in no block of a config read whole is a claim AND an error (#780)", async () => {
    const res = await compileInstructionFile(
      instructionFile({
        rules: {
          imports: enforce("eslint/no-restricted-imports", "Not configured."),
        },
      }),
      { basePath: project() },
    );
    // Guards: compile fails it exactly as lint does (one `enforceGate`), so a
    // spec that compiles never names a rule ESLint runs nowhere.
    assert.deepEqual(
      res.errors.map((e) => e.type),
      ["invalid-rule"],
    );
    assert.match(res.errors[0]?.message ?? "", /exists but is not enabled/);
    assert.ok(res.markdown.includes(CLAIMED("eslint/no-restricted-imports")));
    assert.ok(!res.markdown.includes("**Enforced by:**"));
    assert.deepEqual(res.enforceVerdicts[0]?.verdict, {
      kind: "unverified",
      reason: "not-configured",
    });
  });
});

describe("compileInstructionFile: siblings of the unverified reference (#351)", () => {
  it("no ESLint config found from the spec's directory is a claim, not an error (#780)", async () => {
    const dir = makeEslintProject("export default [];\n");
    dirs.push(dir);
    rmSync(join(dir, "eslint.config.mjs"));
    const res = await compileInstructionFile(
      instructionFile({
        rules: { unused: enforce("eslint/no-unused-vars", "Elsewhere.") },
      }),
      { basePath: dir },
    );
    // Guards: a config in a subdirectory or passed with -c may run the rule;
    // compile must not go red on what it could not see.
    assert.deepEqual(res.errors, []);
    assert.ok(res.markdown.includes(CLAIMED("eslint/no-unused-vars")));
    assert.deepEqual(res.enforceVerdicts[0]?.verdict, {
      kind: "unverified",
      reason: "no-config",
    });
  });

  it("a configured core rule still renders Enforced by", async () => {
    const res = await compileInstructionFile(
      instructionFile({
        rules: { unused: enforce("eslint/no-unused-vars", "Configured.") },
      }),
      { basePath: project() },
    );
    assert.ok(res.markdown.includes(ENFORCED("eslint/no-unused-vars")));
  });

  it("the global switch, the per-linter switch and catalog-only each render a claim", async () => {
    const spec = instructionFile({
      rules: { unused: enforce("eslint/no-unused-vars", "Configured.") },
    });
    const basePath = project();
    const cases = [
      [{ verifyLinters: false }, "verification-off"],
      [{ linterModes: { eslint: false as const } }, "linter-off"],
      [{ catalogOnly: true }, "config-not-read"],
    ] as const;
    for (const [opts, reason] of cases) {
      const res = await compileInstructionFile(spec, { basePath, ...opts });
      assert.ok(
        res.markdown.includes(CLAIMED("eslint/no-unused-vars")),
        `${reason}: ${res.markdown}`,
      );
      assert.deepEqual(res.enforceVerdicts[0]?.verdict, {
        kind: "unverified",
        reason,
      });
    }
  });

  it("sibling: a custom rulesDir linter (existence only) renders a claim", async () => {
    const dir = makeTmpDir("rulesdir");
    dirs.push(dir);
    // `@my/tool/no-foo`: linter `@my`, rule `tool/no-foo` — the scoped shape
    // is the one `enforce()`'s type accepts for a tool testbud does not ship.
    mkdirSync(join(dir, "rules", "tool"), { recursive: true });
    writeFileSync(join(dir, "rules", "tool", "no-foo.yml"), "id: no-foo\n");
    const res = await compileInstructionFile(
      instructionFile({
        rules: { foo: enforce("@my/tool/no-foo", "No foo.") },
      }),
      { basePath: dir, linters: { "@my": { rulesDir: "rules" } } },
    );
    assert.deepEqual(res.errors, []);
    assert.ok(res.markdown.includes(CLAIMED("@my/tool/no-foo")));
    assert.deepEqual(res.enforceVerdicts[0]?.verdict, {
      kind: "unverified",
      reason: "enabled-unknown",
    });
  });

  it("sibling: a testbud-internal rule keeps rendering Enforced by", async () => {
    const res = await compileInstructionFile(
      instructionFile({
        rules: { orphans: enforce("testbud/orphan-docs", "No orphans.") },
      }),
      { basePath: project() },
    );
    assert.ok(res.markdown.includes(ENFORCED("testbud/orphan-docs")));
  });
});

describe("readNpmProject + validateCommandRef (#742)", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) cleanupTmpDir(d);
  });
  const dir = (): string => {
    const d = makeTmpDir("npm-project");
    dirs.push(d);
    return d;
  };

  it("no package.json is absent and a script reference passes unchecked", () => {
    const d = dir();
    assert.equal(readNpmProject(d).scripts.kind, "absent");
    assert.equal(validateCommandRef("npm run build", d), null);
  });

  it("a package.json that does not parse is a malformed-manifest finding", () => {
    const d = dir();
    writeFileSync(join(d, "package.json"), '{"scripts": {"build": "tsc"},}');
    const err = validateCommandRef("npm run build", d);
    // Guards: a broken manifest is an error, never "every script passes" (#742).
    assert.equal(err?.type, "malformed-manifest");
  });

  it("a directory named package.json is malformed, not absent", () => {
    const d = dir();
    mkdirSync(join(d, "package.json"));
    // Guards: a read failure is not folded into "no package.json".
    assert.equal(readNpmProject(d).scripts.kind, "malformed");
  });

  it("a declared script passes and an undeclared one is stale", () => {
    const d = dir();
    writeFileSync(join(d, "package.json"), '{"scripts": {"build": "tsc"}}');
    assert.equal(validateCommandRef("npm run build", d), null);
    assert.equal(validateCommandRef("npm run nope", d)?.type, "stale-command");
  });

  it("npm start with server.js and no start script passes", () => {
    const d = dir();
    writeFileSync(join(d, "package.json"), '{"name": "x"}');
    assert.equal(validateCommandRef("npm start", d)?.type, "stale-command");
    writeFileSync(join(d, "server.js"), "");
    // Guards: npm runs `node server.js` for start; that is not a stale reference.
    assert.equal(validateCommandRef("npm start", d), null);
  });
});
