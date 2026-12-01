import { describe, it, beforeAll as before, afterAll as after } from "vitest";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  readNpmScripts,
  collectDocumentedCommands,
  computeScriptCoverage,
  computeLinterRuleCoverage,
  checkCoverage,
  formatCoverageReport,
  undocumentedRulesAdvice,
} from "./coverage.js";
import type { InstructionFileSpec } from "./spec.js";
import { makeTmpDir, cleanupTmpDir, makeSpec } from "./test-utils.js";

// ---------------------------------------------------------------------------
// readNpmScripts
// ---------------------------------------------------------------------------

describe("readNpmScripts", () => {
  let tmpDir: string;

  before(() => {
    tmpDir = makeTmpDir();
  });

  after(() => {
    cleanupTmpDir(tmpDir);
  });

  it("returns empty array when no package.json", () => {
    assert.deepEqual(readNpmScripts(tmpDir), []);
  });

  it("returns sorted script names", () => {
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({
        scripts: { test: "jest", build: "tsc", lint: "eslint ." },
      }),
    );
    const scripts = readNpmScripts(tmpDir);
    assert.deepEqual(scripts, ["build", "lint", "test"]);
  });

  it("returns empty array for package.json without scripts", () => {
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ name: "test" }),
    );
    assert.deepEqual(readNpmScripts(tmpDir), []);
  });
});

// ---------------------------------------------------------------------------
// collectDocumentedCommands
// ---------------------------------------------------------------------------

describe("collectDocumentedCommands", () => {
  it("extracts commands from spec objects", () => {
    const specs: InstructionFileSpec[] = [
      makeSpec({
        commands: {
          "npm run build": "Compile",
          "npm test": "Test",
          "npm run fmt": "Format",
        },
      }),
    ];
    const commands = collectDocumentedCommands(".", specs, []);
    assert.ok(commands.has("npm run build"));
    assert.ok(commands.has("npm test"));
    assert.ok(commands.has("npm run fmt"));
  });

  it("merges commands from multiple specs", () => {
    const specs: InstructionFileSpec[] = [
      makeSpec({ commands: { "npm test": "Test" } }),
      makeSpec({ commands: { "npm run build": "Build" } }),
    ];
    const commands = collectDocumentedCommands(".", specs, []);
    assert.ok(commands.has("npm test"));
    assert.ok(commands.has("npm run build"));
  });

  it("returns empty set for specs without commands", () => {
    const specs: InstructionFileSpec[] = [makeSpec()];
    const commands = collectDocumentedCommands(".", specs, []);
    assert.equal(commands.size, 0);
  });

  it("returns empty set when no specs provided and no compiled files", () => {
    const emptyDir = makeTmpDir();
    const commands = collectDocumentedCommands(emptyDir, undefined, []);
    assert.equal(commands.size, 0);
    cleanupTmpDir(emptyDir);
  });
});

// ---------------------------------------------------------------------------
// computeScriptCoverage
// ---------------------------------------------------------------------------

describe("computeScriptCoverage", () => {
  let tmpDir: string;
  const specs: InstructionFileSpec[] = [
    makeSpec({
      commands: {
        "npm run build": "Compile",
        "npm test": "Test",
        "npm run fmt": "Format",
      },
    }),
  ];

  before(() => {
    tmpDir = makeTmpDir();

    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({
        scripts: {
          build: "tsc",
          test: "jest",
          lint: "eslint .",
          fmt: "prettier --write .",
          deploy: "deploy.sh",
        },
      }),
    );
  });

  after(() => {
    cleanupTmpDir(tmpDir);
  });

  it("computes correct coverage", () => {
    const metric = computeScriptCoverage(tmpDir, undefined, specs, []);
    assert.equal(metric.total, 5);
    assert.equal(metric.covered, 3); // build, test, fmt
    assert.equal(metric.percent, 60);
  });

  it("reports uncovered scripts", () => {
    const metric = computeScriptCoverage(tmpDir, undefined, specs, []);
    assert.ok(metric.uncoveredItems.includes("lint"));
    assert.ok(metric.uncoveredItems.includes("deploy"));
  });

  it("passes when no threshold set", () => {
    const metric = computeScriptCoverage(tmpDir, undefined, specs, []);
    assert.equal(metric.passing, true);
  });

  it("passes when above threshold", () => {
    const metric = computeScriptCoverage(tmpDir, 50, specs, []);
    assert.equal(metric.passing, true);
  });

  it("fails when below threshold", () => {
    const metric = computeScriptCoverage(tmpDir, 80, specs, []);
    assert.equal(metric.passing, false);
  });
});

describe("computeScriptCoverage with a package.json that does not parse (#742)", () => {
  it("fails its threshold and says why", () => {
    const dir = makeTmpDir();
    try {
      writeFileSync(join(dir, "package.json"), '{"scripts": {"a": "x"},}');
      const metric = computeScriptCoverage(dir, 10, [], []);
      // Guards: zero scripts read from a broken file is not 100% coverage.
      assert.equal(metric.passing, false);
      assert.ok(metric.unreadable !== undefined);
      const report = formatCoverageReport({
        metrics: [metric],
        passing: false,
      });
      assert.match(report, /package\.json does not parse/);
      // Guards: with no threshold there is nothing to fail.
      assert.equal(computeScriptCoverage(dir, undefined, [], []).passing, true);
    } finally {
      cleanupTmpDir(dir);
    }
  });
});

