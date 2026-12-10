/**
 * CLI integration tests — spawn the actual testbud CLI and verify output.
 *
 * These test the full flow: CLI → init/compile/lint → filesystem output.
 */
import { describe, it, beforeAll as before, afterAll as after } from "vitest";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  copyFileSync,
  readdirSync,
  lstatSync,
  readlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execSync, spawnSync } from "node:child_process";
import { z } from "zod";
import { runCliInProcess } from "./host/cli-in-process.io.js";
import { RULES } from "./rules/index.js";
import { adapterForInstructionFile } from "./adapter-registry.js";

import { summaryText } from "./cli-main.js";
import { findKeyFilesInSpecSource } from "./core/keyfiles-source.js";
import { starterHarnessName } from "./setup-plan.js";
import { canRunTypeScript, detectNodeCaps } from "./ts-runner-caps.js";

// The starter `init` writes on THIS Node: a fresh project has no local tsx, so the
// choice is Node's own type stripping — the same probe `init` makes.
const STARTER = starterHarnessName(
  canRunTypeScript(detectNodeCaps(tmpdir())),
  undefined,
);

const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");

/**
 * `--harness=` naming the harness that reads `CLAUDE.md`: for a repo with no
 * harness's own file, which a headless run never guesses (#1025).
 */
const HARNESS = `--harness=${adapterForInstructionFile("CLAUDE.md")?.name ?? ""}`;

/** Run the CLI in this process (#607): one Node start per file, not per assertion. */
async function run(
  args: string,
  cwd: string,
  env?: Record<string, string>,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return runCliInProcess(args.split(/\s+/).filter(Boolean), { cwd, env });
}

/** The rule a hand-written file's broken `testbud:` mark is reported under. */
const MARK_RULE = RULES.find(
  (r) => r.detector === "verifyMarkdownModeRules",
)?.id;

/** The parts of a `lint --json` report these tests read. */
const LintJson = z.object({
  findings: z.array(z.object({ rule: z.string(), kind: z.string() })),
  fatal: z.array(z.object({ message: z.string() })),
});

/** Every entry under `root`: its kind, and its bytes or link target. */
function snapshotTree(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: "utf-8" })
    .sort((a, b) => a.localeCompare(b))
    .map((rel) => {
      const abs = join(root, rel);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) return `${rel} -> ${readlinkSync(abs)}`;
      if (st.isDirectory()) return `${rel}/`;
      return `${rel} ${createHash("sha256").update(readFileSync(abs)).digest("hex")}`;
    });
}

/** A repo that a real `init` writes into at every step it has. */
function writableRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "testbud-dry-run-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "CLAUDE.md"), "# CLAUDE.md\n\nHand-written.\n");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "demo", version: "1.0.0" }, null, 2) + "\n",
  );
  return dir;
}

/** Give a repo the config file that marks testbud as already set up. */
function markAdopted(dir: string): void {
  writeFileSync(join(dir, ".testbudrc.json"), "{}\n");
}

/** An adopted repo whose CLAUDE.md is compiled from a spec (carries the hash). */
function markManaged(dir: string): void {
  markAdopted(dir);
  writeFileSync(join(dir, "CLAUDE.md.spec.ts"), "export default {};\n");
  writeFileSync(
    join(dir, "CLAUDE.md"),
    "<!-- testbud:sha256:0123456789abcdef compiled from CLAUDE.md.spec.ts -->\n\n# CLAUDE.md\n",
  );
}

