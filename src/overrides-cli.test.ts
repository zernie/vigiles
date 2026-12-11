/**
 * `.testbudrc.json#overrides` through the REAL built CLI (`node dist/cli.js
 * lint`), in both directions: a folder an override turns a rule off for
 * produces no finding, while a sibling folder still does.
 *
 * Three rules: `require-instructions-spec` (the case the override exists for —
 * a repo that keeps some instruction files hand-written on purpose), and the two
 * whose own `exclude` option the override replaced (`untested-*`,
 * `orphan-docs`), each asserting the override does what the removed option did.
 */
import { describe, it, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

import { z } from "zod";
import { handWrittenInstructionRemedy } from "./core/instruction-remedies.js";
import { RULES } from "./rules/index.js";
import { adapterForInstructionFile } from "./adapter-registry.js";

const CLI = resolve(import.meta.dirname, "..", "dist", "cli.js");

/** The rule a hand-written instruction file with no spec is reported under. */
const SPEC_RULE = RULES.find(
  (r) =>
    r.detector === "spec-presence (cli)" &&
    r.surface.some((s: string) => s === "instruction"),
)?.id;

const LintJson = z.object({
  findings: z.array(z.object({ rule: z.string() })),
  fatal: z.array(z.object({ message: z.string() })),
});
const dirs: string[] = [];

afterEach(() => {
  dirs.splice(0).forEach((d) => {
    rmSync(d, { recursive: true, force: true });
  });
});

/**
 * The empty settings file of the harness that reads `CLAUDE.md`: these repos
 * are that harness's, and `lint` never guesses a harness (#1025).
 */
const ownSettings = adapterForInstructionFile("CLAUDE.md")?.layout.settingsPath;

/** A scratch repo with these files, `.testbudrc.json` serialized from `config`. */
function repo(
  config: unknown,
  files: Readonly<Record<string, string>>,
): string {
  const dir = mkdtempSync(join(tmpdir(), "testbud-overrides-e2e-"));
  dirs.push(dir);
  assert.ok(ownSettings);
  const all = {
    [ownSettings]: "{}\n",
    ".testbudrc.json": JSON.stringify(config),
    ...files,
  };
  Object.entries(all).forEach(([rel, text]) => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  });
  return dir;
}

/** `testbud lint` in `cwd`: combined output and exit code. */
function lint(
  cwd: string,
  extra: readonly string[] = [],
): { out: string; code: number } {
  try {
    const out = execFileSync(process.execPath, [CLI, "lint", ...extra], {
      cwd,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 60_000,
    });
    return { out, code: 0 };
  } catch (e: unknown) {
    const field = (k: string): unknown =>
      typeof e === "object" && e !== null && k in e
        ? Reflect.get(e, k)
        : undefined;
    const text = (k: string): string => {
      const v = field(k);
      return typeof v === "string" ? v : "";
    };
    const status = field("status");
    return {
      out: `${text("stdout")}${text("stderr")}`,
      code: typeof status === "number" ? status : 1,
    };
  }
}

const HAND = "# Notes\n\nHand-written on purpose.\n";

describe("require-instructions-spec under testbud:recommended", () => {
  it("an overridden folder has no finding; a sibling folder still errors, saying what to do", () => {
    const dir = repo(
      {
        extends: "testbud:recommended",
        overrides: [
          {
            files: ["notes/**"],
            rules: { "require-instructions-spec": "off" },
          },
        ],
      },
      { "notes/CLAUDE.md": HAND, "pkg/CLAUDE.md": HAND },
    );
    const r = lint(dir);
    assert.notEqual(r.code, 0, r.out);
    assert.match(
      r.out,
      /✗ \[require-instructions-spec\] No spec file found for "pkg\/CLAUDE\.md"/,
    );
    assert.doesNotMatch(r.out, /No spec file found for "notes\/CLAUDE\.md"/);
    assert.ok(
      r.out.includes(handWrittenInstructionRemedy("pkg/CLAUDE.md")),
      r.out,
    );
  });

  it("with every hand-written folder overridden, lint is clean of it", () => {
    const dir = repo(
      {
        extends: "testbud:recommended",
        overrides: [
          {
            files: ["notes", "pkg"],
            rules: { "require-instructions-spec": "off" },
          },
        ],
      },
      { "notes/CLAUDE.md": HAND, "pkg/CLAUDE.md": HAND },
    );
    const r = lint(dir);
    assert.doesNotMatch(r.out, /\[require-instructions-spec\]/);
  });
});

const SKILL = (name: string): string =>
  `---\nname: ${name}\ndescription: Does the ${name} thing for the tests here\n---\nBody.\n`;