// ---------------------------------------------------------------------------
// computeLinterRuleCoverage
// ---------------------------------------------------------------------------

describe("computeLinterRuleCoverage", () => {
  it("computes correct percentage", () => {
    const metric = computeLinterRuleCoverage(100, 30);
    assert.equal(metric.percent, 30);
  });

  it("returns 100% for zero enabled rules", () => {
    const metric = computeLinterRuleCoverage(0, 0);
    assert.equal(metric.percent, 100);
  });

  it("passes when no threshold set", () => {
    const metric = computeLinterRuleCoverage(100, 10);
    assert.equal(metric.passing, true);
  });

  it("passes when above threshold", () => {
    const metric = computeLinterRuleCoverage(100, 30, 20);
    assert.equal(metric.passing, true);
  });

  it("fails when below threshold", () => {
    const metric = computeLinterRuleCoverage(100, 10, 20);
    assert.equal(metric.passing, false);
  });
});

// ---------------------------------------------------------------------------
// checkCoverage
// ---------------------------------------------------------------------------

describe("checkCoverage", () => {
  let tmpDir: string;
  const checkSpecs: InstructionFileSpec[] = [
    makeSpec({ commands: { "npm test": "Test" } }),
  ];

  before(() => {
    tmpDir = makeTmpDir();
    writeFileSync(
      join(tmpDir, "package.json"),
      JSON.stringify({ scripts: { test: "jest", build: "tsc" } }),
    );
  });

  after(() => {
    cleanupTmpDir(tmpDir);
  });

  it("reports passing when all thresholds met", () => {
    const report = checkCoverage(
      tmpDir,
      { scripts: 40, linterRules: 0 },
      10,
      5,
      checkSpecs,
      [],
    );
    assert.equal(report.passing, true);
  });

  it("reports failing when any threshold not met", () => {
    const report = checkCoverage(
      tmpDir,
      { scripts: 100, linterRules: 0 },
      10,
      5,
      checkSpecs,
      [],
    );
    assert.equal(report.passing, false);
  });

  it("passes with no thresholds", () => {
    const report = checkCoverage(tmpDir, {}, 10, 5, checkSpecs, []);
    assert.equal(report.passing, true);
  });
});

// ---------------------------------------------------------------------------
// formatCoverageReport
// ---------------------------------------------------------------------------

describe("formatCoverageReport", () => {
  it("shows passing metrics with checkmark", () => {
    const output = formatCoverageReport({
      passing: true,
      metrics: [
        {
          name: "scripts",
          total: 5,
          covered: 4,
          percent: 80,
          threshold: 50,
          passing: true,
          coveredItems: [],
          uncoveredItems: ["deploy"],
        },
      ],
    });
    assert.ok(output.includes("✓"));
    assert.ok(output.includes("80%"));
    assert.ok(output.includes("threshold: 50%"));
  });

  it("shows failing metrics with cross and uncovered items", () => {
    const output = formatCoverageReport({
      passing: false,
      metrics: [
        {
          name: "scripts",
          total: 5,
          covered: 1,
          percent: 20,
          threshold: 50,
          passing: false,
          coveredItems: ["test"],
          uncoveredItems: ["build", "lint", "deploy", "fmt"],
        },
      ],
    });
    assert.ok(output.includes("✗"));
    assert.ok(output.includes("missing: build"));
  });

  it("shows no status marker when no threshold", () => {
    const output = formatCoverageReport({
      passing: true,
      metrics: [
        {
          name: "linterRules",
          total: 50,
          covered: 10,
          percent: 20,
          threshold: undefined,
          passing: true,
          coveredItems: [],
          uncoveredItems: [],
        },
      ],
    });
    assert.ok(!output.includes("✓"));
    assert.ok(!output.includes("✗"));
    assert.ok(output.includes("20%"));
  });
});

// ---------------------------------------------------------------------------
// undocumentedRulesAdvice
// ---------------------------------------------------------------------------

describe("undocumentedRulesAdvice", () => {
  it("says nothing when every enabled rule is documented", () => {
    assert.deepEqual(
      undocumentedRulesAdvice({ enabled: 3, documented: 3 }),
      [],
    );
    assert.deepEqual(
      undocumentedRulesAdvice({ enabled: 0, documented: 0 }),
      [],
    );
  });

  it("never advises adding text to an always-loaded instruction file", () => {
    // Every line in CLAUDE.md/AGENTS.md is loaded into every request, so a
    // coverage percentage must not read as a to-do list for that file.
    const text = undocumentedRulesAdvice({ enabled: 68, documented: 0 }).join(
      "\n",
    );
    assert.ok(text.length > 0);
    assert.doesNotMatch(text, /consider adding/i);
    assert.doesNotMatch(
      text,
      /add (them|these|it)? ?to (your )?(CLAUDE|AGENTS)/i,
    );
    // It points at the two homes that do not grow the always-loaded file.
    assert.match(text, /docs/);
    assert.match(text, /enforce\(\)/);
    assert.match(text, /already (enforces|runs)/i);
  });
});