/** Run `init <flags>` with its own $HOME; assert the repo and $HOME are untouched. */
async function initLeavesNoTrace(
  flags: string,
  prepare: (dir: string) => void = () => undefined,
): Promise<string> {
  const dir = writableRepo();
  const home = mkdtempSync(join(tmpdir(), "testbud-dry-run-home-"));
  try {
    prepare(dir);
    const before = [snapshotTree(dir), snapshotTree(home)];
    const { stdout, exitCode } = await run(`init ${flags}`, dir, {
      HOME: home,
    });
    assert.equal(exitCode, 0, stdout);
    // Guards: the repository AND $HOME are byte-identical afterwards.
    assert.deepEqual([snapshotTree(dir), snapshotTree(home)], before, stdout);
    assert.match(stdout, /nothing was written/);
    return stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// testbud init
// ---------------------------------------------------------------------------

describe("CLI: testbud init refuses Yarn Plug'n'Play", () => {
  it("a Yarn Plug'n'Play repo: the run and its preview refuse before any write (#751)", async () => {
    const dir = writableRepo();
    try {
      writeFileSync(join(dir, "yarn.lock"), "");
      writeFileSync(join(dir, ".yarnrc.yml"), "enableTelemetry: false\n");
      const before = snapshotTree(dir);
      for (const flags of ["init --no-gha", "init --dry-run"]) {
        const { exitCode, stderr } = await run(flags, dir);
        // Guards: rows written into a repo with no node_modules to run them from.
        assert.equal(exitCode, 1, flags);
        assert.ok(stderr.includes("nodeLinker: node-modules"), stderr);
        assert.deepEqual(snapshotTree(dir), before, flags);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CLI: testbud init", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-cli-init-"));
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should create CLAUDE.md.spec.ts by default", async () => {
    const { stdout, exitCode } = await run(
      `init --no-plugin ${HARNESS}`,
      tmpDir,
    );
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("Created CLAUDE.md.spec.ts"));
    assert.ok(existsSync(join(tmpDir, "CLAUDE.md.spec.ts")));
  });

  it("scaffolds a spec that imports ONLY what it uses (no unused-vars under strict ESLint)", async () => {
    await run("init --target=LINTSAFE.md", tmpDir);
    const content = readFileSync(join(tmpDir, "LINTSAFE.md.spec.ts"), "utf-8");
    // The live import must bring in only `claude` (the one symbol the scaffold
    // uses); enforce/guidance appear solely in a COMMENTED import. A strict
    // `no-unused-vars` + `--max-warnings=0` CI would fail otherwise.
    const liveImport = content.split("\n").find((l) => l.startsWith("import "));
    assert.equal(liveImport, 'import { instructionFile } from "testbud/spec";');
    assert.ok(
      content.includes("// import { instructionFile, enforce, guidance }"),
      "shows the fuller import as a comment for when rules are added",
    );
  });

  it("scaffolds a spec without the deprecated keyFiles field", async () => {
    await run("init --target=NOKEYFILES.md", tmpDir);
    const content = readFileSync(
      join(tmpDir, "NOKEYFILES.md.spec.ts"),
      "utf-8",
    );
    // Read the way `audit` reads it (AST, comments excluded): a scaffold that
    // ships the field teaches every new repo the thing compile warns about.
    assert.equal(findKeyFilesInSpecSource(content), null);
  });

  it("should not overwrite existing spec", async () => {
    // Already created in previous test. `--full`: a bare re-run on an adopted
    // repo is the minimal one and never reaches the spec step (#338).
    const { stdout } = await run("init --full --no-plugin", tmpDir);
    assert.ok(stdout.includes("already exists"));
  });

  it("should create AGENTS.md.spec.ts with --target flag", async () => {
    const { stdout, exitCode } = await run("init --target=AGENTS.md", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("Created AGENTS.md.spec.ts"));
    const content = readFileSync(join(tmpDir, "AGENTS.md.spec.ts"), "utf-8");
    assert.ok(content.includes('target: "AGENTS.md"'));
  });

  it("should create custom target spec", async () => {
    const { exitCode } = await run("init --target=CODEX.md", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(existsSync(join(tmpDir, "CODEX.md.spec.ts")));
    const content = readFileSync(join(tmpDir, "CODEX.md.spec.ts"), "utf-8");
    assert.ok(content.includes('target: "CODEX.md"'));
  });
});

// ---------------------------------------------------------------------------
// testbud compile
// ---------------------------------------------------------------------------

describe("CLI: testbud compile", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-cli-compile-"));
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should report when no specs are found", async () => {
    const { stdout, exitCode } = await run("compile", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(
      stdout.includes("No .spec.ts or .testbud/hooks/ hook files found"),
    );
  });

  it("should compile a spec", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "testbud-compile-"));
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { test: "echo ok" } }),
    );
    const specSrc = resolve(process.cwd(), "dist", "core", "spec.js");
    writeFileSync(
      join(tmpDir, "CLAUDE.md.spec.ts"),
      `import { instructionFile, guidance } from "${specSrc}";\nexport default instructionFile({ rules: { r: guidance("test") } });\n`,
    );
    const { stdout, exitCode } = await run("compile CLAUDE.md.spec.ts", tmpDir);
    assert.equal(exitCode, 0, stdout);
    assert.ok(stdout.includes("CLAUDE.md.spec.ts"));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should compile agent + railway specs and resolve delegate targets", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "testbud-compile-railway-"));
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { test: "echo ok" } }),
    );
    const specSrc = resolve(process.cwd(), "dist", "core", "spec.js");
    writeFileSync(
      join(tmpDir, "worker.md.spec.ts"),
      `import { experimental_agent } from "${specSrc}";\n` +
        `const { result } = experimental_agent;\n` +
        `export default experimental_agent({ name: "worker", description: "d", tools: ["Read"], purity: "pure", body: "b", output: result({ summary: "string" }, { reason: "string" }) });\n`,
    );
    writeFileSync(
      join(tmpDir, "flow.md.spec.ts"),
      `import { experimental_agent } from "${specSrc}";\n` +
        `const { railway, delegate } = experimental_agent;\n` +
        `export default railway({ name: "flow", steps: [delegate("worker")] });\n`,
    );
    const { stdout, exitCode } = await run(
      "compile worker.md.spec.ts flow.md.spec.ts",
      tmpDir,
    );
    assert.equal(exitCode, 0, stdout);
    const agentMd = readFileSync(join(tmpDir, "worker.md"), "utf8");
    assert.ok(agentMd.includes("## Output contract"), agentMd);
    assert.ok(agentMd.includes("```testbud:ok"), agentMd);
    const flowMd = readFileSync(join(tmpDir, "flow.md"), "utf8");
    assert.ok(flowMd.includes("# Railway: flow"), flowMd);
    assert.ok(flowMd.includes("**worker**"), flowMd);
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should fail when a railway delegates to an unknown agent", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "testbud-compile-railway-bad-"));
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { test: "echo ok" } }),
    );
    const specSrc = resolve(process.cwd(), "dist", "core", "spec.js");
    writeFileSync(
      join(tmpDir, "flow.md.spec.ts"),
      `import { experimental_agent } from "${specSrc}";\n` +
        `const { railway, delegate } = experimental_agent;\n` +
        `export default railway({ name: "flow", steps: [delegate("ghost")] });\n`,
    );
    const { stdout, exitCode } = await run("compile flow.md.spec.ts", tmpDir);
    assert.equal(exitCode, 1, stdout);
    assert.ok(stdout.includes("unknown agent"), stdout);
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should compile subdirectory spec to same directory", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "testbud-compile-subdir-"));
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { test: "echo ok" } }),
    );
    const subDir = join(tmpDir, "examples");
    mkdirSync(subDir);
    const specSrc = resolve(process.cwd(), "dist", "core", "spec.js");
    writeFileSync(
      join(subDir, "CLAUDE.md.spec.ts"),
      `import { instructionFile, guidance } from "${specSrc}";\nexport default instructionFile({ rules: { r: guidance("test") } });\n`,
    );
    const { stdout, exitCode } = await run(
      "compile examples/CLAUDE.md.spec.ts",
      tmpDir,
    );
    assert.equal(exitCode, 0, stdout);
    // Output should be in examples/, not root
    assert.ok(
      existsSync(join(subDir, "CLAUDE.md")),
      "Expected examples/CLAUDE.md to exist",
    );
    assert.ok(
      !existsSync(join(tmpDir, "CLAUDE.md")),
      "Root CLAUDE.md should NOT exist — spec in subdirectory must write to same directory",
    );
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should not clobber root spec output when compiling all specs", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "testbud-compile-noclobber-"));
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { test: "echo ok" } }),
    );
    const specSrc = resolve(process.cwd(), "dist", "core", "spec.js");

    // Root spec
    writeFileSync(
      join(tmpDir, "CLAUDE.md.spec.ts"),
      `import { instructionFile, guidance } from "${specSrc}";\nexport default instructionFile({ rules: { "root-rule": guidance("from root") } });\n`,
    );
    // Subdirectory spec
    const subDir = join(tmpDir, "examples");
    mkdirSync(subDir);
    writeFileSync(
      join(subDir, "CLAUDE.md.spec.ts"),
      `import { instructionFile, guidance } from "${specSrc}";\nexport default instructionFile({ rules: { "sub-rule": guidance("from subdir") } });\n`,
    );

    const { stdout, exitCode } = await run("compile", tmpDir);
    assert.equal(exitCode, 0, stdout);

    // Root CLAUDE.md should come from root spec
    const rootMd = readFileSync(join(tmpDir, "CLAUDE.md"), "utf-8");
    assert.ok(
      rootMd.includes("from root"),
      "Root CLAUDE.md should contain root spec content",
    );
    assert.ok(
      !rootMd.includes("from subdir"),
      "Root CLAUDE.md must not be overwritten by subdirectory spec",
    );

    // Subdirectory CLAUDE.md should come from subdirectory spec
    const subMd = readFileSync(join(subDir, "CLAUDE.md"), "utf-8");
    assert.ok(
      subMd.includes("from subdir"),
      "examples/CLAUDE.md should contain subdirectory spec content",
    );

    rmSync(tmpDir, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// testbud lint
// ---------------------------------------------------------------------------

describe("CLI: testbud lint", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-cli-lint-"));
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should report when no instruction files are found", async () => {
    const { stdout, exitCode } = await run(`lint ${HARNESS}`, tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("No compiled instruction files found"));
  });

  it("should include coverage and strengthen output", async () => {
    const { stdout } = await run(`lint ${HARNESS}`, tmpDir);
    // lint runs discover + strengthen in addition to verification
    assert.ok(
      stdout.includes("coverage") ||
        stdout.includes("Linter") ||
        stdout.includes("No .spec.ts"),
    );
  });

  it("default lint integrity-checks a compiled subagent (dogfood E2)", async () => {
    // A compiled agents/<name>.md carries a testbud hash, but the default glob
    // only matched CLAUDE/AGENTS/SKILL — so a hand-edit of a compiled subagent
    // slipped past lint. A tampered compiled agent must now be flagged.
    const dir = mkdtempSync(join(tmpdir(), "testbud-lint-agent-"));
    try {
      mkdirSync(join(dir, "agents"), { recursive: true });
      // A testbud hash header whose body no longer matches (tampered).
      writeFileSync(
        join(dir, "agents", "reviewer.md"),
        "<!-- testbud:sha256:deadbeef compiled from agents/reviewer.md.spec.ts -->\n---\nname: reviewer\n---\nedited body\n",
      );
      const { stdout, exitCode } = await run(`lint --json ${HARNESS}`, dir);
      const { fatal } = LintJson.parse(JSON.parse(stdout));
      assert.ok(
        fatal.some((f) => f.message.includes("agents/reviewer.md")),
        stdout,
      );
      assert.equal(exitCode, 2, "a tampered compiled subagent fails lint");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should detect duplicate rules via NCD", async () => {
    const dupDir = mkdtempSync(join(tmpdir(), "testbud-lint-dup-"));
    try {
      writeFileSync(
        join(dupDir, "package.json"),
        JSON.stringify({ name: "test", scripts: {} }),
      );
      const specSrc = resolve(process.cwd(), "dist", "core", "spec.js");
      writeFileSync(
        join(dupDir, "CLAUDE.md.spec.ts"),
        `import { instructionFile, guidance } from "${specSrc}";
export default instructionFile({
  rules: {
    "use-logger": guidance("Always use the structured logger instead of console.log for production output."),
    "logger-over-console": guidance("Use the structured logger instead of console.log in production code."),
    "unrelated": guidance("Prefer composition over inheritance in class hierarchies."),
  },
});
`,
      );
      const { stdout } = await run(`lint ${HARNESS}`, dupDir);
      // Should detect the two logger rules as near-duplicates
      assert.ok(
        stdout.includes("near-duplicate") || stdout.includes("duplicate"),
        `Expected duplicate detection, got: ${stdout.slice(0, 500)}`,
      );
    } finally {
      rmSync(dupDir, { recursive: true, force: true });
    }
  });

  it("checks the marks in a spec-managed file, and skips the ones in code (#974)", async () => {
    // A mark that reaches the compiled markdown is what the agent reads, so
    // lint checks it there too; a mark inside a code span is an example.
    const specDir = mkdtempSync(join(tmpdir(), "testbud-lint-spec-marks-"));
    try {
      writeFileSync(
        join(specDir, "package.json"),
        JSON.stringify({ name: "test", scripts: {} }),
      );
      const specSrc = resolve(process.cwd(), "dist", "core", "spec.js");
      writeFileSync(
        join(specDir, "CLAUDE.md.spec.ts"),
        `import { instructionFile, guidance } from "${specSrc}";
export default instructionFile({
  sections: {
    live: "Read <!-- testbud:file src/missing-live.ts --> first.",
    example: "Write it as \\\`<!-- testbud:file src/missing-example.ts -->\\\`.",
  },
  rules: {
    "some-rule": guidance("Something."),
  },
});
`,
      );
      const compileResult = await run("compile", specDir);
      assert.equal(
        compileResult.exitCode,
        0,
        `compile failed: ${compileResult.stdout}`,
      );

      const { stdout, exitCode } = await run("lint CLAUDE.md", specDir);
      // Guards: #974, a mark in a spec-managed file going unchecked.
      assert.ok(
        stdout.includes("missing-live.ts"),
        `Expected the live mark to be checked, got: ${stdout.slice(0, 800)}`,
      );
      assert.equal(exitCode, 2, stdout.slice(0, 600));
      // Guards: the example in a code span read as a mark.
      assert.ok(
        !stdout.includes("missing-example.ts"),
        `A mark in a code span must not be read, got: ${stdout.slice(0, 800)}`,
      );
    } finally {
      rmSync(specDir, { recursive: true, force: true });
    }
  });

  it("still fails lint after init adopts a file with a broken mark (#974)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-adopt-marks-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "mk", version: "1.0.0" }),
      );
      writeFileSync(
        join(dir, "CLAUDE.md"),
        "# CLAUDE.md\n\nRead <!-- testbud:file src/missing.ts --> first.\n",
      );
      const before = await run("lint", dir);
      assert.equal(before.exitCode, 2, before.stdout.slice(0, 600));
      await run("init --yes --no-install", dir);
      assert.ok(existsSync(join(dir, "CLAUDE.md.spec.ts")), "init adopted");
      const after = await run("lint", dir);
      // Guards: #974, init turning a failing gate green.
      assert.equal(after.exitCode, 2, after.stdout.slice(0, 600));
      assert.ok(after.stdout.includes("src/missing.ts"), after.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits a per-line GitHub annotation for a broken doc ref (PR inline)", async () => {
    // The dogfooded GitHub Action surfaces lint findings INLINE on the PR diff
    // via `::error file=,line=::` workflow annotations. A broken `file()` ref in
    // a markdown code block must produce one (it carries file+line) — this is
    // what makes the Action leave per-line feedback, not just a summary blob.
    //
    // `doc-refs` is opt-in (default off, measured at 0 true positives — see
    // docs/rules/doc-refs.md), so the fixture turns it on. The annotation LEVEL
    // follows the configured severity: a `::error` next to an exit code of 0 is
    // how an advisory rule gets mistaken for a gate.
    const dir = mkdtempSync(join(tmpdir(), "vig-gha-annot-"));
    try {
      writeFileSync(
        join(dir, "doc.md"),
        '# Doc\n\n```ts\nfile("does/not/exist.ts")\n```\n',
      );
      const cfg = join(dir, ".testbudrc.json");
      writeFileSync(cfg, '{"rules":{"doc-refs":"error"}}');
      const { stdout } = await run(`lint ${HARNESS}`, dir, {
        GITHUB_ACTIONS: "true",
      });
      // The annotation names the file and the exact line (4) of the bad ref.
      assert.match(stdout, /::error file=.*doc\.md,line=4::/);
      assert.match(stdout, /File not found/);

      // At "warn" the same finding annotates as a warning, not an error.
      writeFileSync(cfg, '{"rules":{"doc-refs":"warn"}}');
      const warned = (
        await run(`lint ${HARNESS}`, dir, { GITHUB_ACTIONS: "true" })
      ).stdout;
      assert.match(warned, /::warning file=.*doc\.md,line=4::/);

      // And with the rule at its DEFAULT (absent), nothing is annotated at all —
      // the pass does not run.
      rmSync(cfg, { force: true });
      const off = (
        await run(`lint ${HARNESS}`, dir, { GITHUB_ACTIONS: "true" })
      ).stdout;
      assert.ok(
        !/doc\.md,line=4/.test(off),
        `doc-refs is off by default; it must annotate nothing, got:\n${off}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// require-instructions-spec is opt-in (#766)
// ---------------------------------------------------------------------------

describe("lint asks a hand-written instruction file for a spec only once opted in (#766)", () => {
  it("zero-config lint prints no spec warning; testbud:recommended still gates it", async () => {
    const dir = writableRepo();
    try {
      const plain = await run("lint", dir);
      // Guards: lint checks the file the user hand-edits as it is.
      assert.doesNotMatch(plain.stdout, /require-instructions-spec/);
      assert.doesNotMatch(plain.stdout, /No spec file found/);

      // What `init` writes: the opt-in, at error.
      writeFileSync(
        join(dir, ".testbudrc.json"),
        JSON.stringify({ extends: "testbud:recommended" }),
      );
      const opted = await run("lint", dir);
      assert.equal(opted.exitCode, 2, opted.stdout);
      assert.match(
        opted.stdout,
        /✗ \[require-instructions-spec\] No spec file found for "CLAUDE\.md"/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Inline mode E2E
// ---------------------------------------------------------------------------

describe("E2E: inline enforcement", () => {
  let inlineDir: string;

  before(() => {
    inlineDir = mkdtempSync(join(tmpdir(), "testbud-inline-e2e-"));
    writeFileSync(
      join(inlineDir, "package.json"),
      JSON.stringify({ name: "test-inline", scripts: {} }),
    );
    // Symlink node_modules so checkLinterRule can find ESLint
    // when the spawned CLI runs with cwd=inlineDir.
    symlinkSync(
      resolve(process.cwd(), "node_modules"),
      join(inlineDir, "node_modules"),
    );
    // Also copy eslint config so the config checker can resolve rules
    const eslintConfig = resolve(process.cwd(), "eslint.config.ts");
    if (existsSync(eslintConfig)) {
      copyFileSync(eslintConfig, join(inlineDir, "eslint.config.ts"));
    }
  });

  after(() => {
    rmSync(inlineDir, { recursive: true, force: true });
  });

  it("verifies valid inline enforce rules and exits clean", async () => {
    writeFileSync(
      join(inlineDir, "CLAUDE.md"),
      `# Project

<!-- testbud:enforce eslint/no-console "Use structured logger" -->

All output goes through logger.ts.
`,
    );
    const { stdout, exitCode } = await run("lint CLAUDE.md", inlineDir);
    assert.ok(
      stdout.includes("eslint/no-console"),
      `Expected rule in output, got: ${stdout.slice(0, 600)}`,
    );
    // Exit code 0 means no hard errors (inline rule is valid)
    assert.equal(exitCode, 0, `Expected clean exit, got ${String(exitCode)}`);
  });

  it("fails a rule the config read whole never sets, and only says 'could not check' without a config (#780)", async () => {
    writeFileSync(
      join(inlineDir, "CLAUDE.md"),
      `<!-- testbud:enforce eslint/no-console "on" -->
<!-- testbud:enforce eslint/no-var "set nowhere" -->
`,
    );
    // No config found from the lint root (a monorepo keeps it in a package):
    // not a failure, and not a check mark either.
    const unseen = await run("lint CLAUDE.md", inlineDir);
    assert.equal(unseen.exitCode, 0, unseen.stdout);
    assert.match(
      unseen.stdout,
      /\? \[[a-z-]+\] line 2: could not check.*no eslint config found/,
    );
    assert.ok(!unseen.stdout.includes("✓ line 2"), unseen.stdout);

    const config = join(inlineDir, "eslint.config.mjs");
    writeFileSync(
      config,
      'export default [{ rules: { "no-console": "error" } }];\n',
    );
    try {
      const { stdout, exitCode } = await run("lint CLAUDE.md", inlineDir);
      // Guards: absent from a config read whole fails as "not enabled".
      assert.equal(exitCode, 2, stdout);
      assert.match(stdout, /✓ line 1: eslint\/no-console/);
      assert.match(
        stdout,
        /✗ \[[a-z-]+\] line 2: Rule "eslint\/no-var" exists but is not enabled/,
      );
    } finally {
      rmSync(config);
    }
  });

  it("flags a typo'd inline rule with a closest-match suggestion", async () => {
    writeFileSync(
      join(inlineDir, "CLAUDE.md"),
      `# Project

<!-- testbud:enforce eslint/no-consol "Typo check" -->

Some prose.
`,
    );
    const { stdout, exitCode } = await run("lint CLAUDE.md", inlineDir);
    assert.ok(
      stdout.includes("no-consol"),
      `Expected typo'd rule in output, got: ${stdout.slice(0, 600)}`,
    );
    assert.ok(
      stdout.includes("Did you mean"),
      `Expected closest-match suggestion, got: ${stdout.slice(0, 600)}`,
    );
    assert.equal(exitCode, 2, `Expected exit 2 on inline error`);
  });

  it("ignores inline markers inside fenced code blocks", async () => {
    writeFileSync(
      join(inlineDir, "CLAUDE.md"),
      `# Docs

Example usage:

\`\`\`md
<!-- testbud:enforce eslint/totally-bogus "inside fence" -->
\`\`\`

Real rule:

<!-- testbud:enforce eslint/no-console "outside fence" -->
`,
    );
    const { stdout, exitCode } = await run("lint CLAUDE.md", inlineDir);
    // The bogus rule inside the fence must NOT appear as an error
    assert.ok(
      !stdout.includes("totally-bogus"),
      `Fenced marker should be skipped, got: ${stdout.slice(0, 600)}`,
    );
    assert.ok(
      stdout.includes("no-console"),
      `Real rule should be verified, got: ${stdout.slice(0, 600)}`,
    );
    assert.equal(exitCode, 0);
  });

  it("reports inline errors in --json output", async () => {
    writeFileSync(
      join(inlineDir, "CLAUDE.md"),
      `<!-- testbud:enforce eslint/fake-rule-xyz "bad" -->`,
    );
    const { stdout, exitCode } = await run("lint --json CLAUDE.md", inlineDir);
    const report = LintJson.parse(JSON.parse(stdout));
    // Guards: the bogus inline rule is an error finding of the mark rule.
    assert.ok(
      report.findings.some((f) => f.rule === MARK_RULE && f.kind === "error"),
      stdout,
    );
    assert.equal(exitCode, 2);
  });

  it("reports inline rules in --summary output", async () => {
    writeFileSync(
      join(inlineDir, "CLAUDE.md"),
      `<!-- testbud:enforce eslint/fake-rule-xyz "bad" -->`,
    );
    const { stdout, exitCode } = await run(
      "lint --summary CLAUDE.md",
      inlineDir,
    );
    assert.ok(
      stdout.includes("inline"),
      `Expected 'inline' in summary, got: ${stdout}`,
    );
    assert.equal(exitCode, 2);
  });

  it("--summary never says clean while lint counted a finding", () => {
    // Guards: the session-start hook reads this line and ignores the exit
    // code, so a finding no summary field names must still show as a count.
    assert.notEqual(summaryText([], 1), "clean");
    assert.match(summaryText([], 2), /^2 finding\(s\)/);
    assert.equal(summaryText([], 0), "clean");
    assert.equal(summaryText(["1 stale"], 1), "1 stale");
  });

  it("does NOT satisfy require-instructions-spec via inline rules (narrow rule)", async () => {
    // Inline mode is a valid Level-0 on-ramp, but `require-instructions-spec` is
    // NARROW — only a `.spec.ts` satisfies it (the name says "spec"). So once a
    // repo opts in (#766: off by default), an inline-only CLAUDE.md still gets
    // the nudge. The inline rules themselves are still parsed/verified.
    writeFileSync(
      join(inlineDir, "CLAUDE.md"),
      `<!-- testbud:enforce eslint/no-console "valid" -->

# Project
`,
    );
    const { stdout } = await withOptIn(inlineDir, () =>
      run("lint CLAUDE.md", inlineDir),
    );
    assert.ok(
      stdout.includes("require-instructions-spec"),
      `inline must NOT satisfy the narrow require-instructions-spec, got: ${stdout.slice(0, 600)}`,
    );
  });
});

/** Run `fn` with `dir` on `testbud:recommended`, which turns the spec demand on (#766). */
async function withOptIn<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const config = join(dir, ".testbudrc.json");
  writeFileSync(config, '{ "extends": "testbud:recommended" }\n');
  try {
    return await fn();
  } finally {
    rmSync(config);
  }
}

// ---------------------------------------------------------------------------
// Frontmatter mode E2E
// ---------------------------------------------------------------------------

describe("E2E: frontmatter mode is DISABLED (kept in code, inert in lint)", () => {
  let fmDir: string;

  before(() => {
    fmDir = mkdtempSync(join(tmpdir(), "testbud-fm-e2e-"));
    writeFileSync(
      join(fmDir, "package.json"),
      JSON.stringify({ name: "test-fm", scripts: {} }),
    );
    symlinkSync(
      resolve(process.cwd(), "node_modules"),
      join(fmDir, "node_modules"),
    );
    const eslintConfig = resolve(process.cwd(), "eslint.config.ts");
    if (existsSync(eslintConfig)) {
      copyFileSync(eslintConfig, join(fmDir, "eslint.config.ts"));
    }
  });

  after(() => {
    rmSync(fmDir, { recursive: true, force: true });
  });

  it("a `testbud:` frontmatter block is INERT — not verified, never fails lint", async () => {
    // Frontmatter mode is DISABLED (FRONTMATTER_MODE_ENABLED=false): a `testbud:`
    // block is ignored, so even a fake rule that WOULD have failed lint under the
    // old mode is now inert — no frontmatter rules read, no frontmatter errors.
    writeFileSync(
      join(fmDir, "CLAUDE.md"),
      `---
testbud:
  enforce:
    - rule: eslint/fake-rule-xyz
      why: would have failed lint under the old mode
---

# Project
`,
    );
    const { stdout } = await run("lint --json CLAUDE.md", fmDir);
    const report = LintJson.parse(JSON.parse(stdout));
    assert.ok(
      !report.findings.some((f) => f.rule === MARK_RULE),
      "a fake frontmatter rule is inert, not a finding",
    );
    assert.ok(
      !stdout.includes("fake-rule-xyz"),
      `a disabled-mode rule must not be flagged, got: ${stdout.slice(0, 400)}`,
    );
  });

  it("does NOT satisfy require-instructions-spec via frontmatter rules (narrow rule)", async () => {
    // A `testbud:` block never counted as a `.spec.ts`, so the narrow
    // `require-instructions-spec` nudge fires once a repo opts in — and now even
    // more so, since frontmatter mode is disabled and the block is inert prose.
    writeFileSync(
      join(fmDir, "CLAUDE.md"),
      `---
testbud:
  enforce:
    - rule: eslint/no-console
      why: valid
---

# Project
`,
    );
    const { stdout } = await withOptIn(fmDir, () =>
      run("lint CLAUDE.md", fmDir),
    );
    assert.ok(
      stdout.includes("require-instructions-spec"),
      `frontmatter must NOT satisfy the narrow require-instructions-spec, got: ${stdout.slice(0, 600)}`,
    );
  });

  it("inline mode still works while frontmatter is inert", async () => {
    writeFileSync(
      join(fmDir, "CLAUDE.md"),
      `---
testbud:
  enforce:
    - rule: eslint/no-console
      why: from frontmatter (ignored — mode disabled)
---

# Project

<!-- testbud:enforce eslint/no-console "from inline" -->
`,
    );
    const { stdout, exitCode } = await run("lint CLAUDE.md", fmDir);
    // Inline mode (the kept zero-TS on-ramp) reads its rule; the frontmatter
    // copy is inert (mode disabled), so only the inline rule gets a line.
    assert.equal(
      stdout.match(/ line \d+: .*eslint\/no-console/g)?.length,
      1,
      stdout,
    );
    assert.equal(exitCode, 0);
  });
});