describe("an override reproduces each removed per-rule `exclude`", () => {
  it("untested-*: a folder turned off is not reported; its sibling is", () => {
    const dir = repo(
      {
        rules: { "untested-skill": "warn" },
        overrides: [
          { files: ["skills/legacy/**"], rules: { "untested-skill": "off" } },
        ],
      },
      {
        "skills/legacy/SKILL.md": SKILL("legacy"),
        "skills/live/SKILL.md": SKILL("live"),
      },
    );
    const r = lint(dir);
    assert.match(r.out, /skill skills\/live\/SKILL\.md/);
    assert.doesNotMatch(r.out, /skill skills\/legacy\/SKILL\.md/);
  });

  it("orphan-docs: a folder turned off is not reported; its sibling is", () => {
    const dir = repo(
      {
        rules: { "orphan-docs": "warn" },
        orphans: { include: ["docs/**/*.md"] },
        overrides: [
          { files: ["docs/archive/**"], rules: { "orphan-docs": "off" } },
        ],
      },
      {
        "README.md": "# r\n",
        "docs/lonely.md": "# lonely\n",
        "docs/archive/old.md": "# old\n",
      },
    );
    const r = lint(dir);
    assert.match(r.out, /docs\/lonely\.md/);
    assert.doesNotMatch(r.out, /docs\/archive\/old\.md/);
  });
});

/** The rules the grouped lines below are recorded under, read off the set. */
const UNTESTED_SKILL =
  RULES.find(
    (r) =>
      r.detector === "findUntestedSurfaces" &&
      r.surface.some((x: string) => x === "skill"),
  )?.id ?? "";
const ORPHAN = RULES.find((r) => r.detector === "findOrphanDocs")?.id ?? "";

const Graded = z.object({
  findings: z.array(
    z.object({ rule: z.string(), kind: z.string(), count: z.number() }),
  ),
});

/** `{kind: count}` of one rule's findings in a `lint --json` run. */
function kindsOf(dir: string, rule: string): Readonly<Record<string, number>> {
  const { findings } = Graded.parse(JSON.parse(lint(dir, ["--json"]).out));
  return Object.fromEntries(
    findings.filter((f) => f.rule === rule).map((f) => [f.kind, f.count]),
  );
}

describe("a grouped line keeps each file's own override level", () => {
  // Guards: one surface at error and one at warn count as one of each, not as
  // two errors (a group is never promoted to its worst member's level).
  it("untested skills", () => {
    const dir = repo(
      {
        rules: { [UNTESTED_SKILL]: "warn" },
        overrides: [
          { files: ["skills/hard/**"], rules: { [UNTESTED_SKILL]: "error" } },
        ],
      },
      {
        "skills/hard/SKILL.md": SKILL("hard"),
        "skills/soft/SKILL.md": SKILL("soft"),
      },
    );
    assert.deepEqual(kindsOf(dir, UNTESTED_SKILL), { error: 1, warning: 1 });
  });

  it("orphan docs", () => {
    const dir = repo(
      {
        rules: { [ORPHAN]: "warn" },
        orphans: { include: ["docs/**/*.md"] },
        overrides: [{ files: ["docs/hard/**"], rules: { [ORPHAN]: "error" } }],
      },
      {
        "README.md": "# r\n",
        "docs/soft.md": "# soft\n",
        "docs/hard/lone.md": "# lone\n",
      },
    );
    assert.deepEqual(kindsOf(dir, ORPHAN), { error: 1, warning: 1 });
  });
});

describe("lint from a subdirectory reads the same project (#371)", () => {
  it("finds the root config, overrides and integrity exactly as from the root", () => {
    const dir = repo(
      {
        extends: "testbud:recommended",
        overrides: [
          {
            files: ["notes/**"],
            rules: { "require-instructions-spec": "off" },
          },
        ],
      },
      {
        "CLAUDE.md.spec.ts":
          'import { instructionFile, guidance } from "testbud/spec";\n' +
          'export default instructionFile({ rules: { a: guidance("Be brief.") } });\n',
        "notes/CLAUDE.md": HAND,
        "pkg/CLAUDE.md": HAND,
        "pkg/src/index.ts": "export const x = 1;\n",
      },
    );
    execFileSync(process.execPath, [CLI, "compile"], {
      cwd: dir,
      stdio: "pipe",
      timeout: 60_000,
    });
    // A hand edit of the compiled file: the integrity finding to look for.
    writeFileSync(
      join(dir, "CLAUDE.md"),
      readFileSync(join(dir, "CLAUDE.md"), "utf-8") + "\nEdited by hand.\n",
    );

    const fromRoot = lint(dir, ["--json"]);
    const fromSub = lint(join(dir, "pkg", "src"), ["--json"]);
    const root: unknown = JSON.parse(fromRoot.out);
    assert.ok(typeof root === "object" && root !== null, fromRoot.out);
    const report = LintJson.parse(root);
    // The hand edit is fatal, and pkg/CLAUDE.md is the one missing-spec
    // finding (notes/ is overridden off).
    assert.equal(report.fatal.length, 1, fromRoot.out);
    assert.equal(
      report.findings.filter((f) => f.rule === SPEC_RULE).length,
      1,
      fromRoot.out,
    );
    assert.equal(fromSub.code, fromRoot.code);
    assert.deepEqual(JSON.parse(fromSub.out), root);
  });
});