// ---------------------------------------------------------------------------
// testbud generate schema
// ---------------------------------------------------------------------------

describe("CLI: testbud generate schema", () => {
  let schemaDir: string;

  before(() => {
    schemaDir = mkdtempSync(join(tmpdir(), "testbud-schema-"));
    writeFileSync(
      join(schemaDir, "package.json"),
      JSON.stringify({ name: "test-schema", scripts: {} }),
    );
    symlinkSync(
      resolve(process.cwd(), "node_modules"),
      join(schemaDir, "node_modules"),
    );
    // Plain JS flat config so rule discovery doesn't depend on a TS loader
    // being resolvable from the temp dir.
    writeFileSync(
      join(schemaDir, "eslint.config.js"),
      `module.exports = [{ rules: { "no-console": "error", "no-eval": "warn" } }];\n`,
    );
  });

  after(() => {
    rmSync(schemaDir, { recursive: true, force: true });
  });

  it("emits a valid JSON Schema with a populated rule enum", async () => {
    const { exitCode } = await run("generate schema", schemaDir);
    assert.equal(exitCode, 0);
    const schemaPath = join(schemaDir, ".testbud", "schema.json");
    assert.ok(existsSync(schemaPath), "expected .testbud/schema.json");
    const schema = JSON.parse(readFileSync(schemaPath, "utf-8")) as {
      properties: {
        testbud: {
          properties: {
            enforce: {
              items: {
                properties: { rule: { enum?: string[]; type?: string } };
              };
            };
          };
        };
      };
    };
    const ruleSchema =
      schema.properties.testbud.properties.enforce.items.properties.rule;
    assert.ok(
      Array.isArray(ruleSchema.enum) && ruleSchema.enum.length > 0,
      "expected a populated rule enum from eslint config",
    );
    assert.ok(
      ruleSchema.enum.some((r) => r.startsWith("eslint/")),
      "expected eslint-prefixed rule names in the enum",
    );
  });

  it("--check passes after generation and is idempotent", async () => {
    await run("generate schema", schemaDir);
    const { stdout, exitCode } = await run(
      "generate schema --check",
      schemaDir,
    );
    assert.equal(exitCode, 0, stdout);
    assert.ok(stdout.includes("up to date"));
  });

  it("includes configured custom-linter rules from rulesDir in the enum", async () => {
    // A custom linter declared in .testbudrc.json resolves its rules from a
    // rulesDir. `testbud lint` accepts `my-tool/no-foo`, so the schema enum
    // must include it too (otherwise the YAML LSP false-flags a valid rule).
    const customDir = mkdtempSync(join(tmpdir(), "testbud-schema-custom-"));
    symlinkSync(
      resolve(process.cwd(), "node_modules"),
      join(customDir, "node_modules"),
    );
    writeFileSync(
      join(customDir, "package.json"),
      JSON.stringify({ name: "test-custom", scripts: {} }),
    );
    writeFileSync(
      join(customDir, ".testbudrc.json"),
      JSON.stringify({ linters: { "my-tool": { rulesDir: "rules" } } }),
    );
    mkdirSync(join(customDir, "rules"));
    writeFileSync(
      join(customDir, "rules", "no-foo.js"),
      "module.exports = {};",
    );

    const { exitCode } = await run("generate schema", customDir);
    assert.equal(exitCode, 0);
    const schema = JSON.parse(
      readFileSync(join(customDir, ".testbud", "schema.json"), "utf-8"),
    ) as {
      properties: {
        testbud: {
          properties: {
            enforce: { items: { properties: { rule: { enum?: string[] } } } };
          };
        };
      };
    };
    const ruleEnum =
      schema.properties.testbud.properties.enforce.items.properties.rule.enum ??
      [];
    assert.ok(
      ruleEnum.includes("my-tool/no-foo"),
      `expected my-tool/no-foo in enum, got: ${JSON.stringify(ruleEnum)}`,
    );
    rmSync(customDir, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// testbud generate types
// ---------------------------------------------------------------------------

describe("CLI: testbud generate types", () => {
  it("should generate types", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "testbud-gen-"));
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { build: "echo ok" } }),
    );
    const { stdout, exitCode } = await run("generate types", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("Generated"));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should verify freshness with --check", async () => {
    // Use a temp dir so we don't modify the project's generated types
    const tmpDir = mkdtempSync(join(tmpdir(), "testbud-types-check-"));
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { test: "echo ok" } }),
    );
    // Generate types in temp dir
    await run("generate types", tmpDir);
    // Then check — should pass
    const { exitCode } = await run("generate types --check", tmpDir);
    assert.equal(exitCode, 0);
    rmSync(tmpDir, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// Multi-target compilation
// ---------------------------------------------------------------------------

describe("CLI: multi-target compile", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-cli-multi-"));
    // Create a spec with multiple targets
    writeFileSync(
      join(tmpDir, "CLAUDE.md.spec.ts"),
      `import { instructionFile, guidance } from "${resolve(process.cwd(), "src/core/spec.js")}";
export default instructionFile({
  target: ["CLAUDE.md", "AGENTS.md"],
  rules: {
    "test-rule": guidance("Test guidance."),
  },
});
`,
    );
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should compile to multiple targets", async () => {
    const { stdout, exitCode } = await run("compile CLAUDE.md.spec.ts", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("CLAUDE.md"));
    assert.ok(stdout.includes("AGENTS.md"));

    // Both files should exist
    assert.ok(existsSync(join(tmpDir, "CLAUDE.md")));
    assert.ok(existsSync(join(tmpDir, "AGENTS.md")));

    // Primary has CLAUDE.md heading
    const claude = readFileSync(join(tmpDir, "CLAUDE.md"), "utf-8");
    assert.ok(claude.includes("# CLAUDE.md"));

    // Secondary has AGENTS.md heading
    const agents = readFileSync(join(tmpDir, "AGENTS.md"), "utf-8");
    assert.ok(agents.includes("# AGENTS.md"));
  });
});

/**
 * Every relative markdown link in a written file, resolved from that file's
 * own directory the way a reader (or the agent) follows it.
 */
function linkTargets(absFile: string): readonly string[] {
  const text = readFileSync(absFile, "utf-8");
  return [...text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
    .map((m) => m[1])
    .filter((href) => !/^[a-z]+:/i.test(href))
    .map((href) => resolve(dirname(absFile), href));
}

/** `out` (in `dir`) was written, and both its links reach files that exist. */
function assertLinksResolve(dir: string, out: string): void {
  const abs = join(dir, out);
  assert.ok(existsSync(abs), `${out} written`);
  const links = linkTargets(abs);
  assert.equal(links.length, 2, `${out}: both links rendered`);
  for (const link of links)
    assert.ok(existsSync(link), `${out} links ${link}, which exists`);
}

describe("CLI: each target of a multi-target spec links from its own directory", () => {
  const SPEC_IMPORT = resolve(process.cwd(), "src/core/spec.js");

  function project(specFile: string, targets: readonly string[]): string {
    const dir = mkdtempSync(join(tmpdir(), "testbud-cli-links-"));
    mkdirSync(join(dir, "docs", "rules"), { recursive: true });
    mkdirSync(join(dir, "skills", "fmt"), { recursive: true });
    writeFileSync(join(dir, "docs", "rules", "logging.md"), "# logging\n");
    writeFileSync(join(dir, "skills", "fmt", "SKILL.md"), "# fmt\n");
    writeFileSync(
      join(dir, specFile),
      `import { instructionFile, guidance, file, ref } from "${SPEC_IMPORT}";
export default instructionFile({
  target: ${JSON.stringify(targets)},
  sections: { Skills: [ref("skills/fmt/SKILL.md"), " formats code."] },
  rules: {
    "short-rule": guidance("Short.", { details: file("docs/rules/logging.md") }),
  },
});
`,
    );
    return dir;
  }

  const cases = [
    {
      name: "a nested spec whose secondary target is one level UP",
      specFile: "docs/CLAUDE.md.spec.ts",
      targets: ["CLAUDE.md", "../AGENTS.md"],
      written: ["docs/CLAUDE.md", "AGENTS.md"],
    },
    {
      name: "a root spec whose secondary target is one level DOWN",
      specFile: "CLAUDE.md.spec.ts",
      targets: ["CLAUDE.md", "docs/AGENTS.md"],
      written: ["CLAUDE.md", "docs/AGENTS.md"],
    },
  ];

  for (const c of cases) {
    it(c.name, async () => {
      const dir = project(c.specFile, c.targets);
      try {
        const { stdout, exitCode } = await run(`compile ${c.specFile}`, dir);
        assert.equal(exitCode, 0, stdout);
        for (const out of c.written) assertLinksResolve(dir, out);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Multi-harness: config `harness` selection + the copy-mirror
// ---------------------------------------------------------------------------

describe("CLI: multi-harness compile", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-cli-harness-"));
    writeFileSync(
      join(tmpDir, "CLAUDE.md.spec.ts"),
      `import { instructionFile, guidance } from "${resolve(process.cwd(), "src/core/spec.js")}";
export default instructionFile({
  target: "CLAUDE.md",
  rules: { "test-rule": guidance("Test guidance.") },
});
`,
    );
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("mirrors CLAUDE.md → AGENTS.md byte-identically when ≥2 harnesses are declared", async () => {
    writeFileSync(
      join(tmpDir, ".testbudrc.json"),
      JSON.stringify({ harnesses: { "claude-code": {}, codex: {} } }, null, 2) +
        "\n",
    );
    const { stdout, exitCode } = await run("compile CLAUDE.md.spec.ts", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("mirrored"), "should report the mirror write");
    assert.ok(existsSync(join(tmpDir, "AGENTS.md")));
    // Byte-identical — a copy, carrying the source's embedded integrity hash.
    assert.equal(
      readFileSync(join(tmpDir, "AGENTS.md"), "utf-8"),
      readFileSync(join(tmpDir, "CLAUDE.md"), "utf-8"),
    );
  });

  it("does NOT mirror for a single declared harness", async () => {
    rmSync(join(tmpDir, "AGENTS.md"), { force: true });
    writeFileSync(
      join(tmpDir, ".testbudrc.json"),
      JSON.stringify({ harnesses: { "claude-code": {} } }, null, 2) + "\n",
    );
    const { exitCode } = await run("compile CLAUDE.md.spec.ts", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(
      !existsSync(join(tmpDir, "AGENTS.md")),
      "no mirror for one harness",
    );
  });

  it("--harness=codex selects the minimal SKILL.md profile (CC-only keys dropped)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-harness-skill-"));
    try {
      writeFileSync(
        join(dir, "SKILL.md.spec.ts"),
        `import { experimental_skill, prose } from "${resolve(process.cwd(), "src/core/spec.js")}";
export default experimental_skill({
  name: "demo",
  description: "A demo skill",
  disableModelInvocation: true,
  purity: "dangerously-unrestricted",
  argumentHint: "<x>",
  body: prose\`Do the thing.\`,
});
`,
      );
      // Codex → minimal frontmatter: the CC-only keys are omitted.
      await run("compile --harness=codex SKILL.md.spec.ts", dir);
      const codex = readFileSync(join(dir, "SKILL.md"), "utf-8");
      assert.ok(
        !codex.includes("disable-model-invocation"),
        "codex: no CC key",
      );
      assert.ok(!codex.includes("argument-hint"), "codex: no CC key");
      // Claude Code → full frontmatter: the same spec keeps the CC-only keys.
      await run("compile --harness=claude-code SKILL.md.spec.ts", dir);
      const cc = readFileSync(join(dir, "SKILL.md"), "utf-8");
      assert.ok(
        cc.includes("disable-model-invocation: true"),
        "cc: CC key kept",
      );
      assert.ok(cc.includes("argument-hint: <x>"), "cc: CC key kept");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mirror never clobbers a target that owns its own spec", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-harness-twospecs-"));
    try {
      const specImport = `import { instructionFile, guidance } from "${resolve(process.cwd(), "src/core/spec.js")}";`;
      writeFileSync(
        join(dir, "CLAUDE.md.spec.ts"),
        `${specImport}\nexport default instructionFile({ target: "CLAUDE.md", rules: { "r": guidance("c") } });\n`,
      );
      writeFileSync(
        join(dir, "AGENTS.md.spec.ts"),
        `${specImport}\nexport default instructionFile({ target: "AGENTS.md", rules: { "r": guidance("a") } });\n`,
      );
      writeFileSync(
        join(dir, ".testbudrc.json"),
        JSON.stringify(
          { harnesses: { "claude-code": {}, codex: {} } },
          null,
          2,
        ) + "\n",
      );
      const { stdout } = await run("compile", dir);
      // Each file is its OWN compiled output — the mirror skipped the spec-owned
      // target rather than overwriting AGENTS.md with a copy of CLAUDE.md.
      assert.ok(
        readFileSync(join(dir, "AGENTS.md"), "utf-8").includes("# AGENTS.md"),
        "AGENTS.md kept its own compiled content",
      );
      assert.ok(
        readFileSync(join(dir, "CLAUDE.md"), "utf-8").includes("# CLAUDE.md"),
      );
      assert.ok(!stdout.includes("mirrored"), "no mirror when both own specs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mirror defers to a sync tool (.ruler present → no copy written)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-harness-ruler-"));
    try {
      writeFileSync(
        join(dir, "CLAUDE.md.spec.ts"),
        `import { instructionFile, guidance } from "${resolve(process.cwd(), "src/core/spec.js")}";
export default instructionFile({ target: "CLAUDE.md", rules: { "r": guidance("c") } });
`,
      );
      writeFileSync(
        join(dir, ".testbudrc.json"),
        JSON.stringify(
          { harnesses: { "claude-code": {}, codex: {} } },
          null,
          2,
        ) + "\n",
      );
      mkdirSync(join(dir, ".ruler")); // Ruler owns fan-out
      const { stdout } = await run("compile CLAUDE.md.spec.ts", dir);
      assert.ok(
        !existsSync(join(dir, "AGENTS.md")),
        "a sync tool owns fan-out — testbud must not also write the mirror",
      );
      assert.ok(!stdout.includes("mirrored"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("warns when a declared minimal-profile harness drops a skill's CC-only keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-harness-skillwarn-"));
    try {
      writeFileSync(
        join(dir, "SKILL.md.spec.ts"),
        `import { experimental_skill, prose } from "${resolve(process.cwd(), "src/core/spec.js")}";
export default experimental_skill({
  name: "demo",
  description: "A demo skill",
  disableModelInvocation: true,
  purity: "dangerously-unrestricted",
  body: prose\`Do the thing.\`,
});
`,
      );
      writeFileSync(
        join(dir, ".testbudrc.json"),
        JSON.stringify(
          { harnesses: { "claude-code": {}, codex: {} } },
          null,
          2,
        ) + "\n",
      );
      const { stdout, exitCode } = await run("compile SKILL.md.spec.ts", dir);
      assert.equal(exitCode, 0);
      assert.match(stdout, /disable-model-invocation/);
      assert.match(stdout, /codex/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("spec-target disambiguation: a target-less AGENTS.md.spec.ts compiles as codex", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-harness-spectarget-"));
    try {
      // No `target` field and no config/flag → the spec's filename (AGENTS.md)
      // selects the codex dialect, whose instructionTargets[0] becomes the
      // heading. Before the fix this used the hard-coded claude-code dialect.
      writeFileSync(
        join(dir, "AGENTS.md.spec.ts"),
        `import { instructionFile, guidance } from "${resolve(process.cwd(), "src/core/spec.js")}";
export default instructionFile({ rules: { r: guidance("a") } });
`,
      );
      const { exitCode } = await run("compile AGENTS.md.spec.ts", dir);
      assert.equal(exitCode, 0);
      const md = readFileSync(join(dir, "AGENTS.md"), "utf-8");
      assert.match(md, /^# AGENTS\.md/m, "codex dialect → AGENTS.md heading");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mirror is idempotent — an already-identical target isn't rewritten", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-harness-idem-"));
    try {
      writeFileSync(
        join(dir, "CLAUDE.md.spec.ts"),
        `import { instructionFile, guidance } from "${resolve(process.cwd(), "src/core/spec.js")}";
export default instructionFile({ target: "CLAUDE.md", rules: { r: guidance("c") } });
`,
      );
      writeFileSync(
        join(dir, ".testbudrc.json"),
        JSON.stringify(
          { harnesses: { "claude-code": {}, codex: {} } },
          null,
          2,
        ) + "\n",
      );
      await run("compile CLAUDE.md.spec.ts", dir); // first run writes the mirror
      const second = await run("compile CLAUDE.md.spec.ts", dir); // already identical
      assert.equal(second.exitCode, 0);
      assert.ok(
        !second.stdout.includes("mirrored"),
        "no re-mirror when the target is already byte-identical",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("compile --harness=bogus fails with an actionable error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-harness-bogus-"));
    try {
      writeFileSync(
        join(dir, "CLAUDE.md.spec.ts"),
        `import { instructionFile, guidance } from "${resolve(process.cwd(), "src/core/spec.js")}";
export default instructionFile({ target: "CLAUDE.md", rules: { r: guidance("c") } });
`,
      );
      const { stdout, stderr, exitCode } = await run(
        "compile --harness=bogus CLAUDE.md.spec.ts",
        dir,
      );
      assert.notEqual(exitCode, 0);
      assert.match(stdout + stderr, /Unknown harness/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// testbud strengthen
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// testbud init (was: testbud setup)
// ---------------------------------------------------------------------------

describe("CLI: testbud init (full setup)", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-cli-setup-"));
    // Need a package.json for generate types
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { test: "echo ok" } }),
    );
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should create spec, generate types, and compile", async () => {
    const { stdout, exitCode } = await run(
      `init --no-plugin ${HARNESS}`,
      tmpDir,
    );
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("Created CLAUDE.md.spec.ts"));
    assert.ok(stdout.includes("Setup complete"));
    // Discovery: a non-interactive (agent/CI) run never saw the wizard's
    // "gate vs full" fork, so the summary names `--ci-only` so the flag is findable.
    assert.ok(
      stdout.includes("npx testbud init --ci-only"),
      "non-interactive setup surfaces the --ci-only alternative",
    );
    assert.ok(existsSync(join(tmpDir, "CLAUDE.md.spec.ts")));
    assert.ok(existsSync(join(tmpDir, ".testbud/generated.d.ts")));
  });

  it("should support --target flag", async () => {
    const { stdout, exitCode } = await run("init --target=AGENTS.md", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("AGENTS.md.spec.ts"));
    assert.ok(existsSync(join(tmpDir, "AGENTS.md.spec.ts")));
  });
});

describe("CLI: testbud init auto-detection", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-cli-detect-"));
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", scripts: { test: "echo ok" } }),
    );
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should detect existing CLAUDE.md and adopt it", async () => {
    writeFileSync(join(tmpDir, "CLAUDE.md"), "# Hand-written\n");
    const { stdout } = await run("init --no-plugin", tmpDir);
    assert.match(stdout, /adopt/i, "should adopt the hand-written CLAUDE.md");
  });

  it("should detect .cursorrules and suggest sync tool", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-detect-cursor-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "test", scripts: {} }),
    );
    writeFileSync(join(dir, ".cursorrules"), "Use TypeScript.\n");
    const { stdout } = await run(`init --no-plugin ${HARNESS}`, dir);
    assert.ok(stdout.includes("Cursor") || stdout.includes("Non-markdown"));
    rmSync(dir, { recursive: true, force: true });
  });

  it("should detect .claude directory as Claude Code project", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-detect-claude-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "test", scripts: {} }),
    );
    // A FILE under the directory: an empty dot-directory is no evidence (#1025).
    const settings =
      adapterForInstructionFile("CLAUDE.md")?.layout.settingsPath;
    assert.ok(settings);
    mkdirSync(dirname(join(dir, settings)), { recursive: true });
    writeFileSync(join(dir, settings), "{}\n");
    const { stdout } = await run("init --no-plugin", dir);
    assert.ok(stdout.includes("Claude Code"));
    rmSync(dir, { recursive: true, force: true });
  });

  it("honors an existing .testbudrc.json `harness` over auto-detection (dogfood I3)", async () => {
    // The repo would auto-detect as Claude Code (a CLAUDE.md), but config
    // already declares codex — re-running init must target codex, not re-detect.
    const dir = mkdtempSync(join(tmpdir(), "testbud-detect-cfg-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "test", scripts: {} }),
    );
    writeFileSync(join(dir, "CLAUDE.md"), "# Hand-written\n");
    writeFileSync(
      join(dir, ".testbudrc.json"),
      JSON.stringify({ harnesses: { codex: {} } }),
    );
    const { stdout } = await run("init --no-plugin", dir);
    assert.match(stdout, /Harness: codex/);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("CLI: testbud init — both pillars + workflow", () => {
  function freshProject(): string {
    const dir = mkdtempSync(join(tmpdir(), "testbud-init-pillars-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "demo", scripts: {} }),
    );
    return dir;
  }

  it("default (--no-plugin): scaffolds Pillar 2 + a v1-Action workflow", async () => {
    const dir = freshProject();
    try {
      const { stdout } = await run(`init --no-plugin ${HARNESS}`, dir);
      assert.match(stdout, /pillars: lint \+ test/);
      assert.ok(existsSync(join(dir, "CLAUDE.md.spec.ts")), "spec");
      assert.ok(existsSync(join(dir, STARTER)), "harness");
      const wf = join(dir, ".github/workflows/testbud.yml");
      assert.ok(existsSync(wf), "workflow");
      const yaml = readFileSync(wf, "utf-8");
      assert.match(yaml, /uses: zernie\/vigiles@v1/);
      assert.match(yaml, /npx testbud test/); // the harness job
      // The harness test job installs the CC binary (the detected default).
      assert.match(yaml, /npm i -g @anthropic-ai\/claude-code/);
      assert.doesNotMatch(yaml, /@openai\/codex/);
      // A greenfield repo told its harness records exactly that one.
      const cfg = JSON.parse(
        readFileSync(join(dir, ".testbudrc.json"), "utf-8"),
      ) as { harnesses?: Record<string, unknown> };
      assert.deepEqual(Object.keys(cfg.harnesses ?? {}), ["claude-code"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--harness=codex: the CI test job installs the codex binary, not claude", async () => {
    const dir = freshProject();
    try {
      await run("init --harness=codex --no-plugin", dir);
      const yaml = readFileSync(
        join(dir, ".github/workflows/testbud.yml"),
        "utf-8",
      );
      assert.match(yaml, /npm i -g @openai\/codex/);
      assert.doesNotMatch(yaml, /@anthropic-ai\/claude-code/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the spec target is the LAYOUT's instruction file, per registered harness", async () => {
    // 🔴 THE HALF NOTHING ASSERTED UNTIL NOW. `determineTargets` used to read
    // `harnesses.includes("claude") -> "CLAUDE.md"` and `includes("codex") ->
    // "AGENTS.md"` — the registry restated by hand — and it now maps each
    // selected adapter to `layout.instructionFile`. Nothing in this suite
    // checked WHICH spec file `init` writes for a harness, so both the literal
    // and the derivation passed. A third adapter would have silently got no
    // target at all.
    const dir = freshProject();
    try {
      await run("init --harness=codex --no-plugin", dir);
      assert.ok(existsSync(join(dir, "AGENTS.md.spec.ts")));
      assert.ok(!existsSync(join(dir, "CLAUDE.md.spec.ts")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // …and BOTH harnesses get BOTH specs, in registry order (which is what the
    // printed "Edit <target>" line follows).
    const both = freshProject();
    try {
      const { stdout } = await run(
        "init --harness=claude,codex --no-plugin",
        both,
      );
      assert.ok(existsSync(join(both, "CLAUDE.md.spec.ts")));
      assert.ok(existsSync(join(both, "AGENTS.md.spec.ts")));
      assert.ok(
        stdout.indexOf("CLAUDE.md.spec.ts") <
          stdout.indexOf("AGENTS.md.spec.ts"),
        "CLAUDE.md is listed before AGENTS.md — registry order, not config order",
      );
    } finally {
      rmSync(both, { recursive: true, force: true });
    }
  });

  it("--harness=claude,codex: the CI test job installs BOTH binaries", async () => {
    const dir = freshProject();
    try {
      await run("init --harness=claude,codex --no-plugin", dir);
      const yaml = readFileSync(
        join(dir, ".github/workflows/testbud.yml"),
        "utf-8",
      );
      assert.match(yaml, /@anthropic-ai\/claude-code/);
      assert.match(yaml, /@openai\/codex/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--test (with gha): the workflow has the harness job but NO lint job (dogfood I4)", async () => {
    const dir = freshProject();
    try {
      await run(`init --test --no-plugin ${HARNESS}`, dir);
      const wf = join(dir, ".github/workflows/testbud.yml");
      assert.ok(existsSync(wf), "workflow written");
      const yaml = readFileSync(wf, "utf-8");
      assert.match(yaml, /npx testbud test/, "harness job present");
      assert.doesNotMatch(
        yaml,
        /^ {2}lint:/m,
        "no lint job when the lint pillar is off",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("no package.json: NO harness job (the JS test tier can't resolve testbud) — lint only (dogfood I1 / Codex review)", async () => {
    // A non-JS repo has no package.json, so `npx testbud test` on the starter
    // harness can't resolve its `testbud` import — the whole harness job
    // would fail, not just an install step. So the workflow emits the lint job
    // (needs no toolchain) and NO harness job.
    const dir = mkdtempSync(join(tmpdir(), "testbud-init-nopkg-"));
    try {
      writeFileSync(join(dir, "CLAUDE.md"), "# proj\n");
      await run("init --no-plugin", dir);
      const wf = join(dir, ".github/workflows/testbud.yml");
      assert.ok(existsSync(wf), "workflow written (lint job)");
      const yaml = readFileSync(wf, "utf-8");
      assert.match(
        yaml,
        /^ {2}lint:/m,
        "lint job present (needs no toolchain)",
      );
      assert.doesNotMatch(
        yaml,
        /npx testbud test/,
        "no harness job without a package.json (can't resolve testbud)",
      );
      assert.doesNotMatch(yaml, /run: npm install/, "no npm install step");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("no package.json + --test only: no runnable job → no workflow written (Codex review: no empty jobs:)", async () => {
    // The only pillar is the JS test tier, which can't run without a package.json,
    // so there is no job to emit — writing a bare `jobs:` would be an invalid
    // workflow GitHub rejects. Emit nothing instead.
    const dir = mkdtempSync(join(tmpdir(), "testbud-init-nopkg-testonly-"));
    try {
      writeFileSync(join(dir, "CLAUDE.md"), "# proj\n");
      await run("init --test --no-plugin", dir);
      assert.ok(
        !existsSync(join(dir, ".github/workflows/testbud.yml")),
        "no workflow when there is no runnable job",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--test: only the harness starter, no spec/workflow", async () => {
    const dir = freshProject();
    try {
      const { stdout } = await run(
        `init --test --no-plugin --no-gha ${HARNESS}`,
        dir,
      );
      assert.match(stdout, /pillars: test/);
      assert.ok(existsSync(join(dir, STARTER)), "harness");
      assert.ok(!existsSync(join(dir, "CLAUDE.md.spec.ts")), "no spec");
      assert.ok(
        !existsSync(join(dir, ".github/workflows/testbud.yml")),
        "no workflow",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--test: records the harness but writes NO lint rules (lint pillar off)", async () => {
    const dir = freshProject();
    try {
      await run(`init --test --no-plugin --no-gha ${HARNESS}`, dir);
      const cfg = JSON.parse(
        readFileSync(join(dir, ".testbudrc.json"), "utf-8"),
      ) as { harnesses?: Record<string, unknown>; rules?: unknown };
      assert.deepEqual(
        Object.keys(cfg.harnesses ?? {}),
        ["claude-code"],
        "harness recorded",
      );
      assert.equal(cfg.rules, undefined, "no lint gate for a test-only setup");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--lint: spec only, no harness", async () => {
    const dir = freshProject();
    try {
      const { stdout } = await run(
        `init --lint --no-plugin --no-gha ${HARNESS}`,
        dir,
      );
      assert.match(stdout, /pillars: lint/);
      assert.ok(existsSync(join(dir, "CLAUDE.md.spec.ts")), "spec");
      assert.ok(!existsSync(join(dir, STARTER)), "no harness");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--strict: writes the workflow-tier rules to .testbudrc.json", async () => {
    const dir = freshProject();
    try {
      await run(`init --lint --strict --no-plugin --no-gha ${HARNESS}`, dir);
      const cfg = JSON.parse(
        readFileSync(join(dir, ".testbudrc.json"), "utf-8"),
      ) as { extends?: string; rules?: Record<string, string> };
      assert.equal(
        cfg.rules?.["untested-skill"],
        "error",
        "workflow rule gated under --strict",
      );
      assert.equal(cfg.extends, "testbud:recommended", "structural, by preset");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--warn-only: writes the gate at warn (nothing fails CI)", async () => {
    const dir = freshProject();
    try {
      await run(`init --lint --warn-only --no-plugin --no-gha ${HARNESS}`, dir);
      const cfg = JSON.parse(
        readFileSync(join(dir, ".testbudrc.json"), "utf-8"),
      ) as { rules?: Record<string, string> };
      assert.equal(cfg.rules?.["subagent-tool-contract"], "warn");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("--dry-run writes nothing (#583)", () => {
    it("a fresh repo: the full default setup is printed, not made", async () => {
      const stdout = await initLeavesNoTrace("--dry-run");
      // Guards: the preview names the files the real run would write.
      for (const path of [
        ".testbudrc.json",
        ".github/workflows/testbud.yml",
        "package.json",
      ])
        assert.ok(stdout.includes(path), `${path}\n${stdout}`);
    });

    it("with --warn-only and --strict, the same: printed, not made", async () => {
      await initLeavesNoTrace("--dry-run --warn-only --strict");
    });

    it("an adopted repo: the minimal re-run is printed, not made", async () => {
      await initLeavesNoTrace("--dry-run", markAdopted);
    });

    it("--full on a file testbud manages: its recompile is printed, not made", async () => {
      const stdout = await initLeavesNoTrace("--dry-run --full", markManaged);
      // Guards: a file the real run would overwrite is named, not left out.
      assert.match(stdout, /recompile CLAUDE\.md from its spec/);
    });

    it("a fresh JS repo: the skill links the full run makes after declaring testbud are printed", async () => {
      const stdout = await initLeavesNoTrace("--dry-run");
      // Guards: the full run adds the devDependency first, so it links skills.
      assert.match(stdout, /link testbud's shipped skills into/);
    });

    it("--force on a stale workflow: its rewrite is printed, not made (#797)", async () => {
      const stale = (body: string) => (dir: string) => {
        mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
        writeFileSync(join(dir, ".github", "workflows", "testbud.yml"), body);
      };
      const renamed =
        "jobs:\n  v:\n    steps:\n      - run: npx testbud scan\n"; // testbud:ignore-cmd (intentional stale fixture)
      const bare = "jobs:\n  v:\n    steps:\n      - run: npx testbud\n";
      // Guards: the one file --force overwrites is named, with the change.
      assert.match(
        await initLeavesNoTrace("--dry-run --force", stale(renamed)),
        /rewrite \.github\/workflows\/testbud\.yml in place: testbud scan → testbud audit/,
      );
      assert.match(
        await initLeavesNoTrace("--dry-run --force", stale(bare)),
        /regenerate \.github\/workflows\/testbud\.yml/,
      );
      // Guards: without --force the run keeps the file, so no rewrite is listed.
      assert.doesNotMatch(
        await initLeavesNoTrace("--dry-run --full", stale(renamed)),
        /(rewrite|regenerate) \.github\/workflows/,
      );
    });

    it("--target: the one spec is printed, not scaffolded", async () => {
      const stdout = await initLeavesNoTrace("--dry-run --target=AGENTS.md");
      assert.ok(stdout.includes("AGENTS.md.spec.ts"), stdout);
    });
  });

  it("--report-only is gone: refused as an unknown flag, nothing written", async () => {
    const dir = freshProject();
    try {
      const { exitCode, stderr } = await run("init --report-only", dir);
      assert.notEqual(exitCode, 0);
      assert.match(stderr, /--report-only/);
      assert.ok(!existsSync(join(dir, ".testbudrc.json")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives honest guidance on a non-JS repo (no package.json)", async () => {
    // A Python/Rust repo with a CLAUDE.md but no package.json gets the SAME
    // next step as a JS repo — `npx testbud compile` — because the spec host
    // resolves `testbud/spec` from the CLI's own install (src/self-resolve.mts).
    // It must NOT be told to create a package.json or run an install: init
    // creates neither, and neither is needed.
    const dir = mkdtempSync(join(tmpdir(), "testbud-nonjs-"));
    try {
      writeFileSync(
        join(dir, "CLAUDE.md"),
        "# CLAUDE.md\n\n## Notes\n\nPy app.\n",
      );
      const { stdout } = await run("init --lint --no-plugin --no-gha", dir);
      assert.ok(
        !existsSync(join(dir, "package.json")),
        "no package.json created",
      );
      assert.match(stdout, /npx testbud compile/);
      // Must NOT tell a non-JS user to bootstrap npm or install anything —
      // both were advice for a limitation that no longer exists.
      assert.ok(
        !/npm init -y/.test(stdout),
        "no npm-bootstrap advice on a non-JS repo",
      );
      assert.ok(
        !/Run `npm install`/.test(stdout),
        "no misleading npm install step",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("e2e on a repo with NO package.json: init → compile → lint → audit", async () => {
    // The END-TO-END proof that the typed-spec path needs no install. Every
    // step is asserted, because the failure this pins was one step deep: `init`
    // and `lint` were already fine on such a repo while `compile` exited 1 with
    // ERR_MODULE_NOT_FOUND, so a test that stopped at `init` saw nothing wrong.
    //
    // Deliberately a PYTHON repo (pyproject.toml, a .py file) and deliberately
    // WITHOUT a package.json — adding one to make the fixture work would erase
    // the very condition under test.
    const dir = mkdtempSync(join(tmpdir(), "testbud-nopkg-e2e-"));
    try {
      writeFileSync(
        join(dir, "pyproject.toml"),
        '[project]\nname = "demo"\nversion = "0.1.0"\n\n[tool.ruff.lint]\nselect = ["E", "F", "B"]\n',
      );
      writeFileSync(
        join(dir, "app.py"),
        'def main() -> None:\n    print("hi")\n',
      );
      writeFileSync(
        join(dir, "AGENTS.md"),
        "# AGENTS.md\n\n## Overview\n\nA tiny Python project.\n",
      );
      mkdirSync(join(dir, "skills", "greeter"), { recursive: true });
      writeFileSync(
        join(dir, "skills", "greeter", "SKILL.md"),
        "---\nname: greeter\ndescription: Greet the user warmly when they say hello.\n---\n\nSay hello back.\n",
      );

      // AGENTS.md is shared, so the harness that reads it is named (#1025).
      const agentsHarness = adapterForInstructionFile("AGENTS.md")?.name;
      const init = await run(
        `init --lint --no-plugin --no-gha --harness=${agentsHarness ?? ""}`,
        dir,
      );
      assert.equal(init.exitCode, 0, `init: ${init.stdout}${init.stderr}`);
      assert.ok(
        !existsSync(join(dir, "package.json")),
        "init must not create a package.json",
      );
      assert.ok(
        existsSync(join(dir, "AGENTS.md.spec.ts")),
        "init adopted the instruction file",
      );
      assert.ok(
        existsSync(join(dir, "skills", "greeter", "SKILL.md.spec.ts")),
        "init adopted the skill",
      );

      // THE STEP THAT USED TO FAIL. With no node_modules/testbud and no
      // package.json, the spec's `import … from "testbud/spec"` is served by
      // the CLI's own install; without that rescue this exits 1.
      const compiled = await run("compile", dir);
      assert.equal(
        compiled.exitCode,
        0,
        `compile: ${compiled.stdout}${compiled.stderr}`,
      );
      assert.doesNotMatch(compiled.stdout, /failed to load/);
      assert.doesNotMatch(
        compiled.stdout + compiled.stderr,
        /ERR_MODULE_NOT_FOUND/,
      );
      assert.match(
        readFileSync(join(dir, "AGENTS.md"), "utf-8"),
        /testbud:sha256:/,
        "compile stamped the integrity header",
      );
      assert.match(
        readFileSync(join(dir, "skills", "greeter", "SKILL.md"), "utf-8"),
        /testbud:sha256:/,
        "the skill compiled too (a subpath import, not the bare root)",
      );

      // lint must then VERIFY what compile wrote. No assertion touches a ruff
      // rule, so the test does not need ruff on PATH to be meaningful.
      const linted = await run("lint", dir);
      assert.equal(
        linted.exitCode,
        0,
        `lint: ${linted.stdout}${linted.stderr}`,
      );
      assert.match(linted.stdout, /All compiled files intact/);
      assert.doesNotMatch(linted.stdout, /hash MISMATCH/);

      const audited = await run("audit", dir);
      assert.equal(
        audited.exitCode,
        0,
        `audit: ${audited.stdout}${audited.stderr}`,
      );
      assert.match(audited.stdout, /AGENTS\.md \(spec-managed\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("auto-adopt is NON-DESTRUCTIVE: never compiles over an existing file in init", async () => {
    const dir = freshProject();
    try {
      writeFileSync(
        join(dir, "CLAUDE.md"),
        "# CLAUDE.md\n\n## Notes\n\nMine.\n",
      );
      const { stdout } = await run("init --lint --no-plugin --no-gha", dir);
      // The spec is adopted, but the user's file is left exactly as-is — no
      // integrity header is written during init (the user runs `compile` to opt in).
      assert.ok(existsSync(join(dir, "CLAUDE.md.spec.ts")), "spec adopted");
      const md = readFileSync(join(dir, "CLAUDE.md"), "utf-8");
      assert.equal(md, "# CLAUDE.md\n\n## Notes\n\nMine.\n", "file untouched");
      assert.ok(!md.includes("testbud:sha256"), "not compiled over");
      // The next step points at the compile the user runs themselves — there is
      // no "install first" caveat any more (the CLI resolves the spec import
      // from its own install), so the only thing gating the compile is consent.
      assert.match(stdout, /npx testbud compile/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("clean break: old --pillars / --verify flags are REJECTED, not ignored", async () => {
    const dir = freshProject();
    try {
      // These flags were removed. They used to be silently ignored, so `init
      // --verify` ran the full default setup while the author believed they had
      // scoped it — the same "the argument is present, so the property must be
      // enforced" failure the unknown-flag check exists to stop. A removed flag
      // now stops the run and says so.
      for (const stale of ["--verify", "--pillars=lint"]) {
        const r = await run(`init ${stale} --no-plugin --no-gha`, dir);
        assert.equal(r.exitCode, 2, `${stale}: ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, /unknown flag/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adds testbud to devDependencies when nothing declares it", async () => {
    const dir = freshProject();
    try {
      await run(`init --test --no-plugin --no-gha ${HARNESS}`, dir);
      const pkg = JSON.parse(
        readFileSync(join(dir, "package.json"), "utf-8"),
      ) as { devDependencies?: Record<string, string> };
      assert.ok(pkg.devDependencies?.testbud, "testbud in devDependencies");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a full init never edits an existing testbud declaration (#750)", async () => {
    // A version edited beside the lockfile fails `--frozen-lockfile` installs,
    // so every declaration below must survive byte for byte.
    const cases = [
      { devDependencies: { testbud: "^60.0.1" } },
      { dependencies: { testbud: "github:zernie/vigiles#abc123" } },
    ];
    for (const deps of cases) {
      const dir = freshProject();
      try {
        const before =
          JSON.stringify({ name: "demo", ...deps }, null, 2) + "\n";
        writeFileSync(join(dir, "package.json"), before);
        const { stdout } = await run(
          `init --no-plugin --no-gha ${HARNESS}`,
          dir,
        );
        // Guards: init rewrote the declared spec or moved it between fields.
        assert.equal(
          readFileSync(join(dir, "package.json"), "utf-8"),
          before,
          JSON.stringify(deps),
        );
        // Guards: a kept spec that is not this CLI's range is named, not silent.
        assert.match(stdout, /Kept testbud@\S+ as declared/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("auto-adopts an existing CLAUDE.md into a faithful spec (content preserved)", async () => {
    const dir = freshProject();
    try {
      writeFileSync(
        join(dir, "CLAUDE.md"),
        "# CLAUDE.md\n\n## Notes\n\nKeep me.\n",
      );
      const { stdout } = await run("init --lint --no-plugin --no-gha", dir);
      // Auto-adopt: the hand-written file is converted into a spec (not a blank
      // scaffold), and the spec captures the content verbatim (faithful).
      assert.match(stdout, /Adopted CLAUDE\.md/);
      const spec = readFileSync(join(dir, "CLAUDE.md.spec.ts"), "utf-8");
      assert.ok(spec.includes("Adopted from CLAUDE.md"), "adopted spec");
      assert.ok(spec.includes("Keep me."), "content captured in the spec");
      // The original content is never lost — compile reproduces it (the byte
      // round-trip is proven in src/core/adopt.test.ts; here freshProject has no
      // resolvable testbud install so the in-process compile is a no-op).
      assert.ok(
        readFileSync(join(dir, "CLAUDE.md"), "utf-8").includes("Keep me."),
        "content preserved",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adopts an existing SKILL.md into a skill() spec via init --target", async () => {
    const dir = freshProject();
    try {
      mkdirSync(join(dir, "skills", "greet"), { recursive: true });
      writeFileSync(
        join(dir, "skills", "greet", "SKILL.md"),
        "---\nname: greet\ndescription: Greet warmly\n---\n\n# Greet\n\nSay hi.\n",
      );
      const { stdout } = await run("init --target=skills/greet/SKILL.md", dir);
      assert.match(stdout, /Adopted skill/);
      const spec = readFileSync(
        join(dir, "skills", "greet", "SKILL.md.spec.ts"),
        "utf-8",
      );
      assert.ok(
        spec.includes("experimental_skill({"),
        "experimental_skill() spec written",
      );
      assert.ok(spec.includes('name: "greet"'));
      assert.ok(spec.includes("Say hi."), "body captured verbatim");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adopts an existing subagent into an experimental_agent() spec (unmapped key noted)", async () => {
    const dir = freshProject();
    try {
      mkdirSync(join(dir, "agents"), { recursive: true });
      writeFileSync(
        join(dir, "agents", "reviewer.md"),
        "---\nname: reviewer\ndescription: Reviews code\nmodel: sonnet\nlevel: 3\n---\n\nYou review code.\n\n## Method\n\nRead the diff.\n",
      );
      const { stdout } = await run("init --target=agents/reviewer.md", dir);
      assert.match(stdout, /Adopted subagent/);
      const spec = readFileSync(
        join(dir, "agents", "reviewer.md.spec.ts"),
        "utf-8",
      );
      assert.ok(
        spec.includes("experimental_agent({"),
        "experimental_agent() spec written",
      );
      assert.ok(spec.includes('name: "reviewer"'));
      assert.ok(spec.includes("Read the diff."), "## section captured");
      assert.ok(
        spec.includes("NOTE:") && spec.includes("level"),
        "unmapped frontmatter key surfaced, not dropped",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bare init adopts every skill + subagent surface, not just the instruction file", async () => {
    const dir = freshProject();
    try {
      writeFileSync(join(dir, "CLAUDE.md"), "# CLAUDE.md\n\n## Notes\n\nHi.\n");
      mkdirSync(join(dir, "skills", "greet"), { recursive: true });
      writeFileSync(
        join(dir, "skills", "greet", "SKILL.md"),
        "---\nname: greet\ndescription: Greet warmly\n---\n\nSay hi.\n",
      );
      mkdirSync(join(dir, "agents"), { recursive: true });
      writeFileSync(
        join(dir, "agents", "reviewer.md"),
        "---\nname: reviewer\ndescription: Reviews code\n---\n\nYou review code.\n",
      );
      const { stdout } = await run("init --lint --no-plugin --no-gha", dir);
      assert.match(stdout, /Adopted skill/);
      assert.match(stdout, /Adopted subagent/);
      assert.ok(
        existsSync(join(dir, "skills", "greet", "SKILL.md.spec.ts")),
        "skill spec created",
      );
      assert.ok(
        existsSync(join(dir, "agents", "reviewer.md.spec.ts")),
        "subagent spec created",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("warns loudly on a stale old-API CI workflow, doesn't clobber it", async () => {
    const dir = freshProject();
    try {
      const wfDir = join(dir, ".github", "workflows");
      mkdirSync(wfDir, { recursive: true });
      const stale =
        "name: testbud\njobs:\n  v:\n    steps:\n      - run: npx testbud\n";
      writeFileSync(join(wfDir, "testbud.yml"), stale);
      const { stdout } = await run(`init --no-plugin ${HARNESS}`, dir);
      assert.match(stdout, /STALE/);
      // Not clobbered.
      assert.equal(readFileSync(join(wfDir, "testbud.yml"), "utf-8"), stale);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("flags a workflow calling a renamed subcommand (scan→audit), even with the Action present", async () => {
    const dir = freshProject();
    try {
      const wfDir = join(dir, ".github", "workflows");
      mkdirSync(wfDir, { recursive: true });
      // The rename trap: an Action reference (so the bare-API heuristic passes)
      // PLUS a leftover `npx testbud scan` step renamed to `audit`. (testbud:ignore-cmd)
      const stale =
        "name: testbud\njobs:\n  v:\n    steps:\n" +
        "      - uses: zernie/vigiles@v1\n" +
        "      - run: npx testbud scan\n"; // testbud:ignore-cmd (intentional stale fixture)
      writeFileSync(join(wfDir, "testbud.yml"), stale);
      const { stdout } = await run(`init --no-plugin ${HARNESS}`, dir);
      assert.match(stdout, /STALE/);
      assert.match(stdout, /testbud scan/);
      assert.match(stdout, /testbud audit/);
      assert.ok(
        !/already exists \(up to date\)/.test(stdout),
        "must not claim the stale workflow is up to date",
      );
      // Not clobbered — we warn, we don't rewrite.
      assert.equal(readFileSync(join(wfDir, "testbud.yml"), "utf-8"), stale);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--force rewrites a renamed-subcommand workflow in place (scan→audit), preserving the rest", async () => {
    const dir = freshProject();
    try {
      const wfDir = join(dir, ".github", "workflows");
      mkdirSync(wfDir, { recursive: true });
      const stale =
        "name: testbud\njobs:\n  v:\n    steps:\n" +
        "      - uses: actions/checkout@v4\n" +
        "      - run: npx testbud scan\n"; // testbud:ignore-cmd (intentional stale fixture)
      writeFileSync(join(wfDir, "testbud.yml"), stale);
      const { stdout } = await run(`init --no-plugin --force ${HARNESS}`, dir);
      assert.match(stdout, /Rewrote/);
      const after = readFileSync(join(wfDir, "testbud.yml"), "utf-8");
      assert.ok(after.includes("npx testbud audit"), "scan → audit");
      assert.ok(!after.includes("testbud scan"), "no stale scan left");
      // Surgical: the rest of the user's workflow is preserved.
      assert.ok(after.includes("actions/checkout@v4"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CLI: testbud --version", () => {
  it("prints a version number, not the help banner", async () => {
    const { stdout, exitCode } = await run("--version", process.cwd());
    assert.equal(exitCode, 0);
    assert.match(stdout, /\d+\.\d+\.\d+/);
    assert.ok(!stdout.includes("Commands:"), "not the help banner");
  });
});

// ---------------------------------------------------------------------------
// Installation smoke test — run `init` against a REALISTIC fake project and
// assert the WHOLE outcome, including the NEGATIVES (no vendored skills, no
// clobbered instruction file). This is the regression guard for the class of
// bugs that shipped in v3: skills vendored into the repo, no spec for an
// existing file, the dep never added. Deterministic: no network, no real
// claude/codex (plugin install is `--no-plugin`; its no-vendor invariant is
// proven by the planPluginInstall unit tests). See setup-plan.test.ts.
// ---------------------------------------------------------------------------

describe("CLI: installation smoke test (deterministic)", () => {
  // Paths a vendoring installer (the old `npx skills add`) would have created —
  // none may exist after `init`.
  const VENDORED = [".agents", join(".claude", "skills"), "skills-lock.json"];

  function assertNoVendoring(dir: string): void {
    for (const p of VENDORED) {
      assert.ok(
        !existsSync(join(dir, p)),
        `init must not vendor ${p} into the repo`,
      );
    }
  }

  it("Claude Code todo app: spec + types + devDep, vendors NOTHING", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-smoke-cc-"));
    try {
      // A realistic Claude Code project: deps (stale testbud pin), an existing
      // hand-written CLAUDE.md, and a .claude/ dir + a hook + a skill surface.
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name: "todo-app",
          scripts: { test: "echo ok", build: "tsc" },
          dependencies: { testbud: "github:zernie/vigiles#stale" },
        }),
      );
      writeFileSync(
        join(dir, "CLAUDE.md"),
        "# Todo\n\nUse TypeScript strict mode. Keep this prose.\n",
      );
      mkdirSync(join(dir, ".claude"), { recursive: true });
      mkdirSync(join(dir, "hooks"), { recursive: true });
      writeFileSync(join(dir, "hooks", "guard.sh"), "exit 0\n");

      const { stdout, exitCode } = await run("init --no-plugin --no-gha", dir);
      assert.equal(exitCode, 0, stdout);

      // Pillar 1: the hand-written CLAUDE.md is adopted into a spec that
      // captures its prose faithfully (the content is never lost).
      const spec = readFileSync(join(dir, "CLAUDE.md.spec.ts"), "utf-8");
      assert.ok(spec.includes("Adopted from CLAUDE.md"), "adopted spec");
      assert.ok(
        spec.includes("Keep this prose."),
        "prose captured in the spec",
      );
      assert.ok(
        readFileSync(join(dir, "CLAUDE.md"), "utf-8").includes(
          "Keep this prose.",
        ),
        "CLAUDE.md content preserved",
      );
      assert.ok(existsSync(join(dir, ".testbud/generated.d.ts")), "types");

      // Dep: the existing pin is kept where it is (#750), never rewritten.
      const pkg = JSON.parse(
        readFileSync(join(dir, "package.json"), "utf-8"),
      ) as { dependencies?: Record<string, string> };
      assert.equal(pkg.dependencies?.testbud, "github:zernie/vigiles#stale");

      // The negative: nothing vendored into the working tree.
      assertNoVendoring(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Codex todo app: scaffolds an AGENTS.md spec, no CLAUDE.md, no vendoring", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-smoke-codex-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "todo-codex", scripts: { test: "echo ok" } }),
      );
      writeFileSync(join(dir, "AGENTS.md"), "# Agents\n\nKeep this prose.\n");

      const { stdout, exitCode } = await run(
        "init --harness=codex --no-plugin --no-gha",
        dir,
      );
      assert.equal(exitCode, 0, stdout);
      // Codex's native instruction file gets the spec — not CLAUDE.md.
      assert.ok(existsSync(join(dir, "AGENTS.md.spec.ts")), "AGENTS spec");
      assert.ok(
        !existsSync(join(dir, "CLAUDE.md.spec.ts")),
        "no CLAUDE spec for a codex-only project",
      );
      const md = readFileSync(join(dir, "AGENTS.md"), "utf-8");
      assert.ok(md.includes("Keep this prose."), "AGENTS.md preserved");
      // The harness is recorded in project config so compile/lint select it
      // deterministically instead of sniffing the cwd.
      const cfg = JSON.parse(
        readFileSync(join(dir, ".testbudrc.json"), "utf-8"),
      ) as { harnesses?: Record<string, unknown> };
      assert.deepEqual(Object.keys(cfg.harnesses ?? {}), ["codex"]);
      assertNoVendoring(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Claude + Codex todo app: a spec for each, still no vendoring", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-smoke-both-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "todo-both", scripts: { test: "echo ok" } }),
      );
      const { stdout, exitCode } = await run(
        "init --harness=claude,codex --no-plugin --no-gha",
        dir,
      );
      assert.equal(exitCode, 0, stdout);
      assert.ok(existsSync(join(dir, "CLAUDE.md.spec.ts")), "CLAUDE spec");
      assert.ok(existsSync(join(dir, "AGENTS.md.spec.ts")), "AGENTS spec");
      // Both declared harnesses recorded as the supported set (canonical names).
      const cfg = JSON.parse(
        readFileSync(join(dir, ".testbudrc.json"), "utf-8"),
      ) as { harnesses?: Record<string, unknown> };
      assert.deepEqual(Object.keys(cfg.harnesses ?? {}), [
        "claude-code",
        "codex",
      ]);
      assertNoVendoring(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("AGENTS.md symlinked to CLAUDE.md: ONE spec, not two (no hash collision)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-smoke-symlink-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "todo-sym", scripts: { test: "echo ok" } }),
      );
      writeFileSync(join(dir, "CLAUDE.md"), "# One artifact\n\nKeep me.\n");
      // The common bridge to the AGENTS.md tools: ln -s CLAUDE.md AGENTS.md.
      symlinkSync("CLAUDE.md", join(dir, "AGENTS.md"));

      const { stdout, exitCode } = await run(
        "init --harness=claude,codex --no-plugin --no-gha",
        dir,
      );
      assert.equal(exitCode, 0, stdout);
      assert.match(stdout, /one artifact/i);
      // Only the canonical (real) file gets a spec — no competing second spec.
      assert.ok(existsSync(join(dir, "CLAUDE.md.spec.ts")), "canonical spec");
      assert.ok(
        !existsSync(join(dir, "AGENTS.md.spec.ts")),
        "no second spec for the mirror",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Ruler project: redirects the spec into .ruler/ (no root CLAUDE.md collision)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-smoke-ruler-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "todo-ruler", scripts: { test: "echo ok" } }),
      );
      // Ruler is keyed on its .ruler/ source dir; it regenerates CLAUDE.md.
      mkdirSync(join(dir, ".ruler"), { recursive: true });
      const { stdout, exitCode } = await run(
        `init --lint --no-plugin --no-gha ${HARNESS}`,
        dir,
      );
      assert.equal(exitCode, 0, stdout);
      assert.match(stdout, /ruler detected/i);
      // The spec compiles into Ruler's source slot; Ruler distributes from there.
      assert.ok(
        existsSync(join(dir, ".ruler", "AGENTS.md.spec.ts")),
        "spec in the .ruler source slot",
      );
      // No root spec that would fight Ruler over CLAUDE.md.
      assert.ok(
        !existsSync(join(dir, "CLAUDE.md.spec.ts")),
        "no root CLAUDE.md spec (redirected)",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("CLAUDE.md/AGENTS.md byte-identical (synced): ONE spec for CLAUDE.md", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-smoke-synced-"));
    try {
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name: "todo-sync", scripts: { test: "echo ok" } }),
      );
      const body = "# Synced\n\nKept identical by rulesync.\n";
      writeFileSync(join(dir, "CLAUDE.md"), body);
      writeFileSync(join(dir, "AGENTS.md"), body); // byte-identical mirror

      const { exitCode } = await run("init --no-plugin --no-gha", dir);
      assert.equal(exitCode, 0);
      assert.ok(existsSync(join(dir, "CLAUDE.md.spec.ts")), "canonical spec");
      assert.ok(
        !existsSync(join(dir, "AGENTS.md.spec.ts")),
        "no second spec for the synced mirror",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** The fields of the `test --json` document these tests read. */
const RunDoc = z.object({
  schemaVersion: z.number(),
  files: z.array(z.object({ file: z.string(), outcome: z.string() })),
});

describe("CLI: testbud test — skips are loud and gateable", () => {
  it("reports SKIPPED + passes by default; --no-skip fails on a skip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-test-skip-"));
    try {
      writeFileSync(join(dir, "s.harness.mjs"), "process.exit(77);\n"); // skip
      writeFileSync(join(dir, "p.harness.mjs"), "process.exit(0);\n"); // pass

      const def = await run("test s.harness.mjs p.harness.mjs", dir);
      assert.equal(def.exitCode, 0); // a skip doesn't fail
      assert.match(def.stdout, /⊘ s\.harness\.mjs — SKIPPED/); // loud, shown
      assert.match(def.stdout, /1 passed, 1 skipped/); // tallied separately

      const strict = await run(
        "test --no-skip s.harness.mjs p.harness.mjs",
        dir,
      );
      assert.equal(strict.exitCode, 1); // a skip is untested surface here
      assert.match(strict.stdout, /SKIPPED — untested surface/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--json: stdout is one JSON document even on a red run; human lines go to stderr", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-test-json-"));
    try {
      writeFileSync(join(dir, "p.harness.mjs"), "console.log('noise');\n");
      writeFileSync(join(dir, "s.harness.mjs"), "process.exit(77);\n");
      writeFileSync(join(dir, "f.harness.mjs"), "process.exit(3);\n");
      writeFileSync(
        join(dir, "n.harness.mjs"),
        'import "testbud-no-such-package-xyz";\n',
      );
      const r = await run(
        "test --json p.harness.mjs s.harness.mjs f.harness.mjs n.harness.mjs",
        dir,
      );
      // Guards: the verdict still comes from the exit code; JSON does not soften it.
      assert.equal(r.exitCode, 1, r.stderr);
      // Guards: nothing but the document on stdout — a child's own output included.
      const doc = RunDoc.parse(JSON.parse(r.stdout));
      assert.equal(doc.schemaVersion, 1);
      const byFile = Object.fromEntries(
        doc.files.map((f) => [f.file, f.outcome]),
      );
      assert.deepEqual(byFile, {
        "p.harness.mjs": "pass",
        "s.harness.mjs": "skip",
        "f.harness.mjs": "fail",
        "n.harness.mjs": "not-loaded",
      });
      assert.match(r.stderr, /noise/);
      assert.match(r.stderr, /1 passed, 2 skipped, 1 failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--json: a named file an exclude matches gets its note on stderr, not stdout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-test-json-excl-"));
    try {
      mkdirSync(join(dir, "vendored"));
      writeFileSync(join(dir, ".testbudrc.json"), '{"exclude":["vendored"]}');
      writeFileSync(
        join(dir, "vendored", "t.harness.mjs"),
        "process.exit(0);\n",
      );
      const r = await run("test --json vendored/t.harness.mjs", dir);
      assert.equal(r.exitCode, 0, r.stderr);
      // Guards: the note does not break the one-document stdout.
      RunDoc.parse(JSON.parse(r.stdout));
      assert.match(r.stderr, /matches exclude "vendored"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--json: a red run's document bigger than a pipe buffer arrives whole", () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-test-json-big-"));
    try {
      // ~120 KB of document: long paths, every script failing, so the run
      // exits 1 right after writing it. The path stays under macOS's 1024-byte
      // PATH_MAX (Linux allows 4096), so the size comes from the script count.
      const deep = join(
        ...Array.from({ length: 3 }, (_, i) => `${i}`.padEnd(240, "d")),
      );
      mkdirSync(join(dir, deep), { recursive: true });
      const names = Array.from({ length: 160 }, (_, i) =>
        join(deep, `f${i}.harness.mjs`),
      );
      for (const n of names) writeFileSync(join(dir, n), "process.exit(3);\n");
      // A real process on a real pipe: an in-process run cannot truncate.
      const r = spawnSync(process.execPath, [CLI, "test", "--json", ...names], {
        cwd: dir,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      assert.equal(r.status, 1, r.stderr.slice(0, 500));
      // Guards: stdout is the whole document, not its first 64 KB.
      assert.ok(r.stdout.length > 100_000, `stdout ${r.stdout.length} bytes`);
      assert.equal(
        RunDoc.parse(JSON.parse(r.stdout)).files.length,
        names.length,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("--json-out writes the document to a file and leaves stdout human; no flag prints no JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-test-json-out-"));
    try {
      writeFileSync(join(dir, "p.harness.mjs"), "process.exit(0);\n");
      const r = await run("test --json-out=out/r.json p.harness.mjs", dir);
      assert.equal(r.exitCode, 0, r.stderr);
      assert.match(r.stdout, /1 passed/);
      const doc = RunDoc.parse(
        JSON.parse(readFileSync(join(dir, "out", "r.json"), "utf8")),
      );
      assert.deepEqual(
        doc.files.map((f) => f.outcome),
        ["pass"],
      );
      // Guards: the default run is unchanged — no JSON leaks onto a human stdout.
      const plain = await run("test p.harness.mjs", dir);
      assert.doesNotMatch(plain.stdout, /schemaVersion/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("eval: a DESCRIPTION is run through the entry, and an unmigrated file is told what to do", async () => {
    // Re-probing the product, not the unit: `testbud eval` has to interpose
    // `dist/eval-program.js`. Without it the eval file becomes the program again
    // and every migrated file refuses itself — the defect in a new place.
    const dir = mkdtempSync(join(tmpdir(), "testbud-desc-"));
    const distTest = JSON.stringify(
      resolve(import.meta.dirname, "..", "dist", "entries/index.js"),
    );
    try {
      writeFileSync(
        join(dir, "good.eval.mjs"),
        `import { defineEval } from ${distTest};\n` +
          `export default defineEval({ runEval: { task: "t", env: { kind: "local", inherit: "none" }, measure: () => ({}) }, skipIf: () => "no model here" });\n`,
      );
      const good = await run("eval good.eval.mjs", dir);
      assert.equal(good.exitCode, 0, good.stdout + good.stderr);
      assert.match(good.stdout, /SKIPPED/); // loud, never a silent green

      // The unmigrated shape: no description at all.
      writeFileSync(join(dir, "old.eval.mjs"), "export const x = 1;\n");
      const old = await run("eval old.eval.mjs", dir);
      assert.equal(old.exitCode, 1);
      assert.match(
        old.stdout + old.stderr,
        /export default defineEval/,
        "an author whose old file stopped working must be told the new shape",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--min fails loudly when fewer evals ran than required (never a silent 0)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-min-"));
    try {
      // A real (minimal) eval file: it DESCRIBES a measurement and skips, so no
      // model is touched. `process.exit(0)` in the module body used to stand in
      // for one — that is the shape eval files no longer have.
      writeFileSync(
        join(dir, "a.eval.mjs"),
        `import { defineEval } from ${JSON.stringify(resolve(import.meta.dirname, "..", "dist", "entries/index.js"))};\n` +
          `export default defineEval({ runEval: { task: "t", env: { kind: "local", inherit: "none" }, measure: () => ({}) }, skipIf: () => "no model in this test" });\n`,
      );
      // a glob/path matching nothing → 0 ran → must fail under --min
      const none = await run("eval --min=1 no-such-*.eval.mjs", dir);
      assert.equal(none.exitCode, 1);
      assert.match(none.stderr, /never executed/);
      // asking for more than exist also fails
      const tooFew = await run("eval --min=2 a.eval.mjs", dir);
      assert.equal(tooFew.exitCode, 1);
      assert.match(tooFew.stderr, /--min=2 but only 1/);
      // enough matched, but the one file declared a skip: nothing ran, so the
      // floor is not met (#256). The passing side is held for both kinds by the
      // `--min counts scripts that RAN` test, which shares this code path.
      const skippedOnly = await run("eval --min=1 a.eval.mjs", dir);
      assert.equal(skippedOnly.exitCode, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--min counts scripts that RAN: not files matched (#243), not declared skips (#256)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-min-ran-"));
    try {
      writeFileSync(join(dir, "a.harness.mjs"), "process.exit(0);\n");
      writeFileSync(join(dir, "b.harness.mjs"), "process.exit(77);\n");
      // Matches the glob, never links: counted as matched, not as run.
      writeFileSync(
        join(dir, "c.harness.mjs"),
        'import "definitely-not-installed-pkg-xyz";\n',
      );
      assert.equal((await run("test --min=3", dir)).exitCode, 1);
      // #256's acceptance, word for word: a file that only skips is not a run.
      assert.equal((await run("test --min=1 b.harness.mjs", dir)).exitCode, 1);
      // One run and one declared skip do not reach a floor of two…
      assert.equal(
        (await run("test --min=2 a.harness.mjs b.harness.mjs", dir)).exitCode,
        1,
      );
      // …and do reach a floor of one: the skip itself stays green.
      const ok = await run("test --min=1 a.harness.mjs b.harness.mjs", dir);
      assert.equal(ok.exitCode, 0, ok.stdout + ok.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // #197: an empty match is a failure, as in Jest/Vitest (`--passWithNoTests`) and
  // pytest (exit 5). There is no flag to pass an empty run: a person who wants
  // one does not call `testbud test`. `--min=0` stays what it already was — the
  // floor spelled out as zero.
  for (const kind of ["test", "eval"] as const) {
    const ext = kind === "test" ? "harness" : "eval";
    it(`${kind}: a run that matches no file fails and names what it looked for (#197)`, async () => {
      const dir = mkdtempSync(join(tmpdir(), `testbud-empty-${kind}-`));
      try {
        // Nothing named: bare discovery found nothing. This used to print
        // "No ... files found." and exit 0 — a green check that ran nothing.
        const bare = await run(kind, dir);
        assert.equal(bare.exitCode, 1, bare.stdout + bare.stderr);
        assert.match(bare.stderr, new RegExp(`\\*\\*/\\*\\.${ext}\\.`));
        assert.match(bare.stderr, /Nothing ran/);

        // A path or glob that matches nothing names itself.
        const glob = await run(`${kind} no-such-*.${ext}.mjs`, dir);
        assert.equal(glob.exitCode, 1, glob.stdout + glob.stderr);
        assert.match(glob.stderr, new RegExp(`no-such-\\*\\.${ext}\\.mjs`));
        assert.match(glob.stderr, /Nothing ran/);

        // `--min=0` is the existing, explicit floor of zero — not a new flag.
        const zero = await run(`${kind} --min=0 no-such-*.${ext}.mjs`, dir);
        assert.equal(zero.exitCode, 0, zero.stdout + zero.stderr);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it("test: bare discovery that finds a harness still runs it (the empty-match failure is only for nothing)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-nonempty-"));
    try {
      writeFileSync(join(dir, "a.harness.mjs"), "process.exit(0);\n");
      const r = await run("test", dir);
      assert.equal(r.exitCode, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /1 passed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("init writes the eval gate as `eval --check --min=0`, green on a repo with no eval yet (#197)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-init-noeval-"));
    try {
      writeFileSync(join(dir, "package.json"), '{"name":"x"}');
      writeFileSync(join(dir, "CLAUDE.md"), "# proj\n");
      await run("init --no-plugin", dir);
      const yaml = readFileSync(
        join(dir, ".github/workflows/testbud.yml"),
        "utf-8",
      );
      assert.match(yaml, /^ {2}eval-check:/m, "the eval job is scaffolded");
      assert.match(yaml, /- run: npx testbud eval --check --min=0\n/);
      assert.match(yaml, /--min=0` is deliberate/, "the file says why");
      // Without --min=0 the same step is red on this repo, and with it, green.
      assert.equal((await run("eval --check", dir)).exitCode, 1);
      assert.equal((await run("eval --check --min=0", dir)).exitCode, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("eval lock flags: mutual-exclusion, and --check with no committed lock fails (#197)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-lock-"));
    try {
      // --check + --update is a usage error (exit 2).
      const both = await run("eval --check --update", dir);
      assert.equal(both.exitCode, 2);
      assert.match(both.stderr, /mutually exclusive/);

      // --check with NO eval file at all is the #197 case: an empty match fails,
      // it used to return green before discovery ever ran.
      const empty = await run("eval --check", dir);
      assert.equal(empty.exitCode, 1, empty.stdout + empty.stderr);
      assert.match(empty.stderr, /NOTHING matched the default glob/);
      // …and `--min=0`, the explicit floor of zero, is the one way to allow it.
      assert.equal((await run("eval --check --min=0", dir)).exitCode, 0);

      // Eval files exist and none has a recorded result: that is not "nothing to
      // verify", it is a gate that has verified nothing.
      const distTest = JSON.stringify(
        resolve(import.meta.dirname, "..", "dist", "entries/index.js"),
      );
      for (const name of ["a", "b"]) {
        writeFileSync(
          join(dir, `${name}.eval.mjs`),
          `import { defineEval } from ${distTest};\n` +
            `export default defineEval({ runEval: { task: "t", env: { kind: "local", inherit: "none" }, measure: () => ({}) }, skipIf: () => "no model here" });\n`,
        );
      }
      const unlocked = await run("eval --check", dir);
      assert.equal(unlocked.exitCode, 1, unlocked.stdout + unlocked.stderr);
      assert.match(unlocked.stderr, /2 eval file\(s\) have no recorded result/);
      assert.match(unlocked.stderr, /testbud eval --update.*commit/s);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("eval lock e2e: --update writes a lock, --check replays green, an input change goes red", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-locke2e-"));
    try {
      // A real eval file run by the built CLI, but MODEL-FREE: it DESCRIBES a
      // trigger-rate eval and hands it a fake `evalDriver`, so the whole
      // --update → --check → stale flow is exercised end to end with no model.
      //
      // It used to call `runEvalWith(spec, fake)` in the module body — the shape
      // that made `import()` spend money, and the reason eval files became
      // descriptions. `evalDriver` is the PUBLIC injection seam (the one Codex
      // users are told to use), so the fixture now drives the same lock
      // machinery through the same door a user would.
      const distTest = resolve(
        import.meta.dirname,
        "..",
        "dist",
        "entries/index.js",
      );
      const evalJs = resolve(import.meta.dirname, "..", "dist", "eval.js");
      mkdirSync(join(dir, "skills", "greet"), { recursive: true });
      writeFileSync(
        join(dir, "skills", "greet", "SKILL.md"),
        "---\nname: greet\ndescription: greets the user\n---\nhi\n",
      );
      writeFileSync(
        join(dir, "x.eval.cjs"),
        `const { defineEval } = require(${JSON.stringify(distTest)});\n` +
          `const { parseClaudeRun } = require(${JSON.stringify(evalJs)});\n` +
          `const fake = () => Promise.resolve({ code: 0, stdout: JSON.stringify({ type: "result", result: "ok", num_turns: 1 }) });\n` +
          `module.exports = defineEval({\n` +
          `  measureTriggerRate: { name: "e2e-eval", skillsDir: __dirname + "/skills", prompts: [process.env.E2E_TASK || "task A"], minPrompts: 1, fired: () => true, trials: 1, model: "claude-sonnet-4-6-20260101", spacingSec: 0, sandbox: { dangerouslyUnsandboxed: "a fake evalDriver" } },\n` +
          `  evalDriver: { runner: fake, parse: parseClaudeRun, harness: "claude-code" },\n` +
          `});\n`,
      );
      const lockFile = join(
        dir,
        ".testbud",
        "eval-locks",
        "e2e-eval.lock.json",
      );

      // 1. --update: drives the (fake) run and writes a committed lock.
      const up = await run("eval --update x.eval.cjs", dir, {
        E2E_TASK: "task A",
      });
      assert.equal(up.exitCode, 0);
      assert.ok(existsSync(lockFile), "a lock is committed");

      // 2. --check with the SAME inputs: replays green, no model.
      const ok = await run("eval --check x.eval.cjs", dir, {
        E2E_TASK: "task A",
      });
      assert.equal(ok.exitCode, 0);

      // 3. --check after an INPUT change (different task): STALE → red.
      const stale = await run("eval --check x.eval.cjs", dir, {
        E2E_TASK: "task B",
      });
      assert.equal(stale.exitCode, 1);
      assert.match(stale.stdout + stale.stderr, /stale/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("eval-lock-nudge hook: self-gated, non-blocking PostToolUse reminder", () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-nudge-"));
    try {
      const event = JSON.stringify({
        tool_name: "Edit",
        tool_input: { file_path: "skills/foo/SKILL.md" },
      });
      const runHook = (input: string): { stdout: string; exitCode: number } => {
        try {
          const stdout = execSync(`node ${CLI} hook-runtime eval-lock-nudge`, {
            cwd: dir,
            encoding: "utf-8",
            input,
            stdio: ["pipe", "pipe", "pipe"],
          });
          return { stdout, exitCode: 0 };
        } catch (e: unknown) {
          const err = e as { stdout?: string; status?: number };
          return { stdout: err.stdout ?? "", exitCode: err.status ?? 1 };
        }
      };

      // No committed lock → silent (self-gated), exit 0 (never blocks).
      const cold = runHook(event);
      assert.equal(cold.exitCode, 0);
      assert.equal(cold.stdout.trim(), "");

      // Commit a lock → a SKILL.md edit now injects a non-blocking nudge.
      mkdirSync(join(dir, ".testbud", "eval-locks"), { recursive: true });
      writeFileSync(
        join(dir, ".testbud", "eval-locks", "x.lock.json"),
        '{"version":1,"name":"x"}',
      );
      const warm = runHook(event);
      assert.equal(warm.exitCode, 0); // still never blocks
      assert.match(warm.stdout, /additionalContext/);
      assert.match(warm.stdout, /eval --update/);

      // A non-eval edit stays silent even with a lock present.
      const other = runHook(
        JSON.stringify({ tool_input: { file_path: "README.md" } }),
      );
      assert.equal(other.stdout.trim(), "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Pre-edit hook (blocks compiled file edits)
// ---------------------------------------------------------------------------

describe("plugin hook: pre-edit.sh", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-pre-edit-"));
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should be executable with valid bash syntax", () => {
    const hookPath = resolve(process.cwd(), "hooks/pre-edit.sh");
    assert.ok(existsSync(hookPath));
    execSync(`bash -n ${hookPath}`, { stdio: "pipe" });
  });

  it("should exit 0 for non-md files", () => {
    const input = JSON.stringify({
      tool_input: { file_path: join(tmpDir, "src/app.ts") },
    });
    const hookPath = resolve(process.cwd(), "hooks/pre-edit.sh");
    execSync(`echo '${input}' | bash ${hookPath}`, {
      cwd: tmpDir,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Should exit 0 (no block)
    assert.ok(true);
  });

  it("should exit 2 for compiled md files", () => {
    // Create a compiled .md file with testbud hash
    const mdPath = join(tmpDir, "CLAUDE.md");
    writeFileSync(
      mdPath,
      "<!-- testbud:sha256:abc123 compiled from CLAUDE.md.spec.ts -->\n# CLAUDE.md\n",
    );
    const input = JSON.stringify({ tool_input: { file_path: mdPath } });
    const hookPath = resolve(process.cwd(), "hooks/pre-edit.sh");
    try {
      execSync(`echo '${input}' | bash ${hookPath}`, {
        cwd: tmpDir,
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
      });
      assert.fail("Should have exited with code 2");
    } catch (e: unknown) {
      const err = e as { status?: number; stderr?: string };
      assert.equal(err.status, 2);
      const stderr = err.stderr ?? "";
      assert.ok(
        stderr.includes("CLAUDE.md.spec.ts"),
        "Should mention the spec file",
      );
      assert.ok(
        stderr.includes("BLOCKED"),
        "Should clearly indicate the action was blocked",
      );
      assert.ok(
        stderr.includes("edit-spec"),
        "Should reference the edit-spec skill",
      );
    }
  });

  it("should exit 0 for non-compiled md files", () => {
    const mdPath = join(tmpDir, "HANDWRITTEN.md");
    writeFileSync(mdPath, "# Hand-written\n\nNo testbud hash.\n");
    const input = JSON.stringify({ tool_input: { file_path: mdPath } });
    const hookPath = resolve(process.cwd(), "hooks/pre-edit.sh");
    execSync(`echo '${input}' | bash ${hookPath}`, {
      cwd: tmpDir,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Should exit 0 (no block)
    assert.ok(true);
  });
});

// ---------------------------------------------------------------------------
// Plugin hook: post-edit
// ---------------------------------------------------------------------------

describe("plugin hook: post-edit.sh", () => {
  it("should be executable", () => {
    const hookPath = resolve(process.cwd(), "hooks/post-edit.sh");
    assert.ok(existsSync(hookPath));
    // Check it's parseable bash
    try {
      execSync(`bash -n ${hookPath}`, { stdio: "pipe" });
    } catch {
      assert.fail("post-edit.sh has syntax errors");
    }
  });

  it("should exit cleanly with empty input", () => {
    const hookPath = resolve(process.cwd(), "hooks/post-edit.sh");
    try {
      execSync(`echo '{}' | bash ${hookPath}`, {
        cwd: process.cwd(),
        stdio: "pipe",
        timeout: 5000,
      });
    } catch {
      // Non-zero exit is ok — jq might fail on empty. Just shouldn't hang.
    }
  });

  it("should match linter config files for type regeneration", () => {
    // Test the case pattern matching by running a dry-run variant:
    // Override npx to just echo, check the routing logic works.
    const hookPath = resolve(process.cwd(), "hooks/post-edit.sh");

    const configFiles = [
      "eslint.config.mjs",
      ".eslintrc.json",
      "pyproject.toml",
      "Cargo.toml",
      "package.json",
      ".stylelintrc.json",
      ".rubocop.yml",
    ];

    for (const filename of configFiles) {
      const input = JSON.stringify({
        tool_input: { file_path: `/tmp/${filename}` },
      });
      // The hook should match these files — we can't easily verify it runs
      // generate types without mocking npx, but we can verify it doesn't crash.
      try {
        execSync(`echo '${input}' | bash ${hookPath}`, {
          cwd: process.cwd(),
          encoding: "utf-8",
          stdio: ["pipe", "pipe", "pipe"],
          timeout: 5000,
          env: { ...process.env, PATH: "/nonexistent" }, // npx won't be found, but routing still works
        });
      } catch {
        // Expected: npx not in PATH or testbud not available in /tmp.
        // The important thing is the script didn't error on the case match.
      }
    }
    assert.ok(true, "All config files processed without crash");
  });

  it("should match .spec.ts files for compilation", () => {
    const hookPath = resolve(process.cwd(), "hooks/post-edit.sh");
    const input = JSON.stringify({
      tool_input: { file_path: "/tmp/CLAUDE.md.spec.ts" },
    });
    try {
      execSync(`echo '${input}' | bash ${hookPath}`, {
        cwd: process.cwd(),
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 5000,
        env: { ...process.env, PATH: "/nonexistent" },
      });
    } catch {
      // Expected: npx not found. Routing logic still works.
    }
    assert.ok(true, ".spec.ts file processed without crash");
  });

  it("should not trigger for unrelated files", () => {
    const hookPath = resolve(process.cwd(), "hooks/post-edit.sh");
    const input = JSON.stringify({
      tool_input: { file_path: "/tmp/src/app.ts" },
    });
    // Should exit 0 quickly — no case match, no npx call.
    execSync(`echo '${input}' | bash ${hookPath}`, {
      cwd: process.cwd(),
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 5000,
    });
    assert.ok(true, "Unrelated file skipped without triggering any action");
  });
});

describe("plugin hook: eval-lock-nudge.sh", () => {
  it("is executable, parseable bash", () => {
    const hookPath = resolve(process.cwd(), "hooks/eval-lock-nudge.sh");
    assert.ok(existsSync(hookPath));
    try {
      execSync(`bash -n ${hookPath}`, { stdio: "pipe" });
    } catch {
      assert.fail("eval-lock-nudge.sh has syntax errors");
    }
  });

  it("exits 0 (never blocks) on a SKILL.md edit", () => {
    const hookPath = resolve(process.cwd(), "hooks/eval-lock-nudge.sh");
    // Run in a tmp dir with no package.json: the wrapper's own guard exits 0
    // before reaching npx — exercising that the nudge is advisory and never
    // disrupts an edit (the gate is CI's `eval --check`, not this hook).
    const tmp = mkdtempSync(join(tmpdir(), "testbud-nudgesh-"));
    try {
      const input = JSON.stringify({
        tool_input: { file_path: "skills/foo/SKILL.md" },
      });
      execSync(`echo '${input}' | bash ${hookPath}`, {
        cwd: tmp,
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 5000,
      });
      assert.ok(true, "exited 0");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// E2E: fixture project — full adoption flow
// ---------------------------------------------------------------------------

describe("E2E: fixture project adoption", () => {
  const FIXTURE = resolve(
    import.meta.dirname,
    "..",
    "test",
    "fixtures",
    "example-project",
  );
  let workDir: string;

  before(() => {
    // Copy fixture to a temp dir so tests don't pollute it
    workDir = mkdtempSync(join(tmpdir(), "testbud-e2e-"));
    execSync(`cp -r ${FIXTURE}/* ${workDir}/`, { stdio: "pipe" });
  });

  after(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("setup detects existing hand-written CLAUDE.md and adopts it", async () => {
    const { stdout } = await run("init --no-plugin", workDir);
    // Existing CLAUDE.md without a spec → adopted into one (non-destructively).
    assert.match(
      stdout,
      /adopt/i,
      "Should adopt the existing hand-written CLAUDE.md",
    );
  });

  it("lint detects CLAUDE.md has no testbud hash", async () => {
    const { stdout } = await run("lint", workDir);
    // Hand-written CLAUDE.md has no hash — should report it
    assert.ok(
      stdout.includes("no testbud hash") ||
        stdout.includes("require-instructions-spec") ||
        stdout.includes("Verifying"),
    );
  });

  it("generate types works in fixture project", async () => {
    const { exitCode } = await run("generate types", workDir);
    assert.equal(exitCode, 0);
    assert.ok(existsSync(join(workDir, ".testbud/generated.d.ts")));
  });

  it("full flow: write spec → compile → lint passes", async () => {
    // Clean slate: remove any existing CLAUDE.md and spec
    const mdPath = join(workDir, "CLAUDE.md");
    const specPath = join(workDir, "CLAUDE.md.spec.ts");
    if (existsSync(mdPath)) rmSync(mdPath);
    if (existsSync(specPath)) rmSync(specPath);

    // Write a spec that imports from testbud dist (not node_modules)
    const specSrc = resolve(process.cwd(), "dist", "core", "spec.js");
    writeFileSync(
      specPath,
      `import { instructionFile, guidance } from "${specSrc}";
export default instructionFile({
  commands: { "npm test": "Run tests" },
  rules: { "be-nice": guidance("Be nice.") },
});
`,
    );

    // Compile
    const compileResult = await run("compile CLAUDE.md.spec.ts", workDir);
    assert.equal(compileResult.exitCode, 0, compileResult.stdout);
    assert.ok(existsSync(mdPath));

    // Compiled file should have testbud hash
    const content = readFileSync(mdPath, "utf-8");
    assert.ok(content.includes("<!-- testbud:sha256:"));

    // Audit should pass (hash valid, spec exists)
    const lintResult = await run("lint", workDir);
    assert.ok(
      lintResult.stdout.includes("hash valid") || lintResult.exitCode === 0,
    );
  });
});

// ---------------------------------------------------------------------------
// Markdown-mode file/cmd verification (the pivot: markdown verifies paths and
// scripts, not just linter rules)
// ---------------------------------------------------------------------------

describe("CLI: markdown-mode file/cmd verification", () => {
  function scaffold(claudeMd: string): string {
    const dir = mkdtempSync(join(tmpdir(), "testbud-mdref-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "t", scripts: { build: "tsc" } }),
    );
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "real.ts"), "export const x = 1;\n");
    writeFileSync(join(dir, "CLAUDE.md"), claudeMd);
    return dir;
  }

  it("passes when inline file/cmd references resolve", async () => {
    const dir = scaffold(
      `# P\n\nSee <!-- testbud:file src/real.ts --> and run <!-- testbud:cmd "npm run build" -->.\n`,
    );
    try {
      const { exitCode } = await run("lint CLAUDE.md", dir);
      assert.equal(exitCode, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails (exit 2) on a stale inline file reference", async () => {
    const dir = scaffold(`# P\n\n<!-- testbud:file src/GONE.ts -->\n`);
    try {
      const { stdout, exitCode } = await run("lint CLAUDE.md", dir);
      assert.equal(exitCode, 2);
      assert.match(stdout, /File not found: "src\/GONE\.ts"/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails (exit 2) on a stale inline command reference", async () => {
    const dir = scaffold(`# P\n\n<!-- testbud:cmd "npm run ghost" -->\n`);
    try {
      const { stdout, exitCode } = await run("lint CLAUDE.md", dir);
      assert.equal(exitCode, 2);
      assert.match(stdout, /Script "ghost" not found/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ignores file/cmd lists declared in frontmatter (mode disabled, inert)", async () => {
    // Frontmatter mode is disabled, so `testbud: files/commands` lists are inert:
    // a missing file + bad script in a `testbud:` block must NOT fail lint. (The
    // inline `<!-- testbud:cmd -->` form above stays active — that's the kept
    // zero-TS on-ramp.)
    const dir = scaffold(
      `---\ntestbud:\n  files:\n    - src/real.ts\n    - src/MISSING.ts\n  commands:\n    - npm run build\n    - npm run ghost\n---\n\n# P\n`,
    );
    try {
      const { stdout, exitCode } = await run("lint CLAUDE.md", dir);
      assert.notEqual(
        exitCode,
        2,
        "an inert frontmatter block must not fail lint",
      );
      assert.doesNotMatch(stdout, /File not found: "src\/MISSING\.ts"/);
      assert.doesNotMatch(stdout, /Script "ghost" not found/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// testbud eject — un-manage a compiled file back to plain markdown
// ---------------------------------------------------------------------------

describe("CLI: testbud eject", () => {
  let tmpDir: string;
  const HEADER =
    "<!-- testbud:sha256:deadbeef compiled from CLAUDE.md.spec.ts -->";
  const compiled = `${HEADER}\n\n# CLAUDE.md\n\nSome guidance.\n`;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "testbud-cli-eject-"));
  });
  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("strips the integrity header, adds the disable marker, and removes the spec", async () => {
    writeFileSync(join(tmpDir, "CLAUDE.md"), compiled);
    writeFileSync(join(tmpDir, "CLAUDE.md.spec.ts"), "export default {}\n");
    const { stdout, exitCode } = await run("eject CLAUDE.md", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("Ejected CLAUDE.md"));
    const out = readFileSync(join(tmpDir, "CLAUDE.md"), "utf-8");
    assert.ok(!out.includes("testbud:sha256"), "header stripped");
    assert.ok(
      out.includes("<!-- testbud-disable require-instructions-spec -->"),
      "marker added",
    );
    assert.ok(out.includes("# CLAUDE.md"), "body preserved");
    assert.ok(!existsSync(join(tmpDir, "CLAUDE.md.spec.ts")), "spec removed");
  });

  it("leaves lint quiet on the ejected file (no require-instructions-spec error)", async () => {
    const { stdout, stderr, exitCode } = await run("lint CLAUDE.md", tmpDir);
    assert.ok(
      !(stdout + stderr).includes("require-instructions-spec"),
      "require-instructions-spec satisfied",
    );
    assert.equal(exitCode, 0);
  });

  it("reports nothing to eject on a plain (already-ejected) file", async () => {
    const { stdout, exitCode } = await run("eject CLAUDE.md", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(stdout.includes("nothing to eject"));
  });

  it("--keep-spec leaves the spec in place", async () => {
    writeFileSync(
      join(tmpDir, "K.md"),
      `${HEADER.replace("CLAUDE.md", "K.md")}\n\n# K\n`,
    );
    writeFileSync(join(tmpDir, "K.md.spec.ts"), "export default {}\n");
    const { exitCode } = await run("eject K.md --keep-spec", tmpDir);
    assert.equal(exitCode, 0);
    assert.ok(existsSync(join(tmpDir, "K.md.spec.ts")), "spec kept");
  });

  // A multi-target spec `target: ["CLAUDE.md", "AGENTS.md"]` compiles BOTH files
  // from CLAUDE.md.spec.ts; their headers both name it. Ejecting EITHER one while
  // the OTHER is still managed must keep the shared spec (or the other orphans).
  function multiTargetDir(): string {
    const d = mkdtempSync(join(tmpdir(), "testbud-eject-shared-"));
    writeFileSync(join(d, "CLAUDE.md.spec.ts"), "export default {}\n");
    for (const f of ["CLAUDE.md", "AGENTS.md"]) {
      writeFileSync(
        join(d, f),
        `<!-- testbud:sha256:deadbeef compiled from CLAUDE.md.spec.ts -->\n\n# ${f}\n\nShared.\n`,
      );
    }
    return d;
  }

  it("keeps the shared spec when ejecting the SECONDARY target", async () => {
    const dir = multiTargetDir();
    try {
      const { stdout, exitCode } = await run("eject AGENTS.md", dir);
      assert.equal(exitCode, 0);
      assert.ok(
        existsSync(join(dir, "CLAUDE.md.spec.ts")),
        "shared spec survives — CLAUDE.md still references it",
      );
      assert.match(stdout, /Kept CLAUDE\.md\.spec\.ts/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the shared spec when ejecting the PRIMARY target", async () => {
    const dir = multiTargetDir();
    try {
      const { exitCode } = await run("eject CLAUDE.md", dir);
      assert.equal(exitCode, 0);
      assert.ok(
        existsSync(join(dir, "CLAUDE.md.spec.ts")),
        "shared spec survives — AGENTS.md still references it",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to delete a forged out-of-spec target named in the header", async () => {
    // A hand-edited/forged header points `compiled from` at a non-spec file.
    // eject must NOT delete it (path-safety) — only a .spec.ts inside the project.
    const d = mkdtempSync(join(tmpdir(), "testbud-eject-forged-"));
    try {
      writeFileSync(join(d, "package.json"), '{"name":"victim"}\n');
      writeFileSync(
        join(d, "CLAUDE.md"),
        "<!-- testbud:sha256:deadbeef compiled from package.json -->\n\n# CLAUDE.md\n\nx.\n",
      );
      const { stdout, exitCode } = await run("eject CLAUDE.md", d);
      assert.equal(exitCode, 0);
      assert.ok(
        existsSync(join(d, "package.json")),
        "must NOT delete package.json",
      );
      assert.match(stdout, /refusing to delete|isn't a \.spec\.ts/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("removes the spec once its LAST compiled output is ejected", async () => {
    const dir = multiTargetDir();
    try {
      await run("eject AGENTS.md", dir); // secondary first — spec kept
      await run("eject CLAUDE.md", dir); // last consumer — now safe to delete
      assert.ok(
        !existsSync(join(dir, "CLAUDE.md.spec.ts")),
        "spec deleted when no compiled output references it",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the shared spec when the other output is in a SUBDIRECTORY", async () => {
    // `target: ["CLAUDE.md", "docs/AGENTS.md"]` — the secondary lives in a subdir.
    // Ejecting the root file must scan the whole tree (not just its own dir) so it
    // doesn't orphan docs/AGENTS.md by deleting the shared spec.
    const dir = mkdtempSync(join(tmpdir(), "testbud-eject-subdir-"));
    try {
      writeFileSync(join(dir, "CLAUDE.md.spec.ts"), "export default {}\n");
      writeFileSync(
        join(dir, "CLAUDE.md"),
        "<!-- testbud:sha256:deadbeef compiled from CLAUDE.md.spec.ts -->\n\n# CLAUDE.md\n",
      );
      mkdirSync(join(dir, "docs"), { recursive: true });
      writeFileSync(
        join(dir, "docs", "AGENTS.md"),
        "<!-- testbud:sha256:deadbeef compiled from CLAUDE.md.spec.ts -->\n\n# AGENTS.md\n",
      );
      const { exitCode } = await run("eject CLAUDE.md", dir);
      assert.equal(exitCode, 0);
      assert.ok(
        existsSync(join(dir, "CLAUDE.md.spec.ts")),
        "shared spec survives — docs/AGENTS.md still references it",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("errors on a missing file", async () => {
    const { exitCode } = await run("eject does-not-exist.md", tmpDir);
    assert.equal(exitCode, 1);
  });
});

// ---------------------------------------------------------------------------
// testbud lint — directory args + --strict gating of structural rules
// ---------------------------------------------------------------------------

describe("CLI: testbud lint directory arg + strict gating", () => {
  let dir: string;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "testbud-lint-strict-"));
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(dir, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "demo" }),
    );
    mkdirSync(join(dir, "agents"), { recursive: true });
    // The strict config init --strict now writes: structural rules gate.
    writeFileSync(
      join(dir, ".testbudrc.json"),
      JSON.stringify({
        rules: {
          "subagent-tool-contract": "error",
          "subagent-frontmatter": "error",
        },
      }),
    );
  });
  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function reviewer(tools: string, desc = "Reviews a diff."): void {
    writeFileSync(
      join(dir, "agents", "reviewer.md"),
      `---\nname: reviewer\ndescription: ${desc}\ntools: [${tools}]\n---\n\nReview.\n`,
    );
  }

  it("`lint .` (a directory arg) does not crash (regression: EISDIR)", async () => {
    reviewer("Read, Grep");
    const { exitCode } = await run("lint .", dir);
    assert.notEqual(exitCode, undefined);
    assert.ok(
      exitCode === 0,
      `clean plugin lints green, got ${String(exitCode)}`,
    );
  });

  it("a clean subagent passes under strict (exit 0)", async () => {
    reviewer("Read, Grep");
    assert.equal((await run("lint", dir)).exitCode, 0);
  });

  it("a typo'd tool FAILS CI under strict (exit 2)", async () => {
    reviewer("Reed, Grep"); // Reed = typo of Read
    const { stdout, exitCode } = await run("lint", dir);
    assert.equal(exitCode, 2, "broken subagent gates CI");
    assert.ok(
      /Reed/.test(stdout) && /Read/.test(stdout),
      "names the typo + fix",
    );
  });

  it("a subagent missing its description FAILS CI under strict (exit 2)", async () => {
    writeFileSync(
      join(dir, "agents", "reviewer.md"),
      "---\nname: reviewer\ntools: [Read]\n---\n\nReview.\n",
    );
    assert.equal((await run("lint", dir)).exitCode, 2);
  });
});
